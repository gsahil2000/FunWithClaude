import * as THREE from 'three';

// A small text panel that floats just below the user's line of sight.
export class Toast {
  constructor(camera) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1024;
    this.canvas.height = 200;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.material = new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5 * (200 / 1024)), this.material);
    this.mesh.position.set(0, -0.2, -0.85);
    this.mesh.renderOrder = 999;
    this.mesh.visible = false;
    camera.add(this.mesh);
    this.until = 0;
    this.text = '';
  }

  show(text, seconds = 3.5) {
    this.until = performance.now() + seconds * 1000;
    if (text === this.text && this.mesh.visible) return;
    this.text = text;
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(20, 18, 16, 0.82)';
    const r = 40;
    ctx.beginPath();
    ctx.roundRect(8, 8, canvas.width - 16, canvas.height - 16, r);
    ctx.fill();
    ctx.fillStyle = '#f6f1e7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lines = text.split('\n');
    const size = lines.length > 1 ? 44 : 52;
    ctx.font = `500 ${size}px system-ui, sans-serif`;
    lines.forEach((line, i) => ctx.fillText(line, canvas.width / 2, canvas.height / 2 + (i - (lines.length - 1) / 2) * size * 1.25));
    this.texture.needsUpdate = true;
    this.mesh.visible = true;
  }

  update() {
    if (!this.mesh.visible) return;
    const left = this.until - performance.now();
    this.material.opacity = Math.max(0, Math.min(1, left / 400));
    if (left <= 0) this.mesh.visible = false;
  }
}
