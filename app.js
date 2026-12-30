/* LexiShelf — local-first reading and vocabulary PWA. */
'use strict';

const DB_NAME = 'lexishelf-local-library';
const DB_VERSION = 1;
const STORE_NAMES = ['books', 'vocab', 'settings', 'dictionary'];
const $ = (id) => document.getElementById(id);
const state = {
  db: null, books: [], vocab: [], dictionary: [], settings: { targetLanguage: 'zh-TW', defaultLanguage: 'auto', aiBaseUrl: '', aiModel: '' },
  aiKey: '', activeBook: null, currentChapter: 0, activeLanguageFilter: 'all', lookupWordKey: null,
  pendingQuote: '', selectionTimer: null, progressTimer: null, fontSize: 19, dark: false
};

function uid() { return (crypto && crypto.randomUUID) ? crypto.randomUUID() : `ls-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
function reqToPromise(req) { return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); }); }
function txDone(tx) { return new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('数据库操作已中断')); }); }

async function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('vocab')) db.createObjectStore('vocab', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('dictionary')) db.createObjectStore('dictionary', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function dbGetAll(store) { const tx = state.db.transaction(store, 'readonly'); return reqToPromise(tx.objectStore(store).getAll()); }
async function dbPut(store, item) { const tx = state.db.transaction(store, 'readwrite'); tx.objectStore(store).put(item); await txDone(tx); }
async function dbDelete(store, key) { const tx = state.db.transaction(store, 'readwrite'); tx.objectStore(store).delete(key); await txDone(tx); }
async function persistBook(book) { await dbPut('books', book); const index = state.books.findIndex(x => x.id === book.id); if (index >= 0) state.books[index] = book; else state.books.unshift(book); }
async function persistVocab(entry) { await dbPut('vocab', entry); const index = state.vocab.findIndex(x => x.id === entry.id); if (index >= 0) state.vocab[index] = entry; else state.vocab.push(entry); }
function vocabId(lang, word) { return `${lang || 'und'}|${normaliseWord(word)}`; }
function normaliseWord(word) { return String(word || '').normalize('NFKC').trim().toLocaleLowerCase(); }
function toast(message) { const el = $('toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2600); }
function safeText(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function bytesToBase64(bytes) { let binary = ''; const step = 0x8000; for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step)); return btoa(binary); }
function fileExtension(name) { return (String(name).split('.').pop() || '').toLowerCase(); }
function formatDate(ts) { try { return new Intl.DateTimeFormat('zh-TW', { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(ts)); } catch { return ''; } }
function countWords(text) { return (String(text).match(/[\p{L}\p{M}]+/gu) || []).length; }

function xmlDoc(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('文件内部 XML 格式无法解析。');
  return doc;
}
function localChildren(node, localName) { return Array.from(node?.children || []).filter(child => child.localName === localName); }
function firstLocal(node, localName) { return localChildren(node, localName)[0] || null; }
function xmlText(node) { return (node?.textContent || '').trim(); }
function resolveArchivePath(baseFile, href) {
  const cleanHref = String(href || '').split('#')[0].split('?')[0];
  let decoded = cleanHref;
  try { decoded = decodeURIComponent(cleanHref); } catch { /* retain literal path */ }
  const combined = decoded.startsWith('/') ? decoded.slice(1) : `${baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/') + 1) : ''}${decoded}`;
  const stack = [];
  for (const piece of combined.split('/')) { if (!piece || piece === '.') continue; if (piece === '..') stack.pop(); else stack.push(piece); }
  return stack.join('/');
}

async function readZip(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let eocd = -1;
  const lower = Math.max(0, bytes.length - 65557);
  for (let p = bytes.length - 22; p >= lower; p--) {
    if (view.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
  }
  if (eocd < 0) throw new Error('这不是可识别的 EPUB／DOCX 压缩文件。');
  const total = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const files = new Map();
  const decoder = new TextDecoder('utf-8');
  for (let i = 0; i < total; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('压缩文件目录损坏。');
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    files.set(name.replace(/^\//, ''), { method, compressedSize, localOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  async function readEntry(path) {
    const item = files.get(path);
    if (!item) return null;
    const off = item.localOffset;
    if (view.getUint32(off, true) !== 0x04034b50) throw new Error(`无法读取文件条目：${path}`);
    const nameLength = view.getUint16(off + 26, true);
    const extraLength = view.getUint16(off + 28, true);
    const start = off + 30 + nameLength + extraLength;
    const compressed = bytes.slice(start, start + item.compressedSize);
    if (item.method === 0) return compressed;
    if (item.method !== 8) throw new Error(`暂不支持压缩方式 ${item.method}（${path}）。`);
    if (typeof DecompressionStream === 'undefined') throw new Error('此浏览器缺少 ZIP 解压能力，请升级 iPadOS／Safari。');
    try {
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (error) {
      throw new Error(`无法解压 ${path}。请确认文件没有损坏，并使用较新的 Safari。`);
    }
  }
  async function readText(path) { const data = await readEntry(path); return data ? new TextDecoder('utf-8').decode(data) : null; }
  return { files, readEntry, readText };
}

function sanitiseImportedHtml(raw) {
  const doc = new DOMParser().parseFromString(`<div>${raw || ''}</div>`, 'text/html');
  const root = doc.body.firstElementChild || doc.body;
  root.querySelectorAll('script,style,link,iframe,object,embed,form,video,audio,source').forEach(el => el.remove());
  root.querySelectorAll('*').forEach(el => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc') el.removeAttribute(attr.name);
      if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
    }
    if (el.tagName === 'A') { el.removeAttribute('href'); el.removeAttribute('target'); }
  });
  return root.innerHTML;
}

async function parseEpub(buffer, filename) {
  const zip = await readZip(buffer);
  const containerText = await zip.readText('META-INF/container.xml');
  if (!containerText) throw new Error('EPUB 缺少 container.xml，无法读取书籍目录。');
  const container = xmlDoc(containerText);
  const rootfile = container.getElementsByTagNameNS('*', 'rootfile')[0];
  const opfPath = rootfile?.getAttribute('full-path');
  if (!opfPath) throw new Error('EPUB 没有声明 OPF 书籍信息。');
  const opf = xmlDoc(await zip.readText(opfPath));
  const metadata = opf.getElementsByTagNameNS('*', 'metadata')[0];
  const title = xmlText(metadata?.getElementsByTagNameNS('*', 'title')[0]) || filename.replace(/\.epub$/i, '');
  const creator = xmlText(metadata?.getElementsByTagNameNS('*', 'creator')[0]);
  const manifestNode = opf.getElementsByTagNameNS('*', 'manifest')[0];
  const manifest = new Map();
  for (const item of Array.from(manifestNode?.getElementsByTagNameNS('*', 'item') || [])) {
    manifest.set(item.getAttribute('id'), { href: item.getAttribute('href'), properties: item.getAttribute('properties') || '', mediaType: item.getAttribute('media-type') || '' });
  }
  const tocNames = new Map();
  for (const item of manifest.values()) {
    if (item.properties.split(/\s+/).includes('nav')) {
      const path = resolveArchivePath(opfPath, item.href);
      const navText = await zip.readText(path);
      if (navText) {
        const navDoc = new DOMParser().parseFromString(navText, 'text/html');
        navDoc.querySelectorAll('nav a[href]').forEach(a => tocNames.set(resolveArchivePath(path, a.getAttribute('href')), (a.textContent || '').trim()));
      }
    }
  }
  const spine = opf.getElementsByTagNameNS('*', 'spine')[0];
  const refs = Array.from(spine?.getElementsByTagNameNS('*', 'itemref') || []);
  const chapters = [];
  for (let i = 0; i < refs.length; i++) {
    const item = manifest.get(refs[i].getAttribute('idref'));
    if (!item || !/xhtml|html/i.test(item.mediaType)) continue;
    const chapterPath = resolveArchivePath(opfPath, item.href);
    const raw = await zip.readText(chapterPath);
    if (!raw) continue;
    const doc = new DOMParser().parseFromString(raw, 'text/html');
    doc.querySelectorAll('script,style,link,iframe,object,embed').forEach(el => el.remove());
    for (const img of doc.querySelectorAll('img[src]')) {
      const src = img.getAttribute('src');
      if (!src || /^(https?:|data:|blob:)/i.test(src)) { if (/^https?:/i.test(src)) img.removeAttribute('src'); continue; }
      const imgPath = resolveArchivePath(chapterPath, src);
      const imageBytes = await zip.readEntry(imgPath);
      if (!imageBytes) { img.removeAttribute('src'); continue; }
      const ext = fileExtension(imgPath);
      const mime = ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' })[ext] || 'application/octet-stream';
      img.setAttribute('src', `data:${mime};base64,${bytesToBase64(imageBytes)}`);
    }
    const body = doc.body || doc.documentElement;
    const html = sanitiseImportedHtml(body.innerHTML);
    const plain = body.textContent?.trim() || '';
    if (!plain) continue;
    const firstHeading = body.querySelector('h1,h2,h3');
    const titleForChapter = tocNames.get(chapterPath) || firstHeading?.textContent?.trim() || `第 ${chapters.length + 1} 章`;
    chapters.push({ title: titleForChapter, html, text: plain });
  }
  if (!chapters.length) throw new Error('EPUB 中没有找到可读取的正文。可能是 DRM 加密文件或格式不完整。');
  return { title, author: creator, chapters, format: 'EPUB' };
}

function xmlEscape(value) { return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function getAttrByLocal(node, name) { for (const attr of Array.from(node?.attributes || [])) if (attr.localName === name) return attr.value; return ''; }
function paragraphToHtml(p) {
  const pPr = firstLocal(p, 'pPr');
  const style = getAttrByLocal(firstLocal(pPr, 'pStyle'), 'val') || '';
  const heading = /heading\s*([1-6])/i.exec(style);
  const tag = heading ? `h${heading[1]}` : 'p';
  let content = '';
  for (const child of Array.from(p.children || [])) {
    if (child.localName === 'r') {
      const rPr = firstLocal(child, 'rPr');
      let text = '';
      for (const part of Array.from(child.children || [])) {
        if (part.localName === 't' || part.localName === 'delText') text += xmlEscape(part.textContent || '');
        else if (part.localName === 'tab') text += '　';
        else if (part.localName === 'br' || part.localName === 'cr') text += '<br>';
      }
      if (firstLocal(rPr, 'b')) text = `<strong>${text}</strong>`;
      if (firstLocal(rPr, 'i')) text = `<em>${text}</em>`;
      if (firstLocal(rPr, 'u')) text = `<u>${text}</u>`;
      content += text;
    } else if (child.localName === 'hyperlink') {
      content += Array.from(child.getElementsByTagNameNS('*', 't')).map(t => xmlEscape(t.textContent || '')).join('');
    } else if (child.localName === 'bookmarkStart' || child.localName === 'bookmarkEnd' || child.localName === 'proofErr' || child.localName === 'pPr') {
      continue;
    }
  }
  if (!content.trim()) return '';
  const numPr = firstLocal(pPr, 'numPr');
  if (numPr && !heading) return `<p class="docx-list-item">• ${content}</p>`;
  return `<${tag}>${content}</${tag}>`;
}
async function parseDocx(buffer, filename) {
  const zip = await readZip(buffer);
  const text = await zip.readText('word/document.xml');
  if (!text) throw new Error('找不到 Word 正文。请确认文件为 .docx 格式，而不是旧版 .doc。');
  const doc = xmlDoc(text);
  const body = doc.getElementsByTagNameNS('*', 'body')[0];
  if (!body) throw new Error('Word 文件中没有正文内容。');
  const parts = [];
  let title = filename.replace(/\.docx$/i, '');
  const props = await zip.readText('docProps/core.xml');
  if (props) { try { const p = xmlDoc(props); const t = p.getElementsByTagNameNS('*', 'title')[0]; if (xmlText(t)) title = xmlText(t); } catch { /* optional metadata */ } }
  for (const child of Array.from(body.children || [])) {
    if (child.localName === 'p') parts.push(paragraphToHtml(child));
    else if (child.localName === 'tbl') {
      const rows = Array.from(child.getElementsByTagNameNS('*', 'tr'));
      let table = '<table><tbody>';
      for (const row of rows) {
        table += '<tr>';
        for (const cell of localChildren(row, 'tc')) {
          const cellHtml = localChildren(cell, 'p').map(paragraphToHtml).join('');
          table += `<td>${cellHtml}</td>`;
        }
        table += '</tr>';
      }
      table += '</tbody></table>';
      parts.push(table);
    }
  }
  const html = parts.filter(Boolean).join('\n');
  const clean = sanitiseImportedHtml(html);
  const plain = new DOMParser().parseFromString(clean, 'text/html').body.textContent?.trim() || '';
  if (!plain) throw new Error('Word 文件中没有找到可读取的文字。');
  const chapterParts = [];
  const parsed = new DOMParser().parseFromString(clean, 'text/html');
  let current = { title: '正文', html: '', text: '' };
  for (const node of Array.from(parsed.body.children)) {
    if (/^H[1-2]$/.test(node.tagName) && current.html.trim()) {
      chapterParts.push(current);
      current = { title: node.textContent.trim() || `第 ${chapterParts.length + 1} 章`, html: node.outerHTML, text: node.textContent || '' };
    } else {
      current.html += node.outerHTML;
      current.text += ` ${node.textContent || ''}`;
    }
  }
  if (current.html.trim()) chapterParts.push(current);
  return { title, author: '', chapters: chapterParts.length ? chapterParts : [{ title: '正文', html: clean, text: plain }], format: 'DOCX' };
}

const STOPWORDS = {
  en: 'the and that have with this from they would there their about which when what your into more some could other than then them been were also because where while before after'.split(' '),
  it: 'il lo la i gli le un uno una di che e è da in per con su come non sono della delle degli degli questo questa quello ma più anche essere avere'.split(' '),
  la: 'et in non est qui quod cum ad de per ut si sed hoc ille haec sunt etiam autem enim sed quo quodque neque atque enim igitur'.split(' '),
  es: 'el la los las un una unos unas de que y en por con para no es del al como más pero su sus esta este'.split(' '),
  fr: 'le la les un une des du de et que qui dans pour avec est pas plus sur cette ces comme vous nous'.split(' '),
  de: 'der die das den dem ein eine einer und ist zu von mit auf für nicht sich im des als auch'.split(' '),
  pt: 'o a os as um uma de que e em para com não por mais como dos das está ser'.split(' '),
  ru: 'и в не на что я быть он с как это по из к за от для они мы вы'.split(' ')
};
function detectLanguage(text) {
  const sample = String(text || '').slice(0, 18000);
  const count = (re) => (sample.match(re) || []).length;
  if (count(/[\u3040-\u30ff]/g) > 2) return 'ja';
  if (count(/[\uac00-\ud7af]/g) > 2) return 'ko';
  if (count(/[\u0600-\u06ff]/g) > 8) return 'ar';
  if (count(/[\u0400-\u04ff]/g) > 8) return 'ru';
  if (count(/[\u0370-\u03ff]/g) > 8) return 'el';
  if (count(/[\u4e00-\u9fff]/g) > 10) return 'zh';
  const words = (sample.toLocaleLowerCase().match(/[\p{L}]+/gu) || []).slice(0, 3500);
  const scores = {};
  for (const [lang, stopwords] of Object.entries(STOPWORDS)) scores[lang] = words.reduce((sum, word) => sum + (stopwords.includes(word) ? 1 : 0), 0);
  scores.en += (sample.match(/\b(the|and|with|was|were|from|have|would|could|into|upon)\b/gi) || []).length * 1.3;
  scores.it += (sample.match(/[àèéìòù]/gi) || []).length * 1.2;
  scores.fr += (sample.match(/[àâçéèêëîïôûùüÿœ]/gi) || []).length * 1.3;
  scores.es += (sample.match(/[áíñóú¿¡]/gi) || []).length * 1.3;
  scores.de += (sample.match(/[äöüß]/gi) || []).length * 1.3;
  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 3 ? best[0] : 'en';
}
function languageName(lang) { return ({ en: 'English', it: 'Italiano', la: 'Latina', zh: '中文', 'zh-TW': '繁體中文', 'zh-CN': '简体中文', ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch', es: 'Español', pt: 'Português', ru: 'Русский', ar: 'العربية', el: 'Ελληνικά' })[lang] || String(lang || '未知语言').toUpperCase(); }
function apiLanguage(lang) { return lang === 'zh' ? 'zh-CN' : lang; }

async function handleBookFiles(files) {
  const fileList = Array.from(files || []);
  if (!fileList.length) return;
  for (const file of fileList) {
    const ext = fileExtension(file.name);
    if (!['epub', 'docx'].includes(ext)) { toast('目前支持 EPUB 和 DOCX。旧版 .doc 请先另存为 .docx。'); continue; }
    if (file.size > 120 * 1024 * 1024) { toast('单本文件超过 120 MB，暂不导入以避免占满浏览器存储。'); continue; }
    toast(`正在解析《${file.name}》…`);
    try {
      const buffer = await file.arrayBuffer();
      const parsed = ext === 'epub' ? await parseEpub(buffer, file.name) : await parseDocx(buffer, file.name);
      const fullText = parsed.chapters.map(ch => ch.text).join('\n');
      const autoLang = detectLanguage(fullText);
      const chosenLang = state.settings.defaultLanguage === 'auto' ? autoLang : state.settings.defaultLanguage;
      const book = {
        id: uid(), title: parsed.title || file.name, author: parsed.author || '', filename: file.name, format: parsed.format,
        language: chosenLang, languageDetected: autoLang, chapters: parsed.chapters.map(c => ({ title: c.title, html: c.html, text: c.text })),
        currentChapter: 0, progress: {}, highlights: [], importedAt: Date.now(), lastOpened: Date.now(), totalWords: countWords(fullText)
      };
      await persistBook(book);
      renderLibrary();
      toast(`已导入《${book.title}》 · ${languageName(chosenLang)}`);
    } catch (error) {
      console.error(error);
      toast(error.message || '导入失败，请检查文件格式。');
    }
  }
  $('bookInput').value = '';
}

function switchView(name) {
  document.querySelectorAll('.view').forEach(view => view.classList.remove('active'));
  const target = $(`${name}View`);
  if (target) target.classList.add('active');
  document.querySelectorAll('.nav-item').forEach(btn => btn.classList.toggle('active', btn.dataset.view === name));
  if (name === 'library') renderLibrary();
  if (name === 'vocabulary') renderVocabulary();
  if (name === 'notes') renderNotes();
  $('lookupCard').hidden = true;
  $('selectionToolbar').hidden = true;
}
function coverClass(book) { const list = ['olive', 'rose', 'blue', 'sand']; let value = 0; for (const c of book.id) value = (value + c.charCodeAt(0)) % list.length; return list[value]; }
function renderLibrary() {
  const books = [...state.books].sort((a, b) => (b.lastOpened || b.importedAt) - (a.lastOpened || a.importedAt));
  $('bookCount').textContent = books.length;
  $('libraryCaption').textContent = books.length ? `${books.length} 本 · 本机保存` : '还没有书籍';
  $('emptyLibrary').classList.toggle('visible', !books.length);
  const grid = $('bookGrid'); grid.innerHTML = '';
  for (const book of books) {
    const progressValues = Object.values(book.progress || {});
    const progress = progressValues.length ? Math.round(progressValues.reduce((a, b) => a + (Number(b) || 0), 0) / book.chapters.length * 100) : 0;
    const card = document.createElement('article'); card.className = 'book-card';
    card.innerHTML = `<div class="book-cover ${coverClass(book)}"><span class="cover-letter">${safeText((book.title || 'L').trim().slice(0, 1).toUpperCase())}</span></div><div class="book-info"><h3 title="${safeText(book.title)}">${safeText(book.title)}</h3><p>${safeText(book.author || book.filename)} · ${safeText(book.format)} · ${safeText(languageName(book.language))}</p><div class="book-progress"><span style="width:${Math.min(100, progress)}%"></span></div><div class="book-card-footer"><small>${book.chapters.length} 章 · ${Math.round((book.totalWords || 0) / 1000)}k 词</small><div class="book-card-actions"><button class="mini-button open-book">打开</button><button class="mini-button delete-book">删除</button></div></div></div>`;
    card.querySelector('.open-book').addEventListener('click', () => openBook(book.id));
    card.querySelector('.book-cover').addEventListener('click', () => openBook(book.id));
    card.querySelector('.delete-book').addEventListener('click', async () => {
      if (!confirm(`从本机书架删除《${book.title}》？相关摘录也会删除，词本中的词条不会删除。`)) return;
      await dbDelete('books', book.id); state.books = state.books.filter(b => b.id !== book.id); renderLibrary(); toast('已删除书籍。');
    });
    grid.appendChild(card);
  }
}

async function openBook(id) {
  const book = state.books.find(b => b.id === id); if (!book) return;
  state.activeBook = book; state.currentChapter = Math.max(0, Math.min(book.currentChapter || 0, book.chapters.length - 1));
  book.lastOpened = Date.now(); await persistBook(book);
  document.querySelectorAll('.view').forEach(view => view.classList.remove('active'));
  $('readerView').classList.add('active');
  $('readerBookTitle').textContent = book.title;
  $('readerBookMeta').textContent = `${book.format} · ${book.chapters.length} 章 · 自动识别 ${languageName(book.languageDetected || book.language)}`;
  $('readerLanguage').value = book.language;
  state.dark = book.readerTheme === 'dark'; document.body.classList.toggle('reader-dark', state.dark);
  state.fontSize = Number(book.fontSize) || 19; document.documentElement.style.setProperty('--reader-size', `${state.fontSize}px`);
  renderToc(); renderChapter(true);
  $('tocPanel').classList.remove('open');
}
function renderToc() {
  const list = $('tocList'); list.innerHTML = '';
  state.activeBook.chapters.forEach((chapter, i) => {
    const btn = document.createElement('button'); btn.className = `toc-item ${i === state.currentChapter ? 'active' : ''}`; btn.textContent = `${String(i + 1).padStart(2, '0')}  ${chapter.title}`;
    btn.addEventListener('click', () => { state.currentChapter = i; renderToc(); renderChapter(true); $('tocPanel').classList.remove('open'); });
    list.appendChild(btn);
  });
}
function textNodesIn(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode(node) {
    const parent = node.parentElement;
    if (!parent || !node.nodeValue.length || parent.closest('script,style,svg,textarea,button,pre,code')) return NodeFilter.FILTER_REJECT;
    return NodeFilter.FILTER_ACCEPT;
  }});
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode); return nodes;
}
function normaliseSpacing(value) { return String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim(); }
function buildTextIndex(root) {
  const nodes = textNodesIn(root);
  let text = '';
  const map = [];
  let previousBlock = null;
  for (const node of nodes) {
    const block = node.parentElement?.closest('p,li,blockquote,h1,h2,h3,h4,h5,h6,td,th') || node.parentElement;
    if (previousBlock && block !== previousBlock && text && !text.endsWith(' ')) { text += ' '; map.push(null); }
    for (let i = 0; i < node.nodeValue.length; i++) {
      const char = node.nodeValue[i];
      if (/\s/.test(char)) {
        if (!text.endsWith(' ')) { text += ' '; map.push({ node, start: i, end: i + 1 }); }
      } else {
        text += char; map.push({ node, start: i, end: i + 1 });
      }
    }
    previousBlock = block;
  }
  return { text, map, nodes };
}
function applySavedHighlights(root, book, chapterIndex) {
  const annotations = (book.highlights || []).filter(h => h.chapterIndex === chapterIndex && h.quote);
  if (!annotations.length) return;
  const index = buildTextIndex(root);
  const operations = [];
  for (const annotation of annotations) {
    const quote = normaliseSpacing(annotation.quote);
    if (!quote) continue;
    const at = index.text.indexOf(quote);
    if (at < 0) continue;
    const selected = index.map.slice(at, at + quote.length);
    let group = null;
    for (const point of selected) {
      if (!point) { group = null; continue; }
      if (group && group.node === point.node && group.end === point.start) group.end = point.end;
      else { group = { node: point.node, start: point.start, end: point.end, id: annotation.id }; operations.push(group); }
    }
  }
  const nodeOrder = new Map(index.nodes.map((node, i) => [node, i]));
  operations.sort((a, b) => (nodeOrder.get(b.node) || 0) - (nodeOrder.get(a.node) || 0) || b.start - a.start);
  for (const op of operations) {
    if (!op.node.isConnected || op.end <= op.start) continue;
    try { const range = document.createRange(); range.setStart(op.node, op.start); range.setEnd(op.node, op.end); const mark = document.createElement('mark'); mark.className = 'saved-highlight'; mark.dataset.id = op.id; range.surroundContents(mark); } catch { /* overlapping annotations are skipped */ }
  }
}

function decorateWords(root, lang) {
  const langVocab = new Map(state.vocab.filter(v => v.lang === lang).map(v => [normaliseWord(v.word), v]));
  const nodes = textNodesIn(root);
  const tokenRe = /[\p{L}\p{M}]+(?:[’'\-][\p{L}\p{M}]+)*/gu;
  for (const node of nodes) {
    const text = node.nodeValue; tokenRe.lastIndex = 0; let match; let last = 0; const fragment = document.createDocumentFragment(); let changed = false;
    while ((match = tokenRe.exec(text))) {
      changed = true;
      if (match.index > last) fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
      const token = document.createElement('span'); token.className = 'word-token'; token.textContent = match[0]; token.dataset.word = match[0]; token.dataset.lang = lang;
      const entry = langVocab.get(normaliseWord(match[0]));
      if (entry && (entry.status === 'learning' || entry.status === 'known')) {
        token.classList.add('is-vocab'); if (entry.status === 'known') token.classList.add('is-known');
        const meaning = entry.translation || entry.meaning || entry.definition || '';
        if (meaning) token.dataset.meaning = meaning.replace(/[\r\n]+/g, ' ').slice(0, 90);
        token.title = meaning || entry.word;
      }
      fragment.appendChild(token); last = match.index + match[0].length;
    }
    if (changed) { if (last < text.length) fragment.appendChild(document.createTextNode(text.slice(last))); node.parentNode.replaceChild(fragment, node); }
  }
}
function syncWordDecoration(entry) {
  if (!state.activeBook || state.activeBook.language !== entry.lang) return;
  const meaning = entry.translation || entry.meaning || entry.definition || '';
  $('chapterContent').querySelectorAll('.word-token').forEach(token => {
    if (normaliseWord(token.dataset.word) !== normaliseWord(entry.word)) return;
    if (entry.status === 'learning' || entry.status === 'known') {
      token.classList.add('is-vocab');
      token.classList.toggle('is-known', entry.status === 'known');
      if (meaning) token.dataset.meaning = meaning.replace(/[\r\n]+/g, ' ').slice(0, 90);
      token.title = meaning || entry.word;
    }
  });
}

function renderChapter(restore) {
  const book = state.activeBook; if (!book) return;
  const chapter = book.chapters[state.currentChapter];
  const previousScroll = $('readerView').scrollTop;
  $('chapterTitle').textContent = chapter.title || '';
  $('chapterCounter').textContent = `CHAPTER ${state.currentChapter + 1} / ${book.chapters.length}`;
  $('prevChapter').disabled = state.currentChapter === 0; $('nextChapter').textContent = state.currentChapter === book.chapters.length - 1 ? '回到书架' : '下一章 →';
  $('chapterContent').innerHTML = chapter.html;
  applySavedHighlights($('chapterContent'), book, state.currentChapter);
  decorateWords($('chapterContent'), book.language);
  const progress = Number(book.progress?.[state.currentChapter]) || 0;
  $('readProgress').textContent = `${Math.round(progress * 100)}%`;
  $('readerView').scrollTop = 0;
  requestAnimationFrame(() => {
    const reader = $('readerView');
    if (restore) reader.scrollTop = progress * Math.max(0, reader.scrollHeight - reader.clientHeight);
    else reader.scrollTop = previousScroll;
  });
  book.currentChapter = state.currentChapter; persistBook(book).catch(console.error);
  renderToc();
}
function saveReadProgress() {
  if (!state.activeBook) return;
  const scrollable = $('readerView');
  const maxScroll = Math.max(1, scrollable.scrollHeight - scrollable.clientHeight);
  const fraction = Math.max(0, Math.min(1, scrollable.scrollTop / maxScroll));
  state.activeBook.progress = state.activeBook.progress || {}; state.activeBook.progress[state.currentChapter] = fraction;
  state.activeBook.currentChapter = state.currentChapter;
  $('readProgress').textContent = `${Math.round(fraction * 100)}%`;
  persistBook(state.activeBook).catch(console.error);
}

function contextAroundToken(token) {
  const p = token.closest('p,li,blockquote,h1,h2,h3,td') || token.parentElement;
  const text = (p?.textContent || token.textContent).replace(/\s+/g, ' ').trim();
  return text.length > 420 ? text.slice(0, 420) : text;
}
// 译文与原文相同、或是接口的限额警告，都算没翻出来
function isBadTranslation(out, text) { return !out || /MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID (SOURCE|TARGET) LANGUAGE/i.test(out) || out.trim().toLocaleLowerCase() === text.trim().toLocaleLowerCase(); }
async function translateGoogle(text, source, target) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(apiLanguage(source))}&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(text.slice(0, 900))}`;
  if (Date.now() < (state.googleDownUntil || 0)) return '';
  const response = await fetch(url, { signal: AbortSignal.timeout?.(3000) }).catch(error => { state.googleDownUntil = Date.now() + 60000; throw error; });
  if (!response.ok) return '';
  return ((await response.json())?.[0] || []).map(part => part[0] || '').join('').trim();
}
// 依次尝试：Google（本书语言）→ Google（自动识别，应对语言判断错误）→ MyMemory
async function translateFree(text, source, target) {
  if (!text) return '';
  for (const [index, attempt] of [() => translateGoogle(text, source, target), () => translateGoogle(text, 'auto', target), () => translateMyMemory(text, source, target)].entries()) {
    const out = await attempt().catch(() => '');
    if (!isBadTranslation(out, text)) { state.lastProvider = index < 2 ? 'Google' : 'MyMemory'; return out; }
  }
  return '';
}
async function translateMyMemory(text, source, target) {
  if (!text || !source || source === target) return '';
  const targetCode = target === 'zh-TW' ? 'zh-TW' : target;
  const sourceCode = apiLanguage(source);
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 450))}&langpair=${encodeURIComponent(sourceCode)}%7C${encodeURIComponent(targetCode)}`;
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`免费翻译接口暂时不可用（${response.status}）。`);
  const data = await response.json();
  const translated = data?.responseData?.translatedText;
  if (!translated || data?.responseStatus > 299) return '';
  return decodeHtmlEntities(translated);
}
function decodeHtmlEntities(value) { const el = document.createElement('textarea'); el.innerHTML = String(value || ''); return el.value; }
async function lookupFreeDictionary(word) {
  const response = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, { signal: AbortSignal.timeout?.(2500) });
  if (!response.ok) return null;
  const data = await response.json(); const first = data?.[0]; if (!first) return null;
  const phonetic = first.phonetics?.find(p => p.text)?.text || first.phonetic || '';
  const audio = first.phonetics?.find(p => p.audio)?.audio || '';
  const definitions = [];
  for (const meaning of first.meanings || []) for (const def of (meaning.definitions || []).slice(0, 2)) definitions.push(`${meaning.partOfSpeech || ''}: ${def.definition || ''}${def.example ? `\n例句：${def.example}` : ''}`);
  return { phonetic, audio, definition: definitions.slice(0, 4).join('\n') };
}
async function lookupWithAI(word, sentence, lang) {
  if (!state.settings.aiBaseUrl || !state.settings.aiModel || !state.aiKey) return null;
  const base = state.settings.aiBaseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.aiKey}` }, body: JSON.stringify({
    model: state.settings.aiModel, temperature: 0.2, messages: [
      { role: 'system', content: `你是多语言阅读词典。目标语言为 ${state.settings.targetLanguage}。请结合句子解释指定词在当前语境中的意思。用目标语言简洁回答：词性、当前语境义、必要时补充其他常见义。不要臆造。` },
      { role: 'user', content: `语言：${lang}\n词语：${word}\n上下文：${sentence}\n请给出简明释义。` }
    ]
  }) });
  if (!response.ok) throw new Error(`AI 接口返回 ${response.status}，请检查接口地址、模型和密钥。`);
  const data = await response.json();
  return data?.choices?.[0]?.message?.content?.trim() || null;
}

async function lookupToken(token) {
  const seq = state.lookupSeq = (state.lookupSeq || 0) + 1;
  showUnmark(token.closest('mark.saved-highlight')?.dataset.id);
  const word = token.dataset.word || token.textContent; const lang = token.dataset.lang || state.activeBook.language;
  const id = vocabId(lang, word); state.lookupWordKey = id;
  let entry = state.vocab.find(v => v.id === id);
  const sentence = contextAroundToken(token);
  if (!entry) entry = { id, word, lang, status: 'seen', count: 0, firstSeen: Date.now(), sourceBook: state.activeBook.id, contexts: [] };
  entry.count = (entry.count || 0) + 1; entry.lastSeen = Date.now(); entry.sourceBook = state.activeBook.id;
  entry.contexts = entry.contexts || [];
  if (sentence && !entry.contexts.includes(sentence)) entry.contexts.unshift(sentence);
  entry.contexts = entry.contexts.slice(0, 5);
  if (entry.count >= 2 && entry.status === 'seen') entry.status = 'learning';
  $('lookupWord').textContent = word; $('lookupLang').textContent = languageName(lang); $('lookupPhonetic').textContent = '';
  $('lookupMeaning').textContent = '查询中…'; $('lookupContext').textContent = ''; $('lookupStatus').textContent = '';
  $('lookupCard').hidden = false; $('lookupActions').hidden = false; $('selectionToolbar').hidden = true;
  state.lookupSentence = sentence; $('sentenceButton').hidden = !sentence;
  persistVocab(entry).catch(() => toast('词本保存失败。'));

  const mode = state.settings.lookupSource || 'auto';
  const target = state.settings.targetLanguage;
  $('sourceSelect').value = mode;
  $('saveWordButton').textContent = entry.status === 'learning' ? '已在学习词本' : '＋ 加入学习';
  $('knownWordButton').textContent = entry.status === 'known' ? '已标记认识' : '标记为认识';
  $('lookupContext').textContent = sentence ? `原文：${sentence}` : '';
  let result = '', source = '', note = '', phonetic = '';
  if (mode === 'auto' || mode === 'local') {
    const hit = await dictionaryLookup(lang, word).catch(() => null);
    if (hit) { result = hit.meaning; phonetic = hit.phonetic || ''; source = '本机词典'; }
    else if (mode === 'local') note = '本机词典里没有这个词。';
  }
  if (!result && (mode === 'ai' || (mode === 'auto' && state.aiKey))) {
    if (!state.aiKey) note = '请先在设置里填写 AI 接口和 Key（Key 每次打开需重填）。';
    else try { result = await lookupWithAI(word, sentence, lang) || ''; if (result) source = 'AI'; } catch (error) { note = error.message || 'AI 查询失败。'; }
  }
  if (!result && (mode === 'auto' || mode === 'api')) {
    result = await translateFree(word, lang, target).catch(() => '');
    if (result) source = `免费 API（${state.lastProvider}）`; else note = '免费 API 没有返回结果。';
  }
  const saved = entry.meaning || entry.translation;
  if (!result && saved) { result = saved; source = '上次保存的释义'; }
  if (result && source !== '上次保存的释义') { entry.translation = result; entry.meaning = ''; entry.definition = ''; entry.phonetic = phonetic || entry.phonetic; }
  if (state.vocab.some(v => v.id === entry.id)) persistVocab(entry).catch(() => {});
  if (seq !== state.lookupSeq) return;
  $('lookupPhonetic').textContent = entry.phonetic || '';
  $('lookupMeaning').textContent = result || note || '没有查到释义。';
  $('lookupStatus').textContent = `来源：${source || '无'} · 已查 ${entry.count} 次${note && result ? ` · ${note}` : ''}`;
  setTimeout(() => syncWordDecoration(entry), 50);
}
function formatLookupMeaning(entry) {
  const parts = [];
  if (entry.meaning) parts.push(entry.meaning);
  else if (entry.translation) parts.push(`译义：${entry.translation}`);
  if (entry.definition) parts.push(`词典：${entry.definition}`);
  return parts.join('\n\n') || '尚无释义。连接网络后可重新查询，或在设置中添加个人词典。';
}
async function translateWithAI(text, source, target) {
  if (!state.settings.aiBaseUrl || !state.settings.aiModel || !state.aiKey) return '';
  const base = state.settings.aiBaseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.aiKey}` }, body: JSON.stringify({
    model: state.settings.aiModel, temperature: 0.2, messages: [
      { role: 'system', content: `将用户给出的 ${source} 文本准确翻译成 ${target}。保留语气、段落结构和专有名词，不添加解释。只输出译文。` },
      { role: 'user', content: text.slice(0, 2500) }
    ]
  }) });
  if (!response.ok) throw new Error(`AI 翻译接口返回 ${response.status}。`);
  return (await response.json())?.choices?.[0]?.message?.content?.trim() || '';
}
async function translateSelectedPassage() {
  const phrase = state.pendingQuote;
  if (!phrase || !state.activeBook) return;
  const source = state.activeBook.language;
  const target = state.settings.targetLanguage;
  const seq = state.lookupSeq = (state.lookupSeq || 0) + 1;
  state.lookupWordKey = null; showUnmark(null);
  $('lookupWord').textContent = '选中段落';
  $('lookupLang').textContent = `${languageName(source)} → ${languageName(target)}`;
  $('lookupPhonetic').textContent = '';
  $('lookupMeaning').textContent = '正在翻译…';
  $('lookupContext').textContent = `原文：${phrase}`;
  $('lookupActions').hidden = true; $('sentenceButton').hidden = true;
  $('lookupStatus').textContent = '优先使用你配置的 AI 接口；否则使用免费翻译服务。';
  $('lookupCard').hidden = false;
  $('selectionToolbar').hidden = true;
  try {
    const mode = state.settings.lookupSource || 'auto';
    let translated = '', via = '';
    if (state.aiKey && (mode === 'auto' || mode === 'ai')) { translated = await translateWithAI(phrase, languageName(source), languageName(target)).catch(() => ''); if (translated) via = 'AI'; }
    if (!translated && (mode === 'auto' || mode === 'api')) { translated = await translateFree(phrase, source, target); if (translated) via = `免费 API（${state.lastProvider}）`; }
    if (seq !== state.lookupSeq) return;
    $('lookupMeaning').textContent = translated || (mode === 'local' ? '本机词典只能查单词，整句请切换到「自动」「API」或「AI」。' : mode === 'ai' && !state.aiKey ? '请先在设置里填写 AI Key。' : '翻译失败：请检查网络。');
    $('lookupStatus').textContent = `来源：${via || '无'}`;
  } catch (error) {
    if (seq !== state.lookupSeq) return;
    $('lookupMeaning').textContent = error.message || '翻译暂不可用。';
    $('lookupStatus').textContent = '请检查网络或稍后重试。';
  }
}

