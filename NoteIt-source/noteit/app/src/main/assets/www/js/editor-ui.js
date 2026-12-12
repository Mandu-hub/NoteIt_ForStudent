// 편집기 화면 구성: 상단 도구막대, 도구 옵션, 선택 메뉴, 페이지 목록, 더보기 메뉴, 내보내기, 타이머
import { Editor, RED, objSize } from './editor.js';
import * as store from './store.js';
import { h, esc, icon, toast, busy, modal, confirmDlg, promptDlg, popMenu, pushLayer } from './ui.js';
import { TEMPLATES, PAPERS, PAGE_W, newPage, renderPageCanvas, MEMO_COLORS } from './render.js';
import { pdfPageSizes, pdfBytes } from './pdfdoc.js';

const PEN_COLORS = ['#1F2328', '#868E96', '#1D4ED8', '#E03131', '#2B8A3E', '#7048E8', '#F08C00', '#0C8599', '#FFFFFF'];
const HL_COLORS = ['#FFE066', '#B2F2BB', '#FCC2D7', '#A5D8FF', '#FFD8A8', '#D0BFFF'];
const PEN_SIZES = [1.6, 2.6, 4, 6.5];
const HL_SIZES = [14, 22, 34];
const RED_SIZES = [2.2, 3.2, 4.8];
const ERASER_SIZES = [10, 20, 44];
const TEXT_SIZES = [{ v: 18, l: '작게' }, { v: 26, l: '보통' }, { v: 36, l: '크게' }, { v: 52, l: '제목' }];
const STAMPS = [
  { k: null, l: '펜', ic: 'pen-line' },
  { k: 'o', l: '정답', g: '○' },
  { k: 'check', l: '체크', g: '✓' },
  { k: 'x', l: '오답', g: '✕' },
  { k: 'slash', l: '빗금', g: '／' },
  { k: 'tri', l: '부분', g: '△' },
  { k: 'star', l: '중요', g: '☆' },
  { k: 'score', l: '점수', g: '100' },
];
const SHAPES = [
  { k: 'line', ic: 'minus', l: '직선' },
  { k: 'arrow', ic: 'move-right', l: '화살표' },
  { k: 'rect', ic: 'square', l: '사각형' },
  { k: 'ellipse', ic: 'circle', l: '원' },
  { k: 'triangle', ic: 'triangle', l: '삼각형' },
  { k: 'axes', ic: 'plus', l: '좌표축' },
];
const TOOL_DEFS = [
  { k: 'pen', ic: 'pen-line', l: '펜' },
  { k: 'hl', ic: 'highlighter', l: '형광펜' },
  { k: 'red', ic: 'pen-tool', l: '빨간펜 · 채점' },
  { k: 'eraser', ic: 'eraser', l: '지우개' },
  { k: 'lasso', ic: 'lasso', l: '올가미 선택' },
  { k: 'text', ic: 'type', l: '글자 입력' },
  { k: 'memo', ic: 'sticky-note', l: '메모' },
  { k: 'shape', ic: 'shapes', l: '도형' },
];

const P = Editor.prototype;

P.buildChrome = function () {
  const top = this.el.querySelector('.ed-top');
  top.innerHTML = `
    <div class="ed-left">
      <button class="icon-btn ed-back" aria-label="뒤로">${icon('arrow-left', 23)}</button>
      <button class="ed-title"><span class="t"></span><span class="save-state"></span></button>
    </div>
    <div class="dock" role="toolbar">
      ${TOOL_DEFS.map((t) => `<button class="tool t-${t.k}" data-tool="${t.k}" aria-label="${t.l}" title="${t.l}">${icon(t.ic, 23)}${t.k === 'red' ? '<i class="red-dot"></i>' : ''}</button>`).join('')}
      <span class="dock-sep"></span>
      <button class="tool t-img" aria-label="사진 넣기" title="사진 넣기">${icon('image-plus', 23)}</button>
    </div>
    <div class="ed-right">
      <button class="icon-btn ed-undo" aria-label="실행 취소" title="실행 취소">${icon('undo-2', 22)}</button>
      <button class="icon-btn ed-redo" aria-label="다시 실행" title="다시 실행">${icon('redo-2', 22)}</button>
      <span class="dock-sep"></span>
      <button class="icon-btn ed-pages" aria-label="페이지" title="페이지 목록">${icon('files', 22)}</button>
      <button class="icon-btn ed-more" aria-label="더보기" title="더보기">${icon('ellipsis', 22)}</button>
    </div>`;
  top.querySelector('.t').textContent = this.note.title;
  top.querySelector('.ed-back').onclick = () => this.close();
  top.querySelector('.ed-title').onclick = async () => {
    const v = await promptDlg('노트 이름', this.note.title, { okLabel: '변경' });
    if (v) { this.note.title = v; top.querySelector('.t').textContent = v; this.markDirty(); }
  };
  top.querySelectorAll('[data-tool]').forEach((b) => (b.onclick = () => this.setTool(b.dataset.tool)));
  top.querySelector('.t-img').onclick = async () => {
    const files = await store.pickFiles('image', true);
    if (files && files.length) this.insertImages(files);
  };
  top.querySelector('.ed-undo').onclick = () => this.undo();
  top.querySelector('.ed-redo').onclick = () => this.redo();
  top.querySelector('.ed-pages').onclick = () => this.togglePagesPanel();
  top.querySelector('.ed-more').onclick = (e) => this.openMoreMenu(e.currentTarget);
  this.optsEl = this.el.querySelector('.ed-opts');
  this.setTool(this.tool, true);
  this.updateUndoBtns();
};

