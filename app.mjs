const statusBadge = document.getElementById('engine-status');
const alertBanner = document.getElementById('alert-banner');
const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const browseBtn = document.getElementById('browse-btn');
const sampleAlpineBtn = document.getElementById('sample-alpine-btn');
const sampleArchBtn = document.getElementById('sample-arch-btn');
const sampleMacroBtn = document.getElementById('sample-macro-btn');
const optDiscardMeta = document.getElementById('opt-discard-meta');
const optErrTol = document.getElementById('opt-err-tol');
const optVerify = document.getElementById('opt-verify');
const resultsSection = document.getElementById('results-section');
const resultsList = document.getElementById('results-list');
const batchTotals = document.getElementById('batch-totals');
const downloadAllBtn = document.getElementById('download-all-btn');
const clearQueueBtn = document.getElementById('clear-queue-btn');
const themeToggleBtn = document.getElementById('theme-toggle-btn');
const previewDialog = document.getElementById('preview-dialog');
const dialogTitle = document.getElementById('dialog-title');
const dialogImg = document.getElementById('dialog-img');
const dialogHashes = document.getElementById('dialog-hashes');
const dialogCloseBtn = document.getElementById('dialog-close-btn');

let nextJobId = 1;
const pendingJobs = new Map();
const completedItems = [];
const activeObjectUrls = [];
let worker = null;

function formatBytes(n) {
	if (n < 1024) return `${n} B`;
	if (n < 1048576) return `${(n / 1024).toFixed(1)} KiB`;
	return `${(n / 1048576).toFixed(2)} MiB`;
}

function swapExtension(name, targetExt) {
	const base = name.replace(/\.(jpe?g|pjg)$/i, '');
	return `${base || 'image'}.${targetExt}`;
}

function showBanner(htmlMsg) {
	alertBanner.innerHTML = htmlMsg;
	alertBanner.hidden = false;
}

function initThemeToggle() {
	const saved = localStorage.getItem('packjpg-demo-theme');
	if (saved === 'light' || saved === 'dark') {
		document.documentElement.setAttribute('data-theme', saved);
	}
	themeToggleBtn.addEventListener('click', () => {
		const current = document.documentElement.getAttribute('data-theme');
		const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
		const isDark = current ? current === 'dark' : prefersDark;
		const next = isDark ? 'light' : 'dark';
		document.documentElement.setAttribute('data-theme', next);
		localStorage.setItem('packjpg-demo-theme', next);
	});
}

function initDialog() {
	dialogCloseBtn.addEventListener('click', () => previewDialog.close());
	previewDialog.addEventListener('click', (ev) => {
		if (ev.target === previewDialog) {
			previewDialog.close();
		}
	});
}

function openInspector(meta) {
	dialogTitle.textContent = `${meta.filename} → ${meta.outName}`;
	dialogImg.src = meta.previewUrl;
	dialogImg.alt = meta.filename;
	dialogHashes.innerHTML = '';

	const lines = [
		`Format      : ${meta.inFormat.toUpperCase()} → ${meta.outFormat.toUpperCase()}${meta.dims ? ` (${meta.dims})` : ''}`,
		`Size        : ${formatBytes(meta.inBytes)} (${meta.inBytes.toLocaleString()} B) → ${formatBytes(meta.outBytes)} (${meta.outBytes.toLocaleString()} B)`,
		`Elapsed     : ${meta.elapsedMs.toFixed(2)} ms${meta.verifyMs ? ` (+ ${meta.verifyMs.toFixed(2)} ms round-trip verify)` : ''}`,
		`Input SHA256: ${meta.inSha256 || 'n/a'}`,
		`Out SHA256  : ${meta.outSha256 || 'n/a'}`,
	];
	for (const text of lines) {
		const div = document.createElement('div');
		div.textContent = text;
		dialogHashes.appendChild(div);
	}
	previewDialog.showModal();
}

