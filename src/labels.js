import * as THREE from 'three';

// City name labels (HTML overlay, normal view): placed above each city's buildings, hidden on the far side of the globe, and thinned out by population
// so they never overlap (the biggest cities win; all names look the same, bold). Re-evaluated every frame, which is cheap for a few hundred cities.
const D2R = Math.PI / 180;
const LIFT = 0.032;          // above the terrain, over the tallest buildings (globe radius = 1)
const FONT = 12, PAD = 3;    // px

export function createCityLabels({ globe, camera, decor, cities }) {
  const css = document.createElement('style');
  css.textContent = `.cg-label{position:fixed;left:0;top:0;pointer-events:none;white-space:nowrap;z-index:2;color:#fff;font:700 ${FONT}px system-ui,sans-serif;
    text-shadow:0 0 2px #000,0 0 3px #000,0 1px 2px #000;will-change:transform}`;
  document.head.append(css);
  const layer = document.createElement('div');
  document.body.append(layer);

  const items = cities.map((c) => {                          // cities are sorted by population, biggest first = highest priority
    const phi = ((c.lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - c.lat * D2R;
    const local = new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th))
      .multiplyScalar(1 + decor.heightAt(c.lon, c.lat) * decor.EXAG + LIFT);
    const el = document.createElement('div');
    el.className = 'cg-label';
    el.textContent = c.name.replace(/\s+/g, ' ');
    el.style.display = 'none';
    layer.append(el);
    return { c, el, local, w: 0, shown: false };
  });
  const world = new THREE.Vector3(), cam = new THREE.Vector3(), ndc = new THREE.Vector3();

  function update() {
    globe.updateWorldMatrix(true, false);
    camera.getWorldPosition(cam);
    const W = innerWidth, H = innerHeight, placed = [];
    for (const it of items) {
      let show = false;
      world.copy(it.local).applyMatrix4(globe.matrixWorld);
      if (world.dot(cam) > world.lengthSq() * 0.999 + 0.001) {                // on the near side of the globe (a little before the horizon)
        ndc.copy(world).project(camera);
        if (ndc.z < 1 && Math.abs(ndc.x) < 1.05 && Math.abs(ndc.y) < 1.05) {
          if (!it.w) it.w = it.c.name.length * FONT * 0.62 + 4;     // estimated width, no layout reads per frame
          const x = (ndc.x * 0.5 + 0.5) * W, y = (-ndc.y * 0.5 + 0.5) * H - 6;
          const r = [x - it.w / 2 - PAD, y - FONT - PAD, x + it.w / 2 + PAD, y + PAD];
          if (!placed.some((p) => r[0] < p[2] && r[2] > p[0] && r[1] < p[3] && r[3] > p[1])) {
            placed.push(r); show = true;
            it.el.style.transform = `translate(${(x - it.w / 2).toFixed(1)}px,${(y - FONT).toFixed(1)}px)`;
          }
        }
      }
      if (show !== it.shown) { it.el.style.display = show ? 'block' : 'none'; it.shown = show; }
    }
  }
  // the city whose marker is closest to the screen point (px), within `radius` px, on the near side of the globe; null if none
  function pick(px, py, radius = 26) {
    globe.updateWorldMatrix(true, false);
    camera.getWorldPosition(cam);
    let best = null, bd = radius;
    for (const it of items) {
      world.copy(it.local).applyMatrix4(globe.matrixWorld);
      if (world.dot(cam) <= world.lengthSq() * 0.999 + 0.001) continue;
      ndc.copy(world).project(camera);
      const d = Math.hypot((ndc.x * 0.5 + 0.5) * innerWidth - px, (-ndc.y * 0.5 + 0.5) * innerHeight - 6 - py);
      if (d < bd) { bd = d; best = it.c; }
    }
    return best;
  }
  // screen position (px) of a city's marker, or null when it is on the far side
  function screenOf(c) {
    const it = items.find((x) => x.c === c);
    if (!it) return null;
    world.copy(it.local).applyMatrix4(globe.matrixWorld);
    if (world.dot(camera.getWorldPosition(cam)) <= world.lengthSq() * 0.999 + 0.001) return null;
    ndc.copy(world).project(camera);
    return [(ndc.x * 0.5 + 0.5) * innerWidth, (-ndc.y * 0.5 + 0.5) * innerHeight - 6];
  }
  return { update, layer, pick, screenOf };
}
