import { store } from './storage.js';
import { importFiles, listPhotos, removePhoto, addSamplePhotos } from './photos.js';

const $ = (id) => document.getElementById(id);
const enterBtn = $('enter');
const statusEl = $('xr-status');
let photos = [];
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
  const placements = await store.getAll('placements');
  const placedBy = new Map();
  for (const p of placements) placedBy.set(p.photoId, (placedBy.get(p.photoId) || 0) + 1);

  $('photo-count').textContent = photos.length;
  $('placed-count').textContent = placements.length;
  $('empty').hidden = photos.length > 0;
  $('clear').disabled = placements.length === 0;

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
      tag.textContent = n === 1 ? 'on wall' : `on wall ×${n}`;
      li.append(tag);
    }
    grid.append(li);
  }
  updateEnter();
}

let xrSupported = false;
function updateEnter() {
  if (session) return;
  enterBtn.disabled = !xrSupported || photos.length === 0;
  enterBtn.textContent = !xrSupported ? 'Needs Meta Quest Browser' : photos.length === 0 ? 'Add photos to begin' : 'Enter your gallery';
}

enterBtn.onclick = async () => {
  enterBtn.disabled = true;
  enterBtn.textContent = 'Starting…';
  try {
    const { GalleryXR } = await import('./xr.js');
    session = new GalleryXR({
      onChange: () => refresh(),
      onEnd: () => {
        session = null;
        refresh();
      },
    });
    window.__gallery = session;
    await session.start(photos);
    enterBtn.textContent = 'In mixed reality…';
  } catch (err) {
    console.error(err);
    session = null;
    statusEl.textContent = `Couldn't start mixed reality: ${err.message || err}`;
    updateEnter();
  }
};

$('file').onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  statusEl.textContent = `Importing ${files.length} photo${files.length === 1 ? '' : 's'}…`;
  await importFiles(files);
  await checkSupport();
  refresh();
};

$('samples').onclick = async () => {
  $('samples').disabled = true;
  await addSamplePhotos(6);
  $('samples').disabled = false;
  refresh();
};

$('clear').onclick = async () => {
  if (!confirm('Take every photo off your walls? Your photo library is kept.')) return;
  await store.clear('placements');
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
