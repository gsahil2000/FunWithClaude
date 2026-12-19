import * as THREE from 'three';

// Mirrors what the headset knows about the room as invisible meshes we can
// raycast against:
//  - planes (Space Setup walls): clean, flat, but one rectangle per wall,
//    so recesses, ledges and alcoves are missing.
//  - the room mesh (Quest 3 "global mesh"): the real 3D shape of the room,
//    including recessed sections, but slightly bumpy.
// Only vertical, non-window/door planes count as hangable walls.
const SKIP_LABELS = new Set(['window', 'door', 'screen', 'wall_art']);

const hitMaterial = new THREE.MeshBasicMaterial({
  side: THREE.DoubleSide,
  transparent: true,
  opacity: 0,
  depthWrite: false,
  colorWrite: false,
});
const outlineMaterial = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35 });

function disposeEntry(group, entry) {
  group.remove(entry.mesh);
  entry.mesh.geometry.dispose();
  entry.outline?.geometry.dispose();
}

export class PlaneTracker {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.entries = new Map(); // XRPlane -> { mesh, outline, changed, hangable }
    this.meshEntries = new Map(); // XRMesh -> { mesh, changed, label }
    this.walls = [];
    this.roomMeshes = [];
  }

  get count() {
    return this.walls.length;
  }

  update(frame, refSpace) {
    this.updatePlanes(frame, refSpace);
    this.updateMeshes(frame, refSpace);
  }

  updatePlanes(frame, refSpace) {
    const planes = frame.detectedPlanes;
    if (!planes) return;
    for (const [plane, entry] of this.entries) {
      if (!planes.has(plane)) {
        disposeEntry(this.group, entry);
        this.entries.delete(plane);
      }
    }
    planes.forEach((plane) => {
      let entry = this.entries.get(plane);
      const hangable = plane.orientation === 'vertical' && !SKIP_LABELS.has(plane.semanticLabel);
      if (!entry || entry.changed !== plane.lastChangedTime) {
        if (entry) disposeEntry(this.group, entry);
        entry = this.buildPlane(plane, hangable);
        this.entries.set(plane, entry);
      }
      const pose = frame.getPose(plane.planeSpace, refSpace);
      entry.mesh.visible = !!pose;
      if (pose) {
        entry.mesh.matrix.fromArray(pose.transform.matrix);
        entry.mesh.updateMatrixWorld(true);
      }
    });
    this.walls = [];
    for (const entry of this.entries.values()) if (entry.hangable && entry.mesh.visible) this.walls.push(entry.mesh);
  }

  updateMeshes(frame, refSpace) {
    const meshes = frame.detectedMeshes;
    if (!meshes) return;
    for (const [xrMesh, entry] of this.meshEntries) {
      if (!meshes.has(xrMesh)) {
        disposeEntry(this.group, entry);
        this.meshEntries.delete(xrMesh);
      }
    }
    meshes.forEach((xrMesh) => {
      let entry = this.meshEntries.get(xrMesh);
      if (!entry || entry.changed !== xrMesh.lastChangedTime) {
        if (entry) disposeEntry(this.group, entry);
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(xrMesh.vertices), 3));
        geom.setIndex(new THREE.BufferAttribute(new Uint32Array(xrMesh.indices), 1));
        geom.computeBoundingSphere();
        const mesh = new THREE.Mesh(geom, hitMaterial);
        mesh.matrixAutoUpdate = false;
        this.group.add(mesh);
        entry = { mesh, changed: xrMesh.lastChangedTime, label: xrMesh.semanticLabel || '' };
        this.meshEntries.set(xrMesh, entry);
      }
      const pose = frame.getPose(xrMesh.meshSpace, refSpace);
      entry.mesh.visible = !!pose;
      if (pose) {
        entry.mesh.matrix.fromArray(pose.transform.matrix);
        entry.mesh.updateMatrixWorld(true);
      }
    });
    // Prefer the whole-room scan; fall back to every mesh if none is labelled as such.
    const all = [...this.meshEntries.values()].filter((e) => e.mesh.visible);
    const global = all.filter((e) => e.label.includes('global'));
    this.roomMeshes = (global.length ? global : all).map((e) => e.mesh);
  }

  buildPlane(plane, hangable) {
    // Plane polygon lies in the plane-space XZ plane, normal = +Y.
    const contour = plane.polygon.map((p) => new THREE.Vector2(p.x, p.z));
    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
    const positions = [];
    for (const p of plane.polygon) positions.push(p.x, 0, p.z);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setIndex(tris.flat());
    geom.computeVertexNormals();
    const mesh = new THREE.Mesh(geom, hitMaterial);
    mesh.matrixAutoUpdate = false;
    mesh.userData.plane = plane;

    const outlineGeom = new THREE.BufferGeometry().setFromPoints(plane.polygon.map((p) => new THREE.Vector3(p.x, 0.001, p.z)));
    const outline = new THREE.LineLoop(outlineGeom, outlineMaterial);
    outline.visible = false;
    mesh.add(outline);
    this.group.add(mesh);
    return { mesh, outline, hangable, changed: plane.lastChangedTime };
  }

  // World-space unit normals of the hangable walls (for snapping mesh hits straight).
  wallNormals() {
    const out = [];
    const n = new THREE.Vector3();
    for (const m of this.walls) out.push(n.set(0, 1, 0).transformDirection(m.matrixWorld).clone());
    return out;
  }

  // Show only the outline of the wall currently being aimed at.
  highlight(mesh) {
    for (const entry of this.entries.values()) entry.outline.visible = entry.mesh === mesh;
  }
}