function bootWorker() {
	if (window.location.protocol === 'file:') {
		statusBadge.textContent = 'HTTP required';
		statusBadge.dataset.ready = 'error';
		showBanner(
			'Browsers block ES module Workers and <code>.wasm</code> fetches over <code>file://</code>. ' +
				'Serve this folder over HTTP, e.g. <code>npm run serve</code> or <code>python3 -m http.server 8000</code>.'
		);
		return;
	}

	try {
		worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
	} catch (err) {
		statusBadge.textContent = 'Worker unavailable';
		statusBadge.dataset.ready = 'error';
		showBanner(`Failed to start WebAssembly Worker: ${err.message}`);
		return;
	}

	worker.addEventListener('message', (ev) => {
		const msg = ev.data || {};
		if (msg.type === 'ready') {
			statusBadge.textContent = `${msg.version} · Wasm Ready`;
			statusBadge.dataset.ready = 'true';
			alertBanner.hidden = true;
			return;
		}
		if (msg.type === 'init-error') {
			statusBadge.textContent = 'Wasm init error';
			statusBadge.dataset.ready = 'error';
			showBanner(`Failed to initialize <code>packjpg.wasm</code>: ${msg.error}`);
			return;
		}
		if (msg.type === 'result') {
			const job = pendingJobs.get(msg.id);
			if (!job) return;
			pendingJobs.delete(msg.id);
			if (msg.ok) {
				job.resolve(msg);
			} else {
				job.reject(new Error(msg.error || 'Conversion failed'));
			}
		}
	});

	worker.addEventListener('error', (ev) => {
		statusBadge.textContent = 'Wasm load failed';
		statusBadge.dataset.ready = 'error';
		showBanner('Unable to load <code>worker.mjs</code> or <code>packjpg.wasm</code>.');
		const msg = ev?.message || 'WebAssembly Worker error';
		for (const [id, job] of pendingJobs.entries()) {
			pendingJobs.delete(id);
			job.reject(new Error(msg));
		}
	});
}

function runWorkerJob(bytes, options) {
	if (!worker) {
		return Promise.reject(new Error('WebAssembly Worker is not running'));
	}
	const id = nextJobId++;
	const copy = bytes.slice().buffer;
	return new Promise((resolve, reject) => {
		pendingJobs.set(id, { resolve, reject });
		worker.postMessage({ id, buffer: copy, options }, [copy]);
	});
}

function updateBatchSummary() {
	if (completedItems.length === 0) {
		batchTotals.textContent = 'Processing…';
		downloadAllBtn.disabled = true;
		return;
	}
	let totalIn = 0;
	let totalOut = 0;
	let totalMs = 0;
	for (const it of completedItems) {
		totalIn += it.inBytes;
		totalOut += it.outBytes;
		totalMs += it.elapsedMs;
	}
	const ratio = totalIn > 0 ? ((totalOut / totalIn) * 100).toFixed(1) : '0.0';
	batchTotals.textContent = `${completedItems.length} file${completedItems.length === 1 ? '' : 's'} · ${formatBytes(totalIn)} → ${formatBytes(totalOut)} (${ratio}%) · ${totalMs.toFixed(1)} ms`;
	downloadAllBtn.disabled = completedItems.length < 2;
}

function triggerDownload(url, filename) {
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	a.remove();
}

