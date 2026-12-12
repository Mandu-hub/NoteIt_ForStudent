// 노트 보관함(첫 화면)
import * as store from './store.js';
import { h, esc, icon, toast, busy, modal, confirmDlg, promptDlg, popMenu, timeAgo, fmtBytes } from './ui.js';
import { TEMPLATES, PAPERS, PAGE_W, newPage, loadImage } from './render.js';
import { pdfPageSizes } from './pdfdoc.js';
import { drawTplPreviews } from './editor-ui.js';
import { Editor } from './editor.js';

const COVER_COLORS = ['#2F54EB', '#E8590C', '#0CA678', '#7048E8', '#D6336C', '#1098AD', '#F59F00', '#343A40'];

export class Library {
  constructor(root, { openNote }) {
    this.root = root;
    this.openNote = openNote;
    this.filter = 'all'; // all | fav | trash | subject:<id>
    this.query = '';
    this.el = h(`<div class="library">
      <aside class="lib-side">
        <div class="brand"><div class="logo">${logoSvg()}</div><div><b>노트잇</b><small>NoteIt</small></div></div>
        <nav class="lib-nav"></nav>
        <div class="side-foot">
          <button class="nav-item" data-f="trash">${icon('trash-2', 19)}<span>휴지통</span><em class="cnt-trash"></em></button>
          <button class="nav-item btn-settings">${icon('settings', 19)}<span>설정 · 백업</span></button>
        </div>
      </aside>
      <main class="lib-main">
        <header class="lib-head">
          <div class="lh-title"><h1></h1><span class="lh-sub"></span></div>
          <div class="search">${icon('search', 18)}<input type="search" placeholder="노트 검색" aria-label="노트 검색"></div>
          <button class="icon-btn btn-sort" aria-label="정렬" title="정렬">${icon('arrow-up-down', 20)}</button>
          <button class="btn ghost btn-import">${icon('file-up', 19)}<span>PDF·사진 불러오기</span></button>
          <button class="btn primary btn-new">${icon('plus', 19)}<span>새 노트</span></button>
        </header>
        <div class="subj-chips"></div>
        <section class="grid"></section>
      </main>
    </div>`);
    root.appendChild(this.el);
    this.el.querySelector('.btn-new').onclick = () => this.newNoteDialog();
    this.el.querySelector('.btn-import').onclick = (e) => this.importMenu(e.currentTarget);
    this.el.querySelector('.btn-settings').onclick = () => this.settingsDialog();
    this.el.querySelector('[data-f="trash"]').onclick = () => this.setFilter('trash');
    this.el.querySelector('.btn-sort').onclick = (e) => {
      const s = store.getSettings();
      const set = (v) => { store.setSetting('sort', v); this.render(); };
      popMenu(e.currentTarget, [
        { header: '정렬' },
        { label: '최근 수정한 순', checked: s.sort === 'updated', onClick: () => set('updated') },
        { label: '최근 연 순', checked: s.sort === 'opened', onClick: () => set('opened') },
        { label: '만든 날짜 순', checked: s.sort === 'created', onClick: () => set('created') },
        { label: '이름 순', checked: s.sort === 'title', onClick: () => set('title') },
      ]);
    };
    const inp = this.el.querySelector('.search input');
    inp.oninput = () => { this.query = inp.value.trim().toLowerCase(); this.renderGrid(); };
    this.render();
  }

  show() { this.el.classList.remove('hidden'); store.native.barColor('#F3F1EC'); this.render(); }
  hide() { this.el.classList.add('hidden'); }

  setFilter(f) { this.filter = f; this.render(); }

