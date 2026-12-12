// 필기 엔진: 획(stroke) 모양 계산, 그리기, 충돌 판정, 지우개 분할, 채점 도장 생성
import { getStroke } from '../vendor/perfect-freehand.mjs';

// stroke = { id, t: 'pen'|'hl'|'red'|'shape', st: 'ball'|'fountain'|'pencil', c: color, w: size, m: 'f'(freehand)|'l'(line), p: [x,y,pressure, ...] }

export const PEN_STYLES = {
  ball: { thinning: 0.22, smoothing: 0.55, taperStart: 0, taperEnd: 0, alpha: 1 },
  fountain: { thinning: 0.68, smoothing: 0.6, taperStart: 0, taperEnd: 6, alpha: 1 },
  pencil: { thinning: 0.12, smoothing: 0.5, taperStart: 0, taperEnd: 0, alpha: 0.82 },
  red: { thinning: 0.32, smoothing: 0.55, taperStart: 0, taperEnd: 4, alpha: 0.96 },
};

const pathCache = new WeakMap();
const bboxCache = new WeakMap();

function toPairs(flat) {
  const pts = [];
  for (let i = 0; i < flat.length; i += 3) pts.push([flat[i], flat[i + 1], flat[i + 2]]);
  return pts;
}

export function strokeOptions(s, streamline = 0.5, last = true) {
  const style = s.t === 'red' ? PEN_STYLES.red : PEN_STYLES[s.st] || PEN_STYLES.ball;
  return {
    size: s.w,
    thinning: s.np ? 0 : style.thinning,
    smoothing: style.smoothing,
    streamline: 0.18 + streamline * 0.5,
    simulatePressure: false,
    easing: (t) => t,
    start: { taper: style.taperStart, cap: true },
    end: { taper: style.taperEnd * (s.w / 3), cap: true },
    last,
  };
}

function outlineToPath(outline) {
  const p = new Path2D();
  const n = outline.length;
  if (n < 2) return p;
  // 이차 곡선으로 부드럽게
  p.moveTo(outline[0][0], outline[0][1]);
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    p.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  p.closePath();
  return p;
}

function linePath(flat) {
  const p = new Path2D();
  if (flat.length < 3) return p;
  p.moveTo(flat[0], flat[1]);
  if (flat.length === 3) { p.lineTo(flat[0] + 0.01, flat[1]); return p; }
  // 형광펜·도형: 중점 곡선 스무딩
  const n = flat.length / 3;
  if (n <= 2) { p.lineTo(flat[3], flat[4]); return p; }
  for (let i = 1; i < n - 1; i++) {
    const x = flat[i * 3], y = flat[i * 3 + 1];
    const nx = flat[(i + 1) * 3], ny = flat[(i + 1) * 3 + 1];
    p.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
  }
  p.lineTo(flat[(n - 1) * 3], flat[(n - 1) * 3 + 1]);
  return p;
}

export function getPath(s, streamline) {
  let p = pathCache.get(s);
  if (p) return p;
  if (s.m === 'l' || s.t === 'hl') p = linePath(s.p);
  else p = outlineToPath(getStroke(toPairs(s.p), strokeOptions(s, streamline, true)));
  pathCache.set(s, p);
  return p;
}

export function livePath(s, streamline) {
  if (s.m === 'l' || s.t === 'hl') return linePath(s.p);
  return outlineToPath(getStroke(toPairs(s.p), strokeOptions(s, streamline, false)));
}

export function drawStroke(ctx, s, streamline, opts = {}) {
  const path = opts.live ? livePath(s, streamline) : getPath(s, streamline);
  ctx.globalAlpha = s.t === 'pen' && s.st === 'pencil' ? PEN_STYLES.pencil.alpha : 1;
  if (s.m === 'l' || s.t === 'hl') {
    ctx.strokeStyle = opts.color || s.c;
    ctx.lineWidth = s.w;
    ctx.lineCap = s.t === 'hl' ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    if (s.t === 'hl' && s.p.length <= 6) ctx.lineCap = 'square';
    ctx.setLineDash(s.dash ? [s.w * 2.5, s.w * 2] : []);
    ctx.stroke(path);
    if (s.dash) ctx.setLineDash([]);
  } else {
    ctx.fillStyle = opts.color || s.c;
    ctx.fill(path);
  }
  ctx.globalAlpha = 1;
}

