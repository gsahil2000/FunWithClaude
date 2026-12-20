import * as THREE from 'three';
import { store } from './storage.js';

const MAX_SIDE = 2048; // keeps GPU memory sane on the headset

function newId() {
  return (crypto.randomUUID && crypto.randomUUID()) || `p${Date.now()}${Math.random().toString(16).slice(2)}`;
}

function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.9) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function downscale(file) {
  const bmp = await createImageBitmap(file); // honours EXIF orientation in modern browsers
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return { blob: await canvasToBlob(canvas), width: w, height: h };
}

const IMAGE_NAME = /\.(jpe?g|png|webp|gif|avif|bmp|heic|heif)$/i;
const isHeic = (f) => /image\/hei[cf]/i.test(f.type) || /\.hei[cf]$/i.test(f.name);

// iPhone photos are often HEIC, which the headset browser can't decode.
// The decoder (1.3 MB) is only loaded when one turns up.
let heicDecoder = null;
function loadHeicDecoder() {
  heicDecoder ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/heic2any.min.js', import.meta.url).href;
    s.onload = () => resolve(window.heic2any);
    s.onerror = () => {
      heicDecoder = null;
      reject(new Error('HEIC decoder failed to load'));
    };
    document.head.append(s);
  });
  return heicDecoder;
}

async function decodable(file) {
  if (!isHeic(file)) return file;
  try {
    const bmp = await createImageBitmap(file); // in case the browser handles HEIC itself
    bmp.close?.();
    return file;
  } catch {}
  const heic2any = await loadHeicDecoder();
  const out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
  return Array.isArray(out) ? out[0] : out;
}

// Returns { added: [...photos], skipped: [{ name, reason }] }.
export async function importFiles(files, onProgress) {
  const added = [];
  const skipped = [];
  let i = 0;
  for (const file of files) {
    onProgress?.(++i, files.length, file.name);
    if (!file.type.startsWith('image/') && !IMAGE_NAME.test(file.name)) {
      skipped.push({ name: file.name, reason: 'not a picture' });
      continue;
    }
    try {
      const { blob, width, height } = await downscale(await decodable(file));
      const photo = { id: newId(), name: file.name, blob, width, height, added: Date.now() };
      await store.put('photos', photo);
      added.push(photo);
    } catch (err) {
      console.warn('Could not import', file.name, err);
      skipped.push({ name: file.name, reason: isHeic(file) ? 'HEIC photo could not be converted' : 'could not be read' });
    }
  }
  return { added, skipped };
}

export async function listPhotos() {
  const photos = await store.getAll('photos');
  return photos.sort((a, b) => a.added - b.added);
}

export async function removePhoto(id) {
  await store.delete('photos', id);
  const placements = await store.getAll('placements');
  for (const p of placements) if (p.photoId === id) await store.delete('placements', p.id);
}

// ---------- Procedural sample art, so the app can be tried with no photos ----------

const PALETTES = [
  ['#1b2a49', '#465881', '#c9d1d3', '#f7a072', '#e85d75'],
  ['#0b3d20', '#2e6b3c', '#9ac47e', '#f2e8c9', '#e9b44c'],
  ['#2b1d3a', '#6a3d7c', '#c86b98', '#f4b6c2', '#fde2e4'],
  ['#102a43', '#1f6f8b', '#99d5c9', '#f6f4e6', '#ef6f6c'],
  ['#3d1308', '#7b2d26', '#c4773b', '#f0c987', '#fff3d6'],
  ['#111111', '#3a3a3a', '#d9d9d9', '#f5f5f5', '#e63946'],
];

function rand(seed) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}

function drawLandscape(ctx, w, h, pal, r) {
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, pal[0]);
  sky.addColorStop(0.6, pal[3]);
  sky.addColorStop(1, pal[4]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = pal[4];
  ctx.beginPath();
  ctx.arc(w * (0.3 + r() * 0.4), h * 0.45, h * 0.12, 0, Math.PI * 2);
  ctx.fill();
  for (let layer = 0; layer < 3; layer++) {
    ctx.fillStyle = pal[2 - layer] || pal[0];
    ctx.beginPath();
    ctx.moveTo(0, h);
    const base = h * (0.55 + layer * 0.13);
    for (let x = 0; x <= w; x += w / 8) ctx.lineTo(x, base - r() * h * 0.18);
    ctx.lineTo(w, h);
    ctx.fill();
  }
}

function drawCircles(ctx, w, h, pal, r) {
  ctx.fillStyle = pal[3];
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 14; i++) {
    ctx.globalAlpha = 0.55 + r() * 0.45;
    ctx.fillStyle = pal[Math.floor(r() * pal.length)];
    ctx.beginPath();
    ctx.arc(r() * w, r() * h, (0.05 + r() * 0.25) * Math.min(w, h), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawBlocks(ctx, w, h, pal, r) {
  ctx.fillStyle = pal[3];
  ctx.fillRect(0, 0, w, h);
  const split = (x, y, bw, bh, depth) => {
    if (depth > 3 || (depth > 1 && r() < 0.3)) {
      ctx.fillStyle = r() < 0.6 ? pal[3] : pal[Math.floor(r() * pal.length)];
      ctx.fillRect(x, y, bw, bh);
      ctx.lineWidth = w * 0.012;
      ctx.strokeStyle = pal[0];
      ctx.strokeRect(x, y, bw, bh);
      return;
    }
    const t = 0.3 + r() * 0.4;
    if (bw > bh) {
      split(x, y, bw * t, bh, depth + 1);
      split(x + bw * t, y, bw * (1 - t), bh, depth + 1);
    } else {
      split(x, y, bw, bh * t, depth + 1);
      split(x, y + bh * t, bw, bh * (1 - t), depth + 1);
    }
  };
  split(0, 0, w, h, 0);
}

function drawWaves(ctx, w, h, pal, r) {
  ctx.fillStyle = pal[0];
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 9; i++) {
    ctx.strokeStyle = pal[1 + (i % 4)];
    ctx.lineWidth = h * 0.035;
    ctx.beginPath();
    const y0 = (h / 10) * (i + 1);
    const amp = h * (0.02 + r() * 0.05);
    const freq = 2 + r() * 3;
    for (let x = 0; x <= w; x += 8) ctx.lineTo(x, y0 + Math.sin((x / w) * Math.PI * freq + i) * amp);
    ctx.stroke();
  }
}

const STYLES = [drawLandscape, drawCircles, drawBlocks, drawWaves];
const SIZES = [[1600, 1200], [1200, 1600], [1400, 1400], [1800, 1000]];

export async function addSamplePhotos(count = 6) {
  const added = [];
  const seedBase = Date.now() % 100000;
  for (let i = 0; i < count; i++) {
    const [w, h] = SIZES[i % SIZES.length];
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const r = rand(seedBase + i * 977 + 1);
    STYLES[i % STYLES.length](ctx, w, h, PALETTES[(i + seedBase) % PALETTES.length], r);
    const blob = await canvasToBlob(canvas);
    const photo = { id: newId(), name: `Sample ${i + 1}`, blob, width: w, height: h, added: Date.now() + i };
    await store.put('photos', photo);
    added.push(photo);
  }
  return added;
}

// ---------- Textures ----------

const textureCache = new Map();

export function textureFor(photo) {
  if (textureCache.has(photo.id)) return textureCache.get(photo.id);
  const promise = (async () => {
    const url = URL.createObjectURL(photo.blob);
    const img = new Image();
    img.src = url;
    await img.decode();
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  })();
  textureCache.set(photo.id, promise);
  return promise;
}
