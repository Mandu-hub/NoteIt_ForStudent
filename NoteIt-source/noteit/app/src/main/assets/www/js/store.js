// 저장소: 안드로이드 내부 저장소(네이티브 브리지)에 노트를 영구 저장한다.
// 브라우저에서 열면 localStorage 로 대신 동작(개발/테스트용).

const N = window.NoteItNative || null;
export const isNative = !!N;

const callbacks = new Map();
let cbSeq = 0;
window.__nativeCb = (id, payload) => {
  const f = callbacks.get(id);
  if (f) { callbacks.delete(id); f(payload); }
};
function nativeAsync(fn, ...args) {
  return new Promise((resolve) => {
    const id = 'cb' + (++cbSeq);
    callbacks.set(id, resolve);
    N[fn](...args, id);
  });
}

// ── 브라우저 대체 구현 ──
const mockBlobs = new Map(); // path -> objectURL
const LS = 'nfs:';
const fs = {
  read(p) { return N ? N.readText(p) : localStorage.getItem(LS + p); },
  write(p, t) {
    if (N) return N.writeText(p, t);
    try { localStorage.setItem(LS + p, t); return true; } catch (e) { console.warn('storage full', e); return false; }
  },
  writeB64(p, b64, mime) {
    if (N) return N.writeBase64(p, b64);
    mockBlobs.set(p, `data:${mime || 'image/jpeg'};base64,${b64}`);
    return true;
  },
  remove(p) {
    if (N) return N.remove(p);
    for (const k of Object.keys(localStorage)) if (k === LS + p || k.startsWith(LS + p + '/')) localStorage.removeItem(k);
    for (const k of [...mockBlobs.keys()]) if (k === p || k.startsWith(p + '/')) mockBlobs.delete(k);
    return true;
  },
  copy(a, b) {
    if (N) return N.copy(a, b);
    if (mockBlobs.has(a)) mockBlobs.set(b, mockBlobs.get(a));
    return true;
  },
};

export function fileUrl(path, bust) {
  if (!path) return '';
  if (N) return '/data/' + path + (bust ? '?v=' + bust : '');
  return mockBlobs.get(path) || '';
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ── 파일 선택 ──
export async function pickFiles(kind = 'any', multiple = false) {
  if (N) return await nativeAsync('pick', kind, multiple);
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.multiple = multiple;
    inp.accept = kind === 'image' ? 'image/*' : kind === 'pdf' ? 'application/pdf' : 'application/pdf,image/*';
    inp.onchange = () => {
      const out = [];
      for (const f of inp.files) {
        const ext = f.type === 'application/pdf' ? '.pdf' : '.img';
        const path = 'blobs/' + uid() + ext;
        mockBlobs.set(path, URL.createObjectURL(f));
        out.push({ path, name: f.name, mime: f.type, size: f.size });
      }
      resolve(out);
    };
    inp.click();
  });
}

// ── 내보내기 (다운로드/NoteIt 폴더) ──
function bytesToB64(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
export async function exportBytes(bytes, name, mime, share = false) {
  if (!N) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: mime }));
    a.download = name;
    a.click();
    return { ok: true, where: name };
  }
  const token = N.beginExport(name);
  const CHUNK = 768 * 1024;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    if (!N.appendExport(token, bytesToB64(bytes.subarray(i, i + CHUNK)))) return { ok: false };
  }
  return await nativeAsync('finishExport', token, name, mime, share);
}

export async function backupAll() {
  if (!N) return { ok: false, error: '앱에서만 지원됩니다' };
  return await nativeAsync('backup');
}
export async function restoreBackup() {
  if (!N) return { ok: false, error: '앱에서만 지원됩니다' };
  const r = await nativeAsync('restore');
  if (r && r.ok) mergeRestoredIndex();
  return r;
}
export function storageInfo() {
  if (N) { try { return JSON.parse(N.storageInfo()); } catch (e) { return {}; } }
  let used = 0;
  for (const k of Object.keys(localStorage)) if (k.startsWith(LS)) used += (localStorage.getItem(k) || '').length * 2;
  return { used };
}
export function takeExternal() {
  if (!N) return [];
  try { return JSON.parse(N.takeExternal() || '[]'); } catch (e) { return []; }
}
export const native = {
  fullscreen(on) { N && N.setFullscreen(!!on); },
  keepAwake(on) { N && N.keepScreenOn(!!on); },
  barColor(hex) { N && N.setBarColor(hex); },
};

// ── 노트 색인 ──
export const SUBJECT_COLORS = ['#E8590C', '#2F54EB', '#0CA678', '#7048E8', '#D6336C', '#1098AD', '#F59F00', '#495057'];
const DEFAULT_SUBJECTS = [
  { id: 'kor', name: '국어', color: '#E8590C' },
  { id: 'eng', name: '영어', color: '#7048E8' },
  { id: 'math', name: '수학', color: '#2F54EB' },
  { id: 'sci', name: '과학', color: '#0CA678' },
  { id: 'soc', name: '사회', color: '#D6336C' },
];

let index = null;

export function loadIndex() {
  if (index) return index;
  try { index = JSON.parse(fs.read('index.json') || 'null'); } catch (e) { index = null; }
  if (!index || !Array.isArray(index.notes)) {
    index = { v: 1, notes: [], subjects: DEFAULT_SUBJECTS.slice(), settings: {} };
  }
  index.subjects = index.subjects || DEFAULT_SUBJECTS.slice();
  index.settings = Object.assign({ penOnly: 'auto', smoothing: 0.5, pressure: true, holdToLine: true, sort: 'updated' }, index.settings || {});
  return index;
}
export function saveIndex() {
  return fs.write('index.json', JSON.stringify(index));
}