function closeLookup() {
  state.lookupSeq = (state.lookupSeq || 0) + 1; $('lookupCard').hidden = true; state.lookupWordKey = null;
}
function showUnmark(id) { state.tappedHighlight = id || null; $('unhighlightButton').hidden = !id; }
async function removeHighlights(book, ids) {
  book.highlights = (book.highlights || []).filter(h => !ids.includes(h.id));
  await persistBook(book);
}
async function unhighlight(ids) {
  if (!ids.length || !state.activeBook) return;
  await removeHighlights(state.activeBook, ids);
  showUnmark(null); $('selectionToolbar').hidden = true; window.getSelection()?.removeAllRanges(); renderChapter(false); toast('已取消高亮。');
}
async function removeCurrentWord() {
  const id = state.lookupWordKey; if (!id) return;
  await dbDelete('vocab', id); state.vocab = state.vocab.filter(v => v.id !== id);
  closeLookup(); renderChapter(false); toast('已取消翻译和单词标记。');
}

async function saveCurrentWord(status) {
  if (!state.lookupWordKey) return;
  const entry = state.vocab.find(v => v.id === state.lookupWordKey); if (!entry) return;
  entry.status = status; entry.updatedAt = Date.now(); await persistVocab(entry);
  $('saveWordButton').textContent = status === 'learning' ? '已在学习词本' : '＋ 加入学习';
  $('knownWordButton').textContent = status === 'known' ? '已标记认识' : '标记为认识';
  $('lookupStatus').textContent = status === 'known' ? '已标记为认识。' : '已加入学习词本，并会在后续阅读中高亮。';
  renderChapter(false); toast(status === 'known' ? '已标记为认识。' : '已加入学习词本。');
}
async function reLookupCurrent() {
  const entry = state.vocab.find(v => v.id === state.lookupWordKey); if (!entry) return;
  entry.translation = ''; entry.meaning = ''; entry.definition = ''; await persistVocab(entry);
  const token = Array.from($('chapterContent').querySelectorAll('.word-token')).find(el => vocabId(el.dataset.lang, el.dataset.word) === state.lookupWordKey);
  if (token) lookupToken(token); else { $('lookupMeaning').textContent = '请在正文中重新点选该单词。'; }
}

