import { store } from './storage.js';

// A scene is a named layout of photos on your walls. Each placement belongs
// to one scene; only the active scene is shown in the headset.
const ACTIVE_KEY = 'wallframe.activeScene';

function newId() {
  return (crypto.randomUUID && crypto.randomUUID()) || `s${Date.now()}${Math.random().toString(16).slice(2)}`;
}

// Returns scenes oldest first, creating "Scene 1" (and adopting any photos
// hung before scenes existed) when there are none.
export async function listScenes() {
  let scenes = (await store.getAll('scenes')).sort((a, b) => a.created - b.created);
  if (!scenes.length) {
    const first = { id: newId(), name: 'Scene 1', created: Date.now() };
    await store.put('scenes', first);
    scenes = [first];
  }
  const placements = await store.getAll('placements');
  for (const p of placements) {
    if (!p.sceneId || !scenes.some((s) => s.id === p.sceneId)) {
      p.sceneId = scenes[0].id;
      await store.put('placements', p);
    }
  }
  return scenes;
}

export function getActiveSceneId(scenes) {
  let id = null;
  try {
    id = localStorage.getItem(ACTIVE_KEY);
  } catch {}
  return scenes.some((s) => s.id === id) ? id : scenes[0].id;
}

export function setActiveSceneId(id) {
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {}
}

export function nextSceneName(scenes, base = 'Scene') {
  const names = new Set(scenes.map((s) => s.name));
  let n = scenes.length + 1;
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

export async function createScene(name) {
  const scene = { id: newId(), name, created: Date.now() };
  await store.put('scenes', scene);
  return scene;
}

export async function renameScene(id, name) {
  const scene = await store.get('scenes', id);
  if (!scene) return;
  scene.name = name;
  await store.put('scenes', scene);
}

// Copies keep the same spots on the wall by borrowing the original's saved
// anchor (anchorFrom) until they get one of their own in the headset.
export async function duplicateScene(id, name) {
  const scene = await createScene(name);
  const placements = await store.getAll('placements');
  for (const p of placements) {
    if (p.sceneId !== id) continue;
    await store.put('placements', {
      ...p,
      id: newId(),
      sceneId: scene.id,
      handle: null,
      anchorFrom: p.handle || p.anchorFrom || null,
      updated: Date.now(),
    });
  }
  return scene;
}

// Removes the scene and its layout. Saved anchors on the headset are tidied
// up the next time a gallery is entered.
export async function deleteScene(id) {
  const placements = await store.getAll('placements');
  for (const p of placements) if (p.sceneId === id) await store.delete('placements', p.id);
  await store.delete('scenes', id);
}

export async function clearScene(id) {
  const placements = await store.getAll('placements');
  for (const p of placements) if (p.sceneId === id) await store.delete('placements', p.id);
}
