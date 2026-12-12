// 노트 편집기 핵심: 화면(카메라), 렌더링, 펜 입력, 도구, 선택, 실행 취소, 자동 저장
import * as ink from './ink.js';
import { drawPaper, loadImage, MEMO_W, MEMO_H, MEMO_ICON, MEMO_COLORS, FONT, TEXT_PAD, isDark } from './render.js';
import * as store from './store.js';
import { h, esc, icon, toast } from './ui.js';

const GAP = 44;        // 페이지 사이 간격 (페이지 단위)
const TOP_PAD = 76;    // 화면 위 여백 (px) — 도구 옵션 바 아래로
const BOTTOM_PAD = 120;
const MIN_Z = 0.35, MAX_Z = 6;

export const DEFAULT_TOOLS = {
  pen: { st: 'ball', c: '#1F2328', w: 2.6 },
  hl: { c: '#FFE066', w: 22, straight: false },
  red: { w: 3.2, stamp: null, stampSize: 40 },
  eraser: { mode: 'stroke', w: 16, hlOnly: false },
  lasso: {},
  text: { fs: 26, c: '#1F2328', b: false, bgc: null },
  memo: { color: 'yellow' },
  shape: { kind: 'line', c: '#1F2328', w: 2.6, dash: false },
};
export const RED = '#E3261C';

const rid = () => Math.random().toString(36).slice(2, 10);
const r1 = (v) => Math.round(v * 10) / 10;

export class Editor {
  constructor(root, note, { onClose }) {
    this.root = root;
    this.note = note;
    this.meta = store.getMeta(note.id) || {};
    this.onClose = onClose;
    this.settings = store.getSettings();
    this.tools = {};
    const saved = this.settings.tools || {};
    for (const k in DEFAULT_TOOLS) this.tools[k] = Object.assign({}, DEFAULT_TOOLS[k], saved[k] || {});
    this.tools.red.stamp = null;
    this.tool = this.settings.lastTool && DEFAULT_TOOLS[this.settings.lastTool] ? this.settings.lastTool : 'pen';
    this.penOnly = this.settings.penOnly === 'on';
    this.undoStack = [];
    this.redoStack = [];
    this.ptrs = new Map();
    this.action = null;
    this.gesture = null;
    this.sel = null;
    this.clip = null;
    this.memorize = false;
    this.revealed = new Set();
    this.dirty = false;
    this.blobsAtOpen = store.blobsOf(note);
    this.objEls = new Map();
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    this.s = 1; this.ox = 0; this.oy = 0;
    this.build();
  }

  get pages() { return this.note.pages; }
  get streamline() { return this.settings.smoothing ?? 0.5; }

  // ───────────── DOM ─────────────
  build() {
    this.el = h(`<div class="editor">
      <header class="ed-top"></header>
      <div class="vp">
        <canvas class="cv c-bg"></canvas>
        <div class="world w-img"></div>
        <canvas class="cv c-hl"></canvas>
        <canvas class="cv c-ink"></canvas>
        <div class="world w-obj"></div>
        <canvas class="cv c-live"></canvas>
        <div class="ed-opts-wrap"><div class="ed-opts"></div></div>
        <div class="memo-banner hidden">${icon('eye-off', 18)}<span>암기 모드 · 형광펜을 탭하면 내용이 보여요</span><button class="mb-all">모두 보기</button><button class="mb-end">끝내기</button></div>
      </div>
      <div class="ed-status"><button class="st-page"></button><button class="st-zoom"></button></div>
      <div class="sel-menu hidden"></div>
    </div>`);
    this.root.appendChild(this.el);
    this.vp = this.el.querySelector('.vp');
    this.cBg = this.el.querySelector('.c-bg');
    this.cHl = this.el.querySelector('.c-hl');
    this.cInk = this.el.querySelector('.c-ink');
    this.cLive = this.el.querySelector('.c-live');
    this.wImg = this.el.querySelector('.w-img');
    this.wObj = this.el.querySelector('.w-obj');
    this.xBg = this.cBg.getContext('2d', { alpha: true });
    this.xHl = this.cHl.getContext('2d');
    this.xInk = this.cInk.getContext('2d');
    this.xLive = this.cLive.getContext('2d', { desynchronized: true });
    this.selMenu = this.el.querySelector('.sel-menu');

    this.buildChrome();   // editor-ui.js
    this.bindInput();
    this.layout();
    this.syncObjects();

    this.ro = new ResizeObserver(() => this.onResize());
    this.ro.observe(this.vp);
    this.onResize(true);
    const lp = Math.min(this.meta.lastPage || 0, this.pages.length - 1);
    if (lp > 0) this.goToPage(lp, false);
    this.el.querySelector('.st-zoom').onclick = () => this.zoomTo(this.fitS, this.vpW / 2, this.vpH / 2, true);
    this.el.querySelector('.st-page').onclick = () => this.togglePagesPanel();
    this.el.querySelector('.mb-end').onclick = () => this.setMemorize(false);
    this.el.querySelector('.mb-all').onclick = () => {
      for (const p of this.pages) for (const s of p.strokes) if (s.t === 'hl') this.revealed.add(s.id);
      this.requestRender('ink');
    };
    this.saveTimer = null;
    this.visHandler = () => { if (document.hidden) this.flushSave(); };
    document.addEventListener('visibilitychange', this.visHandler);
  }

  // ───────────── 레이아웃 & 카메라 ─────────────
  layout() {
    let y = 0, maxW = 0;
    for (const p of this.pages) maxW = Math.max(maxW, p.w);
    this.lay = this.pages.map((p) => {
      const L = { page: p, x: (maxW - p.w) / 2, y };
      y += p.h + GAP;
      return L;
    });
    this.worldW = maxW;
    this.worldH = Math.max(0, y - GAP);
    this.layById = new Map(this.lay.map((L) => [L.page.id, L]));
    // "페이지 추가" 버튼은 문서 맨 끝에
    if (!this.addBtn) {
      this.addBtn = h(`<button class="add-page-btn">${icon('plus', 20)}<span>페이지 추가</span></button>`);
      this.addBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.addBtn.onclick = () => this.addPage(this.pages.length - 1, null, true);
      this.wObj.appendChild(this.addBtn);
    }
    this.addBtn.style.left = (maxW / 2 - 110) + 'px';
    this.addBtn.style.top = (this.worldH + 26) + 'px';
  }

  onResize(first) {
    const r = this.vp.getBoundingClientRect();
    const oldW = this.vpW, oldH = this.vpH;
    this.vpW = r.width; this.vpH = r.height;
    this.vpLeft = r.left; this.vpTop = r.top;
    for (const c of [this.cBg, this.cHl, this.cInk, this.cLive]) {
      c.width = Math.round(r.width * this.dpr);
      c.height = Math.round(r.height * this.dpr);
    }
    const wasFit = first || Math.abs(this.s - this.fitS) < 1e-3;
    this.fitS = Math.max(0.2, Math.min((r.width - 32) / this.worldW, 1.6));
    if (wasFit) {
      const centerWorldY = first ? null : (oldH / 2 - this.oy) / this.s;
      this.s = this.fitS;
      if (first) this.oy = TOP_PAD;
      else this.oy = r.height / 2 - centerWorldY * this.s;
    } else if (oldW) {
      // 키보드가 올라오는 등 높이만 변할 때: 보던 위치 유지
      this.oy += 0;
    }
    this.clampCamera();
    this.requestRender('all');
  }

  clampCamera() {
    const cw = this.worldW * this.s;
    if (cw <= this.vpW - 16) this.ox = (this.vpW - cw) / 2;
    else this.ox = Math.min(16, Math.max(this.vpW - cw - 16, this.ox));
    const ch = this.worldH * this.s;
    const minOy = Math.min(TOP_PAD, this.vpH - ch - BOTTOM_PAD);
    this.oy = Math.min(TOP_PAD + this.vpH * 0.25, Math.max(minOy, this.oy));
  }