function renderVocabulary() {
  const languages = [...new Set(state.vocab.filter(v => v.status !== 'seen').map(v => v.lang))].sort();
  const filters = $('languageFilters'); filters.innerHTML = '';
  const all = document.createElement('button'); all.className = `filter-chip ${state.activeLanguageFilter === 'all' ? 'active' : ''}`; all.textContent = '全部语言'; all.addEventListener('click', () => { state.activeLanguageFilter = 'all'; renderVocabulary(); }); filters.appendChild(all);
  languages.forEach(lang => { const b = document.createElement('button'); b.className = `filter-chip ${state.activeLanguageFilter === lang ? 'active' : ''}`; b.textContent = languageName(lang); b.addEventListener('click', () => { state.activeLanguageFilter = lang; renderVocabulary(); }); filters.appendChild(b); });
  const visibleAll = state.vocab.filter(v => v.status !== 'seen');
  const visible = visibleAll.filter(v => state.activeLanguageFilter === 'all' || v.lang === state.activeLanguageFilter).filter(v => {
    const q = $('vocabSearch').value.toLocaleLowerCase().trim(); return !q || `${v.word} ${v.translation || ''} ${v.meaning || ''} ${v.definition || ''}`.toLocaleLowerCase().includes(q);
  }).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  $('vocabSummary').innerHTML = `<span><strong>${visibleAll.length}</strong> 词条</span><span><strong>${visibleAll.filter(v => v.status === 'learning').length}</strong> 学习中</span><span><strong>${visibleAll.filter(v => v.status === 'known').length}</strong> 已认识</span>`;
  $('emptyVocab').classList.toggle('visible', visibleAll.length === 0); $('vocabList').innerHTML = '';
  for (const entry of visible) {
    const item = document.createElement('article'); item.className = 'vocab-item';
    const meaning = entry.meaning || entry.translation || entry.definition || '尚无释义';
    item.innerHTML = `<div><div class="vocab-term">${safeText(entry.word)}</div><small>${safeText(languageName(entry.lang))} · 遇见 ${entry.count || 1} 次</small></div><div><div class="vocab-meaning">${safeText(meaning).replace(/\n/g, '<br>')}</div><div class="vocab-context">${safeText(entry.contexts?.[0] || '')}</div></div><div class="vocab-item-actions"><span class="status-pill ${entry.status === 'known' ? 'known' : ''}">${entry.status === 'known' ? '认识' : '学习中'}</span><button class="mini-button toggle-known">${entry.status === 'known' ? '改为学习' : '认识'}</button><button class="mini-button remove-vocab">移除</button></div>`;
    item.querySelector('.toggle-known').addEventListener('click', async () => { entry.status = entry.status === 'known' ? 'learning' : 'known'; await persistVocab(entry); renderVocabulary(); });
    item.querySelector('.remove-vocab').addEventListener('click', async () => { await dbDelete('vocab', entry.id); state.vocab = state.vocab.filter(v => v.id !== entry.id); renderVocabulary(); });
    $('vocabList').appendChild(item);
  }
}
function renderNotes() {
  const notes = [];
  for (const book of state.books) for (const item of (book.highlights || [])) notes.push({ ...item, bookTitle: book.title, bookId: book.id, chapterTitle: book.chapters[item.chapterIndex]?.title || '' });
  notes.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  $('emptyNotes').classList.toggle('visible', !notes.length); $('notesList').innerHTML = '';
  for (const note of notes) {
    const card = document.createElement('article'); card.className = 'note-card';
    card.innerHTML = `<blockquote>${safeText(note.quote)}</blockquote>${note.note ? `<p>${safeText(note.note)}</p>` : ''}<footer><span>${safeText(note.bookTitle)} · ${safeText(note.chapterTitle)} · ${formatDate(note.createdAt)}</span><button>打开原文</button><button class="delete-note">取消高亮</button></footer>`;
    card.querySelector('button').addEventListener('click', () => openBook(note.bookId)); card.querySelector('.delete-note').addEventListener('click', async () => { await removeHighlights(state.books.find(b => b.id === note.bookId), [note.id]); renderNotes(); });
    $('notesList').appendChild(card);
  }
}

