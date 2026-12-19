import * as THREE from 'three';

// A framed picture. The group's origin sits on the wall surface and the
// picture faces +Z (away from the wall). Size is set in metres with
// setSize(width, height); when the frame's shape differs from the photo's,
// the photo is cropped to fill it (never stretched).

// Sizes are fractions of the picture's shorter side; depth is clamped in metres.
export const FRAME_STYLES = {
  black: { label: 'Black', color: '#1f1d1b', roughness: 0.5, metalness: 0.1, border: 0.06, mat: 0.09, depth: [0.015, 0.045] },
  walnut: { label: 'Walnut', color: '#5b3a22', roughness: 0.65, metalness: 0.0, border: 0.075, mat: 0.09, depth: [0.02, 0.05] },
  white: { label: 'White', color: '#f1eee8', roughness: 0.6, metalness: 0.0, border: 0.06, mat: 0.09, depth: [0.015, 0.045] },
  gold: { label: 'Gold', color: '#b58e3c', roughness: 0.32, metalness: 0.85, border: 0.09, mat: 0.1, depth: [0.025, 0.06] },
  thin: { label: 'Thin metal', color: '#2a2a2c', roughness: 0.3, metalness: 0.8, border: 0.012, mat: 0, depth: [0.01, 0.02] },
  canvas: { label: 'Canvas wrap', color: '#e7e2d8', roughness: 0.9, metalness: 0.0, border: 0, mat: 0, depth: [0.03, 0.04] },
  none: { label: 'Frameless', color: '#ffffff', roughness: 0.9, metalness: 0.0, border: 0, mat: 0, depth: [0.003, 0.004] },
};
export const STYLE_ORDER = Object.keys(FRAME_STYLES);
export const DEFAULT_STYLE = 'black';

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitPlane = new THREE.PlaneGeometry(1, 1);
const HALO = 0.018; // highlight margin in metres

export function createFrame(texture, photoAspect, { ghost = false, style = DEFAULT_STYLE } = {}) {
  const group = new THREE.Group();

  const halo = new THREE.Mesh(unitPlane, new THREE.MeshBasicMaterial({ color: '#e8b04a', transparent: true, opacity: 0.9, depthWrite: false }));
  halo.visible = false;
  group.add(halo);

  const frameMat = new THREE.MeshStandardMaterial();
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
  let st = FRAME_STYLES[style] || FRAME_STYLES[DEFAULT_STYLE];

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

  const layout = () => {
    const s = Math.min(w, h);
    const m = st.mat * s;
    const b = st.border * s;
    const d = THREE.MathUtils.clamp(0.045 * s, st.depth[0], st.depth[1]);
    const outerW = w + 2 * (m + b);
    const outerH = h + 2 * (m + b);
    body.scale.set(outerW, outerH, d);
    body.position.z = d / 2;
    mat.visible = m > 0;
    mat.scale.set(w + 2 * m, h + 2 * m, 1);
    mat.position.z = d + 0.001;
    photo.scale.set(w, h, 1);
    photo.position.z = d + 0.002;
    halo.scale.set(outerW + 2 * HALO, outerH + 2 * HALO, 1);
    halo.position.z = 0.002;
    applyCrop();
  };

  const setStyle = (name) => {
    st = FRAME_STYLES[name] || FRAME_STYLES[DEFAULT_STYLE];
    frameMat.color.set(st.color);
    frameMat.roughness = st.roughness;
    frameMat.metalness = st.metalness;
    layout();
  };

  const setSize = (width, height) => {
    w = width;
    h = height;
    layout();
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
  setStyle(style);

  group.userData.setSize = setSize;
  group.userData.setPhoto = setPhoto;
  group.userData.setStyle = setStyle;
  group.userData.setHighlight = (on) => (halo.visible = on);
  group.userData.dispose = () => {
    tex?.dispose();
    for (const m of [frameMat, matMat, photoMat, halo.material]) m.dispose();
  };
  return group;
}