  zoomTo(s, cx, cy, animate) {
    s = Math.max(this.fitS * MIN_Z, Math.min(this.fitS * MAX_Z, s));
    const wx = (cx - this.ox) / this.s, wy = (cy - this.oy) / this.s;
    const apply = (ns) => {
      this.s = ns;
      this.ox = cx - wx * ns;
      this.oy = cy - wy * ns;
      this.clampCamera();
      this.requestRender('all');
    };
    if (!animate) return apply(s);
    const s0 = this.s, t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 220);
      const e = 1 - Math.pow(1 - k, 3);
      apply(s0 + (s - s0) * e);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** 화면 좌표 → 페이지 좌표 */
  toPage(sx, sy, L) {
    return { x: (sx - this.ox) / this.s - L.x, y: (sy - this.oy) / this.s - L.y };
  }
  pageAt(sx, sy, loose = false) {
    const wx = (sx - this.ox) / this.s, wy = (sy - this.oy) / this.s;
    for (const L of this.lay) {
      if (wy >= L.y - (loose ? GAP / 2 : 0) && wy <= L.y + L.page.h + (loose ? GAP / 2 : 0) && wx >= L.x - (loose ? 200 : 0) && wx <= L.x + L.page.w + (loose ? 200 : 0)) return L;
    }
    return null;
  }
  currentPageIndex() {
    const wy = (this.vpH * 0.4 - this.oy) / this.s;
    let best = 0, bd = Infinity;
    this.lay.forEach((L, i) => {
      const d = wy < L.y ? L.y - wy : wy > L.y + L.page.h ? wy - L.y - L.page.h : 0;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  goToPage(i, animate = true) {
    const L = this.lay[Math.max(0, Math.min(this.lay.length - 1, i))];
    if (!L) return;
    const target = TOP_PAD - L.y * this.s;
    if (!animate) { this.oy = target; this.clampCamera(); this.requestRender('all'); return; }
    const o0 = this.oy, t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 260);
      this.oy = o0 + (target - o0) * (1 - Math.pow(1 - k, 3));
      this.clampCamera();
      this.requestRender('all');
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  visibleLays(margin = 0) {
    const y0 = (-this.oy) / this.s - margin, y1 = (this.vpH - this.oy) / this.s + margin;
    return this.lay.filter((L) => L.y + L.page.h >= y0 && L.y <= y1);
  }

  // ───────────── 렌더링 ─────────────
  requestRender(what = 'all') {
    this.needBg = this.needBg || what === 'all' || what === 'bg';
    this.needInk = this.needInk || what === 'all' || what === 'ink';
    this.needDom = this.needDom || what === 'all';
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.needDom) this.applyWorldTransform();
      if (this.needBg) this.renderBg();
      if (this.needInk) this.renderInk();
      this.needBg = this.needInk = this.needDom = false;
      this.updateStatus();
    });
  }

  applyWorldTransform() {
    const t = `translate(${this.ox}px, ${this.oy}px) scale(${this.s})`;
    this.wImg.style.transform = t;
    this.wObj.style.transform = t;
    this.wObj.style.setProperty('--inv', String(1 / this.s));
    this.positionSelMenu();
  }

  setPageTransform(ctx, L) {
    const k = this.s * this.dpr;
    ctx.setTransform(k, 0, 0, k, (this.ox + L.x * this.s) * this.dpr, (this.oy + L.y * this.s) * this.dpr);
  }

