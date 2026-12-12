// 페이지 그리기: 종이 양식, PDF 배경, 사진, 형광펜, 필기, 글상자, 메모
import { drawStroke } from './ink.js';
import { pdfBitmap, renderTo } from './pdfdoc.js';
import { fileUrl } from './store.js';

export const PAGE_W = 1000;
export const A4_H = 1414;
export const FONT = '"Pretendard Variable", Pretendard, "Noto Sans KR", system-ui, sans-serif';

export const TEMPLATES = [
  { id: 'blank', name: '무지' },
  { id: 'lined', name: '줄 노트' },
  { id: 'grid', name: '모눈' },
  { id: 'dot', name: '점 노트' },
  { id: 'cornell', name: '코넬 노트' },
  { id: 'wrong', name: '오답 노트' },
];
export const PAPERS = [
  { c: '#FFFFFF', name: '흰색' },
  { c: '#FBF7EE', name: '미색' },
  { c: '#F3F6FA', name: '연회색' },
  { c: '#EEF6F0', name: '연두' },
  { c: '#2B2D31', name: '칠판' },
];

export function isDark(color) {
  if (!color || color[0] !== '#') return false;
  const n = parseInt(color.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return r * 0.299 + g * 0.587 + b * 0.114 < 110;
}

export function newPage(template = 'lined', color = '#FFFFFF') {
  return { id: Math.random().toString(36).slice(2, 10), w: PAGE_W, h: A4_H, bg: { type: template, color }, strokes: [], objects: [] };
}

function line(ctx, x0, y0, x1, y1) { ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); }

export function drawTemplate(ctx, page, unitPx = 1) {
  const { w, h } = page;
  const type = page.bg.type;
  const dark = isDark(page.bg.color);
  const lineC = dark ? 'rgba(255,255,255,0.13)' : '#D5DCE6';
  const faint = dark ? 'rgba(255,255,255,0.08)' : '#E6EAF0';
  const hair = Math.max(0.9, 1 / unitPx); // 최소 1 화면 픽셀
  ctx.save();
  ctx.lineWidth = hair;
  if (type === 'lined' || type === 'cornell') {
    ctx.strokeStyle = lineC;
    ctx.beginPath();
    const top = type === 'cornell' ? 150 : 120;
    const bottom = type === 'cornell' ? h - 250 : h - 60;
    for (let y = top; y <= bottom; y += 36) line(ctx, type === 'cornell' ? 0 : 0, y, w, y);
    ctx.stroke();
    if (type === 'lined') {
      ctx.strokeStyle = dark ? 'rgba(255,120,120,0.25)' : 'rgba(232,89,89,0.28)';
      ctx.beginPath(); line(ctx, 96, 0, 96, h); ctx.stroke();
    }
    if (type === 'cornell') {
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.35)' : '#9AA7B8';
      ctx.lineWidth = hair * 1.6;
      ctx.beginPath();
      line(ctx, 40, 110, w - 40, 110);
      line(ctx, 290, 110, 290, h - 220);
      line(ctx, 40, h - 220, w - 40, h - 220);
      ctx.stroke();
      label(ctx, '제목 / 날짜', 48, 80, dark);
      label(ctx, '핵심어 · 질문', 48, 140, dark);
      label(ctx, '필기', 306, 140, dark);
      label(ctx, '요약', 48, h - 190, dark);
    }
  } else if (type === 'grid') {
    ctx.strokeStyle = faint;
    ctx.beginPath();
    for (let x = 25; x < w; x += 25) line(ctx, x, 0, x, h);
    for (let y = 25; y < h; y += 25) line(ctx, 0, y, w, y);
    ctx.stroke();
    ctx.strokeStyle = lineC;
    ctx.beginPath();
    for (let x = 100; x < w; x += 100) line(ctx, x, 0, x, h);
    for (let y = 100; y < h; y += 100) line(ctx, 0, y, w, y);
    ctx.stroke();
  } else if (type === 'dot') {
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.28)' : '#BEC6D2';
    const r = Math.max(1.5, 1.2 / unitPx);
    for (let y = 30; y < h; y += 30) for (let x = 30; x < w; x += 30) { ctx.fillRect(x - r / 2, y - r / 2, r, r); }
  } else if (type === 'wrong') {
    const strong = dark ? 'rgba(255,255,255,0.35)' : '#9AA7B8';
    ctx.strokeStyle = strong;
    ctx.lineWidth = hair * 1.6;
    ctx.beginPath();
    line(ctx, 40, 120, w - 40, 120);
    line(ctx, w / 2, 120, w / 2, h - 60);
    ctx.stroke();
    ctx.strokeStyle = lineC;
    ctx.lineWidth = hair;
    ctx.beginPath();
    line(ctx, 40, 75, w - 40, 75);
    for (let y = 200; y <= h - 60; y += 36) line(ctx, w / 2 + 16, y, w - 40, y);
    ctx.stroke();
    label(ctx, '날짜', 48, 62, dark);
    label(ctx, '과목 · 단원', 300, 62, dark);
    label(ctx, '출처', 680, 62, dark);
    label(ctx, '문제', 48, 160, dark, true);
    label(ctx, '풀이 · 틀린 이유', w / 2 + 16, 160, dark, true);
  }
  ctx.restore();
}

