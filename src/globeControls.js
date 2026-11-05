import * as THREE from 'three';

// Fixed-orientation globe controls: the view is just (lon, lat), north is always up, no roll/tilt.
// Drag changes lon (wraps) and lat (clamped to +/- maxLat); zoom moves the camera along Z.
export class GlobeControls {
  constructor(camera, dom, target, { min = 1.05, max = 6, maxLat = 80 } = {}) {
    Object.assign(this, { camera, dom, target, min, max });
    this.maxLat = (maxLat * Math.PI) / 180;
    this.lon = 0; this.lat = 0; // radians
    this.vel = new THREE.Vector2();
    this.pointers = new Map();
    this.pinch = 0;
    this.euler = new THREE.Euler(0, 0, 0, 'XYZ');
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
    this.apply();
  }

  span() {
    const [a, b] = [...this.pointers.values()];
    return b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  }

  zoom(f) {
    this.camera.position.z = THREE.MathUtils.clamp(this.camera.position.z * f, this.min, this.max);
    this.apply(); // the allowed latitude depends on zoom
  }

  // Largest |center latitude| such that nothing beyond +/- maxLat is visible: maxLat minus the
  // angle (seen from the globe center) between the view center and the top/bottom screen edge.
  latLimit() {
    const z = this.camera.position.z, a = (this.camera.fov * Math.PI) / 360; // half vertical fov
    const horizon = Math.acos(1 / z);
    const s = z * Math.sin(a);
    const edge = s >= 1 ? horizon : Math.min(horizon, Math.asin(s) - a);
    return Math.max(0, this.maxLat - edge);
  }

  setView(lonDeg, latDeg) {
    this.lon = (lonDeg * Math.PI) / 180;
    this.lat = (latDeg * Math.PI) / 180;
    this.apply();
  }

  rotate(dx, dy) {
    // speed proportional to height above the surface so the grabbed point follows the cursor
    const k = ((this.camera.position.z - 1) * 0.9 / this.dom.clientHeight) * 1.2;
    this.vel.set(dx * k, dy * k);
    this.step(this.vel.x, this.vel.y);
  }

  step(dx, dy) {
    this.lon -= dx;
    this.lat += dy;
    this.apply();
  }

  apply() {
    this.lon = THREE.MathUtils.euclideanModulo(this.lon + Math.PI, 2 * Math.PI) - Math.PI;
    const lim = this.latLimit();
    this.lat = THREE.MathUtils.clamp(this.lat, -lim, lim);
    this.target.quaternion.setFromEuler(this.euler.set(this.lat, -this.lon, 0));
  }

  update() {
    if (this.pointers.size === 0 && this.vel.lengthSq() > 1e-10) {
      this.step(this.vel.x, this.vel.y);
      this.vel.multiplyScalar(0.93);
    }
  }
}