  renderBg() {
    const ctx = this.xBg;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.cBg.width, this.cBg.height);
    const unitPx = this.s * this.dpr;
    for (const L of this.visibleLays(40)) {
      const p = L.page;
      this.setPageTransform(ctx, L);
      // 그림자
      ctx.fillStyle = 'rgba(30,35,50,0.07)';
      ctx.fillRect(-1.5 / this.s, 1 / this.s, p.w + 3 / this.s, p.h + 3 / this.s);
      ctx.fillStyle = 'rgba(30,35,50,0.10)';
      ctx.fillRect(-0.5 / this.s, 0, p.w + 1 / this.s, p.h + 1.2 / this.s);
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, p.w, p.h); ctx.clip();
      drawPaper(ctx, p, unitPx, () => this.requestRender('bg'));
      ctx.restore();
    }
  }

  renderInk() {
    const H = this.xHl, I = this.xInk;
    for (const [c, cv] of [[H, this.cHl], [I, this.cInk]]) { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, cv.width, cv.height); }
    const sel = this.sel;
    const hideSel = sel && sel.moving;
    for (const L of this.visibleLays(10)) {
      const p = L.page;
      const vx0 = -this.ox / this.s - L.x, vy0 = -this.oy / this.s - L.y;
      const view = [vx0, vy0, vx0 + this.vpW / this.s, vy0 + this.vpH / this.s];
      this.setPageTransform(H, L); this.setPageTransform(I, L);
      H.save(); I.save();
      H.beginPath(); H.rect(0, 0, p.w, p.h); H.clip();
      I.beginPath(); I.rect(0, 0, p.w, p.h); I.clip();
      const dark = isDark(p.bg.color);
      for (const s of p.strokes) {
        if (hideSel && sel.page === p && sel.strokes.has(s.id)) continue;
        if (!ink.boxesOverlap(ink.bbox(s), view)) continue;
        if (s.t === 'hl') {
          if (this.memorize && !this.revealed.has(s.id)) ink.drawStroke(I, s, this.streamline, { color: memorizeColor(s.c) });
          else if (dark) { I.globalAlpha = 0.45; ink.drawStroke(I, s, this.streamline); I.globalAlpha = 1; }
          else ink.drawStroke(H, s, this.streamline);
        } else ink.drawStroke(I, s, this.streamline);
      }
      H.restore(); I.restore();
    }
  }

  /** 막 끝난 획만 덧그리기 (전체 다시 그리기보다 빠름) */
  paintStroke(L, s) {
    const ctx = s.t === 'hl' && !isDark(L.page.bg.color) ? this.xHl : this.xInk;
    this.setPageTransform(ctx, L);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, L.page.w, L.page.h); ctx.clip();
    ink.drawStroke(ctx, s, this.streamline);
    ctx.restore();
  }

  clearLive() {
    const c = this.xLive;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.cLive.width, this.cLive.height);
  }

  // ───────────── 개체(사진·글상자·메모) DOM ─────────────
  syncObjects() {
    const seen = new Set();
    for (const L of this.lay) {
      L.page.objects.forEach((o, z) => {
        seen.add(o.id);
        let el = this.objEls.get(o.id);
        if (el && el._obj !== o) { el.remove(); el = null; }
        if (!el) {
          el = this.makeObjEl(o, L);
          el._obj = o;
          this.objEls.set(o.id, el);
        }
        this.placeObjEl(el, o, L, z);
      });
    }
    for (const [id, el] of this.objEls) if (!seen.has(id)) { el.remove(); this.objEls.delete(id); }
    this.updateSelBox();
  }

  placeObjEl(el, o, L, z) {
    el.style.left = (L.x + o.x) + 'px';
    el.style.top = (L.y + o.y) + 'px';
    el.style.zIndex = String(10 + z);
    if (o.type === 'image') {
      el.style.width = o.w + 'px';
      el.style.height = o.h + 'px';
      const img = el.firstElementChild;
      const swap = (o.rot || 0) % 180 !== 0;
      img.style.width = (swap ? o.h : o.w) + 'px';
      img.style.height = (swap ? o.w : o.h) + 'px';
      img.style.transform = `translate(-50%,-50%) rotate(${o.rot || 0}deg)`;
      el.classList.toggle('locked', !!o.locked);
    } else if (o.type === 'text') {
      if (!el.classList.contains('editing')) {
        el.textContent = o.text;
        el.style.width = o.w + 'px';
      }
      el.style.fontSize = (o.fs || 24) + 'px';
      el.style.color = o.c || '#1F2328';
      el.style.fontWeight = o.b ? '700' : '450';
      el.style.background = o.bgc || 'transparent';
      el.style.padding = TEXT_PAD + 'px';
    } else if (o.type === 'memo') {
      this.renderMemoEl(el, o);
    }
  }

  makeObjEl(o, L) {
    if (o.type === 'image') {
      const el = h(`<div class="iobj"><img draggable="false" alt=""></div>`);
      el.firstElementChild.onerror = function () { this.classList.add('broken'); };
      el.firstElementChild.src = store.fileUrl(o.src);
      this.wImg.appendChild(el);
      return el;
    }
    if (o.type === 'text') {
      const el = h('<div class="tobj"></div>');
      el.addEventListener('pointerdown', (e) => {
        if (this.memorize) return;
        if (this.tool === 'text' && !el.classList.contains('editing') && e.button === 0) {
          e.stopPropagation(); e.preventDefault();
          this.editText(el._obj);
        }
      });
      this.wObj.appendChild(el);
      return el;
    }
    if (o.type === 'memo') {
      const el = h('<div class="mobj"></div>');
      el.addEventListener('pointerdown', (e) => { if (!this.memorize) e.stopPropagation(); });
      this.wObj.appendChild(el);
      return el;
    }
    return h('<div></div>');
  }

  findObj(id) {
    for (const L of this.lay) {
      const o = L.page.objects.find((x) => x.id === id);
      if (o) return { o, L };
    }
    return null;
  }

  // ───────────── 실행 취소 ─────────────
  snapshot() {
    return { pages: this.pages.slice(), st: this.pages.map((p) => [p, p.strokes, p.objects, p.bg]) };
  }
  restore(snap) {
    this.note.pages = snap.pages.slice();
    for (const [p, s, o, bg] of snap.st) { p.strokes = s; p.objects = o; p.bg = bg; }
  }
  pushHistory(before) {
    this.undoStack.push(before);
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack.length = 0;
    this.markDirty();
    this.updateUndoBtns();
  }
  /** fn 안에서 배열을 '교체'하는 방식으로 수정하면 자동으로 실행취소 기록 */
  commit(fn, { relayout = false } = {}) {
    const before = this.snapshot();
    const r = fn();
    if (r === false) return;
    this.pushHistory(before);
    if (relayout) { this.layout(); this.clampCamera(); }
    this.syncObjects();
    this.requestRender('all');
    if (this.pagesPanelOpen) this.refreshPagesPanel();
  }
  undo() {
    if (this.action) return;
    this.endTextEdit();
    const prev = this.undoStack.pop();
    if (!prev) return toast('더 이상 되돌릴 수 없어요');
    this.redoStack.push(this.snapshot());
    this.afterHistoryJump(prev);
  }
  redo() {
    if (this.action) return;
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.snapshot());
    this.afterHistoryJump(next);
  }
  afterHistoryJump(snap) {
    this.clearSelection();
    this.restore(snap);
    this.layout();
    this.clampCamera();
    this.syncObjects();
    this.requestRender('all');
    this.markDirty();
    this.updateUndoBtns();
    if (this.pagesPanelOpen) this.refreshPagesPanel();
  }

  // ───────────── 저장 ─────────────
  markDirty() {
    this.dirty = true;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSave(), 1200);
    this.thumbDirty = true;
  }
  flushSave() {
    clearTimeout(this.saveTimer);
    this.meta.lastPage = this.currentPageIndex();
    if (!this.dirty) { store.saveIndex(); return true; }
    const ok = store.writeNote(this.note);
    if (ok) { this.dirty = false; this.setSaveState('saved'); }
    else { this.setSaveState('error'); toast('저장 공간이 부족해서 저장하지 못했어요!', 4000); }
    clearTimeout(this.thumbTimer);
    this.thumbTimer = setTimeout(() => this.makeThumb(), 1500);
    return ok;
  }
  async makeThumb() {
    if (!this.thumbDirty || !this.pages.length) return;
    this.thumbDirty = false;
    try {
      const { renderPageCanvas } = await import('./render.js');
      const cv = await renderPageCanvas(this.pages[0], 360, { streamline: this.streamline });
      store.writeThumb(this.note.id, cv.toDataURL('image/jpeg', 0.82));
    } catch (e) { console.warn('thumb', e); }
  }

  async close() {
    this.endTextEdit();
    this.flushSave();
    this.thumbDirty = true;
    await this.makeThumb();
    store.cleanupBlobs(this.note, new Set([...this.blobsAtOpen, ...(this.addedBlobs || [])]));
    this.settings.lastTool = this.tool;
    store.saveIndex();
    this.destroy();
    this.onClose && this.onClose();
  }
  destroy() {
    this.stopTimer && this.stopTimer();
    this.ro.disconnect();
    document.removeEventListener('visibilitychange', this.visHandler);
    window.removeEventListener('keydown', this.keyHandler);
    this.el.remove();
  }
  saveToolSettings() {
    const t = {};
    for (const k in this.tools) t[k] = Object.assign({}, this.tools[k]);
    delete t.red.stamp;
    store.setSetting('tools', t);
  }

  // ───────────── 입력 ─────────────
  bindInput() {
    const vp = this.vp;
    vp.addEventListener('pointerdown', (e) => this.onDown(e));
    vp.addEventListener('pointermove', (e) => this.onMove(e));
    vp.addEventListener('pointerup', (e) => this.onUp(e, false));
    vp.addEventListener('pointercancel', (e) => this.onUp(e, true));
    vp.addEventListener('pointerleave', (e) => { if (e.pointerType === 'pen' && !this.ptrs.has(e.pointerId)) this.clearHover(); });
    vp.addEventListener('contextmenu', (e) => e.preventDefault());
    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        this.zoomTo(this.s * Math.exp(-e.deltaY * 0.0022), e.clientX - this.vpLeft, e.clientY - this.vpTop);
      } else {
        this.ox -= e.shiftKey ? e.deltaY : e.deltaX;
        this.oy -= e.shiftKey ? 0 : e.deltaY;
        this.clampCamera();
        this.requestRender('all');
      }
    }, { passive: false });
    this.keyHandler = (e) => {
      if (e.target.closest && e.target.closest('input, textarea, [contenteditable="plaintext-only"], [contenteditable="true"]')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); }
      else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.redo(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel) { e.preventDefault(); this.deleteSelection(); }
      else if (mod && e.key.toLowerCase() === 'c' && this.sel) this.copySelection();
      else if (mod && e.key.toLowerCase() === 'v' && this.clip) this.paste();
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  fingerDraws() {
    if (this.settings.penOnly === 'on') return false;
    if (this.settings.penOnly === 'off') return true;
    return !this.sawPen; // auto: S펜을 한 번 쓰면 손가락은 화면 이동만
  }

  localXY(e) { return [e.clientX - this.vpLeft, e.clientY - this.vpTop]; }

  onDown(e) {
    if (e.target.closest && e.target.closest('.tobj.editing, .ed-opts-wrap, .timer, .memo-banner')) return; // UI 위 터치는 필기 아님
    const [sx, sy] = this.localXY(e);
    const type = e.pointerType;
    this.ptrs.set(e.pointerId, { type, x: sx, y: sy, x0: sx, y0: sy, t0: e.timeStamp });
    if (this.activeTextEl && !e.target.closest('.tobj.editing')) this.endTextEdit();

    if (type === 'pen') {
      this.sawPen = true;
      this.penDown = true;
      if (this.gesture) this.endGesture(true); // 손바닥이 먼저 닿았던 경우
    }
    if (type === 'touch') {
      if (this.penDown) return; // 손바닥 무시
      const touches = [...this.ptrs.values()].filter((p) => p.type === 'touch');
      if (this.action && this.action.touch) {
        // 손가락으로 그리던 중 두 번째 손가락 → 그리기 취소하고 확대/이동
        if (e.timeStamp - this.action.t0 < 400 || this.action.small) { this.action.cancel(); this.action = null; }
        else return;
      }
      if (this.action) return;
      if (touches.length === 1 && this.fingerDraws() && this.toolDrawsWithFinger()) {
        this.vp.setPointerCapture(e.pointerId);
        this.startAction(e, sx, sy, true);
        return;
      }
      this.vp.setPointerCapture(e.pointerId);
      this.startGesture(e);
      return;
    }
    if (type === 'mouse' && e.button !== 0) { this.vp.setPointerCapture(e.pointerId); this.startGesture(e, true); return; }
    if (this.action) return;
    this.vp.setPointerCapture(e.pointerId);
    this.startAction(e, sx, sy, false);
  }

  toolDrawsWithFinger() { return !this.memorize; }

  onMove(e) {
    const p = this.ptrs.get(e.pointerId);
    const [sx, sy] = this.localXY(e);
    if (!p) {
      if (e.pointerType === 'pen' && e.buttons === 0) this.drawHover(sx, sy, e);
      return;
    }
    p.x = sx; p.y = sy;
    if (this.action && this.action.id === e.pointerId) this.action.move(e);
    else if (this.gesture && this.gesture.ids.has(e.pointerId)) this.moveGesture();
  }

  onUp(e, cancelled) {
    const p = this.ptrs.get(e.pointerId);
    this.ptrs.delete(e.pointerId);
    if (e.pointerType === 'pen') this.penDown = [...this.ptrs.values()].some((q) => q.type === 'pen');
    if (!p) return;
    if (this.action && this.action.id === e.pointerId) {
      const a = this.action;
      this.action = null;
      if (cancelled && a.touch) a.cancel(); else a.up(e);
    } else if (this.gesture && this.gesture.ids.has(e.pointerId)) {
      this.gesture.ids.delete(e.pointerId);
      this.gesture.maxIds = Math.max(this.gesture.maxIds, this.gesture.ids.size + 1);
      if (this.gesture.ids.size === 0) this.endGesture(false, e);
      else this.resetGestureBase();
    }
  }

  // ── 손가락: 이동/확대, 관성 스크롤, 두 손가락 탭 = 실행취소 ──
  startGesture(e, mouse = false) {
    cancelAnimationFrame(this.inertia);
    if (!this.gesture) this.gesture = { ids: new Set(), t0: e.timeStamp, maxIds: 0, moved: false, samples: [], mouse };
    this.gesture.ids.add(e.pointerId);
    this.gesture.maxIds = Math.max(this.gesture.maxIds, this.gesture.ids.size);
    this.resetGestureBase();
  }
  gesturePts() { return [...this.gesture.ids].map((id) => this.ptrs.get(id)).filter(Boolean); }
  resetGestureBase() {
    const pts = this.gesturePts();
    if (!pts.length) return;
    const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
    const cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
    const d = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    Object.assign(this.gesture, { cx, cy, d, s0: this.s, ox0: this.ox, oy0: this.oy });
  }
  moveGesture() {
    const g = this.gesture;
    const pts = this.gesturePts();
    if (!pts.length) return;
    const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
    const cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
    if (Math.hypot(cx - g.cx, cy - g.cy) > 8) g.moved = true;
    let s = g.s0;
    if (pts.length > 1 && g.d > 0) {
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (Math.abs(d - g.d) > 10) g.moved = true;
      s = Math.max(this.fitS * MIN_Z, Math.min(this.fitS * MAX_Z, g.s0 * (d / g.d)));
    }
    const wx = (g.cx - g.ox0) / g.s0, wy = (g.cy - g.oy0) / g.s0;
    this.s = s;
    this.ox = cx - wx * s;
    this.oy = cy - wy * s;
    this.clampCamera();
    g.samples.push({ t: performance.now(), x: cx, y: cy });
    if (g.samples.length > 6) g.samples.shift();
    this.requestRender('all');
  }
  endGesture(force, e) {
    const g = this.gesture;
    this.gesture = null;
    if (!g || force) return;
    const dt = (e ? e.timeStamp : performance.now()) - g.t0;
    if (!g.moved && dt < 300 && !g.mouse) {
      if (g.maxIds === 2) { this.undo(); return; }
      if (g.maxIds === 3) { this.redo(); return; }
      if (g.maxIds === 1) {
        const now = performance.now();
        const p = { x: g.cx, y: g.cy };
        if (this.lastTap && now - this.lastTap.t < 320 && Math.hypot(p.x - this.lastTap.x, p.y - this.lastTap.y) < 40) {
          this.lastTap = null;
          const target = Math.abs(this.s - this.fitS) > 0.05 ? this.fitS : this.fitS * 2;
          this.zoomTo(target, p.x, p.y, true);
        } else {
          this.lastTap = { t: now, x: p.x, y: p.y };
          this.fingerTap(p.x, p.y);
        }
        return;
      }
    }
    // 관성
    const sm = g.samples;
    if (sm.length >= 2 && g.maxIds === 1) {
      const a = sm[0], b = sm[sm.length - 1];
      const dt2 = Math.max(16, b.t - a.t);
      if (performance.now() - b.t < 80) {
        let vx = ((b.x - a.x) / dt2) * 16, vy = ((b.y - a.y) / dt2) * 16;
        const step = () => {
          vx *= 0.94; vy *= 0.94;
          if (Math.abs(vx) < 0.4 && Math.abs(vy) < 0.4) return;
          this.ox += vx; this.oy += vy;
          this.clampCamera();
          this.requestRender('all');
          this.inertia = requestAnimationFrame(step);
        };
        this.inertia = requestAnimationFrame(step);
      }
    }
  }

  /** 손가락 탭 (펜 전용 모드에서): 선택 해제, 암기 모드 공개 등 */
  fingerTap(sx, sy) {
    if (this.memorize) return this.memorizeTap(sx, sy);
    if (this.sel && !this.hitSelBox(sx, sy)) this.clearSelection();
    if (this.tool === 'lasso') this.tapSelect(sx, sy);
    if (this.tool === 'text' || this.tool === 'memo') {
      const L = this.pageAt(sx, sy);
      if (L) { const q = this.toPage(sx, sy, L); this.tool === 'text' ? this.createText(L, q.x, q.y) : this.createMemo(L, q.x, q.y); }
    }
  }

  // ── 펜/마우스(또는 손가락 그리기) 동작 ──
  startAction(e, sx, sy, touch) {
    cancelAnimationFrame(this.inertia);
    if (this.memorize) {
      this.action = { id: e.pointerId, touch, t0: e.timeStamp, move() {}, up: () => this.memorizeTap(sx, sy), cancel() {} };
      return;
    }
    // 선택 영역 손잡이/본체를 잡으면 이동·크기조절
    if (this.sel) {
      const hit = this.hitSelBox(sx, sy);
      if (hit) { this.action = this.selDragAction(e, sx, sy, hit, touch); return; }
      this.clearSelection();
    }
    const sideBtn = e.pointerType === 'pen' && (e.buttons & 2 || e.buttons & 32);
    let tool = sideBtn ? 'eraser' : this.tool;
    if (tool === 'red' && this.tools.red.stamp) tool = 'stamp';
    const L = this.pageAt(sx, sy, tool === 'lasso');
    const make = {
      pen: () => L && this.strokeAction(e, L, 'pen', touch),
      hl: () => L && this.strokeAction(e, L, 'hl', touch),
      red: () => L && this.strokeAction(e, L, 'red', touch),
      shape: () => L && this.shapeAction(e, L, touch),
      eraser: () => L && this.eraserAction(e, L, touch, sideBtn),
      lasso: () => this.lassoAction(e, L, touch),
      text: () => L && this.tapAction(e, touch, (x, y) => { const q = this.toPage(x, y, L); this.createText(L, q.x, q.y); }),
      memo: () => L && this.tapAction(e, touch, (x, y) => { const q = this.toPage(x, y, L); this.createMemo(L, q.x, q.y); }),
      stamp: () => L && this.tapAction(e, touch, (x, y) => { const q = this.toPage(x, y, L); this.placeStamp(L, q.x, q.y); }),
    };
    const a = (make[tool] || (() => null))();
    if (a) { a.id = e.pointerId; a.touch = touch; a.t0 = a.t0 || e.timeStamp; this.action = a; }
    else if (touch) this.startGesture(e);
  }

  tapAction(e, touch, fn) {
    const [x0, y0] = this.localXY(e);
    let moved = false;
    return {
      small: true,
      move: (ev) => { const [x, y] = this.localXY(ev); if (Math.hypot(x - x0, y - y0) > 12) moved = true; },
      up: () => { if (!moved) fn(x0, y0); },
      cancel() {},
    };
  }

  pointsFrom(e, L) {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    const list = evs.length ? evs : [e];
    return list.map((ev) => {
      const q = this.toPage(ev.clientX - this.vpLeft, ev.clientY - this.vpTop, L);
      return [q.x, q.y, this.pressureOf(ev)];
    });
  }
  pressureOf(ev) {
    if (ev.pointerType !== 'pen' || this.settings.pressure === false) return 0.5;
    return Math.max(0.08, Math.min(1, ev.pressure || 0.5));
  }

  strokeAction(e, L, t, touch) {
    const T = this.tools[t];
    const s = { id: rid(), t, st: t === 'pen' ? T.st : 'ball', c: t === 'red' ? RED : T.c, w: T.w, m: t === 'hl' ? 'l' : 'f', p: [] };
    if (touch || e.pointerType !== 'pen' || this.settings.pressure === false) s.np = true;
    const straightHl = t === 'hl' && T.straight;
    let start = null;
    let armAt = null, holdTimer = null, snapped = false;
    const minGap = 0.35 / Math.max(0.5, this.s);
    const add = (pts) => {
      for (const [x, y, pr] of pts) {
        const n = s.p.length;
        if (snapped || straightHl) {
          if (!start) start = [x, y, pr];
          s.p = [start[0], start[1], 0.5, r1(x), r1(y), 0.5];
          continue;
        }
        if (n && Math.hypot(x - s.p[n - 3], y - s.p[n - 2]) < minGap) { s.p[n - 1] = Math.max(s.p[n - 1], pr); continue; }
        s.p.push(r1(x), r1(y), Math.round(pr * 100) / 100);
      }
    };
    const draw = (pred) => {
      this.clearLive();
      this.setPageTransform(this.xLive, L);
      const c = this.xLive;
      c.save(); c.beginPath(); c.rect(0, 0, L.page.w, L.page.h); c.clip();
      let tmp = s;
      if (pred && pred.length && !snapped && !straightHl) tmp = Object.assign({}, s, { p: s.p.concat(...pred.map(([x, y, p]) => [x, y, p])) });
      if (t === 'hl') { c.globalCompositeOperation = isDark(L.page.bg.color) ? 'source-over' : 'multiply'; c.globalAlpha = isDark(L.page.bg.color) ? 0.45 : 1; }
      ink.drawStroke(c, tmp.p.length === 3 ? Object.assign({}, tmp, { p: tmp.p.concat(tmp.p[0] + 0.05, tmp.p[1], tmp.p[2]) }) : tmp, this.streamline, { live: true });
      c.restore();
    };
    const armHold = () => {
      if (!this.settings.holdToLine || snapped || straightHl) return;
      const n = s.p.length;
      if (!n) return;
      const cur = [s.p[n - 3], s.p[n - 2]];
      // 펜을 멈춘 채 미세하게 떨리는 건 무시 (화면 3px 이상 움직여야 다시 대기)
      if (armAt && Math.hypot(cur[0] - armAt[0], cur[1] - armAt[1]) < 3 / this.s) return;
      armAt = cur;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        const f = s.p;
        if (f.length >= 9 && Math.hypot(f[f.length - 3] - f[0], f[f.length - 2] - f[1]) > 25) {
          snapped = true;
          start = [f[0], f[1], 0.5];
          s.p = [f[0], f[1], 0.5, f[f.length - 3], f[f.length - 2], 0.5];
          s.np = true;
          if (t === 'hl') s.m = 'l';
          draw();
        }
      }, 600);
    };
    add(this.pointsFrom(e, L));
    draw();
    armHold();
    return {
      move: (ev) => {
        const pts = this.pointsFrom(ev, L);
        add(pts);
        armHold();
        const pred = ev.getPredictedEvents ? ev.getPredictedEvents().slice(0, 2).map((pe) => { const q = this.toPage(pe.clientX - this.vpLeft, pe.clientY - this.vpTop, L); return [q.x, q.y, this.pressureOf(pe)]; }) : null;
        draw(pred);
      },
      up: () => {
        clearTimeout(holdTimer);
        if (s.p.length === 3) s.p.push(s.p[0] + 0.05, s.p[1], s.p[2]);
        if (!s.p.length) { this.clearLive(); return; }
        const before = this.snapshot();
        L.page.strokes = L.page.strokes.concat(s);
        this.pushHistory(before);
        this.paintStroke(L, s);
        this.clearLive();
        if (this.pagesPanelOpen) this.refreshPagesPanel(L.page);
      },
      cancel: () => { clearTimeout(holdTimer); this.clearLive(); },
      get small() { return s.p.length < 12; },
    };
  }

  shapeAction(e, L, touch) {
    const T = this.tools.shape;
    const q0 = this.toPage(...this.localXY(e), L);
    let q1 = q0;
    const build = () => {
      let { x: x1, y: y1 } = q1;
      if (T.kind === 'line' || T.kind === 'arrow') {
        // 수평/수직 근처면 맞춰줌
        const dx = x1 - q0.x, dy = y1 - q0.y;
        const ang = Math.abs(Math.atan2(dy, dx));
        if (ang < 0.06 || Math.abs(ang - Math.PI) < 0.06) y1 = q0.y;
        else if (Math.abs(ang - Math.PI / 2) < 0.06) x1 = q0.x;
      }
      return ink.shapePoints(T.kind, q0.x, q0.y, x1, y1).map((p) => ({ id: rid(), t: 'shape', st: 'ball', c: T.c, w: T.w, m: 'l', dash: T.dash || undefined, p }));
    };
    const draw = () => {
      this.clearLive();
      this.setPageTransform(this.xLive, L);
      for (const s of build()) ink.drawStroke(this.xLive, s, this.streamline, { live: true });
    };
    return {
      move: (ev) => { q1 = this.toPage(...this.localXY(ev), L); draw(); },
      up: () => {
        this.clearLive();
        if (Math.hypot(q1.x - q0.x, q1.y - q0.y) < 4) return;
        const ss = build();
        this.commit(() => { L.page.strokes = L.page.strokes.concat(ss); });
      },
      cancel: () => this.clearLive(),
      get small() { return Math.hypot(q1.x - q0.x, q1.y - q0.y) < 10; },
    };
  }

  eraserAction(e, L, touch, temp) {
    const T = this.tools.eraser;
    const r = T.w / 2;
    const before = this.snapshot();
    let changed = false;
    let last = this.toPage(...this.localXY(e), L);
    const apply = (a, b) => {
      const strokes = L.page.strokes;
      let out = null;
      for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i];
        if (T.hlOnly && s.t !== 'hl') { if (out) out.push(s); continue; }
        let res;
        if (T.mode === 'stroke' || temp && T.mode !== 'pixel') res = ink.hitStrokeSweep(s, a.x, a.y, b.x, b.y, r) ? [] : null;
        else res = ink.splitStroke(s, a.x, a.y, b.x, b.y, r);
        if (res) {
          if (!out) out = strokes.slice(0, i);
          out.push(...res);
        } else if (out) out.push(s);
      }
      if (out) { L.page.strokes = out; changed = true; this.requestRender('ink'); }
    };
    const showCursor = (q) => {
      this.clearLive();
      this.setPageTransform(this.xLive, L);
      const c = this.xLive;
      c.beginPath(); c.arc(q.x, q.y, r, 0, Math.PI * 2);
      c.fillStyle = 'rgba(255,255,255,0.55)'; c.fill();
      c.lineWidth = 1.2 / this.s; c.strokeStyle = 'rgba(40,50,70,0.65)'; c.stroke();
    };
    apply(last, last);
    showCursor(last);
    return {
      move: (ev) => {
        const pts = this.pointsFrom(ev, L);
        for (const [x, y] of pts) { const q = { x, y }; apply(last, q); last = q; }
        showCursor(last);
      },
      up: () => {
        this.clearLive();
        if (changed) { this.pushHistory(before); if (this.pagesPanelOpen) this.refreshPagesPanel(L.page); }
      },
      cancel: () => { this.clearLive(); if (changed) { this.restore(before); this.requestRender('ink'); } },
      small: false,
    };
  }

  drawHover(sx, sy, e) {
    // S펜 호버: 지우개 크기 미리보기
    const eraser = this.tool === 'eraser' || e.buttons & 2;
    if (!eraser || this.action) return this.clearHover();
    const L = this.pageAt(sx, sy);
    if (!L) return this.clearHover();
    const q = this.toPage(sx, sy, L);
    this.clearLive();
    this.setPageTransform(this.xLive, L);
    const c = this.xLive;
    c.beginPath(); c.arc(q.x, q.y, this.tools.eraser.w / 2, 0, Math.PI * 2);
    c.lineWidth = 1.2 / this.s; c.strokeStyle = 'rgba(40,50,70,0.5)'; c.stroke();
    this.hovering = true;
  }
  clearHover() { if (this.hovering) { this.hovering = false; if (!this.action) this.clearLive(); } }

  // ── 채점 도장 ──
  placeStamp(L, x, y) {
    const kind = this.tools.red.stamp;
    const S = this.tools.red.stampSize;
    if (kind === 'score') {
      import('./ui.js').then(({ promptDlg }) => promptDlg('점수 쓰기', '', { placeholder: '예: 95, 8/10, A+', okLabel: '쓰기' })).then((v) => {
        if (!v) return;
        const fs = Math.round(S * 1.25);
        const o = { id: rid(), type: 'text', x: x - S * 0.4, y: y - fs * 0.7, w: Math.max(60, v.length * fs * 0.62 + TEXT_PAD * 2 + 10), text: v, fs, c: RED, b: true, bgc: null, hand: true };
        const under = ink.stampStrokes('underline2', o.x + o.w / 2, o.y + fs * 1.55, o.w * 0.48, RED, this.tools.red.w);
        this.commit(() => { L.page.objects = L.page.objects.concat(o); L.page.strokes = L.page.strokes.concat(under); });
      });
      return;
    }
    const ss = ink.stampStrokes(kind, x, y, S, RED, Math.max(2.4, this.tools.red.w * (S / 40)));
    this.commit(() => { L.page.strokes = L.page.strokes.concat(ss); });
    if (navigator.vibrate) navigator.vibrate(8);
  }

  // ───────────── 글상자 ─────────────
  createText(L, x, y) {
    const T = this.tools.text;
    const o = { id: rid(), type: 'text', x: Math.max(0, x - 4), y: Math.max(0, y - T.fs * 0.75), w: 300, text: '', fs: T.fs, c: T.c, b: T.b, bgc: T.bgc, isNew: true };
    // 새 글상자는 바로 편집 (내용이 생기면 기록)
    L.page.objects = L.page.objects.concat(o);
    this.syncObjects();
    this.editText(o, true);
  }
  editText(o, isNew = false) {
    this.endTextEdit();
    const el = this.objEls.get(o.id);
    const found = this.findObj(o.id);
    if (!el || !found) return;
    this.textEdit = { o, L: found.L, before: isNew ? null : this.snapshot(), isNew };
    el.classList.add('editing');
    el.style.width = 'max-content';
    el.style.maxWidth = Math.max(120, found.L.page.w - o.x - 16) + 'px';
    el.style.minWidth = '60px';
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    el.textContent = o.text;
    this.activeTextEl = el;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el); range.collapse(false);
    const selc = window.getSelection(); selc.removeAllRanges(); selc.addRange(range);
    el.onblur = () => setTimeout(() => { if (this.activeTextEl === el && document.activeElement !== el) this.endTextEdit(); }, 120);
    this.showTextOptions && this.showTextOptions(true);
  }
  endTextEdit() {
    const te = this.textEdit;
    const el = this.activeTextEl;
    if (!te || !el) return;
    this.textEdit = null; this.activeTextEl = null;
    const text = el.innerText.replace(/\n$/, '');
    const w = Math.ceil(el.getBoundingClientRect().width / this.s) + 2;
    el.classList.remove('editing');
    el.removeAttribute('contenteditable');
    el.style.maxWidth = ''; el.style.minWidth = '';
    const page = te.L.page;
    const cur = page.objects.find((x) => x.id === te.o.id);
    if (!cur) return;
    if (!text.trim()) {
      if (te.isNew) { page.objects = page.objects.filter((x) => x !== cur); this.syncObjects(); }
      else this.commit(() => { page.objects = page.objects.filter((x) => x !== cur); });
      return;
    }
    if (te.isNew) {
      const before = this.snapshot();
      const base = Object.assign({}, cur);
      delete base.isNew;
      // before 스냅샷에서는 빈 글상자를 뺀다
      before.st = before.st.map(([p, s, o, bg]) => [p, s, p === page ? o.filter((x) => x !== cur) : o, bg]);
      page.objects = page.objects.map((x) => (x === cur ? Object.assign(base, { text, w }) : x));
      this.pushHistory(before);
      this.syncObjects();
      this.requestRender('ink');
    } else if (text !== cur.text || w !== cur.w) {
      const before = te.before;
      page.objects = page.objects.map((x) => (x === cur ? Object.assign({}, cur, { text, w }) : x));
      this.pushHistory(before);
      this.syncObjects();
    } else this.syncObjects();
    this.showTextOptions && this.showTextOptions(false);
  }
  /** 편집 중 글상자 서식 변경 */
  styleActiveText(patch) {
    if (!this.textEdit) return false;
    Object.assign(this.textEdit.o, patch);
    const el = this.activeTextEl;
    if (patch.fs) el.style.fontSize = patch.fs + 'px';
    if (patch.c) el.style.color = patch.c;
    if (patch.b != null) el.style.fontWeight = patch.b ? '700' : '450';
    if ('bgc' in patch) el.style.background = patch.bgc || 'transparent';
    el.focus();
    return true;
  }

  // ───────────── 메모(포스트잇) ─────────────
  createMemo(L, x, y) {
    const o = { id: rid(), type: 'memo', x: Math.min(L.page.w - MEMO_W, Math.max(0, x - 20)), y: Math.max(0, y - 20), color: this.tools.memo.color, open: true, mode: 'text', text: '', strokes: [] };
    this.commit(() => { L.page.objects = L.page.objects.concat(o); });
    setTimeout(() => { const el = this.objEls.get(o.id); const ta = el && el.querySelector('textarea'); ta && ta.focus(); }, 50);
  }

  renderMemoEl(el, o) {
    const key = `${o.open}|${o.mode}|${o.color}`;
    el.style.setProperty('--memo', MEMO_COLORS[o.color] || MEMO_COLORS.yellow);
    if (el._key === key) return;
    el._key = key;
    el.onpointerdown = null;
    el.className = 'mobj ' + (o.open ? 'open' : 'closed');
    if (!o.open) {
      el.style.width = MEMO_ICON + 'px'; el.style.height = MEMO_ICON + 'px';
      el.innerHTML = `<div class="m-icon">${icon('sticky-note', 26)}</div>`;
      this.memoDrag(el, el, () => { o.open = true; this.markDirty(); this.syncObjects(); });
      return;
    }
    el.style.width = MEMO_W + 'px'; el.style.height = MEMO_H + 'px';
    el.innerHTML = `<div class="m-head">
        <div class="m-seg"><button data-m="text" class="${o.mode !== 'ink' ? 'on' : ''}">${icon('type', 16)}</button><button data-m="ink" class="${o.mode === 'ink' ? 'on' : ''}">${icon('pen-line', 16)}</button></div>
        <div class="m-colors">${Object.keys(MEMO_COLORS).map((c) => `<button data-c="${c}" class="${c === o.color ? 'on' : ''}" style="background:${MEMO_COLORS[c]}"></button>`).join('')}</div>
        <button class="m-btn m-clear" title="펜 메모 지우기">${icon('refresh-ccw', 16)}</button>
        <button class="m-btn m-del" title="메모 삭제">${icon('trash-2', 16)}</button>
        <button class="m-btn m-min" title="접기">${icon('minus', 18)}</button>
      </div>
      <div class="m-body">${o.mode === 'ink' ? `<canvas width="${MEMO_W * 2}" height="${(MEMO_H - 40) * 2}"></canvas>` : `<textarea placeholder="메모를 입력하세요" spellcheck="false"></textarea>`}</div>`;
    el.querySelector('.m-clear').style.display = o.mode === 'ink' ? '' : 'none';
    const head = el.querySelector('.m-head');
    this.memoDrag(el, head, null);
    el.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { o.mode = b.dataset.m; this.markDirty(); this.renderMemoEl(el, o); }));
    el.querySelectorAll('[data-c]').forEach((b) => (b.onclick = () => { o.color = b.dataset.c; this.tools.memo.color = o.color; this.markDirty(); this.renderMemoEl(el, o); }));
    el.querySelector('.m-min').onclick = () => { o.open = false; this.markDirty(); this.syncObjects(); };
    el.querySelector('.m-del').onclick = () => {
      const f = this.findObj(o.id);
      if (f) this.commit(() => { f.L.page.objects = f.L.page.objects.filter((x) => x.id !== o.id); });
    };
    el.querySelector('.m-clear').onclick = () => { o.strokes = []; this.markDirty(); paint(); };
    const ta = el.querySelector('textarea');
    if (ta) {
      ta.value = o.text || '';
      ta.oninput = () => { o.text = ta.value; this.markDirty(); };
    }
    const cv = el.querySelector('canvas');
    const paint = () => {
      if (!cv) return;
      const c = cv.getContext('2d');
      c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, cv.width, cv.height);
      c.setTransform(2, 0, 0, 2, 0, 0);
      for (const s of o.strokes || []) ink.drawStroke(c, s, this.streamline);
    };
    if (cv) {
      paint();
      let cur = null;
      const pt = (ev) => {
        const r = cv.getBoundingClientRect();
        return [r1(((ev.clientX - r.left) / r.width) * MEMO_W), r1(((ev.clientY - r.top) / r.height) * (MEMO_H - 40)), this.pressureOf(ev)];
      };
      cv.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        if (ev.pointerType === 'touch' && !this.fingerDraws()) return;
        cv.setPointerCapture(ev.pointerId);
        cur = { id: rid(), t: 'pen', st: 'ball', c: '#2B2B2B', w: 2.4, m: 'f', p: [...pt(ev)], np: ev.pointerType !== 'pen' };
      });
      cv.addEventListener('pointermove', (ev) => {
        if (!cur) return;
        const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
        for (const x of (evs.length ? evs : [ev])) cur.p.push(...pt(x));
        paint();
        const c = cv.getContext('2d');
        ink.drawStroke(c, cur, this.streamline, { live: true });
      });
      const end = () => {
        if (!cur) return;
        if (cur.p.length === 3) cur.p.push(cur.p[0] + 0.05, cur.p[1], cur.p[2]);
        o.strokes = (o.strokes || []).concat(cur);
        cur = null;
        this.markDirty();
        paint();
      };
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', end);
    }
  }

  /** 메모 끌어서 옮기기 (짧게 탭하면 onTap) */
  memoDrag(el, handle, onTap) {
    handle.onpointerdown = (e) => {
      if (e.target.closest('button') && handle !== el) return;
      if (this.memorize) return;
      e.stopPropagation();
      const found = this.findObj(el._obj.id);
      if (!found) return;
      const { o, L } = found;
      const x0 = e.clientX, y0 = e.clientY, ox = o.x, oy = o.y;
      let moved = false;
      handle.setPointerCapture(e.pointerId);
      const before = this.snapshot();
      handle.onpointermove = (ev) => {
        const dx = (ev.clientX - x0) / this.s, dy = (ev.clientY - y0) / this.s;
        if (!moved && Math.hypot(dx * this.s, dy * this.s) < 6) return;
        moved = true;
        el.style.left = (L.x + Math.max(0, Math.min(L.page.w - 40, ox + dx))) + 'px';
        el.style.top = (L.y + Math.max(0, Math.min(L.page.h - 40, oy + dy))) + 'px';
      };
      handle.onpointerup = (ev) => {
        handle.onpointermove = null; handle.onpointerup = null;
        if (!moved) { onTap && onTap(); return; }
        const dx = (ev.clientX - x0) / this.s, dy = (ev.clientY - y0) / this.s;
        const no = Object.assign({}, o, { x: r1(Math.max(0, Math.min(L.page.w - 40, ox + dx))), y: r1(Math.max(0, Math.min(L.page.h - 40, oy + dy))) });
        L.page.objects = L.page.objects.map((x) => (x === o ? no : x));
        el._obj = no;
        this.objEls.set(no.id, el);
        this.pushHistory(before);
        this.syncObjects();
      };
    };
  }

  // ───────────── 사진 ─────────────
  async insertImages(files) {
    const L = this.lay[this.currentPageIndex()];
    if (!L) return;
    this.addedBlobs = this.addedBlobs || [];
    const objs = [];
    let k = 0;
    for (const f of files) {
      this.addedBlobs.push(f.path);
      let im;
      try { im = await loadImage(f.path); } catch (e) { toast('사진을 열 수 없어요: ' + f.name); continue; }
      const maxW = L.page.w * 0.7, maxH = L.page.h * 0.5;
      const sc = Math.min(maxW / im.naturalWidth, maxH / im.naturalHeight, 1.5);
      const w = Math.round(im.naturalWidth * sc), hh = Math.round(im.naturalHeight * sc);
      // 지금 보고 있는 곳 가운데에
      const cy = Math.max(hh / 2 + 10, Math.min(L.page.h - hh / 2 - 10, (this.vpH / 2 - this.oy) / this.s - L.y));
      objs.push({ id: rid(), type: 'image', src: f.path, x: r1((L.page.w - w) / 2 + k * 24), y: r1(cy - hh / 2 + k * 24), w, h: hh, rot: 0, locked: false });
      k++;
    }
    if (!objs.length) return;
    this.commit(() => { L.page.objects = L.page.objects.concat(objs); });
    this.select(L, new Set(), new Set(objs.map((o) => o.id)));
    toast('사진을 옮긴 뒤 🔒 고정을 누르면 움직이지 않아요', 3200);
  }

  // ───────────── 선택(올가미) ─────────────
  lassoAction(e, L0, touch) {
    const [sx0, sy0] = this.localXY(e);
    const poly = [sx0, sy0];
    const draw = () => {
      this.clearLive();
      const c = this.xLive;
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      c.beginPath();
      c.moveTo(poly[0], poly[1]);
      for (let i = 2; i < poly.length; i += 2) c.lineTo(poly[i], poly[i + 1]);
      c.closePath();
      c.fillStyle = 'rgba(47,84,235,0.06)'; c.fill();
      c.setLineDash([6, 5]); c.lineWidth = 1.6; c.strokeStyle = '#2F54EB'; c.stroke(); c.setLineDash([]);
    };
    return {
      move: (ev) => {
        const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
        for (const x of (evs.length ? evs : [ev])) poly.push(x.clientX - this.vpLeft, x.clientY - this.vpTop);
        draw();
      },
      up: () => {
        this.clearLive();
        let len = 0;
        for (let i = 2; i < poly.length; i += 2) len += Math.hypot(poly[i] - poly[i - 2], poly[i + 1] - poly[i - 1]);
        if (len < 14) return this.tapSelect(sx0, sy0);
        const L = L0 || this.pageAt(poly[0], poly[1], true);
        if (!L) return;
        const pp = [];
        for (let i = 0; i < poly.length; i += 2) { const q = this.toPage(poly[i], poly[i + 1], L); pp.push(q.x, q.y); }
        const strokes = new Set(L.page.strokes.filter((s) => ink.strokeInLasso(s, pp)).map((s) => s.id));
        const objs = new Set(L.page.objects.filter((o) => {
          if (o.type === 'image' && o.locked) return false;
          const [w, hh] = objSize(o);
          return ink.pointInPoly(o.x + w / 2, o.y + hh / 2, pp);
        }).map((o) => o.id));
        if (strokes.size || objs.size) this.select(L, strokes, objs);
      },
      cancel: () => this.clearLive(),
      get small() { return poly.length < 20; },
    };
  }

  tapSelect(sx, sy) {
    const L = this.pageAt(sx, sy);
    if (!L) return;
    const q = this.toPage(sx, sy, L);
    const objs = L.page.objects;
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i];
      const [w, hh] = objSize(o);
      if (q.x >= o.x && q.x <= o.x + w && q.y >= o.y && q.y <= o.y + hh) {
        if (o.type === 'image' && o.locked) { this.select(L, new Set(), new Set([o.id]), true); return; }
        this.select(L, new Set(), new Set([o.id]));
        return;
      }
    }
    const s = [...L.page.strokes].reverse().find((s) => ink.hitStroke(s, q.x, q.y, 6 / this.s));
    if (s) this.select(L, new Set([s.id]), new Set());
  }

  select(L, strokes, objs, lockedOnly = false) {
    this.clearSelection();
    this.sel = { page: L.page, L, strokes, objs, lockedOnly };
    this.computeSelBox();
    this.updateSelBox();
    this.showSelMenu();
  }
  computeSelBox() {
    const sel = this.sel;
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const s of sel.page.strokes) if (sel.strokes.has(s.id)) { const bb = ink.bbox(s); b = [Math.min(b[0], bb[0]), Math.min(b[1], bb[1]), Math.max(b[2], bb[2]), Math.max(b[3], bb[3])]; }
    for (const o of sel.page.objects) if (sel.objs.has(o.id)) { const [w, hh] = objSize(o); b = [Math.min(b[0], o.x), Math.min(b[1], o.y), Math.max(b[2], o.x + w), Math.max(b[3], o.y + hh)]; }
    sel.box = b;
  }
  clearSelection() {
    if (!this.sel) return;
    const had = this.sel.moving;
    this.sel = null;
    if (this.selBoxEl) { this.selBoxEl.remove(); this.selBoxEl = null; }
    this.selMenu.classList.add('hidden');
    if (had) this.requestRender('ink');
  }
  updateSelBox() {
    const sel = this.sel;
    if (!sel) return;
    const L = this.layById.get(sel.page.id);
    if (!L) return this.clearSelection();
    sel.L = L;
    if (!this.selBoxEl) {
      this.selBoxEl = h(`<div class="sel-box"><div class="sel-handle" data-h="se"></div></div>`);
      this.wObj.appendChild(this.selBoxEl);
    }
    const [x0, y0, x1, y1] = sel.box;
    const pad = 6;
    Object.assign(this.selBoxEl.style, { left: (L.x + x0 - pad) + 'px', top: (L.y + y0 - pad) + 'px', width: (x1 - x0 + pad * 2) + 'px', height: (y1 - y0 + pad * 2) + 'px' });
    this.selBoxEl.classList.toggle('locked', !!sel.lockedOnly);
    this.positionSelMenu();
  }
  hitSelBox(sx, sy) {
    const sel = this.sel;
    if (!sel || sel.lockedOnly) return null;
    const L = sel.L;
    const q = this.toPage(sx, sy, L);
    const [x0, y0, x1, y1] = sel.box;
    const tol = 22 / this.s;
    if (Math.hypot(q.x - (x1 + 6), q.y - (y1 + 6)) < tol * 1.3) return 'scale';
    if (q.x >= x0 - tol / 2 && q.x <= x1 + tol / 2 && q.y >= y0 - tol / 2 && q.y <= y1 + tol / 2) return 'move';
    return null;
  }
  selDragAction(e, sx0, sy0, mode, touch) {
    const sel = this.sel;
    const L = sel.L;
    const [x0, y0, x1, y1] = sel.box;
    let dx = 0, dy = 0, k = 1;
    let moved = false;
    sel.moving = true;
    this.selMenu.classList.add('hidden');
    this.requestRender('ink');
    const tf = (x, y) => (mode === 'scale' ? [x0 + (x - x0) * k, y0 + (y - y0) * k] : [x + dx, y + dy]);
    const draw = () => {
      this.clearLive();
      this.setPageTransform(this.xLive, L);
      const c = this.xLive;
      for (const s of sel.page.strokes) if (sel.strokes.has(s.id)) {
        const t = mode === 'scale' ? ink.transformStroke(s, tf, k) : null;
        if (t) ink.drawStroke(c, t, this.streamline, { live: true });
        else { c.save(); c.translate(dx, dy); ink.drawStroke(c, s, this.streamline); c.restore(); }
      }
      for (const o of sel.page.objects) if (sel.objs.has(o.id)) {
        const el = this.objEls.get(o.id);
        if (el) el.style.transform = mode === 'scale' ? `scale(${k})` : `translate(${dx}px, ${dy}px)`;
        if (el) el.style.transformOrigin = mode === 'scale' ? `${x0 - o.x}px ${y0 - o.y}px` : '';
      }
      if (this.selBoxEl) {
        this.selBoxEl.style.transform = mode === 'scale' ? `scale(${k})` : `translate(${dx}px, ${dy}px)`;
        this.selBoxEl.style.transformOrigin = '6px 6px';
      }
    };
    draw();
    return {
      move: (ev) => {
        const [sx, sy] = this.localXY(ev);
        if (Math.hypot(sx - sx0, sy - sy0) > 3) moved = true;
        if (mode === 'move') { dx = (sx - sx0) / this.s; dy = (sy - sy0) / this.s; }
        else {
          const q = this.toPage(sx, sy, L);
          k = Math.max(0.15, Math.min(8, Math.max((q.x - x0) / Math.max(1, x1 - x0), (q.y - y0) / Math.max(1, y1 - y0))));
        }
        draw();
      },
      up: () => {
        this.clearLive();
        for (const el of this.objEls.values()) { el.style.transform = ''; }
        if (this.selBoxEl) this.selBoxEl.style.transform = '';
        sel.moving = false;
        if (!moved || (mode === 'move' && !dx && !dy) || (mode === 'scale' && k === 1)) { this.requestRender('ink'); this.showSelMenu(); return; }
        this.commit(() => {
          sel.page.strokes = sel.page.strokes.map((s) => (sel.strokes.has(s.id) ? ink.transformStroke(s, tf, mode === 'scale' ? k : 1) : s));
          sel.page.objects = sel.page.objects.map((o) => {
            if (!sel.objs.has(o.id)) return o;
            const [nx, ny] = tf(o.x, o.y);
            const n = Object.assign({}, o, { x: r1(nx), y: r1(ny) });
            if (mode === 'scale') {
              if (o.type === 'image') { n.w = r1(o.w * k); n.h = r1(o.h * k); }
              if (o.type === 'text') { n.w = r1(o.w * k); n.fs = Math.max(8, r1((o.fs || 24) * k)); }
            }
            return n;
          });
        });
        this.computeSelBox();
        this.updateSelBox();
        this.showSelMenu();
      },
      cancel: () => { this.clearLive(); sel.moving = false; this.requestRender('ink'); this.syncObjects(); },
      small: false,
    };
  }

  selectedItems() {
    const sel = this.sel;
    return {
      strokes: sel.page.strokes.filter((s) => sel.strokes.has(s.id)),
      objs: sel.page.objects.filter((o) => sel.objs.has(o.id)),
    };
  }
  deleteSelection() {
    const sel = this.sel;
    if (!sel || sel.lockedOnly) return;
    this.commit(() => {
      sel.page.strokes = sel.page.strokes.filter((s) => !sel.strokes.has(s.id));
      sel.page.objects = sel.page.objects.filter((o) => !sel.objs.has(o.id));
    });
    this.clearSelection();
  }
  copySelection(cut = false) {
    const sel = this.sel;
    if (!sel) return;
    const { strokes, objs } = this.selectedItems();
    const [x0, y0] = sel.box;
    this.clip = {
      strokes: strokes.map((s) => ink.transformStroke(s, (x, y) => [x - x0, y - y0])),
      objs: objs.map((o) => Object.assign({}, o, { x: o.x - x0, y: o.y - y0 })),
      w: sel.box[2] - x0, h: sel.box[3] - y0,
    };
    toast(cut ? '잘라냈어요 · 올가미 도구에서 붙여넣기' : '복사했어요 · 올가미 도구에서 붙여넣기');
    if (cut) this.deleteSelection();
    this.renderOptions && this.renderOptions();
  }
  duplicateSelection() {
    const sel = this.sel;
    if (!sel) return;
    const { strokes, objs } = this.selectedItems();
    const ns = strokes.map((s) => Object.assign(ink.transformStroke(s, (x, y) => [x + 24, y + 24]), { id: rid() }));
    const no = objs.map((o) => Object.assign({}, o, { id: rid(), x: o.x + 24, y: o.y + 24, locked: false }));
    const L = sel.L;
    for (const o of no) if (o.src) this.dupBlob(o);
    this.commit(() => { L.page.strokes = L.page.strokes.concat(ns); L.page.objects = L.page.objects.concat(no); });
    this.select(L, new Set(ns.map((s) => s.id)), new Set(no.map((o) => o.id)));
  }
  dupBlob(o) { /* 같은 사진 파일을 함께 써도 되지만, 정리할 때 안전하도록 그대로 공유 */ }
  paste() {
    const c = this.clip;
    if (!c) return;
    const L = this.lay[this.currentPageIndex()];
    const cx = Math.max(0, Math.min(L.page.w - c.w, (this.vpW / 2 - this.ox) / this.s - L.x - c.w / 2));
    const cy = Math.max(0, Math.min(L.page.h - c.h, (this.vpH / 2 - this.oy) / this.s - L.y - c.h / 2));
    const ns = c.strokes.map((s) => Object.assign(ink.transformStroke(s, (x, y) => [x + cx, y + cy]), { id: rid() }));
    const no = c.objs.map((o) => Object.assign({}, o, { id: rid(), x: o.x + cx, y: o.y + cy }));
    this.commit(() => { L.page.strokes = L.page.strokes.concat(ns); L.page.objects = L.page.objects.concat(no); });
    this.select(L, new Set(ns.map((s) => s.id)), new Set(no.map((o) => o.id)));
  }
  recolorSelection(color) {
    const sel = this.sel;
    this.commit(() => {
      sel.page.strokes = sel.page.strokes.map((s) => (sel.strokes.has(s.id) && s.t !== 'hl' ? Object.assign({}, s, { c: color }) : s));
      sel.page.objects = sel.page.objects.map((o) => (sel.objs.has(o.id) && o.type === 'text' ? Object.assign({}, o, { c: color }) : o));
    });
    this.showSelMenu();
  }
  updateSelectedObj(patch) {
    const sel = this.sel;
    this.commit(() => {
      sel.page.objects = sel.page.objects.map((o) => (sel.objs.has(o.id) ? Object.assign({}, o, typeof patch === 'function' ? patch(o) : patch) : o));
    });
    this.computeSelBox();
    this.updateSelBox();
  }

  // ───────────── 암기 모드 ─────────────
  setMemorize(on) {
    this.memorize = on;
    this.revealed.clear();
    this.clearSelection();
    this.endTextEdit();
    this.el.querySelector('.memo-banner').classList.toggle('hidden', !on);
    this.el.classList.toggle('memorizing', on);
    this.requestRender('ink');
    if (on) {
      const any = this.pages.some((p) => p.strokes.some((s) => s.t === 'hl'));
      if (!any) toast('먼저 외울 부분에 형광펜을 칠해 주세요', 3000);
    }
  }
  memorizeTap(sx, sy) {
    const L = this.pageAt(sx, sy);
    if (!L) return;
    const q = this.toPage(sx, sy, L);
    const s = [...L.page.strokes].reverse().find((s) => s.t === 'hl' && ink.hitStroke(s, q.x, q.y, 4));
    if (!s) return;
    if (this.revealed.has(s.id)) this.revealed.delete(s.id); else this.revealed.add(s.id);
    this.requestRender('ink');
  }
}

function memorizeColor(c) {
  // 형광펜 색을 진하게 → 아래 글씨가 안 보이도록 덮음
  const n = parseInt((c || '#FFE066').slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const m = (v) => Math.round(v * 0.82);
  return `rgb(${m(r)},${m(g)},${m(b)})`;
}

export function objSize(o) {
  if (o.type === 'memo') return o.open ? [MEMO_W, MEMO_H] : [MEMO_ICON, MEMO_ICON];
  if (o.type === 'text') {
    const lines = String(o.text || '').split('\n');
    const fs = o.fs || 24;
    // 대략적인 높이 (줄바꿈 포함)
    const ctx = objSize.ctx || (objSize.ctx = document.createElement('canvas').getContext('2d'));
    ctx.font = `${o.b ? 700 : 450} ${fs}px ${FONT}`;
    let n = 0;
    for (const ln of lines) n += Math.max(1, Math.ceil(ctx.measureText(ln).width / Math.max(10, o.w - TEXT_PAD * 2)));
    return [o.w, n * fs * 1.4 + TEXT_PAD * 2];
  }
  return [o.w, o.h];
}

export { esc };
