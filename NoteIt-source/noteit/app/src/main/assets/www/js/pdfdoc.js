// PDF 불러오기/그리기 (pdf.js). PDF는 배경으로만 쓰이므로 절대 수정되지 않는다.
import { fileUrl } from './store.js';

const lib = window.pdfjsLib;
if (lib) lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

const docs = new Map(); // src -> Promise<PDFDocumentProxy>

export function openPdf(src) {
  let p = docs.get(src);
  if (!p) {
    p = lib.getDocument({ url: fileUrl(src), disableRange: true, disableStream: true, isEvalSupported: false, disableFontFace: false }).promise;
    p.catch(() => docs.delete(src));
    docs.set(src, p);
  }
  return p;
}

export async function pdfPageSizes(src) {
  const doc = await openPdf(src);
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const pg = await doc.getPage(i);
    const vp = pg.getViewport({ scale: 1 });
    out.push({ w: vp.width, h: vp.height });
  }
  return out;
}

export async function pdfBytes(src) {
  const r = await fetch(fileUrl(src));
  return new Uint8Array(await r.arrayBuffer());
}

// ── 비트맵 캐시 (화면 확대율에 맞춰 다시 그림) ──
const cache = new Map(); // key -> {px, canvas, rendering, want}
const MAX_PIXELS = 48e6;
let usedPixels = 0;

function evict(keep) {
  if (usedPixels <= MAX_PIXELS) return;
  const entries = [...cache.entries()].sort((a, b) => a[1].used - b[1].used);
  for (const [k, e] of entries) {
    if (usedPixels <= MAX_PIXELS * 0.8) break;
    if (k === keep || e.rendering) continue;
    if (e.canvas) usedPixels -= e.canvas.width * e.canvas.height;
    cache.delete(k);
  }
}

/**
 * 원하는 가로 픽셀(px)에 맞는 페이지 비트맵을 돌려준다.
 * 아직 없으면 낮은 해상도라도 돌려주고, 렌더링이 끝나면 onReady() 호출.
 */
export function pdfBitmap(src, pageNo, px, onReady) {
  const key = src + '#' + pageNo;
  let e = cache.get(key);
  if (!e) { e = { px: 0, canvas: null, rendering: false, used: 0 }; cache.set(key, e); }
  e.used = performance.now();
  const want = Math.min(4096, Math.max(256, Math.ceil(px / 256) * 256));
  if (!e.rendering && !e.failed && (e.px < want * 0.85 || e.px > want * 2.5)) {
    e.rendering = true;
    renderTo(src, pageNo, want)
      .then((cv) => {
        if (e.canvas) usedPixels -= e.canvas.width * e.canvas.height;
        e.canvas = cv; e.px = want;
        usedPixels += cv.width * cv.height;
        evict(key);
      })
      .catch((err) => { e.failed = true; console.warn('pdf render', err); })
      .finally(() => { e.rendering = false; onReady && onReady(); });
  }
  return e.canvas;
}

export async function renderTo(src, pageNo, pxWidth) {
  const doc = await openPdf(src);
  const page = await doc.getPage(pageNo);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = pxWidth / vp1.width;
  const vp = page.getViewport({ scale });
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(vp.width);
  cv.height = Math.ceil(vp.height);
  const ctx = cv.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: ctx, viewport: vp, intent: 'display' }).promise;
  return cv;
}
