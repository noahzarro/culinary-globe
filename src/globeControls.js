import * as THREE from 'three';

// Quaternion trackball: drags rotate `target` around camera-space axes, so there
// is no polar angle / gimbal lock. Zoom moves the camera along Z.
export class GlobeControls {
  constructor(camera, dom, target, { min = 1.15, max = 6 } = {}) {
    Object.assign(this, { camera, dom, target, min, max });
    this.vel = new THREE.Vector2();
    this.pointers = new Map();
    this.pinch = 0;
    this.q = new THREE.Quaternion();
    this.ax = new THREE.Vector3();
    dom.style.touchAction = 'none';
    dom.addEventListener('pointerdown', (e) => {
      dom.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, e);
      this.vel.set(0, 0);
      this.pinch = this.span();
    });
    dom.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      this.pointers.set(e.pointerId, e);
      if (this.pointers.size === 1) {
        this.rotate(e.clientX - prev.clientX, e.clientY - prev.clientY);
      } else if (this.pointers.size === 2) {
        const s = this.span();
        if (this.pinch) this.zoom(this.pinch / s);
        this.pinch = s;
      }
    });
    const up = (e) => { this.pointers.delete(e.pointerId); this.pinch = 0; };
    dom.addEventListener('pointerup', up);
    dom.addEventListener('pointercancel', up);
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom(Math.exp(e.deltaY * 0.001));
    }, { passive: false });
  }

  span() {
    const [a, b] = [...this.pointers.values()];
    return b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  }

  zoom(f) {
    const d = THREE.MathUtils.clamp(this.camera.position.z * f, this.min, this.max);
    this.camera.position.z = d;
  }

  rotate(dx, dy) {
    // Speed proportional to surface height above the globe so the grabbed point tracks the cursor.
    const k = ((this.camera.position.z - 1) * 0.9 / this.dom.clientHeight) * 1.2;
    this.vel.set(dx * k, dy * k);
    this.apply(this.vel.x, this.vel.y);
  }

  apply(ax, ay) {
    const len = Math.hypot(ax, ay);
    if (!len) return;
    // Rotation axis in camera/world space (camera looks down -Z, not rotated).
    this.ax.set(ay, ax, 0).normalize();
    this.q.setFromAxisAngle(this.ax, len);
    this.target.quaternion.premultiply(this.q).normalize();
  }

  update() {
    if (this.pointers.size === 0 && this.vel.lengthSq() > 1e-10) {
      this.apply(this.vel.x, this.vel.y);
      this.vel.multiplyScalar(0.93);
    }
  }
}
