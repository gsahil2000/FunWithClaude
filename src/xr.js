import * as THREE from 'three';
import { store } from './storage.js';
import { textureFor } from './photos.js';
import { createFrame, STYLE_ORDER, FRAME_STYLES, DEFAULT_STYLE } from './frame.js';
import { PlaneTracker } from './planes.js';
import { Toast } from './toast.js';

const DEFAULT_WIDTH = 0.5; // metres
const MIN_WIDTH = 0.15;
const MAX_WIDTH = 3;
const FLOAT_DISTANCE = 1.5; // used when no walls are known
const SAME_SURFACE = 0.08; // mesh and wall hits closer than this are the same surface
const SNAP_COS = Math.cos(THREE.MathUtils.degToRad(20)); // snap mesh normals to a wall within 20°

// xr-standard gamepad mapping on Quest Touch controllers
const BTN_GRIP = 1;
const BTN_STICK = 3;
const BTN_A_X = 4;
const BTN_B_Y = 5;
const DRAG_START = 0.03; // pointer must travel 3 cm before a grabbed photo starts moving
const HISTORY_LIMIT = 50;
const CLICK_MS = 600; // a trigger press shorter than this, without moving, counts as a click

function newId() {
  return (crypto.randomUUID && crypto.randomUUID()) || `a${Date.now()}${Math.random().toString(16).slice(2)}`;
}

export class GalleryXR {
  constructor({ onEnd, onChange, onStyle, frameStyle }) {
    this.onEnd = onEnd;
    this.onChange = onChange;
    this.onStyle = onStyle;
    this.frameStyle = FRAME_STYLES[frameStyle] ? frameStyle : DEFAULT_STYLE;
    this.placements = new Map(); // id -> placement
    this.history = []; // undo stack for this session: { label, id, before }
    this.anchorQueue = [];
    this.photos = [];
    this.nextIndex = 0;
    this.ghostWidth = DEFAULT_WIDTH;
    this.raycaster = new THREE.Raycaster();
    this.tmp = { m: new THREE.Matrix4(), v: new THREE.Vector3(), s: new THREE.Vector3(), cam: new THREE.Vector3(), dummy: new THREE.Object3D() };
  }

