// Spese condivise Dnl. App – dati sul telefono o online, scelta d'uso, invito, sblocco Google Play
import { firebaseConfig, appInfo } from "./firebase-config.js";

const $ = id => document.getElementById(id);
const tr = (s, p) => (window.__T ? window.__T(s, p) : s);
const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => { const a = new Uint32Array(12); crypto.getRandomValues(a); return Array.from(a, n => ALPH[n % ALPH.length]).join(''); };
const fmt = c => { c = String(c || ''); return c.length === 12 ? c.replace(/(.{4})(.{4})(.{4})/, '$1-$2-$3') : c; };
const norm = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} } };
const uidGen = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const MIN_CODE = 8, MAX_CODE = 40;

// Aperta dall'app del Play Store? (solo la prima pagina riceve il referrer android-app://)
if (document.referrer.startsWith('android-app://')) { try { sessionStorage.setItem('twa', '1'); } catch (e) {} }
const isTWA = () => { try { return sessionStorage.getItem('twa') === '1'; } catch (e) { return false; } };

// ---- stato: modo (personal | shared) e dove si salva (local | online) ----
let mode = ls.get('mode'), store = ls.get('store'), code = ls.get('registro');
if (!mode && code) { mode = 'shared'; store = 'online'; ls.set('mode', mode); ls.set('store', store); }   // chi usava già la versione precedente
const setState = (m, s, c) => { mode = m; store = s; if (c !== undefined) code = c; ls.set('mode', m); ls.set('store', s); ls.set('registro', code || null); };

// ---- sezioni: Personale / Famiglia / Separati, ognuna con i suoi dati ----
let skipPush = false;
const curSlot = () => mode === 'personal' ? 'personal' : (ls.get('slotProfile') || (window.__getProfile && window.__getProfile()) || 'separated');
const saveCurSlot = () => { if (mode) ls.set('slot_' + curSlot(), JSON.stringify({ mode, store, code: code || null })); };
function switchTo(target) {
  saveCurSlot();
  if (mode && curSlot() === target) { $('setupX').style.display = 'none'; return; }
  const sv = ls.get('slot_' + target);
  if (sv) {
    const o = JSON.parse(sv); setState(o.mode, o.store, o.code); ls.set('slotProfile', target === 'personal' ? null : target); location.reload(); return;
  }
  if (target === 'personal') { ls.set('profile', 'family'); ls.set('slotProfile', null); setState('personal', 'local', null); $('persNoteX').classList.add('on'); return; }
  skipPush = true; goSharedHome(target);
}

// ---------- file (ricevute e documenti), piccoli e compressi ----------
const fileUrls = {};
const colListeners = [];
function dataUrlToBlob(d) { const [h, b] = d.split(','); const t = (h.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream'; const bin = atob(b); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type: t }); }
window.__blobUrl = id => fileUrls[id] || '#';
function readAsDataURL(blob) { return new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(blob); }); }
async function shrinkImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    let w = img.naturalWidth, h = img.naturalHeight; const max = 1600; if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
    const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h);
    for (const q of [0.8, 0.65, 0.5, 0.4]) { const d = c.toDataURL('image/jpeg', q); if (d.length < 900000) return d; }
    return c.toDataURL('image/jpeg', 0.3);
  } finally { URL.revokeObjectURL(url); }
}
async function fileToDataUrl(file) {
  if (String(file.type).startsWith('image/')) return shrinkImage(file);
  if (file.size > 650000) throw { code: 'too_large', message: tr('Il PDF è troppo grande (massimo circa 600 KB). Prova con una foto o uno screenshot.') };
  return readAsDataURL(file);
}
const downloads = {
  save: async ({ filename, data }) => {
    const mime = filename.endsWith('.pdf') ? 'application/pdf' : filename.endsWith('.dnl') || filename.endsWith('.json') ? 'application/octet-stream' : 'application/octet-stream';
    const f = new File([data], filename, { type: mime });
    try { if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: filename }); return { status: 'saved' }; } }
    catch (e) { if (e && e.name === 'AbortError') throw { code: 'declined' }; }
    const u = URL.createObjectURL(f); const a = document.createElement('a'); a.href = u; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000);
    return { status: 'saved' };
  }
};