function getSelectedText() { const selection = window.getSelection(); if (!selection || selection.isCollapsed) return ''; const text = selection.toString().trim(); return text.length > 900 ? text.slice(0, 900) : text; }
function showSelectionToolbar() {
  if (!$('readerView').classList.contains('active')) return;
  clearTimeout(state.selectionTimer);
  state.selectionTimer = setTimeout(() => {
    const selection = getSelectedText();
    if (!selection || !$('chapterContent').contains(window.getSelection()?.anchorNode)) return;
    const range = window.getSelection().getRangeAt(0);
    state.selectedMarks = [...new Set([...$('chapterContent').querySelectorAll('mark.saved-highlight')].filter(m => range.intersectsNode(m)).map(m => m.dataset.id))];
    $('unhighlightSelection').hidden = !state.selectedMarks.length;
    state.pendingQuote = normaliseSpacing(selection); $('selectionPreview').textContent = state.pendingQuote; $('selectionToolbar').hidden = false; $('lookupCard').hidden = true;
  }, 180);
}
async function saveAnnotation(noteText) {
  const quote = normaliseSpacing(state.pendingQuote); if (!quote || !state.activeBook) return;
  state.activeBook.highlights = state.activeBook.highlights || [];
  state.activeBook.highlights.push({ id: uid(), chapterIndex: state.currentChapter, quote, note: noteText || '', createdAt: Date.now() });
  await persistBook(state.activeBook); $('selectionToolbar').hidden = true; window.getSelection()?.removeAllRanges(); renderChapter(false); toast(noteText ? '笔记已保存。' : '已添加高亮。');
}

