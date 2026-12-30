// Extension glue, loaded after the reader's own script (so S, LS, textToBook, loadBook, saveBook,
// keepBook, setMode, setWpm, addBooks, pause, save, notSaved, nowSaved and toast are in scope).
// #embed=token: text handed over by background.js, shown over the page with Save + Close buttons.
// #text=token: the same (or fetched PDF bytes) in a tab of its own. #pdf=url: fallback PDF fetch.
(() => {
  const hash = new URLSearchParams(location.hash.slice(1)), embedded = hash.has('embed');
  const msg = (key, fallback) => { try { return chrome.i18n.getMessage(key) || fallback; } catch { return fallback; } };
  const close = () => {
    try { if (typeof pause === 'function') pause(); if (typeof save === 'function') save(); } catch {}
    parent.postMessage({type: 'speedready-close'}, '*');
  };
  if (embedded) {
    const b = Object.assign(document.createElement('button'), {id: 'sr-close', className: 'btn icon', textContent: '✕'});
    b.setAttribute('aria-label', msg('close', 'Close'));
    b.onclick = close;
    document.querySelector('header').append(b);
    // Escape closes an open sheet first (the reader's own handler); with none open it closes the reader.
    addEventListener('keydown', e => { if (e.key === 'Escape' && !document.querySelector('.sheet.on')) close(); }, true);
  }
  const waitReady = () => new Promise((ok, no) => {
    const deadline = Date.now() + 15000;
    const t = setInterval(() => {
      try {
        if (typeof S === 'undefined') { if (Date.now() > deadline) { clearInterval(t); no(new Error('boot')); } return; }
        if (S.bootError) { clearInterval(t); no(new Error('boot')); return; }
        if (S.book && document.getElementById('splash').classList.contains('hidden')) { clearInterval(t); ok(); return; }
        if (Date.now() > deadline) { clearInterval(t); no(new Error('timeout')); }
      } catch (e) { clearInterval(t); no(e); }
    }, 100);
  });
  const send = m => new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(m, reply => {
        const err = chrome.runtime.lastError;
        if (err) return reject(err);
        resolve(reply);
      });
    } catch (e) { reject(e); }
  });
  const mkButton = (label, primary) => {
    const b = document.createElement('button'); b.type = 'button';
    b.className = 'btn' + (primary ? ' primary' : ''); b.textContent = label; return b;
  };
  function errorScreen(messageKey, opts = {}) {
    const old = document.getElementById('sr-error'); if (old) old.remove();
    const box = document.createElement('div');
    box.id = 'sr-error';
    box.style.cssText = 'position:fixed;inset:0;z-index:60;background:var(--bg);color:var(--fg);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:32px;text-align:center;font:16px/1.5 system-ui,sans-serif';
    const p = document.createElement('p');
    p.textContent = msg(messageKey, 'The reader could not open this page.');
    p.style.cssText = 'margin:0;max-width:340px';
    box.appendChild(p);
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;justify-content:center';
    if (opts.retry) {
      const retry = mkButton(msg('handoffTryAgain', 'Try again'), true);
      retry.onclick = () => location.reload();
      actions.appendChild(retry);
    }
    if (embedded) {
      const closeBtn = mkButton(msg('close', 'Close'), !opts.retry);
      closeBtn.onclick = () => { box.remove(); close(); };
      actions.appendChild(closeBtn);
    } else {
      const lib = mkButton(msg('openLibrary', 'Open my library'), !opts.retry);
      lib.onclick = () => { location.href = location.pathname; };
      actions.appendChild(lib);
    }
    box.appendChild(actions);
    document.documentElement.appendChild(box);
  }
  const fileName = title => (title || 'Page').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120);

  function addSaveButton(book) {
    const header = document.querySelector('header');
    if (!header || document.getElementById('sr-save')) return;
    const btn = Object.assign(document.createElement('button'), {id: 'sr-save', className: 'btn icon', textContent: '☆', title: msg('saveToLibrary', 'Save to library')});
    btn.setAttribute('aria-label', msg('saveToLibrary', 'Save to library'));
    const id = 'ext:' + Date.now() + ':' + book.words.length;
    const store = async () => {
      btn.disabled = true; book.id = id;
      try { await keepBook(book); }   // with the place, bookmarks and settings made so far; reading goes on in the saved copy
      catch { btn.disabled = false; notSaved('what_book', store, id); return false; }
      nowSaved(id); btn.remove();
      toast(msg('savedToLibrary', 'Saved to library'));
      return true;
    };
    btn.onclick = store;
    const closeBtn = document.getElementById('sr-close');
    if (closeBtn) header.insertBefore(btn, closeBtn);
    else header.append(btn);
  }

  async function loadPdfFile(pdfFile) {
    await waitReady();
    const result = await addBooks([pdfFile]);
    if (!result?.length || result[0].status === 'failed') throw new Error('pdf');
  }

  async function start() {
    const token = hash.get('embed') || hash.get('text'), pdf = hash.get('pdf');
    if (token) {
      const owner = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();
      let claimed = false, confirmed = false;
      const releaseClaim = () => { if (claimed && !confirmed) { try { chrome.runtime.sendMessage({type: 'sr-fail', token, owner}); } catch {} } };
      addEventListener('pagehide', releaseClaim);
      try {
        const res = await send({type: 'sr-claim', token, owner});
        if (!res?.ok) {
          const err = res?.error;
          errorScreen(err === 'busy' ? 'handoffBusy' : err === 'expired' ? 'handoffExpired' : 'handoffMissing', {retry: err === 'busy'});
          return;
        }
        claimed = true;
        const data = res.payload;
        let payload = null, pdfFile = null;
        if (data.pdfBase64) {
          const bin = atob(data.pdfBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          pdfFile = new File([bytes], fileName(data.title || 'document') + '.pdf', {type: 'application/pdf'});
        } else if (data.text) {
          payload = data;
        } else {
          throw new Error('empty');
        }
        let handed = null;
        if (pdfFile) {
          await loadPdfFile(pdfFile);
        } else {
          await waitReady();
          const book = textToBook(payload.text, fileName(payload.title), 'ext:ephemeral', payload.lang || '', payload.headings);
          if (!book.words.length) throw new Error('empty');
          book.temporary = true;
          await loadBook(book, 0);
          if (S.book !== book) throw new Error('changed');
          handed = book;
        }
        // The reader has the book now: this is the confirmation that consumes the payload.
        const okConfirm = await send({type: 'sr-confirm', token, owner});
        if (!okConfirm?.ok) throw new Error('confirm');
        confirmed = true; claimed = false;
        history.replaceState(null, '', location.pathname + location.search);
        if (handed) {
          const prefs = await chrome.storage?.local?.get?.(['extMode', 'extWpm']).catch(() => ({})) ?? {};
          const desiredMode = prefs.extMode || LS.get('extMode', 'pacer');
          const desiredWpm = Number(prefs.extWpm || LS.get('extWpm', LS.get('wpm', 280))) || 280;
          if (typeof setMode === 'function') setMode(desiredMode === 'rsvp' ? 'rsvp' : 'pacer');
          if (typeof setWpm === 'function') setWpm(desiredWpm);
          addSaveButton(handed);
        }
        return;
      } catch (e) {
        if (claimed) { try { send({type: 'sr-fail', token, owner}).catch(() => {}); } catch {} }
        claimed = false;
        errorScreen('handoffFailed', {retry: true});
        return;
      }
    }
    if (pdf) {
      try {
        const name = decodeURIComponent(new URL(pdf).pathname.split('/').pop() || 'document.pdf');
        const blob = await fetch(pdf).then(r => r.ok ? r.blob() : null).catch(() => null);
        if (!blob) { errorScreen('pdfBlocked', {retry: true}); return; }
        await loadPdfFile(new File([blob], /\.pdf$/i.test(name) ? name : name + '.pdf', {type: 'application/pdf'}));
        history.replaceState(null, '', location.pathname + location.search);
      } catch {
        errorScreen('handoffFailed', {retry: true});
      }
    }
  }
  start().catch(() => errorScreen('handoffFailed', {retry: true}));
})();