P.setTool = function (t, silent) {
  if (this.memorize) this.setMemorize(false);
  if (t !== 'text') this.endTextEdit();
  if (this.tool === t && !silent) {
    // 같은 도구를 다시 누르면 옵션바 접기/펴기
    this.optsHidden = !this.optsHidden;
  } else this.optsHidden = false;
  this.tool = t;
  if (t !== 'red') this.tools.red.stamp = null;
  this.el.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  this.el.className = this.el.className.replace(/\btool-\w+/g, '').trim() + ' tool-' + t;
  if (t !== 'lasso') this.clearSelection();
  this.renderOptions();
};

function swatches(colors, cur, extra = '') {
  return colors.map((c) => `<button class="sw ${c.toLowerCase() === String(cur).toLowerCase() ? 'on' : ''} ${c === '#FFFFFF' ? 'white' : ''}" data-c="${c}" style="--c:${c}" aria-label="색 ${c}"></button>`).join('') + extra;
}
function sizeDots(sizes, cur, scale = 1, color = '#1F2328') {
  return sizes.map((s) => `<button class="sz ${Math.abs(s - cur) < 0.01 ? 'on' : ''}" data-s="${s}"><i style="width:${Math.max(4, Math.min(26, s * scale))}px;height:${Math.max(4, Math.min(26, s * scale))}px;background:${color}"></i></button>`).join('');
}

