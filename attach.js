/* Attachments: photos, videos, files and the camera. Loaded before app.js, which hands over its helpers. */
let $, h, t, toast, uid;
const ATTACH = { max: 4, side: 1280, frames: 4, pdfBytes: 1500000, textBytes: 300000, textChars: 20000, budget: 2400000, parts: 8 };
const pending = { composer: [], ideaForm: [] };
const fileCache = new Map(); // full data of this session's attachments, also kept in IndexedDB
let preparing = 0;

/* ---------- storage: full files stay on this device; projects only carry small previews ---------- */
function filesDb(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('nona-files', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('files', mode);
      const req = run(tx.objectStore('files'));
      tx.oncomplete = () => { open.result.close(); resolve(req && req.result); };
      tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
}
async function keepFile(a) {
  fileCache.set(a.id, a);
  try { await filesDb('readwrite', (s) => s.put({ parts: a.parts, text: a.text }, a.id)); } catch (err) { console.warn('attach', err); }
}
async function findFile(id) {
  if (fileCache.has(id)) return fileCache.get(id);
  try { return (await filesDb('readonly', (s) => s.get(id))) || null; } catch { return null; }
}
function forgetFiles(project) {
  const ids = project.messages.flatMap((m) => (m.files || []).map((f) => f.id));
  ids.forEach((id) => fileCache.delete(id));
  if (ids.length) filesDb('readwrite', (s) => { ids.forEach((id) => s.delete(id)); }).catch(() => {});
}

/* ---------- preparing ---------- */
const base64Of = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
function shrink(source, width, height, side, quality) {
  const scale = Math.min(1, side / Math.max(width, height));
  const canvas = h('canvas', { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}
const jpegPart = (url) => ({ type: 'image/jpeg', data: url.split(',')[1] });

async function fromImage(file) {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const full = shrink(image, image.width, image.height, ATTACH.side, 0.75);
  return { kind: 'image', thumb: shrink(image, image.width, image.height, 160, 0.6), parts: [jpegPart(full)] };
}

/** A video is sent as a few still pictures spread over it (no sound). */
async function fromVideo(file) {
  const video = h('video', { muted: true, playsinline: true, preload: 'auto' });
  video.muted = true;
  const url = URL.createObjectURL(file);
  const wait = (event) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('video timeout')), 15000);
    video.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
    video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('video')); }, { once: true });
  });
  try {
    const ready = wait('loadeddata');
    video.src = url;
    video.load();
    await ready;
    // Recordings made in a browser report no length until the end has been visited.
    if (!Number.isFinite(video.duration)) { const found = wait('seeked'); video.currentTime = 1e7; await found; }
    const length = Number.isFinite(video.duration) ? video.duration : 0;
    const parts = [];
    let thumb = '';
    for (let i = 0; i < ATTACH.frames; i++) {
      const seeked = wait('seeked');
      video.currentTime = length * (i + 0.5) / ATTACH.frames;
      await seeked;
      if (!video.videoWidth) throw new Error('video');
      parts.push(jpegPart(shrink(video, video.videoWidth, video.videoHeight, 768, 0.65)));
      if (!i) thumb = shrink(video, video.videoWidth, video.videoHeight, 160, 0.6);
    }
    return { kind: 'video', thumb, parts };
  } finally {
    URL.revokeObjectURL(url);
    video.removeAttribute('src');
  }
}

async function prepare(file) {
  const base = { id: uid(), name: (file.name || 'file').slice(0, 80) };
  if (file.type.startsWith('image/')) return { ...base, ...(await fromImage(file)) };
  if (file.type.startsWith('video/')) return { ...base, ...(await fromVideo(file)) };
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    if (file.size > ATTACH.pdfBytes) throw new Error('fileBig');
    return { ...base, kind: 'pdf', parts: [{ type: 'application/pdf', data: await base64Of(file) }] };
  }
  if (file.size > ATTACH.textBytes) throw new Error('fileBig');
  const text = await file.text();
  if (text.includes('\u0000') || text.includes('�')) throw new Error('fileType');
  return { ...base, kind: 'text', parts: [], text: text.slice(0, ATTACH.textChars) };
}

async function addFiles(formId, files) {
  for (const file of files) {
    if (pending[formId].length + preparing >= ATTACH.max) { toast(t('fileMany')); break; }
    preparing++;
    renderPending(formId);
    try {
      pending[formId].push(await prepare(file));
    } catch (err) {
      console.warn('attach', err);
      toast(t(err.message === 'fileBig' || err.message === 'fileType' ? err.message : 'fileBad'));
    } finally {
      preparing--;
      renderPending(formId);
    }
  }
}

