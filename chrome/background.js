// Opens the reader over the page (selection, else the article), or in its own tab where pages can't be
// scripted (PDF viewer, chrome:// pages). The text travels through storage.session under a one-time
// token, so a web page can never push text into the reader. A payload expires after a few minutes and
// is consumed only when the reader confirms that it has it.
const app = path => chrome.runtime.getURL('app/index.html' + path);
const TTL = 5 * 60 * 1000;
const TOKEN_KEY = /^sr:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let claimQueue = Promise.resolve();
const serial = fn => { const p = claimQueue.then(fn, fn); claimQueue = p.catch(() => {}); return p; };

chrome.runtime.onInstalled.addListener(() => {
  sweep().catch(() => {});
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({id: 'selection', title: chrome.i18n.getMessage('readSelection'), contexts: ['selection']});
    chrome.contextMenus.create({id: 'page', title: chrome.i18n.getMessage('readPage'), contexts: ['page']});
  });
});
chrome.runtime.onStartup?.addListener(() => { sweep().catch(() => {}); });

chrome.contextMenus?.onClicked?.addListener((info, tab) => {
  read(tab, info.menuItemId === 'selection' ? 'selection' : 'page', info.selectionText, info.frameId);
});

chrome.commands?.onCommand?.addListener((command, tab) => {
  if (command === 'read-page') read(tab, 'auto');
});

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.type === 'read') { read(m.tab, 'auto').finally(() => reply()); return true; }
  if (m.type === 'sr-claim') { serial(() => claimHandoff(m.token, m.owner)).then(reply, () => reply({ok: false, error: 'failed'})); return true; }
  if (m.type === 'sr-confirm') { serial(() => confirmHandoff(m.token, m.owner)).then(reply, () => reply({ok: false})); return true; }
  if (m.type === 'sr-fail') { serial(() => failHandoff(m.token, m.owner)).then(reply, () => reply({ok: false})); return true; }
  return false;
});

async function sweep() {
  const all = await chrome.storage.session.get(null).catch(() => ({}));
  const drop = [], now = Date.now();
  for (const [k, v] of Object.entries(all)) {
    if (TOKEN_KEY.test(k) && (!v || typeof v !== 'object' || !v.exp || v.exp <= now)) drop.push(k);
    else if (k.startsWith('sr:claim:') && (!v || !v.exp || v.exp <= now)) drop.push(k);
    else if (k.startsWith('sr:boot:')) drop.push(k);
  }
  if (drop.length) await chrome.storage.session.remove(drop).catch(() => {});
}

async function hand(payload) {
  await sweep();
  const token = crypto.randomUUID(), exp = Date.now() + TTL;
  await chrome.storage.session.set({['sr:' + token]: {...payload, exp}});
  setTimeout(() => {
    chrome.storage.session.get('sr:' + token).then(got => {
      const item = got['sr:' + token];
      if (item && item.exp <= Date.now()) return chrome.storage.session.remove(['sr:' + token, 'sr:claim:' + token]);
    }).catch(() => {});
  }, TTL + 1000);
  return token;
}

async function claimHandoff(token, owner) {
  const payloadKey = 'sr:' + token, claimKey = 'sr:claim:' + token;
  const got = await chrome.storage.session.get([payloadKey, claimKey]).catch(() => ({}));
  const entry = got[payloadKey];
  if (!entry || typeof entry !== 'object') return {ok: false, error: 'missing'};
  if (!entry.exp || entry.exp <= Date.now()) {
    await chrome.storage.session.remove([payloadKey, claimKey]).catch(() => {});
    return {ok: false, error: 'expired'};
  }
  const claim = got[claimKey];
  if (claim && claim.owner !== owner && claim.exp > Date.now()) return {ok: false, error: 'busy'};
  await chrome.storage.session.set({[claimKey]: {owner, exp: entry.exp}});
  return {ok: true, payload: entry};
}

async function confirmHandoff(token, owner) {
  const claimKey = 'sr:claim:' + token;
  const got = await chrome.storage.session.get(claimKey).catch(() => ({}));
  const claim = got[claimKey];
  if (!claim || claim.owner !== owner) return {ok: false};
  await chrome.storage.session.remove(['sr:' + token, claimKey]).catch(() => {});
  return {ok: true};
}

async function failHandoff(token, owner) {
  const claimKey = 'sr:claim:' + token;
  const got = await chrome.storage.session.get(claimKey).catch(() => ({}));
  const claim = got[claimKey];
  if (!claim || claim.owner === owner) await chrome.storage.session.remove(claimKey).catch(() => {});
  return {ok: true};
}

async function fetchPdfInTab(tabId) {
  try {
    const [{result}] = await chrome.scripting.executeScript({
      target: {tabId},
      func: async () => {
        const res = await fetch(location.href, {credentials: 'include'});
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 4 * 1024 * 1024) return null;
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        return btoa(bin);
      },
    });
    return result || null;
  } catch {
    return null;
  }
}