export function bbox(s) {
  let b = bboxCache.get(s);
  if (b) return b;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const f = s.p;
  for (let i = 0; i < f.length; i += 3) {
    const x = f[i], y = f[i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const pad = s.w / 2 + 1;
  b = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  bboxCache.set(s, b);
  return b;
}

export function boxesOverlap(a, b) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + t * dx - px, y = ay + t * dy - py;
  return Math.sqrt(x * x + y * y);
}

/** 점(x,y) 반경 r 안에 획이 닿는가 */
export function hitStroke(s, x, y, r) {
  const b = bbox(s);
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  const f = s.p;
  const lim = r + s.w / 2;
  if (f.length === 3) return Math.hypot(f[0] - x, f[1] - y) <= lim;
  for (let i = 0; i + 5 < f.length; i += 3) {
    if (distToSeg(x, y, f[i], f[i + 1], f[i + 3], f[i + 4]) <= lim) return true;
  }
  return false;
}

/** 선분 a→b 를 따라 지우개가 지나갈 때 획이 닿는가 (빠른 지우개 이동 대응) */
export function hitStrokeSweep(s, ax, ay, bx, by, r) {
  const d = Math.hypot(bx - ax, by - ay);
  const steps = Math.max(1, Math.ceil(d / Math.max(2, r * 0.6)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (hitStroke(s, ax + (bx - ax) * t, ay + (by - ay) * t, r)) return true;
  }
  return false;
}

function densify(flat, maxGap) {
  const out = [flat[0], flat[1], flat[2]];
  for (let i = 3; i < flat.length; i += 3) {
    const ax = flat[i - 3], ay = flat[i - 2], ap = flat[i - 1];
    const bx = flat[i], by = flat[i + 1], bp = flat[i + 2];
    const d = Math.hypot(bx - ax, by - ay);
    const n = Math.floor(d / maxGap);
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1);
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t, ap + (bp - ap) * t);
    }
    out.push(bx, by, bp);
  }
  return out;
}

/**
 * 부분 지우개: 지우개 경로(a→b, 반경 r)에 닿은 부분만 잘라낸다.
 * 반환: null(안 닿음) 또는 남은 조각 배열
 */
export function splitStroke(s, ax, ay, bx, by, r) {
  if (!hitStrokeSweep(s, ax, ay, bx, by, r)) return null;
  const f = densify(s.p, Math.max(1.5, Math.min(r * 0.5, s.w)));
  const lim = r + s.w * 0.35;
  const pieces = [];
  let cur = [];
  for (let i = 0; i < f.length; i += 3) {
    const hit = distToSeg(f[i], f[i + 1], ax, ay, bx, by) <= lim;
    if (hit) {
      if (cur.length >= 6) pieces.push(cur);
      cur = [];
    } else cur.push(f[i], f[i + 1], f[i + 2]);
  }
  if (cur.length >= 6) pieces.push(cur);
  return pieces.map((p, i) => Object.assign({}, s, { id: s.id + '.' + i + Math.random().toString(36).slice(2, 5), p }));
}

export function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function strokeInLasso(s, poly) {
  const f = s.p;
  let inn = 0, total = 0;
  const step = Math.max(3, Math.floor(f.length / 3 / 40) * 3);
  for (let i = 0; i < f.length; i += step) {
    total++;
    if (pointInPoly(f[i], f[i + 1], poly)) inn++;
  }
  return total > 0 && inn / total >= 0.6;
}