/** Hands the waiting attachments to a message being sent: stores them and returns what the project keeps. */
async function takeFiles(formId) {
  const list = pending[formId].splice(0);
  renderPending(formId);
  await Promise.all(list.map(keepFile));
  return list.map((a) => ({ id: a.id, kind: a.kind, name: a.name, thumb: a.thumb || '' }));
}

/** What each recent message adds for the engine. The newest files come first while there is room. */
async function loadAttachments(messages) {
  const out = new Map();
  let budget = ATTACH.budget;
  let count = ATTACH.parts;
  let chars = 60000;
  for (const m of [...messages].reverse()) {
    if (!m.files || !m.files.length) continue;
    const notes = [];
    const media = [];
    for (const f of m.files) {
      const full = await findFile(f.id);
      const size = full ? full.parts.reduce((n, x) => n + x.data.length, 0) : 0;
      if (!full || size > budget || full.parts.length > count || (full.text || '').length > chars) {
        notes.push(`[Attached ${f.kind} "${f.name}": its content is no longer available here.]`);
        continue;
      }
      budget -= size;
      count -= full.parts.length;
      media.push(...full.parts);
      if (f.kind === 'text') { chars -= full.text.length; notes.push(`[Attached file "${f.name}"]\n${full.text}\n[End of file]`); }
      else if (f.kind === 'video') notes.push(`[Attached video "${f.name}": ${full.parts.length} still frames from it, in order. No sound.]`);
      else notes.push(`[Attached ${f.kind} "${f.name}"]`);
    }
    out.set(m, { notes: notes.join('\n'), media });
  }
  return out;
}

/* ---------- icons: Lucide (lucide.dev, ISC licence) ---------- */
const ICONS = {
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  file: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  camera: '<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"/><circle cx="12" cy="13" r="3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  newChat: '<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/><path d="M12 8v6"/><path d="M9 11h6"/>',
  pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  mic: '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
  trash: '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'
};
function icon(name) {
  const box = document.createElement('span');
  box.className = 'ic';
  box.setAttribute('aria-hidden', 'true');
  box.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name]}</svg>`;
  return box;
}

/* ---------- the + button, previews and camera ---------- */
const fileChip = (f) => (f.thumb
  ? h('span', { class: 'chip-pic' }, h('img', { src: f.thumb, alt: f.name }), f.kind === 'video' ? h('span', { class: 'chip-play' }, icon('play')) : null)
  : h('span', { class: 'chip-doc' }, icon('file'), h('bdi', {}, f.name)));

function renderPending(formId) {
  const tray = document.querySelector(`#${formId} .tray`);
  tray.replaceChildren(
    ...pending[formId].map((a) => h('span', { class: 'chip' }, fileChip(a),
      h('button', { type: 'button', class: 'chip-x', 'aria-label': t('remove'), onclick: () => { pending[formId].splice(pending[formId].indexOf(a), 1); renderPending(formId); } }, '×'))),
    ...(preparing ? [h('span', { class: 'chip chip-busy' }, h('span', { class: 'pulse-cloud', 'aria-hidden': 'true' }), t('filePreparing'))] : []));
  tray.hidden = !tray.childElementCount;
}

let cameraStream = null;
let cameraFacing = 'environment';
function stopCamera() {
  if (cameraStream) cameraStream.getTracks().forEach((track) => track.stop());
  cameraStream = null;
}
async function startCamera() {
  stopCamera();
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: cameraFacing, width: { ideal: 1920 } }, audio: false });
  if (!$('camera').open) { stream.getTracks().forEach((track) => track.stop()); return; }
  cameraStream = stream;
  $('cameraView').srcObject = stream;
}
async function openCamera(formId, fallback) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { fallback.click(); return; }
  const dialog = $('camera');
  dialog.dataset.form = formId;
  dialog.showModal();
  try { await startCamera(); }
  catch (err) { console.warn('camera', err); dialog.close(); toast(t('cameraFail')); }
}

/* ---------- voice typing: the browser turns speech into text, so it costs no more than typing ---------- */
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let voice = null; // the recording in progress

/** `drop` throws away what has not arrived yet, for when the message is already on its way. */
function stopVoice(drop) {
  if (!voice) return;
  const { rec, button } = voice;
  if (drop) { rec.onresult = null; rec.onerror = null; rec.abort(); voice = null; button.classList.remove('rec'); button.setAttribute('aria-pressed', 'false'); }
  else rec.stop();
}