async function read(tab, mode = 'auto', selection = '', frameId) {
  sweep().catch(() => {});
  const url = tab?.url || '';
  if (/\.pdf($|[?#])/i.test(url)) {
    const b64 = tab?.id ? await fetchPdfInTab(tab.id) : null;
    if (b64) {
      const token = await hand({pdfBase64: b64, title: tab.title || 'document.pdf', url});
      return chrome.tabs.create({url: app('#text=' + token), index: (tab?.index ?? 0) + 1});
    }
    return chrome.tabs.create({url: app('#pdf=' + encodeURIComponent(url)), index: (tab?.index ?? 0) + 1});
  }

  // If the overlay is already open and user re-triggers the shortcut without a new selection, toggle it closed.
  if (mode === 'auto' && tab?.id) {
    try {
      const [{result: closed}] = await chrome.scripting.executeScript({
        target: {tabId: tab.id},
        func: () => {
          const f = document.getElementById('speedready-frame');
          if (!f) return false;
          f.remove();
          document.documentElement.style.overflow = document.documentElement.dataset.srOverflow ?? '';
          delete document.documentElement.dataset.srOverflow;
          return true;
        },
      });
      if (closed) return;
    } catch (_) {}
  }

  let page = null;
  if (tab?.id) {
    try {
      await chrome.scripting.executeScript({
        target: {tabId: tab.id, ...(frameId != null ? {frameIds: [frameId]} : {})},
        func: (m) => { window.__srMode = m; },
        args: [mode],
      });
      [{result: page}] = await chrome.scripting.executeScript({
        target: {tabId: tab.id, ...(frameId != null ? {frameIds: [frameId]} : {})},
        files: ['content.js'],
      });
    } catch (_) {}
  }
  if (page?.isPdf) {
    const b64 = await fetchPdfInTab(tab.id);
    if (b64) {
      const token = await hand({pdfBase64: b64, title: page.title || 'document.pdf', url});
      return chrome.tabs.create({url: app('#text=' + token), index: (tab?.index ?? 0) + 1});
    }
    return chrome.tabs.create({url: app('#pdf=' + encodeURIComponent(url)), index: (tab?.index ?? 0) + 1});
  }
  if (mode === 'selection' && selection && (!page?.text || page.text.length < selection.trim().length)) {
    page = {title: tab?.title || 'Selection', text: selection.trim(), lang: page?.lang || '', headings: []};
  } else if (!page?.text && selection) {
    page = {title: tab?.title || 'Selection', text: selection.trim(), lang: page?.lang || '', headings: []};
  }
  if (!page?.text) return chrome.tabs.create({url: app(''), index: (tab?.index ?? 0) + 1});
  const token = await hand(page);
  try {
    await chrome.scripting.executeScript({target: {tabId: tab.id}, func: overlay, args: [app('#embed=' + token)]});
    // If the page's CSP frame-src blocks chrome-extension:// iframes, bridge.js never boots; fall back to a new tab.
    // A bridge that booted claims the token immediately; a slow start therefore never gets a second tab.
    // A payload that was already confirmed and removed also means the reader has it; never open another tab.
    (async () => {
      const deadline = Date.now() + 5000, claimKey = 'sr:claim:' + token, payloadKey = 'sr:' + token;
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 400));
        const got = await chrome.storage.session.get([claimKey, payloadKey]).catch(() => ({}));
        if (got[claimKey]) return;   // the reader is alive (loading, loaded or showing its own error)
        if (!got[payloadKey]) return;   // consumed by the reader, or cleaned up after expiry
      }
      const got = await chrome.storage.session.get([claimKey, payloadKey]).catch(() => ({}));
      if (got[claimKey] || !got[payloadKey]) return;
      await serial(async () => {
        await chrome.scripting.executeScript({
          target: {tabId: tab.id},
          func: () => {
            document.getElementById('speedready-frame')?.remove();
            document.documentElement.style.overflow = document.documentElement.dataset.srOverflow ?? '';
            delete document.documentElement.dataset.srOverflow;
          },
        }).catch(() => {});
        const after = await chrome.storage.session.get([claimKey, payloadKey]).catch(() => ({}));
        if (!after[payloadKey]) return;   // consumed or cleaned while the overlay was being removed
        if (after[claimKey]) await chrome.storage.session.remove(claimKey).catch(() => {});   // claim belonged to the removed frame
        chrome.tabs.create({url: app('#text=' + token), index: tab.index + 1});
      });
    })();
  } catch (_) {
    chrome.tabs.create({url: app('#text=' + token), index: tab.index + 1});
  }
}

// Runs in the page: the reader in a full-window frame; it asks to close with a message.
function overlay(src) {
  document.getElementById('speedready-frame')?.remove();
  const frame = Object.assign(document.createElement('iframe'), {id: 'speedready-frame', src, allow: 'clipboard-write'});
  frame.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;border:0;margin:0;z-index:2147483647;background:#101012;color-scheme:normal';
  if (!('srOverflow' in document.documentElement.dataset)) {
    document.documentElement.dataset.srOverflow = document.documentElement.style.overflow;
  }
  document.documentElement.style.overflow = 'hidden';
  const close = e => {
    if (e.source !== frame.contentWindow || e.data?.type !== 'speedready-close') return;
    frame.remove();
    document.documentElement.style.overflow = document.documentElement.dataset.srOverflow ?? '';
    delete document.documentElement.dataset.srOverflow;
    removeEventListener('message', close);
  };
  addEventListener('message', close);
  document.documentElement.append(frame);
  frame.focus();
}