function label(ctx, text, x, y, dark, bold) {
  ctx.fillStyle = dark ? 'rgba(255,255,255,0.45)' : '#8A96A8';
  ctx.font = `${bold ? 700 : 600} 19px ${FONT}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, x, y);
}

/** 종이 + 양식 또는 PDF. ctx 는 페이지 좌표계. unitPx = 화면픽셀/단위 */
export function drawPaper(ctx, page, unitPx, onReady) {
  ctx.fillStyle = page.bg.color || '#fff';
  ctx.fillRect(0, 0, page.w, page.h);
  if (page.bg.type === 'pdf') {
    const bmp = pdfBitmap(page.bg.src, page.bg.n, page.w * unitPx, onReady);
    if (bmp) ctx.drawImage(bmp, 0, 0, page.w, page.h);
    else {
      ctx.fillStyle = '#9AA3AF';
      ctx.font = `500 22px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText('PDF 불러오는 중…', page.w / 2, page.h / 2);
      ctx.textAlign = 'start';
    }
  } else {
    drawTemplate(ctx, page, unitPx);
  }
}

// ── 사진 로딩 캐시 ──
const imgCache = new Map();
export function loadImage(src) {
  let p = imgCache.get(src);
  if (!p) {
    p = new Promise((res, rej) => {
      const im = new Image();
      im.decoding = 'async';
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = fileUrl(src);
    });
    imgCache.set(src, p);
  }
  return p;
}