export function transformStroke(s, fn, scaleW = 1) {
  const p = s.p.slice();
  for (let i = 0; i < p.length; i += 3) {
    const [x, y] = fn(p[i], p[i + 1]);
    p[i] = Math.round(x * 10) / 10;
    p[i + 1] = Math.round(y * 10) / 10;
  }
  return Object.assign({}, s, { p, w: Math.max(0.3, s.w * scaleW) });
}

// ── 직선 보정 (그리고 잠깐 멈추면 직선) ──
export function straighten(s) {
  const f = s.p;
  const n = f.length;
  const p0 = f[2] || 0.5, p1 = f[n - 1] || 0.5;
  const avgP = (p0 + p1) / 2;
  return Object.assign({}, s, { p: [f[0], f[1], avgP, f[n - 3], f[n - 2], avgP], m: s.t === 'hl' ? 'l' : s.m, np: s.t !== 'hl' });
}

/** 획이 거의 직선인지 (형광펜 직선 모드 보조) */
export function isNearlyStraight(flat) {
  const n = flat.length;
  if (n < 9) return true;
  const ax = flat[0], ay = flat[1], bx = flat[n - 3], by = flat[n - 2];
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 20) return false;
  let maxD = 0;
  for (let i = 3; i < n - 3; i += 3) maxD = Math.max(maxD, distToSeg(flat[i], flat[i + 1], ax, ay, bx, by));
  return maxD < Math.max(6, len * 0.06);
}

// ── 도형 ──
export function shapePoints(kind, x0, y0, x1, y1) {
  const P = (x, y) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, 0.5];
  const out = [];
  const add = (pts) => out.push(pts.flat());
  if (kind === 'line') add([P(x0, y0), P(x1, y1)]);
  else if (kind === 'arrow') {
    add([P(x0, y0), P(x1, y1)]);
    const a = Math.atan2(y1 - y0, x1 - x0);
    const L = Math.min(28, Math.hypot(x1 - x0, y1 - y0) * 0.35 + 8);
    add([P(x1 - L * Math.cos(a - 0.45), y1 - L * Math.sin(a - 0.45)), P(x1, y1), P(x1 - L * Math.cos(a + 0.45), y1 - L * Math.sin(a + 0.45))]);
  } else if (kind === 'rect') {
    add([P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1), P(x0, y0)]);
  } else if (kind === 'ellipse') {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    const pts = [];
    for (let i = 0; i <= 72; i++) { const t = (i / 72) * Math.PI * 2; pts.push(P(cx + rx * Math.cos(t), cy + ry * Math.sin(t))); }
    add(pts);
  } else if (kind === 'triangle') {
    add([P((x0 + x1) / 2, y0), P(x1, y1), P(x0, y1), P((x0 + x1) / 2, y0)]);
  } else if (kind === 'axes') {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const left = Math.min(x0, x1), right = Math.max(x0, x1), top = Math.min(y0, y1), bot = Math.max(y0, y1);
    add([P(left, cy), P(right, cy)]);
    add([P(right - 14, cy - 8), P(right, cy), P(right - 14, cy + 8)]);
    add([P(cx, bot), P(cx, top)]);
    add([P(cx - 8, top + 14), P(cx, top), P(cx + 8, top + 14)]);
  }
  return out;
}