  render() {
    const idx = store.loadIndex();
    const live = idx.notes.filter((n) => !n.trashed);
    const nav = this.el.querySelector('.lib-nav');
    const cnt = (f) => live.filter(f).length;
    nav.innerHTML = `
      <button class="nav-item ${this.filter === 'all' ? 'on' : ''}" data-f="all">${icon('book-open', 19)}<span>모든 노트</span><em>${live.length}</em></button>
      <button class="nav-item ${this.filter === 'fav' ? 'on' : ''}" data-f="fav">${icon('star', 19)}<span>즐겨찾기</span><em>${cnt((n) => n.fav)}</em></button>
      <div class="nav-label"><span>과목</span><button class="icon-btn sm add-subj" aria-label="과목 추가" title="과목 추가">${icon('plus', 17)}</button></div>
      ${idx.subjects.map((s) => `<div class="nav-row"><button class="nav-item ${this.filter === 'subject:' + s.id ? 'on' : ''}" data-f="subject:${s.id}"><i class="dot" style="background:${s.color}"></i><span>${esc(s.name)}</span><em>${cnt((n) => n.subject === s.id)}</em></button><button class="icon-btn sm subj-more" data-sid="${s.id}" aria-label="과목 메뉴">${icon('ellipsis', 16)}</button></div>`).join('')}`;
    nav.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => this.setFilter(b.dataset.f)));
    nav.querySelector('.add-subj').onclick = async () => {
      const name = await promptDlg('새 과목', '', { placeholder: '예: 한국사, 물리, 내신 대비', okLabel: '추가' });
      if (name) { const s = store.addSubject(name); this.setFilter('subject:' + s.id); }
    };
    nav.querySelectorAll('.subj-more').forEach((b) => (b.onclick = (e) => {
      const id = b.dataset.sid;
      const s = idx.subjects.find((x) => x.id === id);
      popMenu(e.currentTarget, [
        { icon: 'square-pen', label: '이름 바꾸기', onClick: async () => { const v = await promptDlg('과목 이름', s.name); if (v) { store.renameSubject(id, v); this.render(); } } },
        { icon: 'droplet', label: '색 바꾸기', onClick: () => { s.color = COVER_COLORS[(COVER_COLORS.indexOf(s.color) + 1) % COVER_COLORS.length]; store.saveIndex(); this.render(); } },
        { icon: 'trash-2', label: '과목 삭제 (노트는 남아요)', danger: true, onClick: async () => { if (await confirmDlg('과목 삭제', `'${s.name}' 과목을 삭제할까요? 노트는 지워지지 않아요.`, '삭제', true)) { store.removeSubject(id); if (this.filter === 'subject:' + id) this.filter = 'all'; this.render(); } } },
      ], { align: 'left' });
    }));
    this.el.querySelector('[data-f="trash"]').classList.toggle('on', this.filter === 'trash');
    const tc = idx.notes.filter((n) => n.trashed).length;
    this.el.querySelector('.cnt-trash').textContent = tc || '';

    // 좁은 화면용 과목 칩
    const chips = this.el.querySelector('.subj-chips');
    chips.innerHTML = [['all', '전체'], ['fav', '★ 즐겨찾기'], ...idx.subjects.map((s) => ['subject:' + s.id, s.name]), ['trash', '휴지통']]
      .map(([f, l]) => `<button class="chip ${this.filter === f ? 'on' : ''}" data-f="${f}">${esc(l)}</button>`).join('');
    chips.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => this.setFilter(b.dataset.f)));

    const title = this.el.querySelector('.lh-title h1');
    if (this.filter === 'all') title.textContent = '모든 노트';
    else if (this.filter === 'fav') title.textContent = '즐겨찾기';
    else if (this.filter === 'trash') title.textContent = '휴지통';
    else title.textContent = (idx.subjects.find((s) => 'subject:' + s.id === this.filter) || {}).name || '노트';
    this.renderGrid();
  }

  visibleNotes() {
    const idx = store.loadIndex();
    let list = idx.notes.filter((n) => (this.filter === 'trash' ? n.trashed : !n.trashed));
    if (this.filter === 'fav') list = list.filter((n) => n.fav);
    if (this.filter.startsWith('subject:')) list = list.filter((n) => n.subject === this.filter.slice(8));
    if (this.query) list = list.filter((n) => n.title.toLowerCase().includes(this.query) || (subjectOf(n) || {}).name?.toLowerCase().includes(this.query));
    const sort = store.getSettings().sort || 'updated';
    list.sort((a, b) => (sort === 'title' ? a.title.localeCompare(b.title, 'ko') : (b[sort] || 0) - (a[sort] || 0)));
    return list;
  }

  renderGrid() {
    const grid = this.el.querySelector('.grid');
    const list = this.visibleNotes();
    const sub = this.el.querySelector('.lh-sub');
    sub.textContent = list.length ? `${list.length}개` : '';
    grid.innerHTML = '';
    if (this.filter === 'trash' && list.length) {
      const bar = h(`<div class="trash-bar">${icon('info', 17)}<span>휴지통의 노트는 직접 비우기 전까지 보관돼요.</span><button class="chip danger">휴지통 비우기</button></div>`);
      bar.querySelector('button').onclick = async () => {
        if (!(await confirmDlg('휴지통 비우기', `노트 ${list.length}개를 완전히 삭제할까요? 되돌릴 수 없어요.`, '완전히 삭제', true))) return;
        for (const n of list) store.deleteNoteForever(n.id);
        this.render();
      };
      grid.appendChild(bar);
    }
    if (!list.length) {
      grid.appendChild(h(`<div class="empty">${emptyArt()}
        <h3>${this.query ? '검색 결과가 없어요' : this.filter === 'trash' ? '휴지통이 비어 있어요' : '아직 노트가 없어요'}</h3>
        <p>${this.query ? '다른 단어로 찾아보세요.' : this.filter === 'trash' ? '' : '새 노트를 만들거나 PDF·사진을 불러와서 S펜으로 공부해 보세요.'}</p>
        ${!this.query && this.filter !== 'trash' ? `<div class="empty-btns"><button class="btn primary e-new">${icon('plus', 18)}새 노트</button><button class="btn ghost e-pdf">${icon('file-up', 18)}PDF 불러오기</button></div>` : ''}</div>`));
      const en = grid.querySelector('.e-new'); if (en) en.onclick = () => this.newNoteDialog();
      const ep = grid.querySelector('.e-pdf'); if (ep) ep.onclick = () => this.importPdf();
      return;
    }
    for (const n of list) grid.appendChild(this.card(n));
  }

  card(n) {
    const subj = subjectOf(n);
    const cover = n.cover || (subj && subj.color) || '#ADB5BD';
    const turl = store.thumbUrl(n);
    const el = h(`<article class="card ${n.trashed ? 'trashed' : ''}" style="--cover:${cover}">
      <div class="card-thumb">${turl ? `<img src="${turl}" alt="" loading="lazy">` : '<div class="blank-thumb"></div>'}<i class="spine"></i>
        ${n.fav ? `<span class="fav-badge">${icon('star', 15)}</span>` : ''}</div>
      <div class="card-info"><div class="card-title">${esc(n.title)}</div>
        <div class="card-meta">${subj ? `<i class="dot" style="background:${subj.color}"></i>${esc(subj.name)} · ` : ''}${n.pages || 1}쪽 · ${timeAgo(n.updated)}</div></div>
      <button class="icon-btn sm card-more" aria-label="노트 메뉴">${icon('ellipsis', 18)}</button>
    </article>`);
    el.querySelector('.card-thumb').onclick = () => {
      if (n.trashed) return this.trashMenu(n, el.querySelector('.card-more'));
      this.openNote(n.id);
    };
    el.querySelector('.card-info').onclick = () => (n.trashed ? this.trashMenu(n, el.querySelector('.card-more')) : this.openNote(n.id));
    el.querySelector('.card-more').onclick = (e) => (n.trashed ? this.trashMenu(n, e.currentTarget) : this.noteMenu(n, e.currentTarget));
    return el;
  }

  trashMenu(n, anchor) {
    popMenu(anchor, [
      { icon: 'archive-restore', label: '복원하기', onClick: () => { store.trashNote(n.id, false); toast('노트를 복원했어요'); this.render(); } },
      { icon: 'trash-2', label: '완전히 삭제', danger: true, onClick: async () => { if (await confirmDlg('완전히 삭제', `'${n.title}'을(를) 완전히 삭제할까요? 되돌릴 수 없어요.`, '삭제', true)) { store.deleteNoteForever(n.id); this.render(); } } },
    ]);
  }

  noteMenu(n, anchor) {
    popMenu(anchor, [
      { icon: 'book-open', label: '열기', onClick: () => this.openNote(n.id) },
      { icon: 'square-pen', label: '이름 바꾸기', onClick: async () => { const v = await promptDlg('노트 이름', n.title, { okLabel: '변경' }); if (v) { store.updateMeta(n.id, { title: v }); this.render(); } } },
      { icon: 'book-marked', label: '과목 · 표지 색', onClick: () => this.subjectDialog(n) },
      { icon: 'star', label: n.fav ? '즐겨찾기 해제' : '즐겨찾기', onClick: () => { store.updateMeta(n.id, { fav: !n.fav }); this.render(); } },
      { icon: 'copy', label: '복제', onClick: () => { const c = store.duplicateNote(n.id); if (c) { toast('복제했어요'); this.render(); } } },
      { icon: 'download', label: 'PDF로 저장', onClick: () => this.exportNote(n.id) },
      '-',
      { icon: 'trash-2', label: '휴지통으로', danger: true, onClick: () => { store.trashNote(n.id); toast('휴지통으로 옮겼어요 · 휴지통에서 복원할 수 있어요', 3000); this.render(); } },
    ]);
  }

  async exportNote(id) {
    const note = store.readNote(id);
    if (!note) return toast('노트를 읽을 수 없어요');
    const fake = { note, pages: note.pages, streamline: store.getSettings().smoothing ?? 0.5, endTextEdit() {} };
    await Editor.prototype.exportPdf.call(fake, false);
  }

  subjectDialog(n) {
    const idx = store.loadIndex();
    let subject = n.subject, cover = n.cover;
    const body = h(`<div><div class="field-label">과목</div><div class="chip-row subj">${[{ id: null, name: '없음' }, ...idx.subjects].map((s) => `<button class="chip ${s.id === subject ? 'on' : ''}" data-s="${s.id ?? ''}">${s.color ? `<i class="dot" style="background:${s.color}"></i>` : ''}${esc(s.name)}</button>`).join('')}</div>
      <div class="field-label">표지 색</div><div class="chip-row">${[null, ...COVER_COLORS].map((c) => `<button class="sw ${c === cover ? 'on' : ''} ${c ? '' : 'auto'}" data-cv="${c ?? ''}" style="--c:${c || '#fff'}" title="${c ? '' : '과목 색 따라가기'}">${c ? '' : 'A'}</button>`).join('')}</div></div>`);
    body.querySelectorAll('[data-s]').forEach((b) => (b.onclick = () => { subject = b.dataset.s || null; body.querySelectorAll('[data-s]').forEach((x) => x.classList.toggle('on', x === b)); }));
    body.querySelectorAll('[data-cv]').forEach((b) => (b.onclick = () => { cover = b.dataset.cv || null; body.querySelectorAll('[data-cv]').forEach((x) => x.classList.toggle('on', x === b)); }));
    modal({ title: '과목 · 표지', body, actions: [{ label: '취소' }, { label: '저장', kind: 'primary', onClick: () => { store.updateMeta(n.id, { subject, cover }); this.render(); } }] });
  }

  currentSubject() { return this.filter.startsWith('subject:') ? this.filter.slice(8) : null; }

  newNoteDialog() {
    const idx = store.loadIndex();
    let subject = this.currentSubject(), tpl = 'lined', paper = '#FFFFFF';
    const d = new Date();
    const body = h(`<div class="new-note">
      <input class="field big" type="text" maxlength="80" placeholder="노트 이름" value="${esc(`${d.getMonth() + 1}월 ${d.getDate()}일 노트`)}">
      <div class="field-label">과목</div>
      <div class="chip-row subj">${[{ id: null, name: '없음' }, ...idx.subjects].map((s) => `<button class="chip ${s.id === subject ? 'on' : ''}" data-s="${s.id ?? ''}">${s.color ? `<i class="dot" style="background:${s.color}"></i>` : ''}${esc(s.name)}</button>`).join('')}</div>
      <div class="field-label">종이 양식</div>
      <div class="tpl-grid">${TEMPLATES.map((t) => `<button class="tpl ${t.id === tpl ? 'on' : ''}" data-t="${t.id}"><canvas width="120" height="170"></canvas><span>${t.name}</span></button>`).join('')}</div>
      <div class="paper-row"><span>종이 색</span>${PAPERS.map((x) => `<button class="sw ${paper === x.c ? 'on' : ''} ${x.c === '#FFFFFF' ? 'white' : ''}" data-pc="${x.c}" style="--c:${x.c}" title="${x.name}"></button>`).join('')}</div>
    </div>`);
    drawTplPreviews(body, paper);
    body.querySelectorAll('[data-s]').forEach((b) => (b.onclick = () => { subject = b.dataset.s || null; body.querySelectorAll('[data-s]').forEach((x) => x.classList.toggle('on', x === b)); }));
    body.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { tpl = b.dataset.t; body.querySelectorAll('[data-t]').forEach((x) => x.classList.toggle('on', x === b)); }));
    body.querySelectorAll('[data-pc]').forEach((b) => (b.onclick = () => { paper = b.dataset.pc; body.querySelectorAll('[data-pc]').forEach((x) => x.classList.toggle('on', x === b)); drawTplPreviews(body, paper); }));
    const create = () => {
      const title = body.querySelector('input').value.trim() || '새 노트';
      const note = store.createNote({ title, subject, pages: [newPage(tpl, paper)] });
      this.openNote(note.id);
    };
    const m = modal({ title: '새 노트 만들기', body, wide: true, actions: [{ label: '취소' }, { label: '만들기', kind: 'primary', onClick: create }] });
    const inp = body.querySelector('input');
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { m.close(); create(); } });
    setTimeout(() => inp.select(), 80);
  }

  importMenu(anchor) {
    popMenu(anchor, [
      { icon: 'file-text', label: 'PDF 불러오기 (문제집·학습지)', onClick: () => this.importPdf() },
      { icon: 'image-plus', label: '사진으로 노트 만들기', onClick: () => this.importImages() },
    ]);
  }

  async importPdf(files) {
    files = files || (await store.pickFiles('pdf', false));
    if (!files || !files.length) return;
    const f = files[0];
    const b = busy('PDF 불러오는 중…');
    try {
      const sizes = await pdfPageSizes(f.path);
      const pages = sizes.map((sz, i) => ({ id: Math.random().toString(36).slice(2, 10), w: PAGE_W, h: Math.round((PAGE_W * sz.h) / sz.w), bg: { type: 'pdf', src: f.path, n: i + 1, color: '#FFFFFF' }, strokes: [], objects: [] }));
      const title = (f.name || 'PDF').replace(/\.pdf$/i, '');
      const note = store.createNote({ title, subject: this.currentSubject(), pages });
      b.close();
      this.openNote(note.id);
    } catch (e) {
      b.close();
      console.error(e);
      toast('PDF를 열 수 없어요 (암호가 걸렸거나 손상된 파일)', 3500);
    }
  }

  /** 사진마다 한 장씩, 페이지에 꽉 차게 '고정'된 상태로 넣는다 (학습지 사진 등) */
  async importImages(files) {
    files = files || (await store.pickFiles('image', true));
    if (!files || !files.length) return;
    const b = busy('사진 불러오는 중…');
    const pages = [];
    for (const f of files) {
      try {
        const im = await loadImage(f.path);
        const ar = im.naturalHeight / im.naturalWidth;
        const p = newPage('blank', '#FFFFFF');
        p.h = Math.round(Math.max(600, Math.min(2400, PAGE_W * ar)));
        const sc = Math.min(PAGE_W / im.naturalWidth, p.h / im.naturalHeight);
        const w = Math.round(im.naturalWidth * sc), hh = Math.round(im.naturalHeight * sc);
        p.objects.push({ id: Math.random().toString(36).slice(2, 10), type: 'image', src: f.path, x: (PAGE_W - w) / 2, y: (p.h - hh) / 2, w, h: hh, rot: 0, locked: true });
        pages.push(p);
      } catch (e) { /* skip */ }
    }
    b.close();
    if (!pages.length) return toast('사진을 열 수 없어요');
    const note = store.createNote({ title: files.length > 1 ? `사진 노트 (${files.length}장)` : (files[0].name || '사진').replace(/\.\w+$/, ''), subject: this.currentSubject(), pages });
    this.openNote(note.id);
    setTimeout(() => toast('사진은 고정되어 있어요 · 올가미로 탭하면 고정 해제', 3200), 600);
  }

  settingsDialog() {
    const s = store.getSettings();
    const info = store.storageInfo();
    const body = h(`<div class="settings">
      <section><h3>${icon('pen-line', 18)}필기</h3>
        <div class="set-row"><div><b>손가락으로 쓰기</b><small>S펜을 쓰면 손가락은 화면 이동·확대에만 쓰여요 (손바닥 인식 방지)</small></div>
          <div class="seg" data-k="penOnly">${[['auto', '자동'], ['off', '항상 허용'], ['on', 'S펜만']].map(([v, l]) => `<button data-v="${v}" class="${s.penOnly === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        <div class="set-row"><div><b>손떨림 보정</b><small>높을수록 선이 매끄러워져요</small></div><input type="range" min="0" max="1" step="0.05" value="${s.smoothing ?? 0.5}" class="slider" data-k="smoothing"></div>
        <div class="set-row"><div><b>필압</b><small>세게 누르면 굵게 써져요</small></div><label class="switch"><input type="checkbox" data-k="pressure" ${s.pressure !== false ? 'checked' : ''}><i></i></label></div>
        <div class="set-row"><div><b>펜 멈추면 직선</b><small>선을 긋고 잠깐 멈추면 반듯한 직선이 돼요</small></div><label class="switch"><input type="checkbox" data-k="holdToLine" ${s.holdToLine !== false ? 'checked' : ''}><i></i></label></div>
      </section>
      <section><h3>${icon('hard-drive-download', 18)}저장 · 백업</h3>
        <p class="note-p">모든 노트는 <b>이 태블릿 안에</b> 자동으로 저장돼요. 인터넷이 없어도 되고, 앱을 다시 열어도 그대로예요.<br>
        단, <b>앱을 삭제하면 노트도 함께 지워지니</b> 가끔 백업 파일을 만들어 두세요.</p>
        <div class="set-row"><div><b>사용 중인 공간</b><small>노트 ${store.loadIndex().notes.length}개</small></div><span class="mono">${fmtBytes(info.used)}${info.free ? ` / 남은 공간 ${fmtBytes(info.free)}` : ''}</span></div>
        <div class="btn-row"><button class="btn ghost b-backup">${icon('download', 18)}백업 파일 만들기</button><button class="btn ghost b-restore">${icon('archive-restore', 18)}백업에서 복원</button></div>
      </section>
      <section class="about"><div class="logo">${logoSvg()}</div><div><b>노트잇 NoteIt</b><small>버전 1.0.0 · 중·고등학생을 위한 필기 공부 노트</small></div></section>
    </div>`);
    body.querySelectorAll('.seg[data-k] button').forEach((b) => (b.onclick = () => {
      store.setSetting(b.parentElement.dataset.k, b.dataset.v);
      b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    }));
    body.querySelector('[data-k="smoothing"]').onchange = (e) => store.setSetting('smoothing', +e.target.value);
    body.querySelectorAll('input[type=checkbox][data-k]').forEach((c) => (c.onchange = () => store.setSetting(c.dataset.k, c.checked)));
    body.querySelector('.b-backup').onclick = async () => {
      const b = busy('백업 파일 만드는 중…');
      const r = await store.backupAll();
      b.close();
      toast(r && r.ok ? `백업했어요 · ${r.where}` : '백업하지 못했어요' + (r && r.error ? ': ' + r.error : ''), 4000);
    };
    body.querySelector('.b-restore').onclick = async () => {
      if (!(await confirmDlg('백업에서 복원', '백업 파일(.zip)을 고르면 그 안의 노트를 불러와요. 지금 있는 노트는 지워지지 않아요.', '파일 고르기'))) return;
      const r = await store.restoreBackup();
      if (r && r.ok) { toast('복원했어요!'); this.render(); }
      else toast('복원하지 못했어요' + (r && r.error && r.error !== 'cancel' ? ': ' + r.error : ''), 3500);
    };
    modal({ title: '설정', body, wide: true });
  }
}

function subjectOf(n) { return store.loadIndex().subjects.find((s) => s.id === n.subject); }

export function logoSvg() {
  return `<svg viewBox="0 0 108 108" width="100%" height="100%"><rect width="108" height="108" rx="26" fill="#2443C9"/><path d="M0 0h108v54c-30 8-60-6-108 10z" fill="#2F54EB"/><path fill="#fff" d="M35 30h31l9 9v39a3 3 0 0 1-3 3H35a3 3 0 0 1-3-3V33a3 3 0 0 1 3-3z"/><path fill="#C9D3FF" d="M66 30l9 9h-6a3 3 0 0 1-3-3z"/><path fill="#DDE3F7" d="M39 47h26v2H39zM39 55h30v2H39zM39 63h30v2H39z"/><path d="M40 70l5 5 10-12" stroke="#F03E3E" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path fill="#FFC53D" d="M80.5 44.5l5 5-20 20-5-5z"/><path fill="#1F2937" d="M60.5 64.5l5 5-7 2z"/><path fill="#FF7A45" d="M80.5 44.5l2.5-2.5a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8l-2.5 2.5z"/></svg>`;
}

function emptyArt() {
  return `<svg class="empty-art" viewBox="0 0 220 160" width="220" height="160" aria-hidden="true">
    <rect x="46" y="22" width="112" height="128" rx="10" fill="#fff" stroke="#DCDFE6"/>
    <rect x="62" y="12" width="112" height="128" rx="10" fill="#fff" stroke="#C9CED8"/>
    <g stroke="#E3E7EE" stroke-width="2"><path d="M76 46h80M76 62h80M76 78h80M76 94h56M76 110h70"/></g>
    <path d="M80 60c10-8 18 6 28-2s16 4 26-4" stroke="#2F54EB" stroke-width="3" fill="none" stroke-linecap="round"/>
    <rect x="74" y="72" width="62" height="12" rx="3" fill="#FFE066" opacity=".8"/>
    <path d="M140 100l6 6 12-14" stroke="#E3261C" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <g transform="rotate(40 178 60)"><rect x="170" y="20" width="14" height="70" rx="4" fill="#FFC53D"/><path d="M170 90h14l-7 14z" fill="#343A40"/><rect x="170" y="16" width="14" height="10" rx="3" fill="#FF7A45"/></g>
  </svg>`;
}