function openSettings() {
  $('targetLanguage').value = state.settings.targetLanguage || 'zh-TW';
  $('defaultLanguage').value = state.settings.defaultLanguage || 'auto';
  $('aiBaseUrl').value = state.settings.aiBaseUrl || ''; $('aiModel').value = state.settings.aiModel || ''; $('aiApiKey').value = state.aiKey || '';
  $('settingsDialog').showModal();
}
async function saveSettings() {
  state.settings.targetLanguage = $('targetLanguage').value; state.settings.defaultLanguage = $('defaultLanguage').value;
  state.settings.aiBaseUrl = $('aiBaseUrl').value.trim(); state.settings.aiModel = $('aiModel').value.trim();
  state.aiKey = $('aiApiKey').value.trim();
  await dbPut('settings', { key: 'preferences', ...state.settings });
  $('settingsDialog').close(); toast('设置已保存。AI Key 仅在当前页面内存中有效。');
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function exportBackup() {
  const payload = { app: 'LexiShelf', version: 1, exportedAt: new Date().toISOString(), books: state.books, vocab: state.vocab, dictionary: state.dictionary, settings: state.settings };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  downloadBlob(blob, `lexishelf-backup-${new Date().toISOString().slice(0, 10)}.json`); toast('备份文件已生成。');
}
async function restoreBackup(file) {
  const payload = JSON.parse(await file.text());
  if (!payload || !Array.isArray(payload.books) || !Array.isArray(payload.vocab)) throw new Error('备份文件格式不正确。');
  const mergeById = (current, incoming) => {
    const map = new Map(current.map(item => [item.id, item]));
    incoming.forEach(item => { if (item && item.id) map.set(item.id, item); });
    return [...map.values()];
  };
  state.books = mergeById(state.books, payload.books.filter(book => Array.isArray(book.chapters)));
  state.vocab = mergeById(state.vocab, payload.vocab);
  state.dictionary = mergeById(state.dictionary, Array.isArray(payload.dictionary) ? payload.dictionary : []);
  for (const book of state.books) await dbPut('books', book);
  for (const entry of state.vocab) await dbPut('vocab', entry);
  for (const entry of state.dictionary) await dbPut('dictionary', entry);
  if (payload.settings && typeof payload.settings === 'object') {
    state.settings = { ...state.settings, ...payload.settings };
    await dbPut('settings', { key: 'preferences', ...state.settings });
  }
  renderLibrary(); renderVocabulary(); renderNotes();
  toast(`备份已合并：${payload.books.length} 本书、${payload.vocab.length} 个词条。`);
}

function csvCells(line) {
  const cells = []; let cell = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) { if (c !== '"') cell += c; else if (line[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true; else if (c === ',') { cells.push(cell); cell = ''; } else cell += c;
  }
  cells.push(cell); return cells;
}
async function* fileLines(file) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader(); let rest = '';
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    const lines = (rest + value).split('\n'); rest = lines.pop();
    for (const line of lines) yield line.replace(/\r$/, '');
  }
  if (rest) yield rest;
}
// 离线词典单独存放，按需读取，不进入学习词本
async function importPersonalDictionary(file) {
  const fallback = state.settings.defaultLanguage === 'auto' ? 'en' : state.settings.defaultLanguage;
  const ext = fileExtension(file.name); let batch = new Map(), aliases = [], count = 0, header = null;
  const add = (word, meaning, lang, extra = {}) => {
    word = String(word || '').trim(); meaning = String(meaning || '').replace(/\\n/g, '\n').trim();
    if (!word || !meaning) return;
    const id = vocabId(lang, word); const old = batch.get(id);
    if (old && !old.meaning.includes(meaning)) meaning = `${old.meaning}\n${meaning}`;
    batch.set(id, { ...old, id, word, lang, meaning, ...extra });
  };
  const flush = async () => {
    if (!batch.size && !aliases.length) return;
    const tx = state.db.transaction('dictionary', 'readwrite'); const store = tx.objectStore('dictionary');
    for (const item of batch.values()) store.put(item);
    // 变形只在没有同名词条时写入
    for (const item of aliases) store.add(item).onerror = e => { e.preventDefault(); e.stopPropagation(); };
    await txDone(tx); count += batch.size; batch = new Map(); aliases = []; toast(`正在导入词典… ${count} 条`);
  };
  if (ext === 'json') {
    const data = JSON.parse(await file.text());
    for (const row of Array.isArray(data) ? data : Object.entries(data).map(([word, meaning]) => ({ word, meaning }))) add(row.word || row.term, row.meaning || row.translation || row.definition, row.lang || row.language || fallback);
  } else for await (const line of fileLines(file)) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (ext === 'jsonl') {
      let row; try { row = JSON.parse(line); } catch { continue; }
      const lang = row.lang_code || fallback;
      const base = row.senses?.find(x => x.form_of)?.form_of?.[0]?.word;
      add(row.word, (row.senses || []).flatMap(x => x.glosses || []).join('；'), lang, base ? { base } : {});
      for (const f of row.forms || []) if (/^\p{L}+$/u.test(f.form || '') && f.form !== row.word) aliases.push({ id: vocabId(lang, f.form), word: f.form, lang, meaning: `${row.word} 的变形`, base: row.word });
    } else if (!header && !count && !batch.size && /^word,/i.test(line)) header = csvCells(line);
    else if (header) { const c = csvCells(line); add(c[header.indexOf('word')], c[header.indexOf('translation')], 'en', { phonetic: c[header.indexOf('phonetic')] || '' }); }
    else { const c = ext === 'csv' ? csvCells(line) : line.split('\t'); add(c[0], c.slice(1).join(' '), fallback); }
    if (batch.size >= 3000) await flush();
  }
  await flush(); toast(`词典导入完成，共 ${count} 条。`);
}
async function dictionaryLookup(lang, word) {
  const get = w => reqToPromise(state.db.transaction('dictionary', 'readonly').objectStore('dictionary').get(vocabId(lang, w)));
  // 意大利语省音形式：l'amico → amico
  const hit = await get(word) || (/[’']/.test(word) ? await get(word.split(/[’']/).pop()) : null);
  if (!hit) return null;
  const root = hit.base ? await get(hit.base) : null;
  return { ...hit, meaning: root ? `${hit.meaning}\n原形 ${root.word}：${root.meaning}` : hit.meaning };
}

