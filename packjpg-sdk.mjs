import createPackJPGModule from './packjpg.js';

function toUint8View(input) {
	if (input instanceof Uint8Array) {
		return input;
	}
	if (input instanceof ArrayBuffer) {
		return new Uint8Array(input);
	}
	if (ArrayBuffer.isView(input)) {
		return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
	}
	throw new TypeError('Expected Uint8Array, ArrayBuffer, or ArrayBufferView');
}

function detectMagicJS(bytes) {
	if (bytes.byteLength < 2) {
		return 'unknown';
	}
	if (bytes[0] === 0xff && bytes[1] === 0xd8) {
		return 'jpg';
	}
	if (bytes[0] === 0x4a && bytes[1] === 0x53) {
		return 'pjg';
	}
	return 'unknown';
}

export async function initPackJPG(moduleOptions = {}) {
	const mod = await createPackJPGModule(moduleOptions);

	function version() {
		const ptr = mod._pjg_wasm_version() >>> 0;
		return mod.UTF8ToString(ptr);
	}

	function lastError() {
		const ptr = mod._pjg_wasm_last_error() >>> 0;
		return ptr ? mod.UTF8ToString(ptr) : 'packJPG conversion failed';
	}

	function probeFormat(input) {
		return detectMagicJS(toUint8View(input));
	}

	function convert(input, options = {}) {
		const bytes = toUint8View(input);
		const discardMeta = Boolean(options.discardMeta);
		const errTol = options.errTol === undefined ? 1 : Number(options.errTol);
		if (!Number.isInteger(errTol) || (errTol !== 1 && errTol !== 2)) {
			throw new RangeError('options.errTol must be 1 or 2');
		}

		let inPtr = 0;
		let slotPtr = 0;
		let outPtr = 0;

		try {
			slotPtr = mod._pjg_wasm_alloc(8) >>> 0;
			if (slotPtr === 0) {
				throw new Error('out of memory error');
			}
			{
				const u32Init = new Uint32Array(mod.HEAPU8.buffer);
				u32Init[slotPtr >>> 2] = 0;
				u32Init[(slotPtr + 4) >>> 2] = 0;
			}

			if (bytes.byteLength > 0) {
				inPtr = mod._pjg_wasm_alloc(bytes.byteLength) >>> 0;
				if (inPtr === 0) {
					throw new Error('out of memory error');
				}
				mod.HEAPU8.set(bytes, inPtr);
			}

			const ok = mod._pjg_wasm_convert(
				inPtr,
				bytes.byteLength,
				slotPtr,
				(slotPtr + 4) >>> 0,
				discardMeta ? 1 : 0,
				errTol
			);

			// Re-acquire HEAPU8 after _pjg_wasm_convert in case linear memory grew.
			const heap = mod.HEAPU8;
			const u32Out = new Uint32Array(heap.buffer);
			outPtr = u32Out[slotPtr >>> 2] >>> 0;
			const outLen = u32Out[(slotPtr + 4) >>> 2] >>> 0;

			if (ok !== 1) {
				throw new Error(lastError());
			}

			return heap.slice(outPtr, outPtr + outLen);
		} finally {
			if (outPtr !== 0) {
				mod._pjg_wasm_free(outPtr);
			}
			if (inPtr !== 0) {
				mod._pjg_wasm_free(inPtr);
			}
			if (slotPtr !== 0) {
				mod._pjg_wasm_free(slotPtr);
			}
		}
	}

	function compress(jpegInput, options = {}) {
		const bytes = toUint8View(jpegInput);
		if (detectMagicJS(bytes) !== 'jpg') {
			throw new Error('compress() expects a JPEG input stream (0xFF 0xD8)');
		}
		return convert(bytes, options);
	}

	function decompress(pjgInput, options = {}) {
		const bytes = toUint8View(pjgInput);
		if (detectMagicJS(bytes) !== 'pjg') {
			throw new Error("decompress() expects a PJG input stream ('JS')");
		}
		return convert(bytes, options);
	}

	return Object.freeze({
		version,
		probeFormat,
		convert,
		compress,
		decompress,
		_module: mod,
	});
}

export default initPackJPG;