// ---------- database sul telefono (IndexedDB) ----------
const LDB = { m: new Map(), L: [], idb: null };
function idbOpen() { return new Promise((ok, ko) => { const r = indexedDB.open('dnl-spese', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); }); }
async function ldbInit() {
  try { LDB.idb = await idbOpen(); } catch (e) { LDB.idb = null; return; }
  await new Promise(ok => { try { const rq = LDB.idb.transaction('kv').objectStore('kv').openCursor(); rq.onsuccess = () => { const c = rq.result; if (c) { LDB.m.set(c.key, c.value); c.continue(); } else ok(); }; rq.onerror = () => ok(); } catch (e) { ok(); } });
  for (const [k, v] of LDB.m) if (k.startsWith('files/') && v && v.data) fileUrls[k.slice(6)] = URL.createObjectURL(dataUrlToBlob(v.data));
}
function idbPut(k, v) { if (!LDB.idb) return; try { const st = LDB.idb.transaction('kv', 'readwrite').objectStore('kv'); v === undefined ? st.delete(k) : st.put(v, k); } catch (e) {} }
const clone = v => JSON.parse(JSON.stringify(v));
const parentOf = p => p.split('/').slice(0, -1).join('/');
const snapDoc = p => { const has = LDB.m.has(p); return { exists: has, data: () => (has ? clone(LDB.m.get(p)) : undefined), metadata: { fromCache: false, hasPendingWrites: false }, id: p.split('/').pop() }; };
const snapCol = p => ({ docs: [...LDB.m.keys()].filter(k => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map(k => ({ id: k.slice(p.length + 1), data: () => clone(LDB.m.get(k)) })), metadata: { fromCache: false } });
function lNotify(p) { for (const L of LDB.L) { try { if (L.kind === 'doc' && L.path === p) L.f(snapDoc(p)); else if (L.kind === 'col' && L.path === parentOf(p)) L.f(snapCol(L.path)); } catch (e) { console.error(e); } } }
function lSet(p, v, silent) { LDB.m.set(p, clone(v)); idbPut(p, clone(v)); if (!silent) lNotify(p); }
function lDel(p) { LDB.m.delete(p); idbPut(p, undefined); lNotify(p); }
function makeLocalApi() {
  const db = {
    doc: p => ({ set: async v => lSet(p, v), delete: async () => lDel(p), get: async () => snapDoc(p),
      onSnapshot: (f) => { const L = { kind: 'doc', path: p, f }; LDB.L.push(L); setTimeout(() => f(snapDoc(p)), 0); return () => { LDB.L = LDB.L.filter(x => x !== L); }; } }),
    collection: p => ({ onSnapshot: (f) => { const L = { kind: 'col', path: p, f }; LDB.L.push(L); setTimeout(() => f(snapCol(p)), 0); return () => { LDB.L = LDB.L.filter(x => x !== L); }; } })
  };
  const user = { id: async () => 'local', can: async () => true, isOwner: async () => true, canEdit: async () => true };
  const assets = { upload: async file => {
    const dataUrl = await fileToDataUrl(file); const id = uidGen(); const type = dataUrl.slice(5, dataUrl.indexOf(';'));
    lSet('files/' + id, { name: file.name || 'file', type, data: dataUrl, ts: Date.now() }, true);
    fileUrls[id] = URL.createObjectURL(dataUrlToBlob(dataUrl));
    return { id, contentType: type, url: '#' }; } };
  return { db, user, assets, downloads };
}

// ---------- Firebase (caricato solo quando serve) ----------
let FB = null, fs = null, auth = null, authUid = null;
async function loadFB() {
  if (FB) return FB;
  if (String(firebaseConfig.apiKey).includes('INCOLLA')) throw { code: 'noconfig' };
  const V = '10.12.2', base = `https://www.gstatic.com/firebasejs/${V}/`;
  const [a, b, c] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')]);
  const app = a.initializeApp(firebaseConfig);
  fs = c.initializeFirestore(app, { localCache: c.persistentLocalCache() });
  auth = b.getAuth(app);
  await new Promise((ok, ko) => { const un = b.onAuthStateChanged(auth, u => { if (u) { un(); authUid = u.uid; ok(); } }); b.signInAnonymously(auth).catch(ko); });
  FB = { ...a, ...b, ...c };
  return FB;
}
function mapPath(p) {
  const parts = String(p).split('/').filter(Boolean);
  if (parts[0] === 'data' && parts[1] === 'users') { const uid = parts[2], rest = parts.slice(3); return ['users', uid, ...(rest[0] === 'lists' ? rest.slice(1) : rest)]; }
  return ['registri', code, ...parts];
}
function makeOnlineApi() {
  const { doc, collection, setDoc, deleteDoc, getDoc, onSnapshot } = FB;
  const wrapDoc = s => ({ exists: s.exists(), data: () => s.data(), metadata: s.metadata, id: s.id });
  const db = {
    doc: p => { const r = doc(fs, ...mapPath(p)); return { set: v => setDoc(r, v), delete: () => deleteDoc(r), get: async () => wrapDoc(await getDoc(r)), onSnapshot: (f, e) => onSnapshot(r, s => f(wrapDoc(s)), e) }; },
    collection: p => { const r = collection(fs, ...mapPath(p)); return { onSnapshot: (f, e) => { const L = { f, last: null }; colListeners.push(L);
      return onSnapshot(r, s => { const snap = { docs: s.docs.map(d => ({ id: d.id, data: () => d.data() })), metadata: s.metadata }; L.last = snap; f(snap); }, e); } }; }
  };
  const user = { id: async () => authUid, can: async () => true, isOwner: async () => true, canEdit: async () => true };
  const assets = { upload: async file => {
    const dataUrl = await fileToDataUrl(file); const id = uidGen(); const type = dataUrl.slice(5, dataUrl.indexOf(';'));
    await setDoc(doc(fs, 'registri', code, 'files', id), { name: file.name || 'file', type, data: dataUrl, ts: Date.now() });
    return { id, contentType: type, url: '#' }; } };
  onSnapshot(collection(fs, 'registri', code, 'files'), s => {
    let changed = false;
    for (const d of s.docs) { if (!fileUrls[d.id]) { const x = d.data(); if (x && x.data) { fileUrls[d.id] = URL.createObjectURL(dataUrlToBlob(x.data)); changed = true; } } }
    if (changed) for (const L of colListeners) if (L.last) L.f(L.last);
  }, () => {});
  return { db, user, assets, downloads };
}

// ---------- registro online: creare, entrare, copiare i dati ----------
const codeOk = c => c.length >= MIN_CODE && c.length <= MAX_CODE;
async function regExists(c) { const s = await FB.getDoc(FB.doc(fs, 'registri', c)); return s.exists(); }
async function regCreate(c) { await FB.setDoc(FB.doc(fs, 'registri', c), { created: Date.now() }); }
const COLS = ['config', 'expenses', 'fixed', 'paid', 'settled', 'notes', 'receipts', 'files', 'meta'];
async function pushLocalToOnline(c) {
  for (const [k, v] of LDB.m) {
    let path;
    if (k.startsWith('data/users/local/')) { const rest = k.slice('data/users/local/'.length).split('/'); path = ['users', authUid, ...(rest[0] === 'lists' ? rest.slice(1) : rest)]; }
    else if (COLS.includes(k.split('/')[0])) path = ['registri', c, ...k.split('/')];
    else continue;
    await FB.setDoc(FB.doc(fs, ...path), v);
  }
}
async function pullOnlineToLocal(c) {
  for (const col of COLS) {
    const s = await FB.getDocs(FB.collection(fs, 'registri', c, col));
    s.docs.forEach(d => lSet(col + '/' + d.id, d.data(), true));
  }
  const st = await FB.getDoc(FB.doc(fs, 'users', authUid, 'settings', 'main')); if (st.exists()) lSet('data/users/local/settings/main', st.data(), true);
  for (const l of ['personali', 'fisse', 'fissepagate']) {
    const s = await FB.getDocs(FB.collection(fs, 'users', authUid, l));
    s.docs.forEach(d => lSet('data/users/local/lists/' + l + '/' + d.id, d.data(), true));
  }
}

// ---------- apertura dell'app in uno dei modi ----------
window.__profileDone = () => ls.set('profile', null);
Object.defineProperty(window, '__profile', { get: () => ls.get('profile') || undefined, configurable: true });
window.__syncMsg = () => store === 'local' ? tr('Dati salvati sul telefono') : mode === 'shared' ? tr('Sincronizzato · i dati sono condivisi con chi ha il codice') : tr('Sincronizzato · copia online privata');
function refreshModeUI() {
  const sh = mode === 'shared';
  if ($('sPers')) $('sPers').hidden = sh; if ($('sShared')) $('sShared').hidden = !sh;
  if ($('inviteBtn2')) $('inviteBtn2').hidden = !sh;
  if ($('sCodeX')) $('sCodeX').textContent = fmt(code);
  if ($('sStore')) { $('sStore').value = store; $('sStore').disabled = sh; }
  if ($('sStoreNote')) $('sStoreNote').textContent = sh ? tr('Nell\'uso condiviso i dati stanno online, così li vedete tutti e due.') : store === 'local' ? tr('I dati restano nel telefono: funziona anche senza internet.') : tr('I dati sono anche online, come copia di sicurezza privata.');
  if ($('sync') && $('sync').dataset.ok) $('sync').textContent = window.__syncMsg();
}
async function openApp() {
  $('setupX').style.display = 'none';
  let api;
  if (store === 'local') { await ldbInit(); api = makeLocalApi(); }
  else { await loadFB(); api = makeOnlineApi(); }
  refreshModeUI();
  window.__apiResolve(api);
  checkTrial();
}
async function startApp() {
  try { await openApp(); }
  catch (e) {
    console.error(e);
    if (e && e.code === 'noconfig') { showSetup('choose'); setErr(tr('Configurazione mancante: inserisci i dati Firebase nel file firebase-config.js (vedi la guida).')); }
    else { showSetup('choose'); setErr(tr('Collegamento non riuscito: controlla la connessione e riapri l\'app.')); }
  }
}
window.__onLang = () => { refreshModeUI(); fillLangSel(); };

// ---------- schermata iniziale ----------
let goSharedHome = () => {};
let fromSettings = false, pendingCode = null, hasExisting = false, inviteOpen = false;
const setErr = m => { if ($('suErr')) $('suErr').textContent = m || ''; };
function showSetup(step) {
  $('setupX').style.display = 'block'; setErr('');
  $('suChoose').hidden = step !== 'choose'; $('suShared').hidden = step !== 'shared';
  $('suBack').hidden = step === 'choose';
  if (step === 'choose') { const c = mode ? curSlot() : ''; ['Pers:personal', 'Fam:family', 'Sep:separated'].forEach(x => { const [i, k] = x.split(':'); $('su' + i).classList.toggle('cur', c === k); }); }
}
function resetShared() {
  pendingCode = null; $('suCodeBox').hidden = true; $('suGen').hidden = false; $('suCustom').value = '';
  $('suGenW').hidden = hasExisting; $('suJoinW').hidden = hasExisting;
  if (hasExisting) { pendingCode = code; $('suCodeShow').textContent = fmt(code); $('suCodeBox').hidden = false; $('suCustomW').hidden = true; }
  else $('suCustomW').hidden = false;
}
function genCode() { pendingCode = newCode(); $('suCodeShow').textContent = fmt(pendingCode); $('suCodeBox').hidden = false; $('suGen').hidden = true; setErr(''); }
// attiva il registro scelto e (se serve) porta su i dati già scritti
async function activateShared(c, create) {
  await loadFB();
  if (create) {
    if (await regExists(c)) { setErr(tr('Questo codice è già in uso. Scegline un altro.')); return false; }
    await regCreate(c);
  }
  const wasLocal = store === 'local' && !skipPush;
  if (wasLocal) { await ldbInit(); code = c; await pushLocalToOnline(c); }
  setState('shared', 'online', c);
  return true;
}
async function useCustom() {
  const c = norm($('suCustom').value);
  if (c.length < MIN_CODE) { setErr(tr('Il codice deve avere almeno {n} caratteri (lettere e numeri).', { n: MIN_CODE })); return; }
  if (c.length > MAX_CODE) { setErr(tr('Il codice può avere al massimo {n} caratteri.', { n: MAX_CODE })); return; }
  pendingCode = c; $('suCodeShow').textContent = fmt(c); $('suCustom').value = ''; $('suCodeBox').hidden = false; $('suGen').hidden = true; setErr('');
  flashX(tr('Codice impostato. Ora tocca «Invia l\'invito».'));
}
function flashX(m) { const el = $('suOk'); if (el) { el.textContent = m; setTimeout(() => { el.textContent = ''; }, 4000); } }
async function finishShared(sendInvite) {
  if (!pendingCode) { genCode(); }
  ls.set('profile', $('suProf').value); if (skipPush) ls.set('slotProfile', $('suProf').value);
  const c = pendingCode; setErr(''); $('suSend').disabled = $('suNoSend').disabled = true;
  try {
    const isNew = !hasExisting;
    if (hasExisting) { setState('shared', 'online', c); }
    else if (!(await activateShared(c, isNew))) { $('suSend').disabled = $('suNoSend').disabled = false; return; }
    if (sendInvite) { await openApp(); await invite(); location.reload(); return; }
    location.reload();
  } catch (e) {
    console.error(e); $('suSend').disabled = $('suNoSend').disabled = false;
    setErr(e && e.code === 'noconfig' ? tr('Configurazione mancante: inserisci i dati Firebase nel file firebase-config.js (vedi la guida).') : tr('Impossibile creare il registro: controlla la connessione.'));
  }
}
async function joinCode() {
  const c = norm($('suCode').value);
  if (c.length < MIN_CODE) { setErr(tr('Il codice deve avere almeno {n} caratteri (lettere e numeri).', { n: MIN_CODE })); return; }
  $('suJoin').disabled = true;
  try {
    await loadFB();
    if (!(await regExists(c))) { setErr(tr('Nessun registro con questo codice: controlla di averlo scritto bene.')); $('suJoin').disabled = false; return; }
    if (store === 'local' && !skipPush) { await ldbInit(); code = c; await pushLocalToOnline(c); }
    ls.set('profile', null); if (skipPush) ls.set('slotProfile', ls.get('homeTarget')); setState('shared', 'online', c); location.reload();
  } catch (e) { console.error(e); setErr(tr('Impossibile verificare il codice: controlla la connessione.')); $('suJoin').disabled = false; }
}
function setupHandlers() {
  $('suPers').onclick = () => { if (mode) return switchTo('personal'); ls.set('profile', 'family'); setState('personal', 'local', null); $('persNoteX').classList.add('on'); };
  $('homeBtn').onclick = () => { fromSettings = false; skipPush = false; showSetup('choose'); };
  $('persNoteOk').onclick = () => { $('persNoteX').classList.remove('on'); startApp(); };
  const goShared = p => { ls.set('profile', p); ls.set('homeTarget', p); fromSettings = false; hasExisting = false; resetShared(); $('suProf').value = p; showSetup('shared'); };
  goSharedHome = goShared;
  $('suFam').onclick = () => mode ? switchTo('family') : goShared('family');
  $('suSep').onclick = () => mode ? switchTo('separated') : goShared('separated');
  $('suBack').onclick = () => { if (fromSettings) { $('setupX').style.display = 'none'; } else showSetup('choose'); };
  $('suGen').onclick = genCode;
  $('suUseCustom').onclick = useCustom;
  $('suSend').onclick = () => finishShared(true);
  $('suNoSend').onclick = () => finishShared(false);
  $('suJoin').onclick = joinCode;
  $('suCode').onkeydown = e => { if (e.key === 'Enter') $('suJoin').click(); };
  $('suGuide').onclick = () => { const b = $('sGuide'); if (b) b.click(); };
  $('suLang').onchange = () => window.__setLang && window.__setLang($('suLang').value);
  const m = location.hash.match(/registro=([A-Z0-9-]+)/i); if (m) { $('suCode').value = fmt(norm(m[1])); history.replaceState(null, '', location.pathname); if (!mode) { fromSettings = false; hasExisting = false; resetShared(); showSetup('shared'); inviteOpen = true; } }
}
function fillLangSel() {
  const sel = $('suLang'); if (!sel) return; const cur = window.__LANG ? window.__LANG() : 'it';
  sel.innerHTML = Object.entries(window.__LANGS || { it: 'Italiano' }).map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${v}</option>`).join('');
}

// ---------- impostazioni: uso condiviso, salvataggio, esci ----------
function settingsHandlers() {
  $('sToShared').onclick = () => {
    $('ov').classList.remove('on'); fromSettings = true; hasExisting = store === 'online' && !!code; resetShared(); $('suProf').value = (window.__getProfile && window.__getProfile()) || 'family'; showSetup('shared');
  };
  $('sStore').onchange = async () => {
    const want = $('sStore').value; if (want === store || mode === 'shared') { $('sStore').value = store; return; }
    $('sStore').disabled = true; $('sStoreNote').textContent = tr('Un attimo: sto copiando i dati…');
    try {
      await loadFB();
      if (want === 'online') { const c = code || newCode(); if (!code) await regCreate(c); code = c; await pushLocalToOnline(c); setState('personal', 'online', c); }
      else { await pullOnlineToLocal(code); setState('personal', 'local', code); }
      location.reload();
    } catch (e) {
      console.error(e); $('sStore').value = store; $('sStore').disabled = false;
      $('sStoreNote').textContent = e && e.code === 'noconfig' ? tr('Configurazione mancante: inserisci i dati Firebase nel file firebase-config.js (vedi la guida).') : tr('Operazione non riuscita: controlla la connessione e riprova.');
    }
  };
  $('sCopyX').onclick = async () => { try { await navigator.clipboard.writeText(fmt(code)); $('sCopyX').textContent = tr('Copiato ✓'); } catch (e) {} };
  $('sLeaveX').onclick = () => { setState(null, null, null); ls.set('mode', null); ls.set('store', null); ls.set('registro', null); location.reload(); };
  $('inviteBtn').onclick = invite; $('inviteBtn2').onclick = invite;
}

// ---------- invito: messaggio + PDF istruzioni iPhone ----------
function inviteText() {
  const web = location.origin + location.pathname;
  const play = appInfo.playPackage && !appInfo.playPackage.includes('INCOLLA') ? `https://play.google.com/store/apps/details?id=${appInfo.playPackage}` : '';
  return tr('Ciao! Usiamo Spese condivise Dnl. App per le spese.') + '\n\n' +
    (play ? tr('📱 Android: scaricala dal Play Store') + `\n${play}\n\n` : '') +
    tr('🍏 iPhone: apri questo link con Safari e aggiungilo alla schermata Home (istruzioni nel PDF)') + `\n${web}#registro=${code}\n\n` +
    tr('🔑 Codice del registro: {c}', { c: fmt(code) });
}
async function invite() {
  if (!code || mode !== 'shared') return;
  const text = inviteText(), lang = window.__LANG ? window.__LANG() : 'it';
  const name = tr('Come installare Spese condivise su iPhone') + '.pdf';
  try {
    const r = await fetch(`istruzioni-iphone-${lang}.pdf`); if (!r.ok) throw 0;
    const pdf = new File([await r.blob()], name, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [pdf], text })) { await navigator.share({ files: [pdf], text, title: tr('Invito a Spese condivise Dnl. App') }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  location.href = 'https://wa.me/?text=' + encodeURIComponent(text + '\n\n' + tr('Istruzioni per iPhone: {u}', { u: location.origin + location.pathname.replace(/[^/]*$/, '') + `istruzioni-iphone-${lang}.pdf` }));
}
window.__guideExtra = () => [
  ['Primo avvio: Personale, Famiglia, Separati', 'Al primo avvio scegli «Personale» (da solo, i dati restano nel telefono), «Famiglia» (per chi vive insieme) oppure «Separati» (separati o divorziati). Famiglia e Separati si usano in due: puoi cambiare profilo in Impostazioni senza perdere le spese.'],
  ['Invitare l\'altra persona', 'Con Famiglia o Separati tocca «Genera codice» e poi «Invia l\'invito»: l\'altra persona riceve su WhatsApp il codice, il link e le istruzioni per iPhone. Puoi anche scrivere un codice tuo, di almeno 8 caratteri.'],
  ['Dove salvare i dati', 'In Impostazioni scegli se salvare i dati sul telefono o anche online (copia di sicurezza). Nell\'uso condiviso i dati stanno online, così li vedete tutti e due.']
];

// ---------- prova di 3 mesi e sblocco da 1 € (solo nell'app del Play Store) ----------
async function playService() { try { if ('getDigitalGoodsService' in window) return await window.getDigitalGoodsService('https://play.google.com/billing'); } catch (e) {} return null; }
async function isUnlocked() {
  if (ls.get('unlocked') === '1') return true;
  if (FB && fs && code && store === 'online') { try { const s = await FB.getDoc(FB.doc(fs, 'registri', code, 'meta', 'unlock')); if (s.exists() && s.data().paid) { ls.set('unlocked', '1'); return true; } } catch (e) {} }
  return false;
}
async function checkTrial() {
  if (!ls.get('firstUse')) ls.set('firstUse', String(Date.now()));
  if (!isTWA()) return;                      // iPhone e browser: gratis
  const days = (Date.now() - +ls.get('firstUse')) / 864e5, left = Math.ceil(appInfo.trialDays - days);
  if (await isUnlocked()) return;
  const svc = await playService(); if (!svc) return;   // pagamento non disponibile: niente blocco
  let price = '1,00 €';
  try { const d = (await svc.getDetails([appInfo.unlockSku]))[0]; if (d && d.price) price = new Intl.NumberFormat(window.__LOC ? window.__LOC() : 'it-IT', { style: 'currency', currency: d.price.currency }).format(+d.price.value); } catch (e) {}
  $('lkPrice').textContent = price;
  if (left > 0) { if (left <= 7) { $('trialBar').hidden = false; $('trialBar').querySelector('span').textContent = tr('Prova gratuita: mancano {n} giorni.', { n: left }); } return; }
  $('lockX').style.display = 'flex';
}
async function buy() {
  $('lkErr').textContent = ''; $('lkBuy').disabled = true;
  try {
    const svc = await playService(); if (!svc) throw new Error('nosvc');
    let value = '1.00', currency = 'EUR';
    try { const d = (await svc.getDetails([appInfo.unlockSku]))[0]; if (d && d.price) { value = d.price.value; currency = d.price.currency; } } catch (e) {}
    const req = new PaymentRequest([{ supportedMethods: 'https://play.google.com/billing', data: { sku: appInfo.unlockSku } }], { total: { label: tr('Totale'), amount: { currency, value } } });
    const res = await req.show(); const token = res.details && res.details.purchaseToken;
    await res.complete('success');
    try { if (token) await svc.consume(token); } catch (e) {}   // conferma l'acquisto a Google
    ls.set('unlocked', '1');
    try { if (FB && fs && code) await FB.setDoc(FB.doc(fs, 'registri', code, 'meta', 'unlock'), { paid: true, ts: Date.now() }); } catch (e) {}
    $('lockX').style.display = 'none'; $('trialBar').hidden = true;
  } catch (e) {
    if (e && e.name === 'AbortError') $('lkErr').textContent = tr('Acquisto annullato.');
    else $('lkErr').textContent = tr('Acquisto non riuscito: controlla la connessione e riprova.');
  }
  $('lkBuy').disabled = false;
}

// ---------- avvio ----------
(function start() {
  setupHandlers(); settingsHandlers(); fillLangSel();
  $('lkBuy').onclick = buy;
  if (!mode) { if (!inviteOpen) showSetup('choose'); }
  else startApp();
})();
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