// ── 채점 도장: 손으로 그린 듯한 빨간 표시 ──
function rand(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}
export function stampStrokes(kind, cx, cy, size, color, w) {
  const R = rand(Math.floor(Math.random() * 1e9) + 1);
  const j = (a) => (R() - 0.5) * a;
  const strokes = [];
  const mk = (pts) => strokes.push(pts.flatMap(([x, y, p]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, p]));
  const S = size;
  if (kind === 'o') {
    const pts = [];
    const a0 = -Math.PI * 0.62 + j(0.3);
    const span = Math.PI * 2 + 0.45 + j(0.15);
    const rx = S * (1 + j(0.06)), ry = S * (0.9 + j(0.06));
    const tilt = j(0.25);
    for (let i = 0; i <= 64; i++) {
      const t = i / 64;
      const a = a0 + span * t;
      const wob = 1 + Math.sin(t * 7 + R()) * 0.015 - t * 0.06;
      const x = rx * wob * Math.cos(a), y = ry * wob * Math.sin(a);
      pts.push([cx + x * Math.cos(tilt) - y * Math.sin(tilt), cy + x * Math.sin(tilt) + y * Math.cos(tilt), 0.35 + 0.5 * Math.sin(Math.PI * Math.min(1, t * 1.15))]);
    }
    mk(pts);
  } else if (kind === 'check') {
    const pts = [];
    const ax = cx - S * 0.75, ay = cy - S * 0.05, bx = cx - S * 0.2, by = cy + S * 0.6, ex = cx + S * 0.9, ey = cy - S * 0.85;
    for (let i = 0; i <= 10; i++) { const t = i / 10; pts.push([ax + (bx - ax) * t + j(1), ay + (by - ay) * t * (0.9 + t * 0.1), 0.35 + t * 0.4]); }
    for (let i = 1; i <= 22; i++) { const t = i / 22; pts.push([bx + (ex - bx) * t, by + (ey - by) * Math.pow(t, 0.92) + j(1), 0.75 - t * 0.45]); }
    mk(pts);
  } else if (kind === 'x') {
    const d = S * 0.75;
    for (const [sx, sy, ex, ey] of [[-d, -d, d, d], [d, -d, -d, d]]) {
      const pts = [];
      for (let i = 0; i <= 18; i++) { const t = i / 18; pts.push([cx + sx + (ex - sx) * t + j(1.2), cy + sy + (ey - sy) * t + Math.sin(t * Math.PI) * S * 0.05, 0.4 + 0.45 * Math.sin(Math.PI * t)]); }
      mk(pts);
    }
  } else if (kind === 'slash') {
    const pts = [];
    for (let i = 0; i <= 22; i++) { const t = i / 22; pts.push([cx + S * 0.9 - S * 1.8 * t + j(1), cy - S * 1.1 + S * 2.2 * t, 0.35 + 0.5 * Math.sin(Math.PI * t)]); }
    mk(pts);
  } else if (kind === 'tri') {
    const pts = [];
    const v = [[cx + j(2), cy - S * 0.95], [cx + S * 0.95, cy + S * 0.7], [cx - S * 0.95, cy + S * 0.7], [cx + j(2) + S * 0.08, cy - S * 0.92]];
    for (let k = 0; k < 3; k++) for (let i = 0; i < 12; i++) { const t = i / 12; pts.push([v[k][0] + (v[k + 1][0] - v[k][0]) * t + j(1), v[k][1] + (v[k + 1][1] - v[k][1]) * t + j(1), 0.55]); }
    pts.push([...v[3], 0.4]);
    mk(pts);
  } else if (kind === 'star') {
    const pts = [];
    for (let i = 0; i <= 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI * 4) / 5;
      pts.push([cx + Math.cos(a) * S + j(2), cy + Math.sin(a) * S + j(2), 0.55]);
    }
    const dense = [];
    for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < 6; k++) { const t = k / 6; dense.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t, 0.55]); }
    dense.push(pts[pts.length - 1]);
    mk(dense);
  } else if (kind === 'underline2') {
    for (let k = 0; k < 2; k++) {
      const pts = [];
      for (let i = 0; i <= 16; i++) { const t = i / 16; pts.push([cx - S + 2 * S * t, cy + k * size * 0.22 + j(1.2) + t * 2, 0.4 + 0.4 * Math.sin(Math.PI * t)]); }
      mk(pts);
    }
  }
  return strokes.map((p) => ({ id: Math.random().toString(36).slice(2, 10), t: 'red', st: 'ball', c: color, w, m: 'f', p }));
}
