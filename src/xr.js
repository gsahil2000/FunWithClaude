import * as THREE from 'three';
import { store } from './storage.js';
import { textureFor } from './photos.js';
import { createFrame } from './frame.js';
import { PlaneTracker } from './planes.js';
import { Toast } from './toast.js';

const DEFAULT_WIDTH = 0.5; // metres
const MIN_WIDTH = 0.15;
const MAX_WIDTH = 3;
const FLOAT_DISTANCE = 1.5; // used when no walls are known

// xr-standard gamepad mapping on Quest Touch controllers
const BTN_A_X = 4;
const BTN_B_Y = 5;

function newId() {
  return (crypto.randomUUID && crypto.randomUUID()) || `a${Date.now()}${Math.random().toString(16).slice(2)}`;
}

export class GalleryXR {
  constructor({ onEnd, onChange }) {
    this.onEnd = onEnd;
    this.onChange = onChange;
    this.placements = new Map(); // id -> placement
    this.anchorQueue = [];
    this.photos = [];
    this.nextIndex = 0;
    this.ghostWidth = DEFAULT_WIDTH;
    this.raycaster = new THREE.Raycaster();
    this.tmp = { m: new THREE.Matrix4(), v: new THREE.Vector3(), s: new THREE.Vector3(), cam: new THREE.Vector3(), dummy: new THREE.Object3D() };
  }

  async start(photos) {
    this.photos = photos;
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['plane-detection', 'anchors', 'hand-tracking'],
    });
    this.session = session;
    this.setupScene();
    this.renderer.xr.setReferenceSpaceType('local-floor');
    await this.renderer.xr.setSession(session);
    session.addEventListener('end', () => this.cleanup());

    this.supportsAnchors = 'createAnchor' in XRFrame.prototype || typeof session.restorePersistentAnchor === 'function';
    this.toast.show('Point at a wall and pull the trigger\nto hang a photo', 5);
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
      this.ghost.userData.setTexture(tex, aspect);
    } else {
      this.ghost = createFrame(tex, aspect, { ghost: true });
      this.ghost.userData.baseAspect = aspect;
      this.ghostRoot.add(this.ghost);
    }
    this.ghostRoot.scale.setScalar(this.ghostWidth);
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
      return;
    }
    state.pendingPlace = true;
  }

  onSelectEnd(state) {
    if (state.drag) {
      const p = state.drag;
      state.drag = null;
      p.dragging = false;
      if (p.moved) this.reanchor(p);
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
    if (Math.abs(y) > 0.2) {
      const factor = Math.exp(-y * dt * 1.2); // push forward = bigger
      const target = state.hover || state.drag;
      if (target) {
        target.width = THREE.MathUtils.clamp(target.width * factor, MIN_WIDTH, MAX_WIDTH);
        target.obj.scale.setScalar(target.width);
        target.dirty = performance.now();
      } else {
        this.ghostWidth = THREE.MathUtils.clamp(this.ghostWidth * factor, MIN_WIDTH, MAX_WIDTH);
        this.ghostRoot.scale.setScalar(this.ghostWidth);
      }
    }
    // Thumbstick flick left/right changes the next photo
    if (Math.abs(x) > 0.7 && !state.flicked) {
      state.flicked = true;
      this.cyclePhoto(x > 0 ? 1 : -1);
    } else if (Math.abs(x) < 0.3) {
      state.flicked = false;
    }
    if (justPressed(BTN_A_X)) this.cyclePhoto(1);
    if (justPressed(BTN_B_Y)) {
      if (state.hover) this.removePlacement(state.hover);
      else this.cyclePhoto(-1);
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
    const wallHits = this.raycaster.intersectObjects(this.planes.walls, false);
    if (wallHits.length) {
      const h = wallHits[0];
      const n = h.face.normal.clone().transformDirection(h.object.matrixWorld);
      if (n.dot(this.tmp.v.copy(cam).sub(h.point)) < 0) n.negate();
      hit = this.makePose(h.point.clone().addScaledVector(n, 0.002), n, h.distance, h.object);
    } else if (this.planes.count === 0) {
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
    const obj = createFrame(tex, photo.height / photo.width);
    obj.userData.placementId = record.id;
    obj.scale.setScalar(record.width);
    this.scene.add(obj);
    const placement = { ...record, obj, anchor: null, dragging: false };
    this.placements.set(record.id, placement);
    return placement;
  }

  async placeNew(photo, position, quaternion, width) {
    const record = { id: newId(), photoId: photo.id, width, handle: null, pos: position.toArray(), quat: quaternion.toArray() };
    const p = await this.createPlacementObject(record);
    p.obj.position.copy(position);
    p.obj.quaternion.copy(quaternion);
    this.requestAnchor(p);
    this.save(p);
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
      try {
        await this.session.deletePersistentAnchor(handle);
      } catch {}
    }
  }

  async removePlacement(p) {
    this.placements.delete(p.id);
    this.scene.remove(p.obj);
    p.obj.userData.dispose();
    for (const s of this.controllers) if (s.hover === p) s.hover = null;
    await this.dropAnchor(p);
    await store.delete('placements', p.id);
    this.toast.show('Photo removed', 1.5);
    this.onChange?.();
  }

  async save(p) {
    await store.put('placements', {
      id: p.id,
      photoId: p.photoId,
      width: p.width,
      handle: p.handle,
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
    const records = await store.getAll('placements');
    const known = new Set(records.map((r) => r.handle).filter(Boolean));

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
      if (r.handle && this.session.restorePersistentAnchor) {
        try {
          const anchor = await this.session.restorePersistentAnchor(r.handle);
          const p = await this.createPlacementObject(r);
          p.anchor = anchor;
          p.obj.visible = false; // shown once the anchor is located
          restored++;
          continue;
        } catch (err) {
          console.warn('could not restore anchor', r.handle, err);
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
        s.drag.obj.position.copy(s.hit.position);
        s.drag.obj.quaternion.copy(s.hit.quaternion);
        s.drag.moved = true;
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
