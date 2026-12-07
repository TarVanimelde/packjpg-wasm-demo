# packJPG WebAssembly Demo

Interactive, client-side browser demo for **100% bit-identical lossless JPEG ⇄ PJG recompression**, powered by [`packJPG-rs`](https://github.com/TarVanimelde/packJPG-rs) (pure-Rust port of [`packJPG`](https://github.com/TarVanimelde/packJPG) v2.5n) compiled to WebAssembly via `wasm-bindgen` (`+simd128`).

- **Live Demo:** https://tarvanimelde.github.io/packjpg-wasm-demo/
- **Zero Server Uploads:** Every `.jpg` and `.pjg` conversion runs locally inside a dedicated browser Web Worker (`worker.mjs`).

## Features

- **Drag & Drop / Multi-File / Clipboard Paste:** Automatically detects `.jpg` (`0xFF 0xD8`) vs. `.pjg` (`'JS'`) from the 2-byte header magic and compresses or restores accordingly.
- **One-Click Sample Photographs:** Generates three distinct `960×640` photographic scenes (*Alpine Dusk Q88*, *Architectural Lines Q92*, *Botanical Bokeh Q82*) in-browser on `<canvas>` with zero external placeholder assets.
- **Bit-Exact Verification & SHA-256 Inspector:** Optionally decodes each output immediately to verify byte-for-byte round-trip identity, with a full-resolution `<dialog>` lightbox displaying dimensions, timings, and 64-character SHA-256 digests.
- **Codec Controls:** Toggle **Discard metadata (`-d`)** and **Tolerate warnings (`errTol=2`)**, or click **Unpack `.pjg` / Repack `.jpg`** on any completed row to round-trip in place.

## Running Locally

No build step or npm install is required (`packjpg.wasm` and `packjpg.js` are prebuilt in the repository root):

```bash
npm run serve
# or: python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

To run the automated Node.js verification suite (`Node >= 18`):

```bash
npm test
```

## Using the ES Module SDK (`packjpg-sdk.mjs`)

```js
import initPackJPG from './packjpg-sdk.mjs';

const pjg = await initPackJPG();
const packed = pjg.compress(jpegUint8Array, { discardMeta: false, errTol: 1 });
const restored = pjg.decompress(packed); // 100% byte-for-byte identical to jpegUint8Array
```

## Rebuilding `packjpg.wasm` from Source

`packjpg.wasm` and `packjpg.js` are built from the Corresponding Source in [`TarVanimelde/packJPG-rs`](https://github.com/TarVanimelde/packJPG-rs):

```bash
bash scripts/build-wasm.sh
```

## License

`LGPL-3.0-or-later` — `packJPG` compression algorithm by Matthias Stirner / HTW Aalen University. See [`LICENSE`](./LICENSE) and [`COPYING`](./COPYING), and the full Corresponding Source at [`TarVanimelde/packJPG-rs`](https://github.com/TarVanimelde/packJPG-rs).