async function processBuffer(filename, inputBytes) {
	resultsSection.hidden = false;

	const row = document.createElement('article');
	row.className = 'result-item';
	row.innerHTML = `
		<button type="button" class="thumb-btn" disabled aria-label="Inspect preview"><span>…</span></button>
		<div class="item-meta">
			<div class="item-title-row">
				<span class="item-filename"></span>
				<span class="dir-tag">Working…</span>
			</div>
			<div class="item-metrics"><span>${formatBytes(inputBytes.byteLength)}</span></div>
		</div>
		<div class="item-actions"></div>
	`;
	row.querySelector('.item-filename').textContent = filename;
	resultsList.prepend(row);
	updateBatchSummary();

	const options = {
		discardMeta: optDiscardMeta.checked,
		errTol: optErrTol.checked ? 2 : 1,
		verify: optVerify.checked,
	};

	try {
		const res = await runWorkerJob(inputBytes, options);
		const outBytes = new Uint8Array(res.outBuffer);
		const outName = swapExtension(filename, res.outFormat);
		const outMime = res.outFormat === 'jpg' ? 'image/jpeg' : 'application/octet-stream';
		const outBlob = new Blob([outBytes], { type: outMime });
		const outUrl = URL.createObjectURL(outBlob);
		activeObjectUrls.push(outUrl);

		const jpgPreviewBytes = res.inFormat === 'jpg' ? inputBytes : outBytes;
		const previewUrl = URL.createObjectURL(new Blob([jpgPreviewBytes], { type: 'image/jpeg' }));
		activeObjectUrls.push(previewUrl);

		const inspectMeta = {
			filename,
			outName,
			previewUrl,
			inFormat: res.inFormat,
			outFormat: res.outFormat,
			inBytes: res.inBytes,
			outBytes: outBytes.byteLength,
			elapsedMs: res.elapsedMs,
			verifyMs: res.verifyMs,
			inSha256: res.inSha256,
			outSha256: res.outSha256,
			dims: '',
		};

		const thumbBtn = row.querySelector('.thumb-btn');
		thumbBtn.innerHTML = '';
		const img = document.createElement('img');
		img.src = previewUrl;
		img.alt = filename;
		img.addEventListener('load', () => {
			if (img.naturalWidth && img.naturalHeight) {
				inspectMeta.dims = `${img.naturalWidth}×${img.naturalHeight}`;
			}
		});
		thumbBtn.appendChild(img);
		thumbBtn.disabled = false;
		thumbBtn.title = 'Click to inspect full image and SHA-256 digests';
		thumbBtn.addEventListener('click', () => openInspector(inspectMeta));

		const dirTag = row.querySelector('.dir-tag');
		dirTag.textContent = res.inFormat === 'jpg' ? 'JPG → PJG' : 'PJG → JPG';

		if (res.verified !== null) {
			const vTag = document.createElement('span');
			vTag.className = 'verify-tag';
			vTag.dataset.state = res.verified ? 'ok' : 'err';
			vTag.textContent = `✓ ${res.verifyNote}`;
			row.querySelector('.item-title-row').appendChild(vTag);
		}

		const ratioPct = res.inBytes > 0 ? (outBytes.byteLength / res.inBytes) * 100 : 100;
		const deltaPct = ratioPct - 100;
		const deltaStr =
			res.inFormat === 'jpg'
				? `${deltaPct <= 0 ? '' : '+'}${deltaPct.toFixed(2)}% (${ratioPct.toFixed(1)}% of JPG)`
				: `Restored JPG (${formatBytes(outBytes.byteLength)})`;
		const mbps = res.elapsedMs > 0 ? (res.inBytes / 1048576 / (res.elapsedMs / 1000)).toFixed(2) : '—';
		const shortSha = res.outSha256 ? res.outSha256.slice(0, 12) : '';

		const metrics = row.querySelector('.item-metrics');
		metrics.innerHTML = `
			<span>${formatBytes(res.inBytes)} → <strong>${formatBytes(outBytes.byteLength)}</strong></span>
			<span class="metric-delta">${deltaStr}</span>
			<span>${res.elapsedMs.toFixed(1)} ms (${mbps} MiB/s)</span>
			${shortSha ? `<span>sha256:${shortSha}…</span>` : ''}
		`;

		if (res.inFormat === 'jpg') {
			const bar = document.createElement('div');
			bar.className = 'ratio-track';
			const fill = document.createElement('div');
			fill.className = 'ratio-fill';
			fill.style.width = `${Math.max(4, Math.min(100, ratioPct)).toFixed(1)}%`;
			bar.appendChild(fill);
			row.querySelector('.item-meta').appendChild(bar);
		}

		const actions = row.querySelector('.item-actions');
		const flipBtn = document.createElement('button');
		flipBtn.type = 'button';
		flipBtn.className = 'btn btn-sm';
		flipBtn.textContent = res.outFormat === 'pjg' ? 'Unpack .pjg' : 'Repack .jpg';
		flipBtn.title = 'Feed this output back through packJPG in the reverse direction';
		flipBtn.addEventListener('click', () => {
			processBuffer(outName, outBytes);
		});

		const dlBtn = document.createElement('button');
		dlBtn.type = 'button';
		dlBtn.className = 'btn btn-primary btn-sm';
		dlBtn.textContent = `Save .${res.outFormat}`;
		dlBtn.addEventListener('click', () => triggerDownload(outUrl, outName));

		actions.append(flipBtn, dlBtn);

		completedItems.push({
			outName,
			outUrl,
			inBytes: res.inBytes,
			outBytes: outBytes.byteLength,
			elapsedMs: res.elapsedMs,
		});
		updateBatchSummary();
	} catch (err) {
		row.querySelector('.thumb-btn').textContent = 'ERR';
		row.querySelector('.dir-tag').textContent = 'Failed';
		const errEl = document.createElement('div');
		errEl.className = 'item-error';
		errEl.textContent = err.message;
		row.querySelector('.item-meta').appendChild(errEl);
		updateBatchSummary();
	}
}

