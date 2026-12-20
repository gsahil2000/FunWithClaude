import { store } from './storage.js';
import { importFiles, listPhotos, removePhoto, addSamplePhotos } from './photos.js';
import { FRAME_STYLES, STYLE_ORDER, DEFAULT_STYLE } from './frame.js';
import {
  listScenes,
  getActiveSceneId,
  setActiveSceneId,
  nextSceneName,
  createScene,
  renameScene,
  duplicateScene,
  deleteScene,
  clearScene,
} from './scenes.js';

const $ = (id) => document.getElementById(id);
const enterBtn = $('enter');
const statusEl = $('xr-status');
let photos = [];
let scenes = [];
let activeSceneId = null;
let session = null;
const thumbUrls = new Map();

// Desktop testing: add ?emulate to the URL to use Meta's WebXR emulator (IWER).
async function maybeEmulate() {
  if (!new URLSearchParams(location.search).has('emulate')) return;
  const { XRDevice, metaQuest3 } = await import('https://cdn.jsdelivr.net/npm/iwer@2.8.0/build/iwer.module.js');
  const device = new XRDevice(metaQuest3);
  device.installRuntime({ forceInstall: true });
  window.__xrDevice = device;
}

async function checkSupport() {
  const ok = !!navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar').catch(() => false));
  if (ok) {
    statusEl.textContent = 'Mixed reality is ready. Put your headset on and enter.';
  } else {
    statusEl.innerHTML = 'Mixed reality isn’t available in this browser. Open this page in the <strong>Meta Quest Browser</strong> on your Quest 3. You can still add photos here.';
  }
  return ok;
}

async function refresh() {
  photos = await listPhotos();
  scenes = await listScenes();
  activeSceneId = getActiveSceneId(scenes);
  const all = await store.getAll('placements');
  const perScene = new Map();
  for (const p of all) perScene.set(p.sceneId, (perScene.get(p.sceneId) || 0) + 1);
  const placedBy = new Map();
  for (const p of all) if (p.sceneId === activeSceneId) placedBy.set(p.photoId, (placedBy.get(p.photoId) || 0) + 1);

  $('photo-count').textContent = photos.length;
  $('empty').hidden = photos.length > 0;
  renderScenes(perScene);

  const grid = $('grid');
  grid.innerHTML = '';
  for (const photo of photos) {
    if (!thumbUrls.has(photo.id)) thumbUrls.set(photo.id, URL.createObjectURL(photo.blob));
    const li = document.createElement('li');
    const img = document.createElement('img');
    img.src = thumbUrls.get(photo.id);
    img.alt = photo.name;
    img.loading = 'lazy';
    const del = document.createElement('button');
    del.textContent = '×';
    del.title = 'Remove photo';
    del.setAttribute('aria-label', `Remove ${photo.name}`);
    del.onclick = async () => {
      await removePhoto(photo.id);
      refresh();
    };
    li.append(img, del);
    const n = placedBy.get(photo.id);
    if (n) {
      const tag = document.createElement('span');
      tag.className = 'placed';
      tag.textContent = n === 1 ? 'in this scene' : `in this scene ×${n}`;
      li.append(tag);
    }
    grid.append(li);
  }
  updateEnter();
}

// ---------- Scenes ----------
const activeScene = () => scenes.find((s) => s.id === activeSceneId);

function renderScenes(perScene) {
  const list = $('scenes');
  list.innerHTML = '';
  for (const scene of scenes) {
    const active = scene.id === activeSceneId;
    const count = perScene.get(scene.id) || 0;
    const li = document.createElement('li');
    li.className = active ? 'active' : '';

    const pick = document.createElement('button');
    pick.className = 'pick';
    pick.setAttribute('role', 'radio');
    pick.setAttribute('aria-checked', String(active));
    const dot = document.createElement('span');
    dot.className = 'dot';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = scene.name;
    const c = document.createElement('span');
    c.className = 'count';
    c.textContent = `${count} photo${count === 1 ? '' : 's'}`;
    pick.append(dot, name, c);
    pick.onclick = () => {
      setActiveSceneId(scene.id);
      refresh();
    };

    const tools = document.createElement('span');
    tools.className = 'tools';
    const tool = (label, fn, cls = '') => {
      const b = document.createElement('button');
      b.textContent = label;
      if (cls) b.className = cls;
      b.onclick = fn;
      tools.append(b);
      return b;
    };
    tool('Rename', async () => {
      const n = prompt('Scene name', scene.name);
      if (n && n.trim()) {
        await renameScene(scene.id, n.trim().slice(0, 60));
        refresh();
      }
    });
    if (active && count) {
      tool('Take all down', async () => {
        if (!confirm(`Take every photo in “${scene.name}” off the walls? Your photo library is kept.`)) return;
        await clearScene(scene.id);
        refresh();
      }, 'danger');
    }
    const del = tool('Delete', async () => {
      if (!confirm(`Delete “${scene.name}”? Its layout is removed; your photos are kept.`)) return;
      await deleteScene(scene.id);
      if (active) setActiveSceneId(scenes.find((s) => s.id !== scene.id).id);
      refresh();
    }, 'danger');
    del.disabled = scenes.length < 2;
    del.title = scenes.length < 2 ? 'You need at least one scene' : '';

    li.append(pick, tools);
    list.append(li);
  }
}

