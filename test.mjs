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
	console.log(`[1/6] Loaded ${pjg.version()}`);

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
	console.log('[2/6] Bit-exact round-trip & discardMeta (-d) verified');

	// 2. Error recovery + errTol=1/2 + >16 MiB linear memory growth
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
	console.log('[3/6] Error recovery, errTol=1/2, and >16 MiB heap growth verified');

	// 3. Static site assets, ES module syntax, CSP/ARIA hygiene, and DOM ID bindings
	for (const rel of ['index.html', 'styles.css', 'app.mjs', 'worker.mjs', 'packjpg.js', 'packjpg.wasm']) {
		const p = path.join(__dirname, rel);
		assert.ok(fs.existsSync(p) && fs.statSync(p).size > 0, `Missing ${rel}`);
	}
	for (const js of ['app.mjs', 'worker.mjs', 'packjpg-sdk.mjs']) {
		execFileSync(process.execPath, ['--check', path.join(__dirname, js)]);
	}
	const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
	assert.ok(html.includes('http-equiv="Content-Security-Policy"'), 'Missing CSP meta tag');
	assert.ok(!html.includes('fonts.googleapis.com'), 'Unexpected external Google Fonts request');
	assert.ok(!/id="drop-zone"[^>]*role="button"/.test(html), '#drop-zone must not wrap buttons in role="button"');
	const appJs = fs.readFileSync(path.join(__dirname, 'app.mjs'), 'utf8');
	assert.ok(!appJs.includes('alertBanner.innerHTML'), 'showBanner must not use innerHTML');
	assert.ok(!appJs.includes('metrics.innerHTML'), 'metrics must not use innerHTML');
	const ids = [...appJs.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
	assert.ok(ids.length >= 18);
	for (const id of ids) {
		assert.ok(html.includes(`id="${id}"`), `Missing id="${id}" in index.html`);
	}
	console.log(`[4/6] Website assets, CSP/ARIA, Worker syntax, and ${ids.length} DOM bindings verified`);

	// 4. SDK boundary hardening checks
	const memBuf = pjg._module.memory.buffer;
	const aliased = Buffer.from(memBuf, 0, memBuf.byteLength);
	assert.throws(() => pjg.compress(aliased), (err) => !(err instanceof WebAssembly.RuntimeError));
	class NoCopy extends Uint8Array {
		slice() {
			return this;
		}
	}
	assert.throws(() => pjg.compress(new NoCopy(memBuf)), (err) => !(err instanceof WebAssembly.RuntimeError));
	const rab = new ArrayBuffer(16, { maxByteLength: 32 });
	const rabBuf = Buffer.from(rab, 4, 8);
	rab.resize(2);
	assert.throws(() => pjg.probeFormat(rabBuf), TypeError);
	assert.throws(() => pjg.compress(rabBuf), TypeError);
	const fakeAb = { [Symbol.toStringTag]: 'ArrayBuffer', length: jpg.length, ...jpg };
	assert.throws(() => pjg.probeFormat(fakeAb), TypeError);
	assert.throws(() => pjg.compress(jpg, { discardMeta: 'yes' }), TypeError);
	console.log('[5/6] SDK boundary hardening (Buffer/subclass/RAB/spoof/options) verified');

	// 5. End-to-end worker.mjs protocol checks
	const messages = [];
	const listeners = new Map();
	const prevSelf = globalThis.self;
	let waitNext = null;
	globalThis.self = {
		postMessage(msg) {
			messages.push(msg);
			if (waitNext && waitNext.pred(msg)) {
				const done = waitNext.resolve;
				waitNext = null;
				done(msg);
			}
		},
		addEventListener(type, fn) {
			listeners.set(type, fn);
		},
	};
	const awaitMsg = (pred) => {
		const hit = messages.find(pred);
		if (hit) return Promise.resolve(hit);
		return new Promise((resolve) => {
			waitNext = { pred, resolve };
		});
	};
	const sendJob = async (id, u8, options) => {
		const copy = u8.slice().buffer;
		const p = awaitMsg((m) => m.type === 'result' && m.id === id);
		await listeners.get('message')({ data: { id, buffer: copy, options } });
		return p;
	};
	try {
		await import('./worker.mjs?test=1');
		const ready = await awaitMsg((m) => m.type === 'ready');
		assert.match(ready.version, /^packJPG v2\.5[a-z]$/);

		const r1 = await sendJob(1, jpg, { discardMeta: false, errTol: 1, verify: true });
		assert.equal(r1.ok, true);
		assert.equal(r1.verified, true);
		assert.equal(r1.verifyNote, 'Bit-exact JPG');
		const pjgOut = new Uint8Array(r1.outBuffer);

		const r2 = await sendJob(2, jpg, { discardMeta: true, errTol: 1, verify: true });
		assert.equal(r2.ok, true);
		assert.equal(r2.verified, true);
		assert.equal(r2.verifyNote, 'Lossless (-d)');

		const r3 = await sendJob(3, pjgOut, { discardMeta: false, errTol: 1, verify: true });
		assert.equal(r3.ok, true);
		assert.equal(r3.verified, true);
		assert.equal(r3.verifyNote, 'Bit-exact PJG');

		const badTrailPjg = new Uint8Array(pjgOut.length + 1);
		badTrailPjg.set(pjgOut, 0);
		badTrailPjg[pjgOut.length] = 0xaa;
		const r4 = await sendJob(4, badTrailPjg, { discardMeta: false, errTol: 1, verify: true });
		assert.equal(r4.ok, true);
		assert.equal(r4.verified, false);
		assert.equal(r4.verifyNote, 'PJG differs');

		const r5 = await sendJob(5, warnJpg, { discardMeta: false, errTol: 2, verify: true });
		assert.equal(r5.ok, true);
		assert.equal(r5.verified, false);
		assert.equal(r5.verifyNote, 'Mismatch');

		const r6 = await sendJob(6, Uint8Array.of(1, 2, 3, 4), { discardMeta: false, errTol: 1, verify: true });
		assert.equal(r6.ok, false);
		assert.equal(r6.fatalTrap, false);

		// Simulate fatal WebAssembly.RuntimeError on options.discardMeta getter
		const trapOpts = {
			get discardMeta() {
				throw new WebAssembly.RuntimeError('simulated trap');
			},
		};
		const r7 = await sendJob(7, jpg, trapOpts);
		assert.equal(r7.ok, false);
		assert.equal(r7.fatalTrap, true);
	} finally {
		globalThis.self = prevSelf;
	}
	console.log('[6/6] worker.mjs protocol (ready, verify modes, trailing PJG, warning mismatch, fatalTrap) verified');
}

main().catch((err) => {
	console.error(err);
	process.exitCode = 1;
});