export function drawImageObj(ctx, o, im) {
  ctx.save();
  ctx.translate(o.x + o.w / 2, o.y + o.h / 2);
  const r = ((o.rot || 0) * Math.PI) / 180;
  ctx.rotate(r);
  const swap = (o.rot || 0) % 180 !== 0;
  const dw = swap ? o.h : o.w, dh = swap ? o.w : o.h;
  ctx.drawImage(im, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

export function wrapLines(ctx, text, maxW) {
  const out = [];
  for (const para of String(text || '').split('\n')) {
    if (!para) { out.push(''); continue; }
    let cur = '';
    const tokens = para.match(/\S+\s*|\s+/g) || [para];
    for (const tok of tokens) {
      if (ctx.measureText(cur + tok).width <= maxW) { cur += tok; continue; }
      if (cur) { out.push(cur.trimEnd()); cur = ''; }
      if (ctx.measureText(tok).width <= maxW) { cur = tok; continue; }
      for (const ch of tok) {
        if (ctx.measureText(cur + ch).width > maxW && cur) { out.push(cur); cur = ''; }
        cur += ch;
      }
    }
    out.push(cur.trimEnd());
  }
  return out;
}

export const TEXT_PAD = 6;
export function drawTextObj(ctx, o) {
  const fs = o.fs || 24;
  ctx.save();
  ctx.font = `${o.b ? 700 : 450} ${fs}px ${FONT}`;
  ctx.textBaseline = 'top';
  const lines = wrapLines(ctx, o.text, o.w - TEXT_PAD * 2);
  const lh = fs * 1.4;
  const h = lines.length * lh + TEXT_PAD * 2;
  if (o.bgc) {
    ctx.fillStyle = o.bgc;
    roundRect(ctx, o.x, o.y, o.w, h, 6);
    ctx.fill();
  }
  ctx.fillStyle = o.c || '#1F2328';
  lines.forEach((ln, i) => ctx.fillText(ln, o.x + TEXT_PAD, o.y + TEXT_PAD + i * lh + fs * 0.18));
  ctx.restore();
}

export const MEMO_COLORS = { yellow: '#FFF3A8', pink: '#FFD6E0', mint: '#C9F2DC', sky: '#CFE6FF', lilac: '#E4DBFF' };
export const MEMO_W = 340, MEMO_H = 280, MEMO_ICON = 46;

export function drawMemoObj(ctx, o, streamline) {
  const col = MEMO_COLORS[o.color] || MEMO_COLORS.yellow;
  ctx.save();
  if (!o.open) {
    ctx.shadowColor = 'rgba(0,0,0,0.18)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
    ctx.fillStyle = col;
    roundRect(ctx, o.x, o.y, MEMO_ICON, MEMO_ICON, 8); ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 3; i++) line(ctx, o.x + 12, o.y + 15 + i * 8, o.x + (i === 2 ? 26 : 34), o.y + 15 + i * 8);
    ctx.stroke();
  } else {
    ctx.shadowColor = 'rgba(0,0,0,0.16)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
    ctx.fillStyle = col;
    roundRect(ctx, o.x, o.y, MEMO_W, MEMO_H, 10); ctx.fill();
    ctx.shadowColor = 'transparent';
    if (o.mode === 'ink') {
      ctx.save();
      ctx.beginPath(); ctx.rect(o.x, o.y + 40, MEMO_W, MEMO_H - 40); ctx.clip();
      ctx.translate(o.x, o.y + 40);
      for (const s of o.strokes || []) drawStroke(ctx, s, streamline);
      ctx.restore();
    } else {
      drawTextObj(ctx, { x: o.x + 8, y: o.y + 44, w: MEMO_W - 16, text: o.text || '', fs: 21, c: '#2B2B2B' });
    }
  }
  ctx.restore();
}

export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * 페이지 한 장을 캔버스로 (내보내기·썸네일용).
 * layer: 'all' | 'images' | 'hl' | 'ink'   (PDF 내보내기 때 층별로 나눠 그림)
 */
export async function renderPageCanvas(page, pxWidth, { layer = 'all', streamline = 0.5, transparent = false } = {}) {
  const k = pxWidth / page.w;
  const cv = document.createElement('canvas');
  cv.width = Math.round(page.w * k);
  cv.height = Math.round(page.h * k);
  const ctx = cv.getContext('2d');
  ctx.setTransform(k, 0, 0, k, 0, 0);
  if (layer === 'all' && !transparent) {
    ctx.fillStyle = page.bg.color || '#fff';
    ctx.fillRect(0, 0, page.w, page.h);
    if (page.bg.type === 'pdf') {
      try {
        const bmp = await renderTo(page.bg.src, page.bg.n, Math.min(3000, cv.width));
        ctx.drawImage(bmp, 0, 0, page.w, page.h);
      } catch (e) { /* 원본 PDF 누락 */ }
    } else drawTemplate(ctx, page, k);
  }
  if (layer === 'all' || layer === 'images') {
    for (const o of page.objects) {
      if (o.type !== 'image') continue;
      try { drawImageObj(ctx, o, await loadImage(o.src)); } catch (e) { /* skip */ }
    }
  }
  if (layer === 'all' || layer === 'hl') {
    if (layer === 'all') ctx.globalCompositeOperation = 'multiply';
    for (const s of page.strokes) if (s.t === 'hl') drawStroke(ctx, s, streamline);
    ctx.globalCompositeOperation = 'source-over';
  }
  if (layer === 'all' || layer === 'ink') {
    for (const s of page.strokes) if (s.t !== 'hl') drawStroke(ctx, s, streamline);
    for (const o of page.objects) {
      if (o.type === 'text') drawTextObj(ctx, o);
      else if (o.type === 'memo') drawMemoObj(ctx, o, streamline);
    }
  }
  return cv;
}