P.renderOptions = function () {
  const T = this.tools;
  const o = this.optsEl;
  const t = this.tool;
  o.parentElement.classList.toggle('hidden', !!this.optsHidden);
  const customs = this.settings.customColors || [];
  const customBtn = `<label class="sw custom" title="다른 색"><input type="color" class="cpick">${icon('plus', 16)}</label>`;
  let html = '';
  if (t === 'pen') {
    html = `<div class="seg pen-st">${[['ball', '볼펜'], ['fountain', '만년필'], ['pencil', '연필']].map(([k, l]) => `<button data-st="${k}" class="${T.pen.st === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="osep"></span><div class="sws">${swatches(PEN_COLORS.concat(customs), T.pen.c, customBtn)}</div>
      <span class="osep"></span><div class="szs">${sizeDots(PEN_SIZES, T.pen.w, 2.6, T.pen.c === '#FFFFFF' ? '#999' : T.pen.c)}</div>
      <input class="slider" type="range" min="0.8" max="14" step="0.2" value="${T.pen.w}" aria-label="굵기"><span class="sz-val">${T.pen.w.toFixed(1)}</span>`;
  } else if (t === 'hl') {
    html = `<div class="sws">${swatches(HL_COLORS, T.hl.c)}</div>
      <span class="osep"></span><div class="szs">${sizeDots(HL_SIZES, T.hl.w, 0.7, T.hl.c)}</div>
      <span class="osep"></span><button class="chip ${T.hl.straight ? 'on' : ''}" data-act="straight">${icon('minus', 16)}직선 긋기</button>`;
  } else if (t === 'red') {
    html = `<div class="seg stamps">${STAMPS.map((s) => `<button data-stamp="${s.k ?? ''}" class="${(T.red.stamp ?? null) === s.k ? 'on' : ''}" title="${s.l}">${s.ic ? icon(s.ic, 17) : `<b class="g ${s.k}">${s.g}</b>`}<small>${s.l}</small></button>`).join('')}</div>
      <span class="osep"></span>${T.red.stamp
        ? `<div class="seg">${[[28, '작게'], [40, '보통'], [58, '크게']].map(([v, l]) => `<button data-ss="${v}" class="${T.red.stampSize === v ? 'on' : ''}">${l}</button>`).join('')}</div>`
        : `<div class="szs">${sizeDots(RED_SIZES, T.red.w, 3, RED)}</div>`}
      <span class="hint">${T.red.stamp ? '채점할 곳을 탭하세요' : '진짜 빨간 볼펜처럼 · 펜을 멈추면 직선'}</span>`;
  } else if (t === 'eraser') {
    html = `<div class="seg">${[['stroke', '획 지우개'], ['pixel', '부분 지우개']].map(([k, l]) => `<button data-em="${k}" class="${T.eraser.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="osep"></span><div class="szs">${sizeDots(ERASER_SIZES, T.eraser.w, 0.55, '#ADB5BD')}</div>
      <span class="osep"></span><button class="chip ${T.eraser.hlOnly ? 'on' : ''}" data-act="hlonly">${icon('highlighter', 16)}형광펜만</button>
      <button class="chip danger" data-act="clearpage">${icon('trash-2', 16)}이 페이지 필기 모두 지우기</button>`;
  } else if (t === 'lasso') {
    html = `<span class="hint">${icon('lasso', 16)} 둘러싸서 선택 · 탭하면 사진/글상자 선택 · 선택 후 끌어서 이동</span>
      ${this.clip ? `<span class="osep"></span><button class="chip" data-act="paste">${icon('clipboard-paste', 16)}붙여넣기</button>` : ''}`;
  } else if (t === 'text') {
    html = `<div class="seg">${TEXT_SIZES.map((s) => `<button data-fs="${s.v}" class="${T.text.fs === s.v ? 'on' : ''}">${s.l}</button>`).join('')}</div>
      <span class="osep"></span><div class="sws">${swatches(PEN_COLORS.slice(0, 8), T.text.c)}</div>
      <span class="osep"></span><button class="chip ${T.text.b ? 'on' : ''}" data-act="bold">${icon('bold', 16)}굵게</button>
      <button class="chip ${T.text.bgc ? 'on' : ''}" data-act="tbg">${icon('square', 16)}배경</button>
      <span class="hint">페이지를 탭해서 글자 입력</span>`;
  } else if (t === 'memo') {
    html = `<div class="sws">${Object.entries(MEMO_COLORS).map(([k, c]) => `<button class="sw ${T.memo.color === k ? 'on' : ''}" data-mc="${k}" style="--c:${c}"></button>`).join('')}</div>
      <span class="hint">${icon('sticky-note', 16)} 페이지를 탭해서 메모 붙이기 · 글자/펜 모두 가능</span>`;
  } else if (t === 'shape') {
    html = `<div class="seg">${SHAPES.map((s) => `<button data-sk="${s.k}" class="${T.shape.kind === s.k ? 'on' : ''}" title="${s.l}">${icon(s.ic, 18)}</button>`).join('')}</div>
      <span class="osep"></span><div class="sws">${swatches(PEN_COLORS.slice(0, 8), T.shape.c)}</div>
      <span class="osep"></span><div class="szs">${sizeDots(PEN_SIZES, T.shape.w, 2.6, T.shape.c)}</div>
      <button class="chip ${T.shape.dash ? 'on' : ''}" data-act="dash">점선</button>`;
  }
  o.innerHTML = html;
  o.dataset.tool = t;
  const cur = T[t];
  const save = () => { this.saveToolSettings(); this.renderOptions(); };
  o.querySelectorAll('[data-st]').forEach((b) => (b.onclick = () => { T.pen.st = b.dataset.st; save(); }));
  o.querySelectorAll('.sw[data-c]').forEach((b) => (b.onclick = () => {
    if (t === 'text' && this.styleActiveText({ c: b.dataset.c })) { T.text.c = b.dataset.c; return save(); }
    cur.c = b.dataset.c; save();
  }));
  const cp = o.querySelector('.cpick');
  if (cp) {
    cp.value = cur.c && cur.c[0] === '#' && cur.c.length === 7 ? cur.c : '#1f2328';
    cp.onchange = () => {
      const c = cp.value.toUpperCase();
      cur.c = c;
      const list = (this.settings.customColors || []).filter((x) => x !== c);
      if (!PEN_COLORS.includes(c)) list.unshift(c);
      this.settings.customColors = list.slice(0, 4);
      save();
    };
  }
  o.querySelectorAll('[data-s]').forEach((b) => (b.onclick = () => { cur.w = +b.dataset.s; save(); }));
  const sl = o.querySelector('.slider');
  if (sl) {
    sl.oninput = () => { cur.w = +sl.value; o.querySelector('.sz-val').textContent = cur.w.toFixed(1); o.querySelectorAll('.sz').forEach((b) => b.classList.toggle('on', Math.abs(+b.dataset.s - cur.w) < 0.01)); };
    sl.onchange = () => this.saveToolSettings();
  }
  o.querySelectorAll('[data-stamp]').forEach((b) => (b.onclick = () => { T.red.stamp = b.dataset.stamp || null; this.renderOptions(); }));
  o.querySelectorAll('[data-ss]').forEach((b) => (b.onclick = () => { T.red.stampSize = +b.dataset.ss; save(); }));
  o.querySelectorAll('[data-em]').forEach((b) => (b.onclick = () => { T.eraser.mode = b.dataset.em; save(); }));
  o.querySelectorAll('[data-fs]').forEach((b) => (b.onclick = () => { T.text.fs = +b.dataset.fs; this.styleActiveText({ fs: T.text.fs }); save(); }));
  o.querySelectorAll('[data-mc]').forEach((b) => (b.onclick = () => { T.memo.color = b.dataset.mc; save(); }));
  o.querySelectorAll('[data-sk]').forEach((b) => (b.onclick = () => { T.shape.kind = b.dataset.sk; save(); }));
  o.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => {
    const a = b.dataset.act;
    if (a === 'straight') { T.hl.straight = !T.hl.straight; save(); }
    if (a === 'hlonly') { T.eraser.hlOnly = !T.eraser.hlOnly; save(); }
    if (a === 'dash') { T.shape.dash = !T.shape.dash; save(); }
    if (a === 'bold') { T.text.b = !T.text.b; this.styleActiveText({ b: T.text.b }); save(); }
    if (a === 'tbg') { T.text.bgc = T.text.bgc ? null : '#FFF3BF'; this.styleActiveText({ bgc: T.text.bgc }); save(); }
    if (a === 'paste') this.paste();
    if (a === 'clearpage') this.clearCurrentPage();
  }));
  // 글자 편집 중에는 옵션바 눌러도 포커스 유지
  o.onpointerdown = (e) => { if (this.textEdit && !e.target.closest('input')) e.preventDefault(); };
};