$('scene-new').onclick = async () => {
  const n = prompt('Name for the new scene', nextSceneName(scenes));
  if (n === null) return;
  const scene = await createScene(n.trim().slice(0, 60) || nextSceneName(scenes));
  setActiveSceneId(scene.id);
  refresh();
};

$('scene-dup').onclick = async () => {
  const src = activeScene();
  if (!src) return;
  const names = new Set(scenes.map((s) => s.name));
  let suggested = `${src.name} copy`;
  for (let i = 2; names.has(suggested); i++) suggested = `${src.name} copy ${i}`;
  const n = prompt('Name for the copy', suggested);
  if (n === null) return;
  const scene = await duplicateScene(src.id, n.trim().slice(0, 60) || suggested);
  setActiveSceneId(scene.id);
  refresh();
};

// ---------- Frame style for new photos (a per-device preference) ----------
let frameStyle = DEFAULT_STYLE;
try {
  const saved = localStorage.getItem('wallframe.frameStyle');
  if (FRAME_STYLES[saved]) frameStyle = saved;
} catch {}

function setFrameStyle(name) {
  frameStyle = name;
  try {
    localStorage.setItem('wallframe.frameStyle', name);
  } catch {}
  renderStyles();
}

function renderStyles() {
  const wrap = $('styles');
  wrap.innerHTML = '';
  for (const name of STYLE_ORDER) {
    const st = FRAME_STYLES[name];
    const b = document.createElement('button');
    b.className = 'chip';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(name === frameStyle));
    const sw = document.createElement('span');
    sw.className = 'swatch' + (name === 'none' ? ' frameless' : '');
    sw.style.setProperty('--sw', st.color);
    b.append(sw, st.label);
    b.onclick = () => setFrameStyle(name);
    wrap.append(b);
  }
}
renderStyles();

let xrSupported = false;
function updateEnter() {
  if (session) return;
  enterBtn.disabled = !xrSupported || photos.length === 0;
  const scene = activeScene();
  enterBtn.textContent = !xrSupported
    ? 'Needs Meta Quest Browser'
    : photos.length === 0
      ? 'Add photos to begin'
      : `Enter “${scene ? scene.name : 'gallery'}”`;
}

enterBtn.onclick = async () => {
  enterBtn.disabled = true;
  enterBtn.textContent = 'Starting…';
  try {
    const { GalleryXR } = await import('./xr.js');
    session = new GalleryXR({
      frameStyle,
      onStyle: (name) => setFrameStyle(name),
      onChange: () => refresh(),
      onEnd: () => {
        session = null;
        refresh();
      },
    });
    window.__gallery = session;
    await session.start(photos, activeScene());
    enterBtn.textContent = 'In mixed reality…';
  } catch (err) {
    console.error(err);
    session = null;
    statusEl.textContent = `Couldn't start mixed reality: ${err.message || err}`;
    updateEnter();
  }
};

// ---------- Importing photos ----------
function importNotice(text, warn = false) {
  const el = $('import-status');
  el.textContent = text;
  el.className = 'notice' + (warn ? ' warn' : '');
  el.hidden = !text;
}

async function handlePicked(input) {
  const files = [...input.files];
  input.value = '';
  if (!files.length) {
    importNotice('No photos were picked. If the list was empty, nothing is saved on the headset yet: try Browse files, or see “Getting your photos onto the headset” below.', true);
    return;
  }
  const { added, skipped } = await importFiles(files, (i, n) => importNotice(`Adding photo ${i} of ${n}…`));
  const plural = (n) => `${n} photo${n === 1 ? '' : 's'}`;
  let msg = added.length ? `Added ${plural(added.length)}.` : 'No photos were added.';
  if (skipped.length) {
    const names = skipped.slice(0, 3).map((s) => `${s.name} (${s.reason})`).join(', ');
    msg += ` Skipped ${skipped.length}: ${names}${skipped.length > 3 ? ', …' : ''}.`;
  }
  importNotice(msg, !added.length);
  refresh();
}

// Closing the picker without choosing fires 'cancel' (no change event), so handle both.
for (const [buttonId, inputId] of [['pick-photos', 'file'], ['pick-files', 'file-any']]) {
  const input = $(inputId);
  $(buttonId).onclick = () => {
    importNotice('');
    input.click();
  };
  input.onchange = () => handlePicked(input);
  input.addEventListener('cancel', () => importNotice('No photos were picked. If the list was empty, nothing is saved on the headset yet: try Browse files, or see “Getting your photos onto the headset” below.', true));
}

$('samples').onclick = async () => {
  $('samples').disabled = true;
  await addSamplePhotos(6);
  $('samples').disabled = false;
  refresh();
};

(async () => {
  try {
    await maybeEmulate();
  } catch (err) {
    console.warn('Emulator failed to load', err);
  }
  xrSupported = await checkSupport();
  await refresh();
})();