async function handleFiles(fileList) {
	const files = Array.from(fileList || []);
	for (const file of files) {
		const buf = await file.arrayBuffer();
		await processBuffer(file.name, new Uint8Array(buf));
	}
}

function addFilmGrain(ctx, w, h, shiftBits = 5) {
	const imgData = ctx.getImageData(0, 0, w, h);
	const px = imgData.data;
	let rng = 0x9e3779b9;
	for (let i = 0; i < px.length; i += 4) {
		rng ^= rng << 13;
		rng ^= rng >>> 17;
		rng ^= rng << 5;
		const grain = ((rng & 0xff) - 128) >> shiftBits;
		px[i] = Math.min(255, Math.max(0, px[i] + grain));
		px[i + 1] = Math.min(255, Math.max(0, px[i + 1] + grain));
		px[i + 2] = Math.min(255, Math.max(0, px[i + 2] + grain));
	}
	ctx.putImageData(imgData, 0, 0);
}

function canvasToJpegBytes(canvas, quality) {
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			async (blob) => {
				if (!blob) {
					reject(new Error('Canvas JPEG export failed'));
					return;
				}
				resolve(new Uint8Array(await blob.arrayBuffer()));
			},
			'image/jpeg',
			quality
		);
	});
}

async function buildSamplePreset(kind) {
	const w = 960;
	const h = 640;
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext('2d');

	if (kind === 'alpine') {
		const sky = ctx.createLinearGradient(0, 0, 0, h * 0.68);
		sky.addColorStop(0.0, '#1c2536');
		sky.addColorStop(0.45, '#594157');
		sky.addColorStop(0.82, '#c86d51');
		sky.addColorStop(1.0, '#f2b880');
		ctx.fillStyle = sky;
		ctx.fillRect(0, 0, w, h);

		const sun = ctx.createRadialGradient(w * 0.68, h * 0.48, 8, w * 0.68, h * 0.48, 220);
		sun.addColorStop(0.0, 'rgba(255, 244, 214, 0.96)');
		sun.addColorStop(0.35, 'rgba(246, 178, 107, 0.45)');
		sun.addColorStop(1.0, 'rgba(246, 178, 107, 0)');
		ctx.fillStyle = sun;
		ctx.fillRect(0, 0, w, h);

		for (const [baseY, amp, seed, color] of [
			[h * 0.52, 68, 1.2, '#3b3346'],
			[h * 0.6, 52, 2.7, '#292433'],
			[h * 0.68, 36, 4.4, '#191822'],
		]) {
			ctx.beginPath();
			ctx.moveTo(0, h);
			for (let x = 0; x <= w; x += 5) {
				const nx = x / w;
				const y =
					baseY -
					Math.sin(nx * 5.2 + seed) * amp * 0.6 -
					Math.cos(nx * 13.7 + seed * 1.9) * amp * 0.28 -
					Math.sin(nx * 29.1 + seed * 0.7) * amp * 0.12;
				ctx.lineTo(x, y);
			}
			ctx.lineTo(w, h);
			ctx.closePath();
			ctx.fillStyle = color;
			ctx.fill();
		}

		const horizon = Math.floor(h * 0.72);
		const lake = ctx.createLinearGradient(0, horizon, 0, h);
		lake.addColorStop(0, '#3a2b37');
		lake.addColorStop(1, '#12131a');
		ctx.fillStyle = lake;
		ctx.fillRect(0, horizon, w, h - horizon);

		ctx.fillStyle = 'rgba(248, 196, 132, 0.2)';
		for (let y = horizon + 4; y < h; y += 5) {
			const spread = 90 + (y - horizon) * 0.55;
			ctx.fillRect(w * 0.68 - spread * 0.5 + Math.sin(y * 0.7) * 14, y, spread, 2);
		}
		addFilmGrain(ctx, w, h, 5);
		return { name: 'alpine_dusk_960x640.jpg', bytes: await canvasToJpegBytes(canvas, 0.88) };
	}

	if (kind === 'arch') {
		const bg = ctx.createLinearGradient(0, 0, w, h);
		bg.addColorStop(0, '#dfe5ec');
		bg.addColorStop(1, '#98aabd');
		ctx.fillStyle = bg;
		ctx.fillRect(0, 0, w, h);

		// Brutalist sunlit concrete facade with crisp diagonal shadows & window mullions
		ctx.fillStyle = '#ede7dd';
		ctx.beginPath();
		ctx.moveTo(110, 640);
		ctx.lineTo(240, 70);
		ctx.lineTo(830, 130);
		ctx.lineTo(890, 640);
		ctx.closePath();
		ctx.fill();

		ctx.fillStyle = '#c8bfb2';
		ctx.beginPath();
		ctx.moveTo(540, 100);
		ctx.lineTo(830, 130);
		ctx.lineTo(890, 640);
		ctx.lineTo(575, 640);
		ctx.closePath();
		ctx.fill();

		for (let row = 0; row < 6; row++) {
			for (let col = 0; col < 5; col++) {
				const x = 255 + col * 52 - row * 12;
				const y = 145 + row * 76;
				ctx.fillStyle = (row + col) % 3 === 0 ? '#2c3d4f' : '#1b2633';
				ctx.fillRect(x, y, 34, 52);
				ctx.fillStyle = 'rgba(235, 196, 145, 0.35)';
				ctx.fillRect(x + 2, y + 2, 12, 48);
			}
		}
		addFilmGrain(ctx, w, h, 6);
		return { name: 'architectural_lines_960x640.jpg', bytes: await canvasToJpegBytes(canvas, 0.92) };
	}

	// 'macro': Botanical bokeh & warm foliage
	const bg = ctx.createRadialGradient(w * 0.4, h * 0.4, 40, w * 0.5, h * 0.5, 620);
	bg.addColorStop(0, '#365338');
	bg.addColorStop(0.6, '#1f3524');
	bg.addColorStop(1, '#0f1b13');
	ctx.fillStyle = bg;
	ctx.fillRect(0, 0, w, h);

	let s = 42;
	const rand = () => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return s / 4294967296;
	};
	for (let i = 0; i < 42; i++) {
		const cx = rand() * w;
		const cy = rand() * h;
		const rad = 22 + rand() * 68;
		const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, rad);
		const hue = 42 + Math.floor(rand() * 65);
		g.addColorStop(0, `hsla(${hue}, 68%, 68%, 0.26)`);
		g.addColorStop(1, `hsla(${hue}, 68%, 40%, 0)`);
		ctx.fillStyle = g;
		ctx.beginPath();
		ctx.arc(cx, cy, rad, 0, Math.PI * 2);
		ctx.fill();
	}
	// Sharp foreground fern fronds
	ctx.strokeStyle = '#8cb369';
	for (let k = 0; k < 28; k++) {
		const t = k / 28;
		const bx = 160 + t * 640;
		const by = 560 - Math.sin(t * 2.4) * 340;
		ctx.lineWidth = 3.2 - t * 1.8;
		ctx.beginPath();
		ctx.moveTo(bx, by);
		ctx.quadraticCurveTo(bx - 34, by - 48, bx - 68, by - 26);
		ctx.stroke();
		ctx.beginPath();
		ctx.moveTo(bx, by);
		ctx.quadraticCurveTo(bx + 38, by + 36, bx + 72, by + 18);
		ctx.stroke();
	}
	addFilmGrain(ctx, w, h, 5);
	return { name: 'botanical_bokeh_960x640.jpg', bytes: await canvasToJpegBytes(canvas, 0.82) };
}