P.showTextOptions = function () { if (this.tool !== 'text') this.setTool('text', true); };

P.clearCurrentPage = async function () {
  const L = this.lay[this.currentPageIndex()];
  if (!L || (!L.page.strokes.length)) return toast('지울 필기가 없어요');
  if (!(await confirmDlg('필기 모두 지우기', `${this.currentPageIndex() + 1}쪽의 펜·형광펜 필기를 모두 지울까요? (실행 취소로 되돌릴 수 있어요)`, '지우기', true))) return;
  this.commit(() => { L.page.strokes = []; });
};

P.updateUndoBtns = function () {
  const u = this.el.querySelector('.ed-undo'), r = this.el.querySelector('.ed-redo');
  if (u) u.disabled = !this.undoStack.length;
  if (r) r.disabled = !this.redoStack.length;
  this.setSaveState('dirty');
};

P.setSaveState = function (st) {
  const el = this.el.querySelector('.save-state');
  if (!el) return;
  if (st === 'dirty' && this.dirty) { el.textContent = '저장 중…'; el.className = 'save-state'; }
  else if (st === 'saved') { el.textContent = '저장됨'; el.className = 'save-state ok'; }
  else if (st === 'error') { el.textContent = '저장 실패'; el.className = 'save-state err'; }
};

P.updateStatus = function () {
  const i = this.currentPageIndex();
  const pb = this.el.querySelector('.st-page');
  const txt = `${i + 1} / ${this.pages.length}`;
  if (pb.textContent !== txt) pb.textContent = txt;
  const z = Math.round((this.s / this.fitS) * 100) + '%';
  const zb = this.el.querySelector('.st-zoom');
  if (zb.textContent !== z) zb.textContent = z;
};

// ───────────── 선택 메뉴 ─────────────
P.showSelMenu = function () {
  const sel = this.sel;
  const m = this.selMenu;
  if (!sel) return m.classList.add('hidden');
  const { strokes, objs } = this.selectedItems();
  const single = objs.length === 1 && !strokes.length ? objs[0] : null;
  let html = '';
  if (sel.lockedOnly) {
    html = `<span class="sm-note">${icon('lock', 16)} 고정된 사진</span><button data-a="unlock">${icon('lock-open', 18)}<span>고정 해제</span></button>`;
  } else {
    if (single && single.type === 'image') {
      html += `<button data-a="lock" class="accent">${icon('lock', 18)}<span>고정</span></button><button data-a="rotate">${icon('rotate-cw', 18)}<span>회전</span></button><button data-a="front">${icon('arrow-up-down', 18)}<span>순서</span></button>`;
    }
    if (single && single.type === 'text') html += `<button data-a="edit">${icon('square-pen', 18)}<span>편집</span></button>`;
    html += `<button data-a="cut">${icon('scissors', 18)}<span>잘라내기</span></button><button data-a="copy">${icon('copy', 18)}<span>복사</span></button><button data-a="dup">${icon('list-plus', 18)}<span>복제</span></button>`;
    if (strokes.some((s) => s.t !== 'hl') || objs.some((o) => o.type === 'text')) {
      html += `<span class="sm-sep"></span>${PEN_COLORS.slice(0, 6).map((c) => `<button class="sm-sw" data-color="${c}" style="--c:${c}" aria-label="색 바꾸기"></button>`).join('')}`;
    }
    html += `<span class="sm-sep"></span><button data-a="del" class="danger">${icon('trash-2', 18)}<span>삭제</span></button>`;
  }
  m.innerHTML = html;
  m.classList.remove('hidden');
  m.onpointerdown = (e) => e.stopPropagation();
  m.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => {
    const a = b.dataset.a;
    if (a === 'del') this.deleteSelection();
    if (a === 'copy') this.copySelection(false);
    if (a === 'cut') this.copySelection(true);
    if (a === 'dup') this.duplicateSelection();
    if (a === 'lock') { this.updateSelectedObj({ locked: true }); this.clearSelection(); toast('사진을 고정했어요 · 이제 펜으로 써도 움직이지 않아요'); }
    if (a === 'unlock') {
      const id = [...sel.objs][0];
      this.commit(() => { sel.page.objects = sel.page.objects.map((o) => (o.id === id ? Object.assign({}, o, { locked: false }) : o)); });
      this.select(sel.L, new Set(), new Set([id]));
    }
    if (a === 'rotate') this.updateSelectedObj((o) => ({ rot: ((o.rot || 0) + 90) % 360, w: o.h, h: o.w, x: o.x + (o.w - o.h) / 2, y: o.y + (o.h - o.w) / 2 }));
    if (a === 'front') {
      const id = single.id;
      const arr = sel.page.objects;
      const isTop = arr[arr.length - 1].id === id;
      this.commit(() => {
        const me = arr.find((o) => o.id === id);
        const rest = arr.filter((o) => o.id !== id);
        sel.page.objects = isTop ? [me, ...rest] : [...rest, me];
      });
      toast(isTop ? '맨 뒤로 보냈어요' : '맨 앞으로 가져왔어요');
    }
    if (a === 'edit') { const o = single; this.clearSelection(); this.setTool('text'); this.editText(o); return; }
    if (this.sel) this.showSelMenu();
  }));
  m.querySelectorAll('[data-color]').forEach((b) => (b.onclick = () => this.recolorSelection(b.dataset.color)));
  this.positionSelMenu();
};

