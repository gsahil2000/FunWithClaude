import * as THREE from 'three';

// A framed picture built at unit width (1 m) and scaled uniformly by the
// desired width. The group's origin sits on the wall surface; the picture
// faces +Z (away from the wall).
const BORDER = 0.045;
const MAT = 0.07;
const DEPTH = 0.035;

const frameColor = new THREE.Color('#2b2522');
const highlightColor = new THREE.Color('#d9a441');

export function createFrame(texture, aspect, { ghost = false } = {}) {
  const group = new THREE.Group();
  const w = 1;
  const h = aspect;

  const frameMat = new THREE.MeshStandardMaterial({ color: frameColor, roughness: 0.55, metalness: 0.1 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(w + 2 * (MAT + BORDER), h + 2 * (MAT + BORDER), DEPTH), frameMat);
  body.position.z = DEPTH / 2;
  group.add(body);

  const matMat = new THREE.MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.9 });
  const mat = new THREE.Mesh(new THREE.PlaneGeometry(w + 2 * MAT, h + 2 * MAT), matMat);
  mat.position.z = DEPTH + 0.001;
  group.add(mat);

  const photoMat = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });
  const photo = new THREE.Mesh(new THREE.PlaneGeometry(w, h), photoMat);
  photo.position.z = DEPTH + 0.002;
  group.add(photo);

  if (ghost) {
    for (const m of [frameMat, matMat, photoMat]) {
      m.transparent = true;
      m.opacity = 0.55;
      m.depthWrite = false;
    }
  }

  group.userData.setHighlight = (on) => frameMat.color.copy(on ? highlightColor : frameColor);
  group.userData.setTexture = (tex, newAspect) => {
    photoMat.map = tex;
    photoMat.needsUpdate = true;
    const sy = newAspect / aspect;
    photo.scale.y = sy;
    mat.scale.y = (newAspect + 2 * MAT) / (aspect + 2 * MAT);
    body.scale.y = (newAspect + 2 * (MAT + BORDER)) / (aspect + 2 * (MAT + BORDER));
  };
  group.userData.dispose = () => {
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  };
  return group;
}
