// The reader keeps its habit numbers in its own localStorage ('sr:days', 'sr:goal'); this popup shares
// the extension's origin, so it reads them directly. Same streak rule as the reader's streak().
const $ = s => document.querySelector(s);
const t = key => chrome.i18n.getMessage(key) || key;
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);

const EPOCH = (() => { try { return localStorage.getItem('sr:epoch') || null; } catch { return null; } })();
const get = (k, d) => { try { const v = localStorage.getItem('sr:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const set = (k, v) => {
  try {
    if (localStorage.getItem('sr:wipe') !== null || (localStorage.getItem('sr:epoch') || null) !== EPOCH) return false;
    localStorage.setItem('sr:' + k, JSON.stringify(v));
    return true;
  } catch { return false; }
};
const dayKey = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const saved = get('goal', 1000), goal = Number.isSafeInteger(saved) && saved > 0 ? saved : 1000;   // 0 would make every day count, for ever
const days = get('days', {}) || {}, today = days[dayKey()] || 0;
const day = new Date(); let streak = 0;
if (today < goal) day.setDate(day.getDate() - 1);
while ((days[dayKey(day)] || 0) >= goal) { streak++; day.setDate(day.getDate() - 1); }
const fmt = n => n.toLocaleString(chrome.i18n.getUILanguage());
$('#today').textContent = `${fmt(today)} / ${fmt(goal)}`;
$('#fill').style.width = Math.min(100, 100 * today / goal) + '%';
$('#streak').textContent = fmt(streak);

let wpm = Math.max(100, Math.min(1500, Number(get('extWpm', get('wpm', 280))) || 280));
let mode = get('extMode', 'pacer') === 'rsvp' ? 'rsvp' : 'pacer';
let pageWords = 0;

function renderPrefs() {
  $('#mode-pacer').classList.toggle('active', mode === 'pacer');
  $('#mode-rsvp').classList.toggle('active', mode === 'rsvp');
  $('#wpm-val').textContent = `${wpm} WPM`;
  if (pageWords >= 30) {
    const mins = Math.max(1, Math.round(pageWords / wpm));
    $('#read-meta').textContent = `${fmt(pageWords)} words · ~${mins} min`;
  }
}
renderPrefs();

async function savePrefs(previous) {
  const rollback = () => { set('extMode', previous.mode); set('extWpm', previous.wpm); };
  if (!set('extMode', mode) || !set('extWpm', wpm)) { rollback(); return false; }
  try {
    if (chrome.storage?.local?.set) await chrome.storage.local.set({extMode: mode, extWpm: wpm});
    return true;
  } catch {
    rollback();
    return false;
  }
}
let prefsQueue = Promise.resolve();
function changePrefs(apply) {
  prefsQueue = prefsQueue.then(() => commitPrefs(apply));
  return prefsQueue;
}
async function commitPrefs(apply) {
  const previous = {mode, wpm};
  apply();
  const ok = await savePrefs(previous);
  if (!ok) {
    mode = previous.mode; wpm = previous.wpm;
    $('#prefs-error').textContent = t('prefsFailed');
    $('#prefs-error').hidden = false;
  } else {
    $('#prefs-error').hidden = true;
  }
  renderPrefs();
}
$('#mode-pacer').addEventListener('click', () => changePrefs(() => { mode = 'pacer'; }));
$('#mode-rsvp').addEventListener('click', () => changePrefs(() => { mode = 'rsvp'; }));
$('#wpm-down').addEventListener('click', () => changePrefs(() => { wpm = Math.max(100, wpm - (wpm > 300 ? 50 : 20)); }));
$('#wpm-up').addEventListener('click', () => changePrefs(() => { wpm = Math.min(1500, wpm + (wpm >= 300 ? 50 : 20)); }));

const command = (await chrome.commands?.getAll?.().catch(() => []) ?? []).find(c => c.name === 'read-page');
$('#shortcut').textContent = command?.shortcut ? t('shortcutHint').replace('{key}', command.shortcut) + ' · ' : '';

// Preview word count & reading time on the active tab when scriptable.
chrome.tabs.query({active: true, currentWindow: true}).then(async ([tab]) => {
  const url = tab?.url || '';
  if (!tab?.id || !/^https?:/i.test(url)) return;
  if (/\.pdf($|[?#])/i.test(url)) {
    $('#read-meta').textContent = 'PDF document';
    return;
  }
  try {
    const [{result}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, files: ['content.js']});
    pageWords = result?.text ? result.text.trim().split(/\s+/).filter(Boolean).length : 0;
    renderPrefs();
  } catch {}
});

$('#read').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  await chrome.runtime.sendMessage({type: 'read', tab}); close();
});
$('#library').addEventListener('click', () => { chrome.tabs.create({url: chrome.runtime.getURL('app/index.html')}); close(); });