P.positionSelMenu = function () {
  const sel = this.sel;
  const m = this.selMenu;
  if (!sel || m.classList.contains('hidden') || !sel.box) return;
  const L = sel.L;
  const [x0, y0, x1, y1] = sel.box;
  const sx0 = this.ox + (L.x + x0) * this.s, sx1 = this.ox + (L.x + x1) * this.s;
  const sy0 = this.oy + (L.y + y0) * this.s, sy1 = this.oy + (L.y + y1) * this.s;
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = (sx0 + sx1) / 2 - mw / 2 + this.vpLeft;
  left = Math.max(8, Math.min(window.innerWidth - mw - 8, left));
  let top = sy0 - mh - 16 + this.vpTop;
  if (top < this.vpTop + 60) top = Math.min(window.innerHeight - mh - 12, sy1 + 22 + this.vpTop);
  m.style.left = left + 'px';
  m.style.top = top + 'px';
};

// ───────────── 페이지 관리 ─────────────
P.addPage = function (afterIdx, template, scroll) {
  const prev = this.pages[afterIdx] || this.pages[this.pages.length - 1];
  const type = template || (prev && prev.bg.type !== 'pdf' ? prev.bg.type : 'lined');
  const color = prev && prev.bg.type !== 'pdf' ? prev.bg.color : '#FFFFFF';
  const p = newPage(type, color);
  this.commit(() => { const arr = this.pages.slice(); arr.splice(afterIdx + 1, 0, p); this.note.pages = arr; }, { relayout: true });
  if (scroll) this.goToPage(afterIdx + 1);
  toast(`${afterIdx + 2}쪽을 추가했어요`);
};

P.insertPdf = async function (afterIdx) {
  const files = await store.pickFiles('pdf', false);
  if (!files || !files.length) return;
  const f = files[0];
  const b = busy('PDF 불러오는 중…');
  try {
    const sizes = await pdfPageSizes(f.path);
    this.addedBlobs = (this.addedBlobs || []).concat(f.path);
    const pages = sizes.map((sz, i) => ({ id: Math.random().toString(36).slice(2, 10), w: PAGE_W, h: Math.round((PAGE_W * sz.h) / sz.w), bg: { type: 'pdf', src: f.path, n: i + 1, color: '#FFFFFF' }, strokes: [], objects: [] }));
    this.commit(() => { const arr = this.pages.slice(); arr.splice(afterIdx + 1, 0, ...pages); this.note.pages = arr; }, { relayout: true });
    this.goToPage(afterIdx + 1);
    toast(`PDF ${pages.length}쪽을 넣었어요`);
  } catch (e) {
    console.error(e);
    toast('PDF를 열 수 없어요 (암호가 걸렸거나 손상된 파일)', 3500);
  } finally { b.close(); }
};

P.pageOps = function (i, anchor) {
  const p = this.pages[i];
  const items = [
    { icon: 'plus', label: '뒤에 새 페이지', onClick: () => this.addPage(i, null, true) },
    { icon: 'file-up', label: '뒤에 PDF 넣기', onClick: () => this.insertPdf(i) },
    { icon: 'copy', label: '페이지 복제', onClick: () => this.commit(() => { const arr = this.pages.slice(); arr.splice(i + 1, 0, JSON.parse(JSON.stringify(Object.assign({}, p, { id: Math.random().toString(36).slice(2, 10) })))); this.note.pages = arr; }, { relayout: true }) },
    { icon: 'move-up', label: '위로 이동', onClick: () => this.movePage(i, -1) },
    { icon: 'move-down', label: '아래로 이동', onClick: () => this.movePage(i, 1) },
  ];
  if (p.bg.type !== 'pdf') items.push({ icon: 'grid-3x3', label: '종이 양식 바꾸기', onClick: () => this.chooseTemplate(i) });
  items.push('-', { icon: 'trash-2', label: '페이지 삭제', danger: true, onClick: () => this.deletePage(i) });
  popMenu(anchor, items);
};

P.movePage = function (i, d) {
  const j = i + d;
  if (j < 0 || j >= this.pages.length) return;
  this.commit(() => { const arr = this.pages.slice(); [arr[i], arr[j]] = [arr[j], arr[i]]; this.note.pages = arr; }, { relayout: true });
};

