import * as THREE from 'three';

// Mirrors the headset's detected planes (from Quest Space Setup) as invisible
// meshes we can raycast against. Only vertical, non-window/door planes are
// treated as hangable walls.
const SKIP_LABELS = new Set(['window', 'door', 'screen', 'wall_art']);

const hitMaterial = new THREE.MeshBasicMaterial({
  side: THREE.DoubleSide,
  transparent: true,
  opacity: 0,
  depthWrite: false,
  colorWrite: false,
});
const outlineMaterial = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35 });

export class PlaneTracker {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.entries = new Map(); // XRPlane -> { mesh, outline, changed }
    this.walls = [];
  }

  get count() {
    return this.walls.length;
  }

  update(frame, refSpace) {
    const planes = frame.detectedPlanes;
    if (!planes) return;

    for (const [plane, entry] of this.entries) {
      if (!planes.has(plane)) {
        this.group.remove(entry.mesh);
        entry.mesh.geometry.dispose();
        entry.outline.geometry.dispose();
        this.entries.delete(plane);
      }
    }

    planes.forEach((plane) => {
      let entry = this.entries.get(plane);
      const hangable = plane.orientation === 'vertical' && !SKIP_LABELS.has(plane.semanticLabel);
      if (!entry || entry.changed !== plane.lastChangedTime) {
        if (entry) {
          this.group.remove(entry.mesh);
          entry.mesh.geometry.dispose();
          entry.outline.geometry.dispose();
        }
        entry = this.build(plane, hangable);
        this.entries.set(plane, entry);
      }
      const pose = frame.getPose(plane.planeSpace, refSpace);
      if (pose) {
        entry.mesh.matrix.fromArray(pose.transform.matrix);
        entry.mesh.visible = true;
      } else {
        entry.mesh.visible = false;
      }
    });

    this.walls = [];
    for (const entry of this.entries.values()) if (entry.hangable && entry.mesh.visible) this.walls.push(entry.mesh);
  }

  build(plane, hangable) {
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

  // Show only the outline of the wall currently being aimed at.
  highlight(mesh) {
    for (const entry of this.entries.values()) entry.outline.visible = entry.mesh === mesh;
  }
}