// Initialize controls
initThemeToggle();
initDialog();
bootWorker();

browseBtn.addEventListener('click', (ev) => {
	ev.stopPropagation();
	fileInput.click();
});

for (const [btn, kind] of [
	[sampleAlpineBtn, 'alpine'],
	[sampleArchBtn, 'arch'],
	[sampleMacroBtn, 'macro'],
]) {
	btn.addEventListener('click', async (ev) => {
		ev.stopPropagation();
		btn.disabled = true;
		try {
			const sample = await buildSamplePreset(kind);
			await processBuffer(sample.name, sample.bytes);
		} finally {
			btn.disabled = false;
		}
	});
}

dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('keydown', (ev) => {
	if (ev.key === 'Enter' || ev.key === ' ') {
		ev.preventDefault();
		fileInput.click();
	}
});

fileInput.addEventListener('change', async () => {
	if (fileInput.files?.length) {
		await handleFiles(fileInput.files);
		fileInput.value = '';
	}
});

let dragDepth = 0;
dropZone.addEventListener('dragenter', (ev) => {
	ev.preventDefault();
	dragDepth++;
	dropZone.classList.add('is-dragover');
});
dropZone.addEventListener('dragover', (ev) => {
	ev.preventDefault();
	if (ev.dataTransfer) {
		ev.dataTransfer.dropEffect = 'copy';
	}
});
dropZone.addEventListener('dragleave', (ev) => {
	ev.preventDefault();
	dragDepth = Math.max(0, dragDepth - 1);
	if (dragDepth === 0) {
		dropZone.classList.remove('is-dragover');
	}
});
dropZone.addEventListener('drop', async (ev) => {
	ev.preventDefault();
	dragDepth = 0;
	dropZone.classList.remove('is-dragover');
	if (ev.dataTransfer?.files?.length) {
		await handleFiles(ev.dataTransfer.files);
	}
});

window.addEventListener('paste', async (ev) => {
	const files = ev.clipboardData?.files;
	if (files?.length) {
		await handleFiles(files);
	}
});

downloadAllBtn.addEventListener('click', () => {
	for (const it of completedItems) {
		triggerDownload(it.outUrl, it.outName);
	}
});

clearQueueBtn.addEventListener('click', () => {
	for (const u of activeObjectUrls.splice(0)) {
		URL.revokeObjectURL(u);
	}
	completedItems.length = 0;
	resultsList.innerHTML = '';
	resultsSection.hidden = true;
});