P.deletePage = async function (i) {
  if (this.pages.length <= 1) return toast('마지막 한 장은 지울 수 없어요');
  const p = this.pages[i];
  if ((p.strokes.length || p.objects.length) && !(await confirmDlg('페이지 삭제', `${i + 1}쪽을 삭제할까요? (실행 취소로 되돌릴 수 있어요)`, '삭제', true))) return;
  this.clearSelection();
  this.commit(() => { this.note.pages = this.pages.filter((x) => x !== p); }, { relayout: true });
};

P.chooseTemplate = function (i) {
  const p = this.pages[i];
  const body = h(`<div><div class="tpl-grid">${TEMPLATES.map((t) => `<button class="tpl ${p.bg.type === t.id ? 'on' : ''}" data-t="${t.id}"><canvas width="120" height="170"></canvas><span>${t.name}</span></button>`).join('')}</div>
    <div class="paper-row"><span>종이 색</span>${PAPERS.map((x) => `<button class="sw ${p.bg.color === x.c ? 'on' : ''} ${x.c === '#FFFFFF' ? 'white' : ''}" data-pc="${x.c}" style="--c:${x.c}" title="${x.name}"></button>`).join('')}</div></div>`);
  let type = p.bg.type, color = p.bg.color;
  const paint = () => drawTplPreviews(body, color);
  paint();
  body.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { type = b.dataset.t; body.querySelectorAll('[data-t]').forEach((x) => x.classList.toggle('on', x === b)); }));
  body.querySelectorAll('[data-pc]').forEach((b) => (b.onclick = () => { color = b.dataset.pc; body.querySelectorAll('[data-pc]').forEach((x) => x.classList.toggle('on', x === b)); paint(); }));
  modal({
    title: '종이 양식', body, wide: true,
    actions: [
      { label: '취소' },
      { label: '모든 페이지에 적용', onClick: () => { this.commit(() => { for (const q of this.pages) if (q.bg.type !== 'pdf') q.bg = { type, color }; }); } },
      { label: '이 페이지에 적용', kind: 'primary', onClick: () => { this.commit(() => { p.bg = { type, color }; }); } },
    ],
  });
};

export function drawTplPreviews(root, color) {
  root.querySelectorAll('.tpl').forEach((b) => {
    const cv = b.querySelector('canvas');
    const ctx = cv.getContext('2d');
    const pg = { w: 1000, h: 1414, bg: { type: b.dataset.t, color } };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(0.12, 0, 0, 0.12, 0, 0);
    ctx.fillStyle = color; ctx.fillRect(0, 0, 1000, 1414);
    import('./render.js').then(({ drawTemplate }) => drawTemplate(ctx, pg, 0.12));
  });
}

// ── 페이지 목록 패널 ──
const thumbCache = new WeakMap();
P.togglePagesPanel = function () {
  if (this.pagesPanelOpen) return this.closePagesPanel();
  this.pagesPanelOpen = true;
  const panel = h(`<aside class="pages-panel"><div class="pp-head"><b>페이지</b><span class="pp-count"></span>
      <button class="chip" data-a="add">${icon('plus', 16)}추가</button><button class="chip" data-a="pdf">${icon('file-up', 16)}PDF</button>
      <button class="icon-btn pp-x" aria-label="닫기">${icon('x', 20)}</button></div><div class="pp-list"></div></aside>`);
  this.el.appendChild(panel);
  this.pagesPanel = panel;
  requestAnimationFrame(() => panel.classList.add('in'));
  panel.querySelector('.pp-x').onclick = () => this.closePagesPanel();
  panel.querySelector('[data-a="add"]').onclick = () => this.addPage(this.currentPageIndex(), null, true);
  panel.querySelector('[data-a="pdf"]').onclick = () => this.insertPdf(this.currentPageIndex());
  this.popPanel = pushLayer(() => this.closePagesPanel(true));
  this.refreshPagesPanel();
};
P.closePagesPanel = function (fromBack) {
  if (!this.pagesPanelOpen) return;
  this.pagesPanelOpen = false;
  if (!fromBack && this.popPanel) this.popPanel();
  const p = this.pagesPanel;
  p.classList.remove('in');
  setTimeout(() => p.remove(), 200);
};
P.refreshPagesPanel = function () {
  if (!this.pagesPanelOpen) return;
  clearTimeout(this.ppTimer);
  this.ppTimer = setTimeout(() => this._refreshPages(), 120);
};
P._refreshPages = function () {
  const list = this.pagesPanel.querySelector('.pp-list');
  this.pagesPanel.querySelector('.pp-count').textContent = this.pages.length + '쪽';
  const cur = this.currentPageIndex();
  list.innerHTML = '';
  this.pages.forEach((p, i) => {
    const item = h(`<div class="pp-item ${i === cur ? 'cur' : ''}"><div class="pp-thumb" style="aspect-ratio:${p.w}/${p.h}"><img alt=""></div>
      <div class="pp-foot"><span>${i + 1}</span><button class="icon-btn sm" aria-label="페이지 메뉴">${icon('ellipsis', 18)}</button></div></div>`);
    item.querySelector('.pp-thumb').onclick = () => { this.goToPage(i); if (window.innerWidth < 900) this.closePagesPanel(); else setTimeout(() => this.refreshPagesPanel(), 300); };
    item.querySelector('button').onclick = (e) => this.pageOps(i, e.currentTarget);
    list.appendChild(item);
    const img = item.querySelector('img');
    const c = thumbCache.get(p);
    if (c && c.s === p.strokes && c.o === p.objects && c.b === p.bg) img.src = c.url;
    else {
      renderPageCanvas(p, 220, { streamline: this.streamline }).then((cv) => {
        const url = cv.toDataURL('image/jpeg', 0.8);
        thumbCache.set(p, { s: p.strokes, o: p.objects, b: p.bg, url });
        img.src = url;
      });
    }
  });
  const curEl = list.children[cur];
  if (curEl) curEl.scrollIntoView({ block: 'nearest' });
};

