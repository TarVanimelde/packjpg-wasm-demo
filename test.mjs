import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initPackJPG } from './packjpg-sdk.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeSyntheticJpeg(widthPx, heightPx, withAppMetadata = false) {
	const out = [0xff, 0xd8];
	const push16 = (v) => out.push((v >> 8) & 0xff, v & 0xff);

	if (withAppMetadata) {
		const jfif = [0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x00, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00];
		out.push(0xff, 0xe0);
		push16(2 + jfif.length);
		out.push(...jfif);
	}

	// DQT 0 (all 8s)
	out.push(0xff, 0xdb);
	push16(67);
	out.push(0x00, ...Array(64).fill(8));

	// SOF0 grayscale
	out.push(0xff, 0xc0);
	push16(11);
	out.push(8);
	push16(heightPx);
	push16(widthPx);
	out.push(1, 1, 0x11, 0);

	// Minimal DC & AC DHTs (symbol 0x00 -> 1-bit code '0')
	for (const tcTh of [0x00, 0x10]) {
		out.push(0xff, 0xc4);
		push16(20);
		out.push(tcTh, 1, ...Array(15).fill(0), 0x00);
	}

	// SOS
	out.push(0xff, 0xda);
	push16(8);
	out.push(1, 1, 0x00, 0, 63, 0);

	const blocks = Math.ceil(widthPx / 8) * Math.ceil(heightPx / 8);
	const totalBits = blocks * 2;
	const fullBytes = Math.floor(totalBits / 8);
	const remBits = totalBits % 8;
	const scan = new Uint8Array(fullBytes + (remBits > 0 ? 1 : 0));
	if (remBits > 0) {
		scan[fullBytes] = (1 << (8 - remBits)) - 1;
	}

	const header = Uint8Array.from(out);
	const eoi = Uint8Array.of(0xff, 0xd9);
	const jpg = new Uint8Array(header.length + scan.length + eoi.length);
	jpg.set(header, 0);
	jpg.set(scan, header.length);
	jpg.set(eoi, header.length + scan.length);
	return jpg;
}

async function main() {
	const pjg = await initPackJPG();
	assert.match(pjg.version(), /^packJPG v2\.5[a-z]$/);
	console.log(`[1/4] Loaded ${pjg.version()}`);

	// 1. Round-trip bit-exactness + discardMeta (-d)
	const jpg = makeSyntheticJpeg(128, 96, true);
	assert.equal(pjg.probeFormat(jpg), 'jpg');
	const packed = pjg.compress(jpg);
	assert.equal(pjg.probeFormat(packed), 'pjg');
	const restored = pjg.decompress(packed);
	assert.equal(Buffer.compare(jpg, restored), 0);

	const strippedPjg = pjg.compress(jpg, { discardMeta: true });
	const strippedJpg = pjg.decompress(strippedPjg);
	assert.ok(!Buffer.from(strippedJpg).toString('latin1').includes('JFIF'));
	assert.equal(Buffer.compare(strippedPjg, pjg.compress(strippedJpg)), 0);
	console.log('[2/4] Bit-exact round-trip & discardMeta (-d) verified');

	// 2. Wasm-EH exception recovery + errTol=1/2 + >16 MiB linear memory growth
	assert.throws(() => pjg.convert(new Uint8Array([0x4a, 0x53, 0x19, 0x00, 0xff])), Error);
	const warnJpg = new Uint8Array(jpg.length + 1);
	warnJpg.set(jpg.subarray(0, jpg.length - 2), 0);
	warnJpg[jpg.length - 2] = 0x00;
	warnJpg[jpg.length - 1] = 0xff;
	warnJpg[jpg.length] = 0xd9;
	assert.throws(() => pjg.compress(warnJpg, { errTol: 1 }), Error);
	assert.equal(pjg.probeFormat(pjg.compress(warnJpg, { errTol: 2 })), 'pjg');

	const bigJpg = makeSyntheticJpeg(4096, 2560, false);
	const bigRt = pjg.decompress(pjg.compress(bigJpg));
	assert.equal(Buffer.compare(bigJpg, bigRt), 0);
	console.log('[3/4] Wasm-EH recovery, errTol=1/2, and >16 MiB heap growth verified');

	// 3. Static site assets, ES module syntax, and DOM ID bindings
	for (const rel of ['index.html', 'styles.css', 'app.mjs', 'worker.mjs', 'packjpg.js', 'packjpg.wasm']) {
		const p = path.join(__dirname, rel);
		assert.ok(fs.existsSync(p) && fs.statSync(p).size > 0, `Missing ${rel}`);
	}
	for (const js of ['app.mjs', 'worker.mjs', 'packjpg-sdk.mjs']) {
		execFileSync(process.execPath, ['--check', path.join(__dirname, js)]);
	}
	const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
	const appJs = fs.readFileSync(path.join(__dirname, 'app.mjs'), 'utf8');
	const ids = [...appJs.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]);
	assert.ok(ids.length >= 18);
	for (const id of ids) {
		assert.ok(html.includes(`id="${id}"`), `Missing id="${id}" in index.html`);
	}
	console.log(`[4/4] Website assets, Worker syntax, and ${ids.length} DOM bindings verified`);
}

main().catch((err) => {
	console.error(err);
	process.exitCode = 1;
});