function wireEvents() {
  $('brandHome').addEventListener('click', () => { $('readerView').classList.remove('active'); switchView('library'); });
  document.querySelectorAll('.nav-item').forEach(btn => btn.addEventListener('click', () => { $('readerView').classList.remove('active'); switchView(btn.dataset.view); }));
  $('importButton').addEventListener('click', () => $('bookInput').click()); $('dropImportButton').addEventListener('click', () => $('bookInput').click()); $('emptyImportButton').addEventListener('click', () => $('bookInput').click());
  $('bookInput').addEventListener('change', e => handleBookFiles(e.target.files));
  $('dropZone').addEventListener('dragover', e => { e.preventDefault(); $('dropZone').classList.add('dragover'); }); $('dropZone').addEventListener('dragleave', () => $('dropZone').classList.remove('dragover'));
  $('dropZone').addEventListener('drop', e => { e.preventDefault(); $('dropZone').classList.remove('dragover'); handleBookFiles(e.dataTransfer.files); });
  $('settingsButton').addEventListener('click', openSettings); $('settingsForm').addEventListener('submit', e => { e.preventDefault(); saveSettings(); });
  $('dictionaryImportButton').addEventListener('click', () => $('dictionaryInput').click());
  $('dictionaryInput').addEventListener('change', async e => { if (e.target.files[0]) await importPersonalDictionary(e.target.files[0]).catch(err => toast(err.message || '词典导入失败。')); e.target.value = ''; });
  $('exportButton').addEventListener('click', exportBackup); $('backupFromSettings').addEventListener('click', exportBackup);
  $('restoreBackupButton').addEventListener('click', () => $('backupInput').click());
  $('backupInput').addEventListener('change', async e => { if (e.target.files[0]) { try { await restoreBackup(e.target.files[0]); $('settingsDialog').close(); } catch (error) { toast(error.message || '备份恢复失败。'); } } e.target.value = ''; });
  $('vocabSearch').addEventListener('input', renderVocabulary);
  $('backToLibrary').addEventListener('click', () => { saveReadProgress(); $('readerView').classList.remove('active'); switchView('library'); });
  $('fontDown').addEventListener('click', async () => { state.fontSize = Math.max(14, state.fontSize - 1); document.documentElement.style.setProperty('--reader-size', `${state.fontSize}px`); state.activeBook.fontSize = state.fontSize; await persistBook(state.activeBook); });
  $('fontUp').addEventListener('click', async () => { state.fontSize = Math.min(30, state.fontSize + 1); document.documentElement.style.setProperty('--reader-size', `${state.fontSize}px`); state.activeBook.fontSize = state.fontSize; await persistBook(state.activeBook); });
  $('themeToggle').addEventListener('click', async () => { state.dark = !state.dark; document.body.classList.toggle('reader-dark', state.dark); state.activeBook.readerTheme = state.dark ? 'dark' : 'light'; await persistBook(state.activeBook); });
  $('readerLanguage').addEventListener('change', async e => { if (!state.activeBook) return; state.activeBook.language = e.target.value; await persistBook(state.activeBook); $('readerBookMeta').textContent = `${languageName(state.activeBook.language)} · ${state.activeBook.format} · ${state.activeBook.chapters.length} 章`; renderChapter(false); toast(`本书词汇语言已设为 ${languageName(state.activeBook.language)}。`); });
  $('tocButton').addEventListener('click', () => $('tocPanel').classList.toggle('open')); $('closeToc').addEventListener('click', () => $('tocPanel').classList.remove('open'));
  $('prevChapter').addEventListener('click', () => { if (state.currentChapter > 0) { saveReadProgress(); state.currentChapter--; renderChapter(true); } });
  $('nextChapter').addEventListener('click', () => { if (state.currentChapter < state.activeBook.chapters.length - 1) { saveReadProgress(); state.currentChapter++; renderChapter(true); } else { saveReadProgress(); $('readerView').classList.remove('active'); switchView('library'); } });
  $('readerView').addEventListener('scroll', () => { if (!state.activeBook) return; clearTimeout(state.progressTimer); state.progressTimer = setTimeout(saveReadProgress, 450); });
  $('chapterContent').addEventListener('click', e => { const token = e.target.closest('.word-token'); if (token) lookupToken(token); });
  $('closeLookup').addEventListener('click', closeLookup);
  $('sourceSelect').addEventListener('change', async e => {
    state.settings.lookupSource = e.target.value; await dbPut('settings', { key: 'preferences', ...state.settings });
    const token = [...$('chapterContent').querySelectorAll('.word-token')].find(el => vocabId(el.dataset.lang, el.dataset.word) === state.lookupWordKey);
    if (token) lookupToken(token);
  });
  $('speakWordButton').addEventListener('click', () => { const v = state.vocab.find(x => x.id === state.lookupWordKey); if (v) startPlayer([[[v.word, v.lang]]], false); });
  $('sentenceButton').addEventListener('click', () => { state.pendingQuote = state.lookupSentence; translateSelectedPassage(); });
  $('removeWordButton').addEventListener('click', removeCurrentWord);
  $('unhighlightButton').addEventListener('click', () => unhighlight([state.tappedHighlight].filter(Boolean)));
  $('unhighlightSelection').addEventListener('click', () => unhighlight(state.selectedMarks || []));
  $('saveWordButton').addEventListener('click', () => saveCurrentWord('learning'));
  $('knownWordButton').addEventListener('click', () => saveCurrentWord('known'));
  $('lookupAgainButton').addEventListener('click', reLookupCurrent);
  $('chapterContent').addEventListener('mouseup', showSelectionToolbar); $('chapterContent').addEventListener('touchend', showSelectionToolbar);
  $('translateSelection').addEventListener('click', translateSelectedPassage);
  $('highlightSelection').addEventListener('click', () => saveAnnotation(''));
  $('noteSelection').addEventListener('click', () => { $('selectedQuote').textContent = state.pendingQuote; $('noteText').value = ''; $('noteDialog').showModal(); });
  $('noteForm').addEventListener('submit', e => { e.preventDefault(); saveAnnotation($('noteText').value.trim()); $('noteDialog').close(); });
  document.addEventListener('selectionchange', () => { if ($('readerView').classList.contains('active')) showSelectionToolbar(); });
  window.addEventListener('beforeunload', saveReadProgress);
}

