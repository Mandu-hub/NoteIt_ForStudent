// 앱 시작점
import './editor-ui.js';
import { Editor } from './editor.js';
import { Library } from './library.js';
import * as store from './store.js';
import { closeTopLayer, toast } from './ui.js';
import { newPage } from './render.js';

const root = document.getElementById('app');
let editor = null;
let library = null;

async function boot() {
  try { await document.fonts.load('16px "Pretendard Variable"'); } catch (e) { /* 시스템 글꼴 사용 */ }
  store.loadIndex();
  library = new Library(root, { openNote });
  document.getElementById('splash')?.remove();
  const ext = store.takeExternal();
  if (ext.length) handleExternal(ext);
}

function openNote(id) {
  const note = store.readNote(id);
  if (!note) { toast('노트를 열 수 없어요'); return; }
  if (!note.pages.length) note.pages.push(newPage('lined'));
  store.updateMeta(id, { opened: Date.now() });
  library.hide();
  store.native.barColor('#FFFFFF');
  editor = new Editor(root, note, {
    onClose: () => { editor = null; library.show(); },
  });
}

async function handleExternal(files) {
  if (!files || !files.length) return;
  const pdf = files.find((f) => f.mime === 'application/pdf');
  const imgs = files.filter((f) => (f.mime || '').startsWith('image/'));
  if (pdf) {
    if (editor) await editor.close();
    library.importPdf([pdf]);
  } else if (imgs.length) {
    if (editor) editor.insertImages(imgs);
    else library.importImages(imgs);
  }
}

window.NoteIt = {
  onBack() {
    if (closeTopLayer()) return true;
    if (editor) {
      if (editor.textEdit) { editor.endTextEdit(); return true; }
      if (editor.sel) { editor.clearSelection(); return true; }
      if (editor.memorize) { editor.setMemorize(false); return true; }
      editor.close();
      return true;
    }
    return false;
  },
  flushSave() { if (editor) editor.flushSave(); },
  onExternalFiles(files) { handleExternal(files); },
  _debug: () => ({ editor, library, store }),
};

window.addEventListener('beforeunload', () => editor && editor.flushSave());
window.addEventListener('error', (e) => console.error('[NoteIt]', e.message, e.filename, e.lineno));
window.addEventListener('unhandledrejection', (e) => console.error('[NoteIt] promise', e.reason));

boot();