// ───────────── 더보기 메뉴 ─────────────
P.openMoreMenu = function (anchor) {
  const s = this.settings;
  popMenu(anchor, [
    { header: '페이지' },
    { icon: 'file-plus-2', label: '새 페이지 추가', onClick: () => this.addPage(this.currentPageIndex(), null, true) },
    { icon: 'file-up', label: 'PDF 페이지 넣기', onClick: () => this.insertPdf(this.currentPageIndex()) },
    { icon: 'image-plus', label: '사진 넣기', onClick: async () => { const f = await store.pickFiles('image', true); if (f && f.length) this.insertImages(f); } },
    { icon: 'grid-3x3', label: '종이 양식 바꾸기', onClick: () => { const i = this.currentPageIndex(); if (this.pages[i].bg.type === 'pdf') toast('PDF 페이지는 양식을 바꿀 수 없어요'); else this.chooseTemplate(i); } },
    { header: '공부' },
    { icon: 'eye-off', label: '암기 모드 (형광펜 가리기)', checked: this.memorize, onClick: () => this.setMemorize(!this.memorize) },
    { icon: 'timer', label: '공부 타이머', checked: !!this.timerEl, onClick: () => this.toggleTimer() },
    { header: '설정' },
    { icon: 'hand', label: '손가락으로도 쓰기', checked: this.fingerDraws(), onClick: () => { store.setSetting('penOnly', this.fingerDraws() ? 'on' : 'off'); toast(this.fingerDraws() ? '손가락으로도 쓸 수 있어요' : 'S펜으로만 써요 · 손가락은 화면 이동'); } },
    { icon: 'spline', label: '필압 (세게 누르면 굵게)', checked: s.pressure !== false, onClick: () => { store.setSetting('pressure', s.pressure === false); } },
    { icon: 'move-right', label: '펜 멈추면 직선으로', checked: s.holdToLine !== false, onClick: () => { store.setSetting('holdToLine', s.holdToLine === false); } },
    { icon: this.fullscreen ? 'minimize' : 'maximize', label: this.fullscreen ? '전체 화면 끄기' : '전체 화면', onClick: () => { this.fullscreen = !this.fullscreen; store.native.fullscreen(this.fullscreen); if (!store.isNative) { this.fullscreen ? document.documentElement.requestFullscreen?.() : document.exitFullscreen?.(); } } },
    { header: '내보내기' },
    { icon: 'download', label: 'PDF로 저장', onClick: () => this.exportPdf(false) },
    { icon: 'share-2', label: 'PDF로 공유', onClick: () => this.exportPdf(true) },
    { icon: 'image-plus', label: '이 페이지 사진으로 저장', onClick: () => this.exportPagePng() },
  ]);
};

