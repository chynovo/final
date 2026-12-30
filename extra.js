// 状态自检、单词复习、词本导出
async function showStatus() {
  const files = ['./', './app.js', './styles.css', './speech.js', './extra.js'];
  const missing = [];
  if (window.caches) for (const f of files) if (!await caches.match(new URL(f, location.href).href)) missing.push(f);
  const offline = window.caches && navigator.serviceWorker?.controller && !missing.length ? '离线：已就绪 ✓' : '离线：未就绪（联网停留 10 秒后重新打开）';
  const counts = [];
  if (state.db) for (const [lang, name] of [['en', '英'], ['it', '意']]) {
    const n = await reqToPromise(state.db.transaction('dictionary').objectStore('dictionary').count(IDBKeyRange.bound(`${lang}|`, `${lang}|\uffff`)));
    counts.push(`${name} ${n}`);
  }
  $('appStatus').textContent = `v7 · ${offline} · 本机词典词条：${counts.join(' / ')}`;
}
const review = { list: [], at: 0 };
function reviewShow() {
  const v = review.list[review.at];
  $('reviewAnswer').hidden = true;
  $('reviewWord').textContent = v ? v.word : '这一轮复习完了';
  $('reviewAnswer').textContent = v ? `${v.meaning || v.translation || v.definition || '尚无释义'}\n\n${v.contexts?.[0] || ''}` : '';
  for (const id of ['reviewReveal', 'reviewKnown', 'reviewAgain']) $(id).hidden = !v;
}
$('reviewButton').addEventListener('click', () => {
  review.list = state.vocab.filter(v => v.status === 'learning' && (state.activeLanguageFilter === 'all' || v.lang === state.activeLanguageFilter)).sort(() => Math.random() - 0.5).slice(0, 20);
  review.at = 0; if (!review.list.length) return toast('还没有「学习中」的单词。');
  reviewShow(); $('reviewDialog').showModal();
});
$('reviewReveal').addEventListener('click', () => { $('reviewAnswer').hidden = false; });
$('reviewAgain').addEventListener('click', () => { review.at++; reviewShow(); });
$('reviewKnown').addEventListener('click', async () => { const v = review.list[review.at]; v.status = 'known'; await persistVocab(v); review.at++; reviewShow(); });
$('reviewClose').addEventListener('click', () => { $('reviewDialog').close(); renderVocabulary(); });
$('csvButton').addEventListener('click', () => {
  const cell = s => `"${String(s || '').replace(/"/g, '""')}"`;
  const rows = state.vocab.filter(v => v.status !== 'seen').map(v => [v.word, v.meaning || v.translation, v.contexts?.[0], v.lang].map(cell).join(','));
  downloadBlob(new Blob(['\ufeff' + rows.join('\n')], { type: 'text/csv' }), 'lexishelf-words.csv');
});
navigator.serviceWorker?.ready.then(() => setTimeout(showStatus, 1500));
setTimeout(showStatus, 800);
document.querySelectorAll('.nav-item').forEach(b => b.addEventListener('click', showStatus));
