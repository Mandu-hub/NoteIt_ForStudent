// 공용 UI: 아이콘, 토스트, 대화상자, 팝업 메뉴
import { ICONS } from './icons-data.js';

export function icon(name, size = 22, extra = '') {
  return `<svg class="ic ${extra}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer = null;
export function toast(msg, ms = 2200) {
  let el = document.getElementById('toast');
  if (!el) { el = h('<div id="toast" role="status"></div>'); document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

export function busy(msg) {
  const el = h(`<div class="busy"><div class="busy-card"><div class="spinner"></div><div class="busy-msg">${esc(msg)}</div></div></div>`);
  document.body.appendChild(el);
  return {
    set(m) { el.querySelector('.busy-msg').textContent = m; },
    close() { el.remove(); },
  };
}

// 뒤로가기 버튼이 가장 위의 창을 닫도록 스택 관리
const layers = [];
export function pushLayer(close) { layers.push(close); return () => { const i = layers.indexOf(close); if (i >= 0) layers.splice(i, 1); }; }
export function closeTopLayer() {
  const f = layers.pop();
  if (f) { f(); return true; }
  return false;
}

/** 모달 대화상자. build(body, close) 로 내용 구성 */
export function modal({ title, body, actions = [], wide = false, onClose }) {
  const el = h(`<div class="modal-bg"><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    ${title ? `<div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn m-x" aria-label="닫기">${icon('x', 20)}</button></div>` : ''}
    <div class="modal-body"></div>
    ${actions.length ? '<div class="modal-actions"></div>' : ''}
  </div></div>`);
  const bodyEl = el.querySelector('.modal-body');
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
  let closed = false;
  const close = (v) => {
    if (closed) return;
    closed = true;
    pop();
    el.classList.add('out');
    setTimeout(() => el.remove(), 160);
    onClose && onClose(v);
  };
  const pop = pushLayer(() => close());
  const act = el.querySelector('.modal-actions');
  for (const a of actions) {
    const b = h(`<button class="btn ${a.kind || ''}">${esc(a.label)}</button>`);
    b.onclick = () => { const r = a.onClick ? a.onClick(close) : undefined; if (r !== false) close(a.value); };
    act.appendChild(b);
  }
  el.addEventListener('pointerdown', (e) => { if (e.target === el) close(); });
  const x = el.querySelector('.m-x');
  if (x) x.onclick = () => close();
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  return { el, body: bodyEl, close };
}

export function confirmDlg(title, msg, okLabel = '확인', danger = false) {
  return new Promise((res) => {
    modal({
      title,
      body: `<p class="dlg-msg">${esc(msg)}</p>`,
      actions: [
        { label: '취소', value: false },
        { label: okLabel, kind: danger ? 'danger' : 'primary', value: true },
      ],
      onClose: (v) => res(!!v),
    });
  });
}

export function promptDlg(title, value = '', { placeholder = '', okLabel = '확인', type = 'text' } = {}) {
  return new Promise((res) => {
    const m = modal({
      title,
      body: `<input class="field" type="${type}" placeholder="${esc(placeholder)}" value="${esc(value)}" maxlength="80">`,
      actions: [
        { label: '취소', value: null },
        { label: okLabel, kind: 'primary', onClick: (close) => { close(m.body.querySelector('input').value.trim()); return false; } },
      ],
      onClose: (v) => res(v == null ? null : v),
    });
    const inp = m.body.querySelector('input');
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') m.close(inp.value.trim()); });
    setTimeout(() => { inp.focus(); inp.select(); }, 60);
  });
}

/** 기준 요소 옆에 뜨는 팝업 메뉴. items: [{icon,label,onClick,danger,checked}] | '-' */
export function popMenu(anchor, items, { align = 'right' } = {}) {
  const el = h('<div class="pop-menu" role="menu"></div>');
  for (const it of items) {
    if (it === '-') { el.appendChild(h('<div class="pm-sep"></div>')); continue; }
    if (it.header) { el.appendChild(h(`<div class="pm-head">${esc(it.header)}</div>`)); continue; }
    const b = h(`<button class="pm-item ${it.danger ? 'danger' : ''}" role="menuitem">
      ${it.icon ? icon(it.icon, 19) : '<span class="pm-sp"></span>'}<span>${esc(it.label)}</span>
      ${it.checked != null ? `<span class="pm-check ${it.checked ? 'on' : ''}">${it.checked ? icon('check', 17) : ''}</span>` : ''}</button>`);
    b.onclick = (e) => { e.stopPropagation(); close(); it.onClick && it.onClick(); };
    el.appendChild(b);
  }
  const bg = h('<div class="pop-bg"></div>');
  const close = () => { pop(); bg.remove(); el.remove(); };
  const pop = pushLayer(close);
  bg.addEventListener('pointerdown', (e) => { e.preventDefault(); close(); });
  document.body.append(bg, el);
  const r = anchor.getBoundingClientRect();
  const mw = el.offsetWidth, mh = el.offsetHeight;
  let left = align === 'right' ? r.right - mw : r.left;
  left = Math.max(8, Math.min(window.innerWidth - mw - 8, left));
  let top = r.bottom + 6;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  return close;
}

export function timeAgo(t) {
  const d = (Date.now() - t) / 1000;
  if (d < 60) return '방금';
  if (d < 3600) return Math.floor(d / 60) + '분 전';
  if (d < 86400) return Math.floor(d / 3600) + '시간 전';
  if (d < 86400 * 7) return Math.floor(d / 86400) + '일 전';
  const dt = new Date(t);
  return `${dt.getFullYear()}.${dt.getMonth() + 1}.${dt.getDate()}`;
}

export function fmtBytes(n) {
  if (!n && n !== 0) return '-';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1024 ** 3) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 ** 3).toFixed(2) + ' GB';
}
