import { initPackJPG } from './packjpg-sdk.mjs';

let enginePromise = null;
let announcedReady = false;

function getEngine() {
	if (!enginePromise) {
		enginePromise = initPackJPG();
	}
	return enginePromise;
}

function bytesEqual(a, b) {
	if (a.byteLength !== b.byteLength) {
		return false;
	}
	for (let i = 0; i < a.byteLength; i++) {
		if (a[i] !== b[i]) {
			return false;
		}
	}
	return true;
}

async function sha256Hex(bytes) {
	if (!globalThis.crypto || !globalThis.crypto.subtle) {
		return '';
	}
	const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
	const arr = new Uint8Array(digest);
	let hex = '';
	for (let i = 0; i < arr.length; i++) {
		hex += arr[i].toString(16).padStart(2, '0');
	}
	return hex;
}

getEngine()
	.then((pjg) => {
		announcedReady = true;
		self.postMessage({ type: 'ready', version: pjg.version() });
	})
	.catch((err) => {
		enginePromise = null;
		announcedReady = false;
		self.postMessage({
			type: 'init-error',
			error: err instanceof Error ? err.message : String(err),
		});
	});

self.addEventListener('message', async (ev) => {
	const { id, buffer, options } = ev.data || {};
	if (typeof id !== 'number' || !(buffer instanceof ArrayBuffer)) {
		return;
	}

	try {
		const pjg = await getEngine();
		if (!announcedReady) {
			announcedReady = true;
			self.postMessage({ type: 'ready', version: pjg.version() });
		}
		const input = new Uint8Array(buffer);
		const inFormat = pjg.probeFormat(input);
		if (inFormat === 'unknown') {
			throw new Error("Unsupported file header (expected JPEG 0xFF 0xD8 or PJG 'JS')");
		}

		const discardMeta = Boolean(options?.discardMeta);
		const errTol = options?.errTol === 2 ? 2 : 1;
		const wantVerify = Boolean(options?.verify);

		const t0 = performance.now();
		const output = pjg.convert(input, { discardMeta, errTol });
		const t1 = performance.now();

		let verified = null;
		let verifyNote = '';
		let verifyMs = 0;

		if (wantVerify) {
			const v0 = performance.now();
			const roundtrip = pjg.convert(output, { discardMeta: false, errTol });
			if (inFormat === 'jpg' && !discardMeta) {
				verified = bytesEqual(input, roundtrip);
				verifyNote = verified ? 'Bit-exact JPG' : 'Mismatch';
			} else if (inFormat === 'jpg' && discardMeta) {
				const repacked = pjg.convert(roundtrip, { discardMeta: false, errTol });
				verified = bytesEqual(output, repacked);
				verifyNote = verified ? 'Lossless (-d)' : 'Mismatch';
			} else if (!discardMeta) {
				verified = bytesEqual(input, roundtrip);
				verifyNote = verified ? 'Bit-exact PJG' : 'PJG differs';
			} else {
				const redecoded = pjg.convert(roundtrip, { discardMeta: false, errTol });
				verified = bytesEqual(output, redecoded);
				verifyNote = verified ? 'Lossless (-d)' : 'Mismatch';
			}
			verifyMs = performance.now() - v0;
		}

		const [inSha256, outSha256] = await Promise.all([sha256Hex(input), sha256Hex(output)]);
		const outBuffer =
			output.byteOffset === 0 && output.byteLength === output.buffer.byteLength
				? output.buffer
				: output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength);

		self.postMessage(
			{
				type: 'result',
				id,
				ok: true,
				inFormat,
				outFormat: inFormat === 'jpg' ? 'pjg' : 'jpg',
				inBytes: input.byteLength,
				outBuffer,
				elapsedMs: t1 - t0,
				verified,
				verifyNote,
				verifyMs,
				inSha256,
				outSha256,
			},
			[outBuffer]
		);
	} catch (err) {
		const fatalTrap =
			typeof WebAssembly !== 'undefined' && err instanceof WebAssembly.RuntimeError;
		if (fatalTrap) {
			enginePromise = null;
			announcedReady = false;
		}
		self.postMessage({
			type: 'result',
			id,
			ok: false,
			fatalTrap,
			error: err instanceof Error ? err.message : String(err),
		});
	}
});