  async start(photos, scene) {
    this.photos = photos;
    this.gallery = scene; // the saved scene (layout) being shown
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['plane-detection', 'mesh-detection', 'anchors', 'hand-tracking'],
    });
    this.session = session;
    this.setupScene();
    this.renderer.xr.setReferenceSpaceType('local-floor');
    await this.renderer.xr.setSession(session);
    session.addEventListener('end', () => this.cleanup());

    this.supportsAnchors = 'createAnchor' in XRFrame.prototype || typeof session.restorePersistentAnchor === 'function';
    this.toast.show(`${scene.name}\nPoint at a wall and pull the trigger to hang a photo`, 5);
    this.startedAt = performance.now();
    this.renderer.setAnimationLoop((t, frame) => this.tick(t, frame));
    await this.updateGhost();
    this.restore().catch((err) => console.warn('restore failed', err));
  }

  setupScene() {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.xr.enabled = true;
    renderer.domElement.style.display = 'none';
    document.body.appendChild(renderer.domElement);
    this.renderer = renderer;

    const scene = new THREE.Scene();
    this.scene = scene;
    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 50);
    scene.add(this.camera);
    scene.add(new THREE.HemisphereLight('#fff8ee', '#5a5148', 2.2));
    const key = new THREE.DirectionalLight('#ffffff', 1.4);
    key.position.set(0.5, 2, 1);
    scene.add(key);

    this.planes = new PlaneTracker(scene);
    this.toast = new Toast(this.camera);

    this.ghost = null;
    this.ghostRoot = new THREE.Group();
    this.ghostRoot.visible = false;
    scene.add(this.ghostRoot);

    this.controllers = [0, 1].map((i) => {
      const controller = renderer.xr.getController(i);
      const state = { controller, inputSource: null, hover: null, hit: null, drag: null, prevButtons: [], pressAt: 0 };
      const rayGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
      const ray = new THREE.Line(rayGeom, new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.6 }));
      ray.scale.z = 3;
      controller.add(ray);
      state.ray = ray;
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.008, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
      dot.visible = false;
      scene.add(dot);
      state.dot = dot;
      controller.addEventListener('connected', (e) => (state.inputSource = e.data));
      controller.addEventListener('disconnected', () => (state.inputSource = null));
      controller.addEventListener('selectstart', () => this.onSelectStart(state));
      controller.addEventListener('selectend', () => this.onSelectEnd(state));
      scene.add(controller);
      return state;
    });
    this.activeController = this.controllers[1];
  }

  // ---------------- Ghost (preview of the next photo) ----------------

  get nextPhoto() {
    return this.photos.length ? this.photos[this.nextIndex % this.photos.length] : null;
  }

  async updateGhost() {
    const photo = this.nextPhoto;
    if (!photo) return;
    const tex = await textureFor(photo);
    const aspect = photo.height / photo.width;
    if (this.ghost) {
      this.ghost.userData.setPhoto(tex, aspect);
    } else {
      this.ghost = createFrame(tex, aspect, { ghost: true, style: this.frameStyle });
      this.ghostRoot.add(this.ghost);
    }
    this.ghostAspect = aspect;
    this.sizeGhost();
  }

  sizeGhost() {
    this.ghost?.userData.setSize(this.ghostWidth, this.ghostWidth * this.ghostAspect);
  }

  // Change the picture in a hung frame, keeping its place, size and frame style.
  async swapPhoto(p, step) {
    if (this.photos.length < 2) {
      this.toast.show('Add more photos on the main page to swap pictures', 2.5);
      return;
    }
    const i = this.photos.findIndex((ph) => ph.id === p.photoId);
    const photo = this.photos[(i + step + this.photos.length) % this.photos.length];
    this.record('picture change', p);
    await this.setPlacementPhoto(p, photo.id);
    this.save(p);
    const n = this.photos.indexOf(photo) + 1;
    this.toast.show(`Picture ${n} of ${this.photos.length}\nClick again for the next one`, 1.8);
  }

  async setPlacementPhoto(p, photoId) {
    const photo = this.photos.find((ph) => ph.id === photoId);
    if (!photo) return;
    p.photoId = photoId;
    const tex = await textureFor(photo);
    if (p.photoId === photoId) p.obj.userData.setPhoto(tex, photo.height / photo.width);
  }

  cycleStyle(p) {
    const next = STYLE_ORDER[(STYLE_ORDER.indexOf(p.style) + 1) % STYLE_ORDER.length];
    this.record('frame change', p);
    p.style = next;
    p.obj.userData.setStyle(next);
    this.save(p);
    // New photos follow the most recently chosen style.
    this.frameStyle = next;
    this.ghost?.userData.setStyle(next);
    this.onStyle?.(next);
    this.toast.show(`Frame: ${FRAME_STYLES[next].label}`, 1.5);
  }

  // Resize a hung photo. Locked: keeps its current proportions. Unlocked:
  // stick up/down changes height, left/right changes width (photo is cropped).
  resizePlacement(p, x, y, dt) {
    const grow = (v) => Math.exp(v * dt * 1.2);
    let { width, height } = p;
    if (p.locked) {
      if (Math.abs(y) < 0.2) return;
      const f = grow(-y);
      const ratio = height / width;
      width = THREE.MathUtils.clamp(width * f, MIN_WIDTH, MAX_WIDTH);
      height = width * ratio;
      if (height < MIN_WIDTH || height > MAX_WIDTH) return;
    } else {
      if (Math.abs(y) > 0.2) height = THREE.MathUtils.clamp(height * grow(-y), MIN_WIDTH, MAX_WIDTH);
      if (Math.abs(x) > 0.2) width = THREE.MathUtils.clamp(width * grow(x), MIN_WIDTH, MAX_WIDTH);
      if (width === p.width && height === p.height) return;
    }
    if (!p.resizeBefore) p.resizeBefore = this.snapshot(p);
    p.width = width;
    p.height = height;
    p.obj.userData.setSize(width, height);
    p.dirty = performance.now();
    this.toast.show(`${Math.round(width * 100)} × ${Math.round(height * 100)} cm · ${p.locked ? 'ratio locked' : 'free resize'}`, 1.2);
  }

  toggleLock(p) {
    this.record(p.locked ? 'unlock ratio' : 'lock ratio', p);
    p.locked = !p.locked;
    this.save(p);
    this.toast.show(p.locked ? 'Aspect ratio locked\nResize keeps this shape' : 'Aspect ratio unlocked\nStick ↕ height · ↔ width', 2.5);
  }

  resetShape(p) {
    const photo = this.photos.find((ph) => ph.id === p.photoId);
    if (!photo) return;
    this.record('reset shape', p);
    const aspect = photo.height / photo.width;
    // Keep the longer side within limits.
    const long = THREE.MathUtils.clamp(Math.max(p.width, p.width * aspect), MIN_WIDTH, MAX_WIDTH);
    p.width = aspect > 1 ? long / aspect : long;
    p.height = p.width * aspect;
    p.locked = true;
    p.obj.userData.setSize(p.width, p.height);
    this.save(p);
    this.toast.show('Back to the photo’s original shape', 2);
  }

  cyclePhoto(step) {
    if (!this.photos.length) return;
    this.nextIndex = (this.nextIndex + step + this.photos.length) % this.photos.length;
    this.toast.show(`Photo ${this.nextIndex + 1} of ${this.photos.length}`, 1.5);
    this.updateGhost();
  }

  // ---------------- Input ----------------

  onSelectStart(state) {
    this.activeController = state;
    if (state.hover) {
      const p = state.hover;
      state.drag = p;
      p.dragging = true;
      p.moved = false;
      p.before = this.snapshot(p);
      state.pressAt = performance.now();
      // Remember where on the photo it was grabbed, so it doesn't jump to the pointer.
      state.grabPoint = state.hit ? state.hit.position.clone() : null;
      state.grabOffset = state.hit
        ? p.obj.position.clone().sub(state.hit.position).applyQuaternion(p.obj.quaternion.clone().invert())
        : new THREE.Vector3();
      state.grabOffset.z = 0;
      return;
    }
    state.pendingPlace = true;
  }

  onSelectEnd(state) {
    if (state.drag) {
      const p = state.drag;
      state.drag = null;
      p.dragging = false;
      if (p.moved) {
        this.record('move photo', p, p.before);
        this.reanchor(p);
      } else if (
        performance.now() - state.pressAt < CLICK_MS &&
        p.width === p.before.width &&
        p.height === p.before.height
      ) {
        // A quick click (no drag, no resize): put the next picture in this frame.
        this.swapPhoto(p, 1);
      }
      return;
    }
    if (state.pendingPlace) {
      state.pendingPlace = false;
      if (state.hit && this.nextPhoto) this.placeNew(this.nextPhoto, state.hit.position, state.hit.quaternion, this.ghostWidth);
      else if (!this.nextPhoto) this.toast.show('Add photos on the main page first');
    }
  }

  handleGamepad(state, dt) {
    const gp = state.inputSource && state.inputSource.gamepad;
    if (!gp) return;
    const pressed = (i) => gp.buttons[i] && gp.buttons[i].pressed;
    const justPressed = (i) => pressed(i) && !state.prevButtons[i];

    const y = gp.axes[3] || 0;
    const x = gp.axes[2] || 0;
    const target = state.hover || state.drag;

    // Grip held on a photo: thumbstick pushes it into / pulls it out from the wall.
    if (justPressed(BTN_GRIP) && target && !state.drag) {
      state.gripTarget = target;
      target.dragging = true; // stop the anchor from snapping it back while adjusting
      target.nudge = 0;
      target.before = this.snapshot(target);
    }
    const nudging = state.gripTarget && pressed(BTN_GRIP);
    if (nudging) {
      const p = state.gripTarget;
      if (Math.abs(y) > 0.2) {
        const step = y * dt * 0.25; // stick forward = deeper
        p.obj.translateZ(step);
        p.nudge += step;
        p.moved = true;
        const cm = Math.round(Math.abs(p.nudge) * 100);
        this.toast.show(cm === 0 ? 'Depth unchanged' : `Moved ${cm} cm ${p.nudge < 0 ? 'deeper' : 'closer'}`, 1.2);
      }
    } else if (state.gripTarget) {
      const p = state.gripTarget;
      state.gripTarget = null;
      p.dragging = false;
      if (p.moved) {
        p.moved = false;
        this.record('depth change', p, p.before);
        this.reanchor(p);
      }
    }

    if (nudging) {
      // handled above
    } else if (target) {
      this.resizePlacement(target, x, y, dt);
    } else {
      if (Math.abs(y) > 0.2) {
        this.ghostWidth = THREE.MathUtils.clamp(this.ghostWidth * Math.exp(-y * dt * 1.2), MIN_WIDTH, MAX_WIDTH);
        this.sizeGhost();
      }
      // Thumbstick flick left/right changes the next photo
      if (Math.abs(x) > 0.7 && !state.flicked) {
        state.flicked = true;
        this.cyclePhoto(x > 0 ? 1 : -1);
      }
    }
    if (Math.abs(x) < 0.3) state.flicked = false;

    // Thumbstick click on a photo: toggle aspect lock. Hold ~1 s: reset to the photo's shape.
    if (justPressed(BTN_STICK)) {
      state.stickDownAt = performance.now();
      state.stickTarget = target;
      state.stickHandled = false;
    }
    if (pressed(BTN_STICK) && state.stickTarget && !state.stickHandled && performance.now() - state.stickDownAt > 900) {
      state.stickHandled = true;
      this.resetShape(state.stickTarget);
    }
    if (!pressed(BTN_STICK) && state.prevButtons[BTN_STICK]) {
      if (state.stickTarget && !state.stickHandled) this.toggleLock(state.stickTarget);
      state.stickTarget = null;
    }
    if (justPressed(BTN_A_X)) {
      if (target) this.cycleStyle(target);
      else this.cyclePhoto(1);
    }
    if (justPressed(BTN_B_Y)) {
      if (state.hover) this.removePlacement(state.hover);
      else this.undo();
    }
    state.prevButtons = gp.buttons.map((b) => b.pressed);
  }

  // Compute where a ray hits a wall (or a floating fallback).
  aim(state) {
    const { controller } = state;
    this.raycaster.setFromXRController(controller);
    const ray = this.raycaster.ray;
    const cam = this.tmp.cam;
    this.camera.getWorldPosition(cam);

    let hover = null;
    let hoverDist = Infinity;
    if (!state.drag) {
      const objs = [...this.placements.values()].filter((p) => p.obj.visible).map((p) => p.obj);
      const hits = this.raycaster.intersectObjects(objs, true);
      if (hits.length) {
        let o = hits[0].object;
        while (o && !o.userData.placementId) o = o.parent;
        if (o) {
          hover = this.placements.get(o.userData.placementId);
          hoverDist = hits[0].distance;
        }
      }
    }

    let hit = null;
    const surface = this.findSurface(state, cam);
    if (surface) {
      const n = surface.normal;
      hit = this.makePose(surface.point.clone().addScaledVector(n, 0.002), n, surface.distance, surface.wall);
    } else if (this.planes.count === 0 && this.planes.roomMeshes.length === 0) {
      const p = ray.origin.clone().addScaledVector(ray.direction, FLOAT_DISTANCE);
      const n = this.tmp.v.copy(cam).sub(p);
      n.y = 0;
      if (n.lengthSq() < 1e-6) n.set(0, 0, 1);
      hit = this.makePose(p, n.normalize().clone(), FLOAT_DISTANCE, null);
    }

    if (hover && hit && hit.distance < hoverDist - 0.01) hover = null;
    state.hit = hit;
    state.hover = hover;
    const len = hover ? hoverDist : hit ? hit.distance : 3;
    state.ray.scale.z = len;
    state.dot.visible = !!(hover || hit);
    if (state.dot.visible) state.dot.position.copy(ray.origin).addScaledVector(ray.direction, len);
  }

  // Find the real surface the ray points at. The room mesh knows the true
  // shape (recesses, ledges); Space Setup walls are flat and clean. Use the
  // wall where both agree, otherwise the mesh, straightened to match a wall.
  findSurface(state, cam) {
    const rc = this.raycaster;
    const towardCam = (n, p) => (n.dot(this.tmp.v.copy(cam).sub(p)) < 0 ? n.negate() : n);

    let plane = null;
    const ph = rc.intersectObjects(this.planes.walls, false)[0];
    if (ph) {
      const n = ph.face.normal.clone().transformDirection(ph.object.matrixWorld);
      plane = { point: ph.point, normal: towardCam(n, ph.point), distance: ph.distance, wall: ph.object };
    }

    const haveMesh = this.planes.roomMeshes.length > 0;
    // The room mesh can be large, so only the controller in use aims against it.
    const useMesh = haveMesh && (state === this.activeController || state.drag || state.gripTarget);
    if (!useMesh) {
      if (plane) return plane;
      if (!haveMesh && this.planes.count > 0) return this.extendWalls(cam);
      return null;
    }

    const mh = rc.intersectObjects(this.planes.roomMeshes, false)[0];
    if (!mh) return plane;
    const n = mh.face.normal.clone().transformDirection(mh.object.matrixWorld);
    if (Math.abs(n.y) > 0.4) {
      // First thing hit is a floor, ceiling or ledge top: nothing to hang on,
      // unless a wall is in front of it.
      return plane && plane.distance < mh.distance + SAME_SURFACE ? plane : null;
    }
    if (plane && Math.abs(plane.distance - mh.distance) < SAME_SURFACE) return plane;

    n.y = 0;
    n.normalize();
    towardCam(n, mh.point);
    for (const wn of this.planes.wallNormals()) {
      if (Math.abs(wn.dot(n)) > SNAP_COS) {
        n.copy(wn);
        towardCam(n, mh.point);
        break;
      }
    }
    return { point: mh.point, normal: n, distance: mh.distance, wall: null };
  }

  // No room mesh: treat each wall as extending beyond its rectangle, so
  // spots Space Setup missed (e.g. above a ledge) can still be used.
  extendWalls(cam) {
    const ray = this.raycaster.ray;
    let best = null;
    const pl = new THREE.Plane();
    const pt = new THREE.Vector3();
    for (const m of this.planes.walls) {
      const n = new THREE.Vector3(0, 1, 0).transformDirection(m.matrixWorld);
      pl.setFromNormalAndCoplanarPoint(n, pt.setFromMatrixPosition(m.matrixWorld));
      const hitPoint = ray.intersectPlane(pl, new THREE.Vector3());
      if (!hitPoint) continue;
      const d = hitPoint.distanceTo(ray.origin);
      if (d < 0.3 || d > 8 || (best && d >= best.distance)) continue;
      if (n.dot(this.tmp.v.copy(cam).sub(hitPoint)) < 0) n.negate();
      best = { point: hitPoint, normal: n, distance: d, wall: m };
    }
    return best;
  }

  makePose(position, normal, distance, wall) {
    const d = this.tmp.dummy;
    d.up.set(0, 1, 0);
    d.position.copy(position);
    d.lookAt(position.clone().add(normal));
    return { position, quaternion: d.quaternion.clone(), distance, wall };
  }

  // ---------------- Placements ----------------

  async createPlacementObject(record) {
    const photo = this.photos.find((p) => p.id === record.photoId);
    if (!photo) return null;
    const tex = await textureFor(photo);
    const aspect = photo.height / photo.width;
    const style = FRAME_STYLES[record.style] ? record.style : DEFAULT_STYLE;
    const obj = createFrame(tex, aspect, { style });
    obj.userData.placementId = record.id;
    const height = record.height ?? record.width * aspect; // older records had width only
    const locked = record.locked ?? true;
    obj.userData.setSize(record.width, height);
    this.scene.add(obj);
    const placement = { ...record, height, locked, style, obj, anchor: null, dragging: false };
    this.placements.set(record.id, placement);
    return placement;
  }

  async placeNew(photo, position, quaternion, width) {
    const record = {
      id: newId(),
      sceneId: this.gallery.id,
      photoId: photo.id,
      width,
      height: width * (photo.height / photo.width),
      locked: true,
      style: this.frameStyle,
      handle: null,
      pos: position.toArray(),
      quat: quaternion.toArray(),
    };
    const p = await this.createPlacementObject(record);
    p.obj.position.copy(position);
    p.obj.quaternion.copy(quaternion);
    this.requestAnchor(p);
    this.save(p);
    this.record('hang photo', p, null);
    this.cyclePhoto(1);
  }

  requestAnchor(p) {
    p.obj.updateMatrixWorld();
    this.anchorQueue.push(p);
  }

  async reanchor(p) {
    await this.dropAnchor(p);
    p.pos = p.obj.position.toArray();
    p.quat = p.obj.quaternion.toArray();
    this.requestAnchor(p);
    this.save(p);
  }

  async dropAnchor(p) {
    const { anchor, handle } = p;
    p.anchor = null;
    p.handle = null;
    try {
      anchor?.delete?.();
    } catch {}
    if (handle && this.session.deletePersistentAnchor) {
      const all = await store.getAll('placements');
      if (all.some((r) => r.anchorFrom === handle)) return; // a copy in another scene still uses it
      try {
        await this.session.deletePersistentAnchor(handle);
      } catch {}
    }
  }

  // ---------------- Undo ----------------

  snapshot(p) {
    return {
      id: p.id,
      sceneId: p.sceneId,
      photoId: p.photoId,
      width: p.width,
      height: p.height,
      locked: p.locked,
      style: p.style,
      pos: p.obj.position.toArray(),
      quat: p.obj.quaternion.toArray(),
    };
  }

  // before: state to go back to (default: now); null means "didn't exist".
  record(label, p, before = this.snapshot(p)) {
    this.history.push({ label, id: p.id, before });
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
  }

  async undo() {
    const entry = this.history.pop();
    if (!entry) {
      this.toast.show('Nothing to undo', 1.5);
      return;
    }
    const p = this.placements.get(entry.id);
    if (entry.before === null) {
      if (p) await this.removePlacement(p, { record: false, quiet: true });
    } else if (p) {
      this.applySnapshot(p, entry.before);
    } else {
      // It was taken down: put it back where it was.
      const restored = await this.createPlacementObject({ ...entry.before, handle: null });
      if (restored) {
        restored.obj.position.fromArray(entry.before.pos);
        restored.obj.quaternion.fromArray(entry.before.quat);
        this.requestAnchor(restored);
        this.save(restored);
      }
    }
    this.toast.show(`Undone: ${entry.label}`, 1.8);
  }

  applySnapshot(p, snap) {
    if (snap.photoId !== p.photoId) this.setPlacementPhoto(p, snap.photoId);
    p.width = snap.width;
    p.height = snap.height;
    p.locked = snap.locked;
    p.style = snap.style;
    p.dirty = 0;
    p.resizeBefore = null;
    p.obj.userData.setStyle(snap.style);
    p.obj.userData.setSize(snap.width, snap.height);
    const moved =
      p.obj.position.distanceTo(new THREE.Vector3().fromArray(snap.pos)) > 0.001 ||
      p.obj.quaternion.angleTo(new THREE.Quaternion().fromArray(snap.quat)) > 0.001;
    if (moved) {
      p.obj.position.fromArray(snap.pos);
      p.obj.quaternion.fromArray(snap.quat);
      this.reanchor(p);
    } else {
      this.save(p);
    }
  }

  async removePlacement(p, { record = true, quiet = false } = {}) {
    if (record) this.record('take down', p);
    this.placements.delete(p.id);
    this.scene.remove(p.obj);
    p.obj.userData.dispose();
    for (const s of this.controllers) if (s.hover === p) s.hover = null;
    await this.dropAnchor(p);
    await store.delete('placements', p.id);
    if (!quiet) this.toast.show('Photo taken down · B / Y away from photos to undo', 2.2);
    this.onChange?.();
  }

  async save(p) {
    await store.put('placements', {
      id: p.id,
      sceneId: p.sceneId,
      photoId: p.photoId,
      width: p.width,
      height: p.height,
      locked: p.locked,
      style: p.style,
      handle: p.handle,
      anchorFrom: p.anchorFrom || null,
      pos: p.pos,
      quat: p.quat,
      updated: Date.now(),
    });
    this.onChange?.();
  }

  processAnchorQueue(frame, refSpace) {
    if (!this.anchorQueue.length) return;
    const queue = this.anchorQueue.splice(0);
    if (typeof frame.createAnchor !== 'function') return;
    for (const p of queue) {
      const pos = p.obj.position;
      const q = p.obj.quaternion;
      const transform = new XRRigidTransform({ x: pos.x, y: pos.y, z: pos.z }, { x: q.x, y: q.y, z: q.z, w: q.w });
      frame
        .createAnchor(transform, refSpace)
        .then(async (anchor) => {
          if (!this.placements.has(p.id) || p.dragging) {
            anchor.delete?.();
            return;
          }
          p.anchor = anchor;
          if (anchor.requestPersistentHandle) {
            try {
              p.handle = await anchor.requestPersistentHandle();
              p.anchorFrom = null;
            } catch (err) {
              console.warn('persist failed', err);
            }
          }
          this.save(p);
        })
        .catch((err) => console.warn('createAnchor failed', err));
    }
  }

  // Bring back photos hung in earlier sessions.
  async restore() {
    const all = await store.getAll('placements');
    // Anchors used by any scene must survive the clean-up below.
    const known = new Set(all.flatMap((r) => [r.handle, r.anchorFrom]).filter(Boolean));
    const records = all.filter((r) => r.sceneId === this.gallery.id);

    // Tidy up persistent anchors that no longer belong to any photo.
    if (this.session.persistentAnchors && this.session.deletePersistentAnchor) {
      for (const uuid of this.session.persistentAnchors) {
        if (!known.has(uuid)) this.session.deletePersistentAnchor(uuid).catch(() => {});
      }
    }

    let restored = 0;
    let missing = 0;
    for (const r of records) {
      if (!this.photos.find((ph) => ph.id === r.photoId)) {
        await store.delete('placements', r.id);
        continue;
      }
      const handle = r.handle || r.anchorFrom;
      if (handle && this.session.restorePersistentAnchor) {
        try {
          const anchor = await this.session.restorePersistentAnchor(handle);
          const p = await this.createPlacementObject(r);
          if (r.handle) p.anchor = anchor;
          else p.borrowedAnchor = anchor; // copied from another scene: take its spot, then get our own anchor
          p.obj.visible = false; // shown once the anchor is located
          restored++;
          continue;
        } catch (err) {
          console.warn('could not restore anchor', handle, err);
          missing++;
          continue; // probably hung in a different room; keep the record
        }
      }
      if (r.pos) {
        // No saved anchor: fall back to the saved pose (may drift between sessions).
        const p = await this.createPlacementObject(r);
        p.obj.position.fromArray(r.pos);
        p.obj.quaternion.fromArray(r.quat);
        this.requestAnchor(p);
        restored++;
      }
    }
    if (restored) this.toast.show(`Welcome back: ${restored} photo${restored === 1 ? '' : 's'} on your walls`, 3);
    else if (missing) this.toast.show(`${missing} saved photo${missing === 1 ? '' : 's'} belong to another room`, 3);
  }

  // ---------------- Frame loop ----------------

  tick(time, frame) {
    if (!frame) return;
    const dt = this.lastTime ? Math.min(0.1, (time - this.lastTime) / 1000) : 0;
    this.lastTime = time;
    const refSpace = this.renderer.xr.getReferenceSpace();

    this.planes.update(frame, refSpace);
    this.processAnchorQueue(frame, refSpace);

    if (!this.roomPrompted && this.planes.count === 0 && performance.now() - this.startedAt > 4000) {
      this.roomPrompted = true;
      if (frame.detectedPlanes && this.session.initiateRoomCapture) {
        this.toast.show('No walls found. Set up your space so\nphotos can hang on real walls.', 5);
        this.session.initiateRoomCapture().catch(() => {});
      } else {
        this.toast.show('Walls not available: photos will float.\nAllow spatial data / run Space Setup.', 5);
      }
    }

    // Copies from another scene: once the borrowed anchor is found, give them their own.
    for (const p of this.placements.values()) {
      if (!p.borrowedAnchor) continue;
      const pose = frame.getPose(p.borrowedAnchor.anchorSpace, refSpace);
      if (!pose) continue;
      this.tmp.m.fromArray(pose.transform.matrix);
      this.tmp.m.decompose(p.obj.position, p.obj.quaternion, this.tmp.s);
      p.obj.visible = true;
      try {
        p.borrowedAnchor.delete?.(); // stops tracking only; the saved anchor stays
      } catch {}
      p.borrowedAnchor = null;
      this.requestAnchor(p);
    }

    // Follow anchors
    for (const p of this.placements.values()) {
      if (!p.anchor || p.dragging) continue;
      const pose = frame.getPose(p.anchor.anchorSpace, refSpace);
      if (pose) {
        this.tmp.m.fromArray(pose.transform.matrix);
        this.tmp.m.decompose(p.obj.position, p.obj.quaternion, this.tmp.s);
        p.obj.visible = true;
      }
    }

    // Controllers
    for (const s of this.controllers) {
      if (!s.inputSource) {
        s.dot.visible = false;
        continue;
      }
      this.aim(s);
      this.handleGamepad(s, dt);
      if (s.drag && s.hit) {
        const p = s.drag;
        if (!p.moved && s.grabPoint && s.hit.position.distanceTo(s.grabPoint) < DRAG_START) continue;
        p.obj.quaternion.copy(s.hit.quaternion);
        p.obj.position.copy(s.hit.position).add(s.grabOffset.clone().applyQuaternion(s.hit.quaternion));
        p.moved = true;
      }
    }

    // Highlights + ghost follow the most recently used controller
    for (const p of this.placements.values()) p.obj.userData.setHighlight(this.controllers.some((s) => s.hover === p || s.drag === p));
    const a = this.activeController.inputSource ? this.activeController : this.controllers.find((s) => s.inputSource);
    const showGhost = a && a.hit && !a.hover && !a.drag && this.ghost;
    this.ghostRoot.visible = !!showGhost;
    if (showGhost) {
      this.ghostRoot.position.copy(a.hit.position);
      this.ghostRoot.quaternion.copy(a.hit.quaternion);
    }
    this.planes.highlight(a && !a.hover && a.hit ? a.hit.wall : null);

    // Save resized photos once the stick is released
    const now = performance.now();
    for (const p of this.placements.values()) {
      if (p.dirty && now - p.dirty > 600) {
        p.dirty = 0;
        if (p.resizeBefore) this.record('resize', p, p.resizeBefore);
        p.resizeBefore = null;
        this.save(p);
      }
    }

    this.toast.update();
    this.renderer.render(this.scene, this.camera);
  }

  cleanup() {
    this.renderer.setAnimationLoop(null);
    for (const p of this.placements.values()) if (p.dirty) this.save(p);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.onEnd?.();
  }
}