function startVoice(area, button) {
  const rec = new Recognition();
  rec.lang = document.documentElement.lang === 'en' ? 'en-US' : 'ar-SA';
  rec.interimResults = true;
  // Android's browser repeats words when left listening, so there it stops at each pause.
  rec.continuous = !/android/i.test(navigator.userAgent);
  const before = area.value.trim();
  rec.onresult = (e) => {
    if (!area.offsetParent) { stopVoice(true); return; } // that message box is no longer on screen
    const said = [...e.results].map((r) => r[0].transcript.trim()).join(' ');
    area.value = [before, said].filter(Boolean).join(' ').slice(0, area.maxLength);
  };
  rec.onerror = (e) => {
    if (e.error === 'aborted' || e.error === 'no-speech') return;
    toast(t(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'micDenied' : 'micFail'));
  };
  rec.onend = () => {
    button.classList.remove('rec');
    button.setAttribute('aria-pressed', 'false');
    if (voice && voice.rec === rec) voice = null;
  };
  voice = { rec, button };
  button.classList.add('rec');
  button.setAttribute('aria-pressed', 'true');
  try { rec.start(); } catch (err) { console.warn('voice', err); rec.onend(); toast(t('micFail')); }
}

function micButton(form, area) {
  const button = h('button', { type: 'button', class: 'attach-btn mic-btn', 'aria-pressed': 'false', 'aria-label': t('voice'), 'data-i18n-label': 'voice', onclick: () => {
    const mine = voice && voice.button === button;
    if (voice) stopVoice(!mine);
    if (!mine) startVoice(area, button);
  } }, icon('mic'));
  form.addEventListener('submit', () => stopVoice(true));
  return button;
}

function initAttach(helpers) {
  ({ $, h, t, toast, uid } = helpers);
  for (const formId of ['composer', 'ideaForm']) {
    const form = $(formId);
    const picker = (accept, extra = {}) => h('input', { type: 'file', accept, hidden: true, ...extra, onchange: (e) => { const files = [...e.target.files]; e.target.value = ''; addFiles(formId, files); } });
    const media = picker('image/*,video/*', { multiple: true });
    const docs = picker('.pdf,.txt,.md,.csv,.json,.html,.css,.js,.ts,.py,.xml,.yml,.yaml,.log,.srt,application/pdf,text/*', { multiple: true });
    const shot = picker('image/*', { capture: 'environment' });
    const menu = h('div', { class: 'attach-menu', hidden: true });
    const close = () => { menu.hidden = true; plus.setAttribute('aria-expanded', 'false'); };
    const item = (name, key, run) => h('button', { type: 'button', onclick: () => { close(); run(); } }, icon(name), h('span', { 'data-i18n': key }, t(key)));
    menu.append(item('image', 'addMedia', () => media.click()), item('file', 'addFile', () => docs.click()), item('camera', 'addCamera', () => openCamera(formId, shot)));
    const plus = h('button', { type: 'button', class: 'attach-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': t('attach'), 'data-i18n-label': 'attach', onclick: () => { menu.hidden = !menu.hidden; plus.setAttribute('aria-expanded', String(!menu.hidden)); } }, icon('plus'));
    const box = h('div', { class: 'attach' }, plus, menu, media, docs, shot);
    const area = form.querySelector('textarea');
    form.prepend(h('div', { class: 'tray', hidden: true }));
    area.before(box);
    // Browsers without speech recognition simply don't get the button.
    if (Recognition) area.after(micButton(form, area));
    document.addEventListener('click', (e) => { if (!box.contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    area.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData ? e.clipboardData.files : [])];
      if (files.length) { e.preventDefault(); addFiles(formId, files); }
    });
  }
  // The idea box keeps its + beside the start button.
  const start = $('ideaForm').querySelector('.gen');
  const row = h('div', { class: 'idea-actions' });
  start.before(row);
  row.append(...$('ideaForm').querySelectorAll('.attach, .mic-btn'), start);

  document.addEventListener('visibilitychange', () => { if (document.hidden) stopVoice(); });
  const dialog = $('camera');
  dialog.addEventListener('close', stopCamera);
  $('cameraClose').addEventListener('click', () => dialog.close());
  $('cameraFlip').addEventListener('click', () => {
    cameraFacing = cameraFacing === 'environment' ? 'user' : 'environment';
    startCamera().catch(() => toast(t('cameraFail')));
  });
  $('cameraShot').addEventListener('click', () => {
    const view = $('cameraView');
    if (!view.videoWidth) return;
    const canvas = h('canvas', { width: view.videoWidth, height: view.videoHeight });
    canvas.getContext('2d').drawImage(view, 0, 0);
    const formId = dialog.dataset.form;
    canvas.toBlob((blob) => { if (blob) addFiles(formId, [new File([blob], 'camera.jpg', { type: 'image/jpeg' })]); }, 'image/jpeg', 0.9);
    dialog.close();
  });
}