function mergeRestoredIndex() {
  let r;
  try { r = JSON.parse(fs.read('index-restored.json') || 'null'); } catch (e) { r = null; }
  if (!r) return;
  loadIndex();
  const have = new Map(index.notes.map((n) => [n.id, n]));
  for (const n of r.notes || []) {
    const cur = have.get(n.id);
    if (!cur) index.notes.push(n);
    else if ((n.updated || 0) > (cur.updated || 0)) Object.assign(cur, n);
  }
  const subj = new Set(index.subjects.map((s) => s.id));
  for (const s of r.subjects || []) if (!subj.has(s.id)) index.subjects.push(s);
  saveIndex();
  fs.remove('index-restored.json');
}

export function getSettings() { return loadIndex().settings; }
export function setSetting(k, v) { loadIndex().settings[k] = v; saveIndex(); }

export function getMeta(id) { return loadIndex().notes.find((n) => n.id === id); }

export function createNote({ title, subject, cover, pages }) {
  const id = uid();
  const now = Date.now();
  const note = { id, v: 1, title: title || '새 노트', pages: pages || [] };
  const meta = { id, title: note.title, subject: subject || null, cover: cover || null, created: now, updated: now, opened: now, pages: note.pages.length, fav: false, trashed: false, thumb: 0 };
  loadIndex().notes.unshift(meta);
  writeNote(note);
  saveIndex();
  return note;
}

export function readNote(id) {
  try {
    const n = JSON.parse(fs.read(`notes/${id}.json`) || 'null');
    if (n && Array.isArray(n.pages)) return n;
  } catch (e) { console.error('note parse', e); }
  return null;
}

export function writeNote(note) {
  const ok = fs.write(`notes/${note.id}.json`, JSON.stringify(note));
  const m = getMeta(note.id);
  if (m) {
    m.title = note.title;
    m.pages = note.pages.length;
    m.updated = Date.now();
    saveIndex();
  }
  return ok;
}

export function writeThumb(id, dataUrl) {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  fs.writeB64(`thumbs/${id}.jpg`, b64, 'image/jpeg');
  const m = getMeta(id);
  if (m) { m.thumb = Date.now(); saveIndex(); }
}
export function thumbUrl(meta) {
  if (!meta.thumb) return '';
  return fileUrl(`thumbs/${meta.id}.jpg`, meta.thumb);
}

export function updateMeta(id, patch) {
  const m = getMeta(id);
  if (!m) return;
  Object.assign(m, patch);
  saveIndex();
  if (patch.title != null) {
    const n = readNote(id);
    if (n) { n.title = patch.title; fs.write(`notes/${id}.json`, JSON.stringify(n)); }
  }
}

function blobsOf(note) {
  const set = new Set();
  for (const p of note.pages) {
    if (p.bg && p.bg.src) set.add(p.bg.src);
    for (const o of p.objects || []) if (o.src) set.add(o.src);
  }
  return set;
}

export function duplicateNote(id) {
  const src = readNote(id);
  const m = getMeta(id);
  if (!src || !m) return null;
  const copy = JSON.parse(JSON.stringify(src));
  const map = new Map();
  for (const b of blobsOf(src)) {
    const nb = b.replace(/[^/]+(\.\w+)$/, (_, ext) => uid() + ext);
    if (fs.copy(b, nb)) map.set(b, nb);
  }
  for (const p of copy.pages) {
    if (p.bg && p.bg.src && map.has(p.bg.src)) p.bg.src = map.get(p.bg.src);
    for (const o of p.objects || []) if (o.src && map.has(o.src)) o.src = map.get(o.src);
  }
  const note = createNote({ title: m.title + ' 사본', subject: m.subject, cover: m.cover, pages: copy.pages });
  return note;
}

export function trashNote(id, on = true) { updateMeta(id, { trashed: on, trashedAt: on ? Date.now() : null }); }

export function deleteNoteForever(id) {
  const n = readNote(id);
  if (n) for (const b of blobsOf(n)) fs.remove(b);
  fs.remove(`notes/${id}.json`);
  fs.remove(`thumbs/${id}.jpg`);
  const idx = loadIndex();
  idx.notes = idx.notes.filter((x) => x.id !== id);
  saveIndex();
}

/** 노트에서 더 이상 쓰지 않는 첨부 파일 정리 (편집 중 지운 사진 등) */
export function cleanupBlobs(note, previouslyUsed) {
  const now = blobsOf(note);
  for (const b of previouslyUsed) if (!now.has(b)) fs.remove(b);
}
export { blobsOf };

export function addSubject(name) {
  const idx = loadIndex();
  const s = { id: uid(), name, color: SUBJECT_COLORS[idx.subjects.length % SUBJECT_COLORS.length] };
  idx.subjects.push(s);
  saveIndex();
  return s;
}
export function removeSubject(id) {
  const idx = loadIndex();
  idx.subjects = idx.subjects.filter((s) => s.id !== id);
  for (const n of idx.notes) if (n.subject === id) n.subject = null;
  saveIndex();
}
export function renameSubject(id, name) {
  const s = loadIndex().subjects.find((x) => x.id === id);
  if (s) { s.name = name; saveIndex(); }
}
