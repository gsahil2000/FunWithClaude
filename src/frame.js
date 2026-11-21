import * as THREE from 'three';

// A framed picture. The group's origin sits on the wall surface and the
// picture faces +Z (away from the wall). Size is set in metres with
// setSize(width, height); when the frame's shape differs from the photo's,
// the photo is cropped to fill it (never stretched).
const frameColor = new THREE.Color('#2b2522');
const highlightColor = new THREE.Color('#d9a441');

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitPlane = new THREE.PlaneGeometry(1, 1);

export function createFrame(texture, photoAspect, { ghost = false } = {}) {
  const group = new THREE.Group();

  const frameMat = new THREE.MeshStandardMaterial({ color: frameColor, roughness: 0.55, metalness: 0.1 });
  const body = new THREE.Mesh(unitBox, frameMat);
  group.add(body);

  const matMat = new THREE.MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.9 });
  const mat = new THREE.Mesh(unitPlane, matMat);
  group.add(mat);

  // Each frame gets its own texture object (sharing the image) so crops are independent.
  let tex = null;
  const photoMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  const photo = new THREE.Mesh(unitPlane, photoMat);
  group.add(photo);

  if (ghost) {
    for (const m of [frameMat, matMat, photoMat]) {
      m.transparent = true;
      m.opacity = 0.55;
      m.depthWrite = false;
    }
  }

  let w = 1;
  let h = photoAspect;

  const applyCrop = () => {
    if (!tex) return;
    const frameAspect = h / w;
    tex.repeat.set(1, 1);
    tex.offset.set(0, 0);
    if (frameAspect > photoAspect) {
      tex.repeat.x = photoAspect / frameAspect; // frame is taller: trim the sides
      tex.offset.x = (1 - tex.repeat.x) / 2;
    } else {
      tex.repeat.y = frameAspect / photoAspect; // frame is wider: trim top and bottom
      tex.offset.y = (1 - tex.repeat.y) / 2;
    }
  };

  const setSize = (width, height) => {
    w = width;
    h = height;
    const s = Math.min(w, h);
    const m = 0.09 * s; // mat
    const b = 0.06 * s; // moulding
    const d = THREE.MathUtils.clamp(0.045 * s, 0.015, 0.05);
    body.scale.set(w + 2 * (m + b), h + 2 * (m + b), d);
    body.position.z = d / 2;
    mat.scale.set(w + 2 * m, h + 2 * m, 1);
    mat.position.z = d + 0.001;
    photo.scale.set(w, h, 1);
    photo.position.z = d + 0.002;
    applyCrop();
  };

  const setPhoto = (texture, aspect) => {
    tex?.dispose();
    tex = texture.clone();
    tex.needsUpdate = true;
    photoAspect = aspect;
    photoMat.map = tex;
    photoMat.needsUpdate = true;
    applyCrop();
  };

  setPhoto(texture, photoAspect);
  setSize(w, h);

  group.userData.setSize = setSize;
  group.userData.setPhoto = setPhoto;
  group.userData.setHighlight = (on) => frameMat.color.copy(on ? highlightColor : frameColor);
  group.userData.dispose = () => {
    tex?.dispose();
    for (const m of [frameMat, matMat, photoMat]) m.dispose();
  };
  return group;
}
