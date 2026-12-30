// 朗读与 Word Radio：共用一个播放队列。iOS 的 pause/resume 不稳定，所以暂停=取消，继续=重读当前项。
const player = { items: [], at: 0, part: 0, run: 0, playing: false, loop: false, lock: null, utterance: null };
const voiceTag = lang => ({ en: 'en-US', it: 'it-IT', la: 'it-IT', zh: 'zh-CN', 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', ja: 'ja-JP', fr: 'fr-FR', de: 'de-DE', es: 'es-ES', pt: 'pt-PT', ru: 'ru-RU', ko: 'ko-KR' })[lang] || lang;

function speakCurrent() {
  const run = ++player.run; speechSynthesis.cancel();
  const item = player.items[player.at]; const [text, lang] = item[player.part];
  $('playerText').textContent = `${player.at + 1}/${player.items.length}　${item.map(p => p[0]).join(' — ')}`;
  const u = player.utterance = new SpeechSynthesisUtterance(text);
  u.lang = voiceTag(lang); u.rate = Number($('playerRate').value);
  const voice = speechSynthesis.getVoices().find(v => v.lang.replace('_', '-') === u.lang); if (voice) u.voice = voice;
  u.onend = () => {
    if (run !== player.run) return;
    if (++player.part >= item.length) {
      player.part = 0;
      if (++player.at >= player.items.length) { player.at = 0; if (!player.loop) return stopPlayer(); }
    }
    speakCurrent();
  };
  u.onerror = e => { if (run === player.run && !['canceled', 'interrupted'].includes(e.error)) { pausePlayer(); toast('朗读失败，请检查系统语音后点「继续」。'); } };
  speechSynthesis.speak(u);
}
function startPlayer(items, loop, at = 0) {
  if (!window.speechSynthesis) return toast('此浏览器不支持朗读。');
  Object.assign(player, { items, loop, at, part: 0, playing: true });
  $('player').hidden = false; $('playerToggle').textContent = '暂停';
  navigator.wakeLock?.request('screen').then(l => { player.lock = l; }).catch(() => {});
  speakCurrent();
}
function pausePlayer() { player.run++; player.playing = false; speechSynthesis.cancel(); $('playerToggle').textContent = '继续'; }
function stopPlayer() { if (!window.speechSynthesis) return; pausePlayer(); $('player').hidden = true; player.lock?.release().catch(() => {}); player.lock = null; }
function step(by) {
  player.at = (player.at + by + player.items.length) % player.items.length; player.part = 0;
  player.playing = true; $('playerToggle').textContent = '暂停'; speakCurrent();
}
function readChapter() {
  const lang = state.activeBook.language;
  const blocks = [...$('chapterContent').querySelectorAll('p,li,h1,h2,h3,h4,blockquote,td')].filter(el => !el.querySelector('p,li,blockquote'));
  const items = []; let from = 0;
  const top = $('readerView').getBoundingClientRect().top + 80;
  for (const el of blocks.length ? blocks : [$('chapterContent')]) {
    const sentences = (el.textContent.match(/[^.!?。！？]+[.!?。！？]*["'”’」』）)]*/g) || []).map(s => s.trim()).filter(Boolean);
    if (el.getBoundingClientRect().bottom < top) from += sentences.length;
    for (const s of sentences) for (const chunk of s.match(/.{1,180}(\s|$)|.{1,180}/gs)) items.push([[chunk, lang]]);
  }
  // from 按句子计数；超长句被切分时起点可能略早
  items.length ? startPlayer(items, false, Math.min(from, items.length - 1)) : toast('本章没有可朗读的文字。');
}
function wordRadio() {
  const items = state.vocab.filter(v => v.status === 'learning' && (state.activeLanguageFilter === 'all' || v.lang === state.activeLanguageFilter)).map(v => {
    const parts = [[v.word, v.lang]];
    const meaning = (v.translation || v.meaning || v.definition || '').split('\n')[0].slice(0, 120);
    if (meaning) parts.push([meaning, v.translation || v.meaning ? state.settings.targetLanguage : 'en'], [v.word, v.lang]);
    return parts;
  });
  items.length ? startPlayer(items, true) : toast('还没有「学习中」的单词。');
}
$('readAloud').addEventListener('click', readChapter);
$('wordRadio').addEventListener('click', wordRadio);
$('playerToggle').addEventListener('click', () => { if (player.playing) return pausePlayer(); player.playing = true; $('playerToggle').textContent = '暂停'; speakCurrent(); });
$('playerPrev').addEventListener('click', () => step(-1));
$('playerNext').addEventListener('click', () => step(1));
$('playerStop').addEventListener('click', stopPlayer);
$('playerRate').addEventListener('change', () => { if (player.playing) speakCurrent(); });
// 换章、换书或离开阅读页时停止章节朗读
['backToLibrary', 'prevChapter', 'nextChapter', 'brandHome'].forEach(id => $(id).addEventListener('click', stopPlayer));
document.querySelectorAll('.nav-item').forEach(b => b.addEventListener('click', stopPlayer));
$('tocList').addEventListener('click', stopPlayer);