// ───────────── 내보내기 ─────────────
P.exportPdf = async function (share) {
  this.endTextEdit();
  const { PDFDocument, BlendMode } = window.PDFLib;
  const b = busy('PDF 만드는 중…');
  try {
    const out = await PDFDocument.create();
    out.setTitle(this.note.title);
    out.setProducer('NoteIt');
    const srcDocs = new Map();
    const W = 1600;
    for (let i = 0; i < this.pages.length; i++) {
      b.set(`PDF 만드는 중… ${i + 1} / ${this.pages.length}`);
      const p = this.pages[i];
      const hasContent = p.strokes.length || p.objects.length;
      let done = false;
      if (p.bg.type === 'pdf') {
        try {
          if (!srcDocs.has(p.bg.src)) srcDocs.set(p.bg.src, await PDFDocument.load(await pdfBytes(p.bg.src), { ignoreEncryption: true }));
          const [cp] = await out.copyPages(srcDocs.get(p.bg.src), [p.bg.n - 1]);
          const rot = ((cp.getRotation().angle % 360) + 360) % 360;
          if (rot === 0) {
            out.addPage(cp);
            const { width, height } = cp.getSize();
            const mb = cp.getMediaBox();
            if (hasContent) {
              for (const layer of ['images', 'hl', 'ink']) {
                if (layer === 'images' && !p.objects.some((o) => o.type === 'image')) continue;
                if (layer === 'hl' && !p.strokes.some((s) => s.t === 'hl')) continue;
                const cv = await renderPageCanvas(p, W, { layer, streamline: this.streamline, transparent: true });
                const png = await out.embedPng(await canvasBytes(cv, 'image/png'));
                cp.drawImage(png, { x: mb.x, y: mb.y, width, height, blendMode: layer === 'hl' ? BlendMode.Multiply : BlendMode.Normal });
              }
            }
            done = true;
          }
        } catch (e) { console.warn('pdf page copy failed, rasterizing', e); }
      }
      if (!done) {
        const pw = 595.28, ph = (595.28 * p.h) / p.w;
        const page = out.addPage([pw, ph]);
        const cv = await renderPageCanvas(p, W, { streamline: this.streamline });
        const jpg = await out.embedJpg(await canvasBytes(cv, 'image/jpeg', 0.92));
        page.drawImage(jpg, { x: 0, y: 0, width: pw, height: ph });
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    b.set('저장하는 중…');
    const bytes = await out.save();
    const r = await store.exportBytes(bytes, safeName(this.note.title) + '.pdf', 'application/pdf', share);
    b.close();
    if (r && r.ok) toast(share ? '공유할 앱을 골라 주세요' : `저장했어요 · ${r.where}`, 3500);
    else toast('저장하지 못했어요' + (r && r.error ? ': ' + r.error : ''), 3500);
  } catch (e) {
    b.close();
    console.error(e);
    toast('PDF를 만들지 못했어요: ' + e.message, 4000);
  }
};

P.exportPagePng = async function () {
  const i = this.currentPageIndex();
  const b = busy('사진으로 저장하는 중…');
  try {
    const cv = await renderPageCanvas(this.pages[i], 2000, { streamline: this.streamline });
    const r = await store.exportBytes(await canvasBytes(cv, 'image/png'), `${safeName(this.note.title)}-${i + 1}쪽.png`, 'image/png', false);
    b.close();
    toast(r && r.ok ? `저장했어요 · ${r.where}` : '저장하지 못했어요', 3500);
  } catch (e) { b.close(); toast('저장하지 못했어요'); }
};

function canvasBytes(cv, type, q) {
  return new Promise((res, rej) => cv.toBlob((bl) => (bl ? bl.arrayBuffer().then((a) => res(new Uint8Array(a))) : rej(new Error('이미지 변환 실패'))), type, q));
}
function safeName(s) { return (String(s || '노트').replace(/[\\/:*?"<>|#&'%]+/g, ' ').trim() || '노트').slice(0, 60); }

// ───────────── 공부 타이머 ─────────────
P.toggleTimer = function () {
  if (this.timerEl) return this.stopTimer();
  const el = h(`<div class="timer"><div class="tm-modes"><button data-m="up" class="on">스톱워치</button><button data-m="25">25분</button><button data-m="50">50분</button></div>
    <div class="tm-row"><span class="tm-time">00:00</span><button class="icon-btn tm-go" aria-label="시작">${icon('play', 20)}</button><button class="icon-btn tm-reset" aria-label="처음부터">${icon('refresh-ccw', 18)}</button><button class="icon-btn tm-x" aria-label="닫기">${icon('x', 18)}</button></div></div>`);
  this.vp.appendChild(el);
  this.timerEl = el;
  let mode = 'up', running = false, acc = 0, start = 0, tick = null;
  const total = () => (mode === 'up' ? 0 : +mode * 60000);
  const elapsed = () => acc + (running ? Date.now() - start : 0);
  const show = () => {
    let ms = mode === 'up' ? elapsed() : Math.max(0, total() - elapsed());
    const s = Math.floor(ms / 1000);
    const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    el.querySelector('.tm-time').textContent = (hh ? hh + ':' : '') + String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
    if (mode !== 'up' && running && ms <= 0) {
      pause();
      toast('⏰ 시간이 다 됐어요! 잠깐 쉬어요', 5000);
      if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 300]);
    }
  };
  const pause = () => { if (!running) return; acc = elapsed(); running = false; clearInterval(tick); el.querySelector('.tm-go').innerHTML = icon('play', 20); el.classList.remove('run'); store.native.keepAwake(false); };
  const go = () => { if (running) return pause(); start = Date.now(); running = true; tick = setInterval(show, 250); el.querySelector('.tm-go').innerHTML = icon('pause', 20); el.classList.add('run'); store.native.keepAwake(true); };
  el.querySelector('.tm-go').onclick = go;
  el.querySelector('.tm-reset').onclick = () => { pause(); acc = 0; show(); };
  el.querySelector('.tm-x').onclick = () => this.stopTimer();
  el.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { pause(); acc = 0; mode = b.dataset.m; el.querySelectorAll('[data-m]').forEach((x) => x.classList.toggle('on', x === b)); show(); }));
  this.stopTimer = () => { pause(); clearInterval(tick); el.remove(); this.timerEl = null; this.stopTimer = null; };
  show();
};

export { esc, objSize, RED };