async function initialise() {
  try {
    state.db = await openDatabase();
    [state.books, state.vocab] = await Promise.all([dbGetAll('books'), dbGetAll('vocab')]);
    const settings = await dbGetAll('settings'); const pref = settings.find(x => x.key === 'preferences');
    if (pref) state.settings = { ...state.settings, ...pref };
    const stray = state.vocab.filter(v => v.fromDictionary && !v.count);
    if (stray.length) {
      toast(`正在整理旧词典数据（${stray.length} 条），请稍候…`);
      const tx = state.db.transaction(['vocab', 'dictionary'], 'readwrite');
      for (const v of stray) { tx.objectStore('dictionary').put({ id: v.id, word: v.word, lang: v.lang, meaning: v.meaning }); tx.objectStore('vocab').delete(v.id); }
      await txDone(tx); state.vocab = state.vocab.filter(v => !(v.fromDictionary && !v.count));
    }
    renderLibrary(); wireEvents();
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('./sw.js').catch(() => {});
    if (typeof DecompressionStream === 'undefined') toast('当前浏览器不支持 DOCX／EPUB 解压，请更新 Safari。');
  } catch (error) {
    console.error(error); toast('本地数据库无法打开。请检查 Safari 是否允许网站储存空间。');
  }
}

initialise();
