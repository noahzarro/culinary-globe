import * as THREE from 'three';
import { GlobeControls } from './globeControls.js';
import { createRails } from './rails.js';
import { createRoads } from './roads.js';
import { createFerries } from './ferries.js';
import { connectionChains } from './curve.js';
import { createNetworkTool } from './network.js';
import { createRoutesViewer } from './routes.js';
import { createCityModels } from './cityModels.js';
import { createCitySelector } from './cities.js';
import { createDecor, SEG_W, SEG_H, SHOW_BELOW } from './decor.js';

const Z = 3, N = 2 ** Z, T = 256;
const info = document.getElementById('info');
const MODE = new URLSearchParams(location.search).get('mode');
const SELECT_MODE = MODE === 'select', NETWORK_MODE = MODE === 'network', ROUTES_MODE = MODE === 'routes';
const TOOL_MODE = SELECT_MODE || NETWORK_MODE || ROUTES_MODE;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 100);
camera.position.set(0, 0, 3.2);
// Terrain is unlit (hillshade in its shader). Only the models (Lambert) react to this soft light:
// strong sky/ground fill plus a gentle sun from the north-west, matching the hillshade direction.
renderer.toneMapping = THREE.NoToneMapping;
const sun = new THREE.DirectionalLight(0xfff4e0, 1.1);
sun.position.set(-3, 3, 3);
scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x9a9484, 2.2));

// Land-cover class ids (see scripts/landcover.py). Texture layer index == class id.
const LAYERS = ['water', 'forest', 'shrub', 'grass', 'farm', 'urban', 'wetland', 'snow', 'desert', 'rock', 'city'];   // 'city' = paved ground under the city models (scripts/city_ground.py)
const TINT = [
  [1, 1, 1], [0.62, 0.82, 0.62], [0.95, 0.9, 0.75], [0.75, 1.1, 0.7], [1.45, 1.25, 0.6],
  [0.9, 0.9, 0.95], [0.6, 0.85, 0.85], [1, 1, 1], [1, 1, 1], [0.8, 0.78, 0.78], [0.95, 0.93, 0.95],
].map((t) => new THREE.Vector3(...t));
const TEX_SIZE = 512, TEX_REPEAT = 220;

function loadImage(url) {
  const img = new Image();
  img.src = import.meta.env.BASE_URL + url;
  return img.decode().then(() => img);
}

async function loadLandcover() {
  const img = await loadImage('landcover_cities.png');
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  const out = new Uint8Array(c.width * c.height);
  for (let j = 0; j < c.height; j++) // flip: DataTexture row 0 = south
    for (let i = 0; i < c.width; i++) out[(c.height - 1 - j) * c.width + i] = px[(j * c.width + i) * 4];
  const tex = new THREE.DataTexture(out, c.width, c.height, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter; // class ids must never be interpolated
  tex.wrapS = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

async function loadTextureArray() {
  const imgs = await Promise.all(LAYERS.map((n) => loadImage(`tex/${n === 'city' ? 'urban' : n}.jpg`)));
  const c = document.createElement('canvas');
  c.width = c.height = TEX_SIZE;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const data = new Uint8Array(TEX_SIZE * TEX_SIZE * 4 * imgs.length);
  imgs.forEach((im, i) => {
    ctx.drawImage(im, 0, 0, TEX_SIZE, TEX_SIZE);
    data.set(ctx.getImageData(0, 0, TEX_SIZE, TEX_SIZE).data, i * TEX_SIZE * TEX_SIZE * 4);
  });
  const tex = new THREE.DataArrayTexture(data, TEX_SIZE, TEX_SIZE, imgs.length);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}

// Elevation: scripts/elevation.py bakes meters into RGB (v = (e + 11000) / 4, R = v >> 8, G = v & 255).
async function loadHeight() {
  const img = await loadImage('height.png');
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  const h = new Uint16Array(c.width * c.height);
  for (let j = 0; j < c.height; j++) { // flip: DataTexture row 0 = south
    const row = c.height - 1 - j;
    for (let i = 0; i < c.width; i++) {
      const p = (j * c.width + i) * 4;
      h[row * c.width + i] = THREE.DataUtils.toHalfFloat(((px[p] << 8) | px[p + 1]) * 4 - 11000);
    }
  }
  return { data: h, width: c.width, height: c.height };
}

// Rails, roads and ferry routes are painted into the terrain: scripts/track_tiles.py stores a distance field of all tracks of a kind (distance to the
// centre line + phase along it) in small tiles of one atlas, only where track is. The shader below rebuilds the rails (bed, sleepers, two rails), the
// roads (shoulder, asphalt, dashed centre line) and the ferry routes (foam dashes) from it, anti-aliased for the current zoom.
// tiles_<kind>.json says which world tile sits in which atlas cell, tiles_<kind>.bin.gz holds the pixels (gzip, raw RGBA).
async function loadTrackTiles(kind) {
  const base = import.meta.env.BASE_URL, meta = await (await fetch(base + `tiles_${kind}.json`)).json();
  const n = meta.tiles.length, W = meta.cols * meta.cell, H = meta.rows * meta.cell;
  let data = new Uint8Array(4);                                       // 1 empty texel when there is no track
  if (n) {
    const res = await fetch(base + `tiles_${kind}.bin.gz`);
    const stream = res.headers.get('content-encoding') ? res.body : res.body.pipeThrough(new DecompressionStream('gzip'));
    data = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const atlas = new THREE.DataTexture(data, n ? W : 1, n ? H : 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  atlas.colorSpace = THREE.NoColorSpace;                              // data, not colour
  atlas.minFilter = atlas.magFilter = THREE.LinearFilter; atlas.generateMipmaps = false;
  atlas.wrapS = atlas.wrapT = THREE.ClampToEdgeWrapping; atlas.needsUpdate = true;
  const gw = meta.res[0] / meta.tile, gh = meta.res[1] / meta.tile, idx = new Uint16Array(gw * gh * 2);   // (atlas column + 1, atlas row) per world tile, 0 = no track
  meta.tiles.forEach(([tx, ty], i) => {
    const o = (ty * gw + tx) * 2;
    idx[o] = THREE.DataUtils.toHalfFloat((i % meta.cols) + 1); idx[o + 1] = THREE.DataUtils.toHalfFloat(Math.floor(i / meta.cols));
  });
  const index = new THREE.DataTexture(idx, gw, gh, THREE.RGFormat, THREE.HalfFloatType);
  index.minFilter = index.magFilter = THREE.NearestFilter; index.needsUpdate = true;
  return { meta, atlas, index, size: new THREE.Vector2(n ? W : 1, n ? H : 1) };
}
// shader uniforms of one kind: P = 'Rail' | 'Road' | 'Ferry', dims = [4 numbers, 2 numbers] in km from the tile json
const trackUniforms = (P, t, d4, d2) => ({
  [`u${P}Atlas`]: { value: t.atlas }, [`u${P}Idx`]: { value: t.index }, [`u${P}Size`]: { value: t.size },
  [`u${P}Info`]: { value: new THREE.Vector4(t.meta.tile, t.meta.pad, t.meta.cell, t.meta.range) },
  [`u${P}Dims`]: { value: new THREE.Vector4(...d4) }, [`u${P}Dims2`]: { value: new THREE.Vector2(...d2) },
});

const [hm, classTex, layerTex, railT, roadT, ferryT] = await Promise.all([loadHeight(), loadLandcover(), loadTextureArray(), loadTrackTiles('rail'), loadTrackTiles('road'), loadTrackTiles('ferry')]);
const W = hm.width, H = hm.height;
const heightTex = new THREE.DataTexture(hm.data, W, H, THREE.RedFormat, THREE.HalfFloatType);
heightTex.minFilter = heightTex.magFilter = THREE.LinearFilter;
heightTex.wrapS = THREE.RepeatWrapping;
heightTex.needsUpdate = true;
info.textContent = 'drag to rotate, scroll to zoom';

const mat = new THREE.MeshBasicMaterial();
mat.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, {
    uHeight: { value: heightTex }, uClass: { value: classTex }, uLayers: { value: layerTex },
    uTint: { value: TINT }, uClassSize: { value: new THREE.Vector2(classTex.image.width, classTex.image.height) },
    uHeightTexel: { value: new THREE.Vector2(1 / W, 1 / H) },
    uRepeat: { value: TEX_REPEAT },
    uTrackRes: { value: new THREE.Vector2(...railT.meta.res) }, uTrackOn: { value: TOOL_MODE ? 0 : 1 },   // the tool modes show abstract lines instead of tracks
    ...trackUniforms('Rail', railT, [railT.meta.dims.bed, railT.meta.dims.gauge, railT.meta.dims.rail, railT.meta.dims.gap], [railT.meta.dims.sleeperLen, railT.meta.dims.sleeper]),
    ...trackUniforms('Road', roadT, [roadT.meta.dims.shoulder, roadT.meta.dims.asphalt, roadT.meta.dims.line, roadT.meta.dims.gap], [roadT.meta.dims.dash, 0]),
    ...trackUniforms('Ferry', ferryT, [ferryT.meta.dims.line, ferryT.meta.dims.dash, ferryT.meta.dims.gap, 0], [0, 0]),
  });
  sh.vertexShader = `uniform sampler2D uHeight; varying vec2 vUvG;\n` + sh.vertexShader.replace(
    '#include <begin_vertex>',
    `vUvG = uv;
     float e = texture2D(uHeight, uv).r;
     float d = max(e, 0.0) * 0.000016;
     vec3 transformed = position + normal * d;`);
  sh.fragmentShader = `
    precision highp sampler2DArray;
    uniform sampler2D uHeight, uClass; uniform sampler2DArray uLayers;
    uniform vec3 uTint[11]; uniform vec2 uClassSize, uHeightTexel; uniform float uRepeat;
    uniform sampler2D uRailAtlas, uRailIdx, uRoadAtlas, uRoadIdx, uFerryAtlas, uFerryIdx;
    uniform vec2 uTrackRes, uRailSize, uRoadSize, uFerrySize, uRailDims2, uRoadDims2;
    uniform vec4 uRailInfo, uRailDims, uRoadInfo, uRoadDims, uFerryInfo, uFerryDims;
    uniform float uTrackOn;
    // distance field lookup of one track kind: world pixel -> tile -> atlas cell -> distance to the centre line (km) and phase along it (in periods)
    bool trackField(sampler2D atlas, sampler2D idx, vec4 info, vec2 asize, vec2 rp, out float d, out float ph) {
      vec2 tile = floor(rp / info.x);
      vec2 cell = texelFetch(idx, ivec2(mod(tile.x, uTrackRes.x / info.x), clamp(tile.y, 0.0, uTrackRes.y / info.x - 1.0)), 0).rg;
      if (cell.x < 0.5) return false;
      vec4 t = textureLod(atlas, ((cell - vec2(1.0, 0.0)) * info.z + (rp - tile * info.x + info.y)) / asize, 0.0);
      d = t.r * info.w; ph = atan(t.b * 2.0 - 1.0, t.g * 2.0 - 1.0) / 6.2831853;
      return true;
    }
    // share of a pixel (width pk) covered by a band of width w whose centre is x away from the pixel centre (all in km)
    float band(float x, float w, float pk) { return clamp((min(x + 0.5 * pk, 0.5 * w) - max(x - 0.5 * pk, -0.5 * w)) / pk, 0.0, 1.0); }
    varying vec2 vUvG;
    vec3 srgb(vec3 c) { return pow(c / 255.0, vec3(2.2)); }
    vec3 waterColor(float e) {
      if (e >= 0.0) return srgb(vec3(60.0, 130.0, 190.0));
      float t = clamp(1.0 + e / 6000.0, 0.0, 1.0);
      return srgb(vec3(20.0 * t + 10.0, 70.0 * t + 30.0, 140.0 * t + 60.0));
    }
    vec3 layerColor(int c, vec3 uvw, vec2 dx, vec2 dy) {
      return textureGrad(uLayers, uvw, dx, dy).rgb * uTint[c];
    }
  ` + sh.fragmentShader.replace(
    '#include <map_fragment>',
    `{
      float e = texture2D(uHeight, vUvG).r;
      vec2 tuv = vUvG * vec2(uRepeat, uRepeat * 0.5);
      vec2 dx = dFdx(tuv), dy = dFdy(tuv);
      // Manual bilinear blend of nearest-sampled class ids -> soft biome borders
      vec2 p = vUvG * uClassSize - 0.5;
      vec2 ip = floor(p), f = p - ip;
      vec3 col = vec3(0.0); float cityW = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 o = vec2(float(k & 1), float(k >> 1));
        float w = (o.x < 0.5 ? 1.0 - f.x : f.x) * (o.y < 0.5 ? 1.0 - f.y : f.y);
        int c = int(texture2D(uClass, (ip + o + 0.5) / uClassSize).r * 255.0 + 0.5);
        if (c == 10) cityW += w;
        col += w * (c == 0 ? waterColor(e) : layerColor(c, vec3(tuv, float(c)), dx, dy));
      }
      // mountains: rock above ~1500 m, snow caps above ~5000 m
      float rk = smoothstep(1500.0, 3200.0, e) * (1.0 - cityW), sn = smoothstep(5000.0, 6200.0, e) * (1.0 - cityW);   // city ground stays paved
      col = mix(col, layerColor(9, vec3(tuv, 9.0), dx, dy), rk);
      col = mix(col, layerColor(7, vec3(tuv, 7.0), dx, dy), sn);
      // sea: below the coastline elevation decides, whatever the class map says
      col = mix(col, waterColor(min(e, -1.0)), 1.0 - smoothstep(-40.0, 5.0, e));
      // roads, rails, ferry routes (distance-field tiles from scripts/track_tiles.py)
      vec2 rp = vec2(vUvG.x * uTrackRes.x, (1.0 - vUvG.y) * uTrackRes.y);
      float rlat = (vUvG.y - 0.5) * 3.14159265;
      vec2 kmPx = vec2(2.0 * 3.14159265 * 6371.0 / uTrackRes.x * cos(rlat), 3.14159265 * 6371.0 / uTrackRes.y);   // km per world pixel
      float pk = max(length(dFdx(rp) * kmPx), length(dFdy(rp) * kmPx)) + 1e-3;                                  // km per screen pixel
      float td, tph;
      if (uTrackOn > 0.5) {
        if (trackField(uRoadAtlas, uRoadIdx, uRoadInfo, uRoadSize, rp, td, tph)) {               // road: gravel shoulder, asphalt, dashed centre line
          float gap = uRoadDims.w, shoulder = band(td, uRoadDims.x, pk), asphalt = band(td, uRoadDims.y, pk);
          float fc = (fract(tph - 0.5 * uRoadDims2.x / gap + 0.5) - 0.5) * gap;
          float dash = mix(band(fc, uRoadDims2.x, pk), uRoadDims2.x / gap, smoothstep(0.3, 0.8, pk / gap)) * band(td, uRoadDims.z, pk);
          vec3 tc = srgb(vec3(150.0, 142.0, 126.0));
          tc = mix(tc, srgb(vec3(62.0, 64.0, 70.0)), clamp(asphalt / max(shoulder, 1e-3), 0.0, 1.0));
          tc = mix(tc, srgb(vec3(232.0, 214.0, 120.0)), clamp(dash / max(shoulder, 1e-3), 0.0, 1.0));
          col = mix(col, tc, shoulder);
        }
        if (trackField(uRailAtlas, uRailIdx, uRailInfo, uRailSize, rp, td, tph)) {               // rail: ballast bed, sleepers, two rails
          float gap = uRailDims.w;
          float fc = (fract(tph - 0.5 * uRailDims2.y / gap + 0.5) - 0.5) * gap;                  // km from the nearest sleeper centre
          float bed = band(td, uRailDims.x, pk);
          float rails = band(td - 0.5 * uRailDims.y, uRailDims.z, pk) + band(td + 0.5 * uRailDims.y, uRailDims.z, pk);
          float across = band(td, uRailDims2.x, pk);
          float slp = mix(band(fc, uRailDims2.y, pk), uRailDims2.y / gap, smoothstep(0.3, 0.8, pk / gap)) * across;
          vec3 tc = srgb(vec3(155.0, 143.0, 128.0));
          tc = mix(tc, srgb(vec3(90.0, 70.0, 50.0)), clamp(slp / max(bed, 1e-3), 0.0, 1.0));
          tc = mix(tc, srgb(vec3(201.0, 204.0, 212.0)), clamp(rails / max(bed, 1e-3), 0.0, 1.0));
          col = mix(col, tc, bed);
        }
        if (trackField(uFerryAtlas, uFerryIdx, uFerryInfo, uFerrySize, rp, td, tph)) {           // ferry route: dashed foam line, only on the sea
          float gap = uFerryDims.z;
          float fc = (fract(tph - 0.5 * uFerryDims.y / gap + 0.5) - 0.5) * gap;
          float dash = mix(band(fc, uFerryDims.y, pk), uFerryDims.y / gap, smoothstep(0.3, 0.8, pk / gap)) * band(td, uFerryDims.x, pk);
          col = mix(col, srgb(vec3(244.0, 250.0, 255.0)), dash * 0.9 * (1.0 - smoothstep(-40.0, 5.0, e)));
        }
      }
      // hillshade from the height map (light from the north-west, fixed to the map)
      float hE = texture2D(uHeight, vUvG + vec2(uHeightTexel.x, 0.0)).r;
      float hW = texture2D(uHeight, vUvG - vec2(uHeightTexel.x, 0.0)).r;
      float hN = texture2D(uHeight, vUvG + vec2(0.0, uHeightTexel.y)).r;
      float hS = texture2D(uHeight, vUvG - vec2(0.0, uHeightTexel.y)).r;
      // slope in real units (meters per meter), vertically exaggerated, light from the north-west
      float lat = (vUvG.y - 0.5) * 3.14159265;
      float dxm = 2.0 * 111320.0 * cos(lat) * 360.0 * uHeightTexel.x + 1.0;
      float dym = 2.0 * 111320.0 * 180.0 * uHeightTexel.y;
      float EX = 6.0;
      vec3 n = normalize(vec3(-(hE - hW) / dxm * EX, -(hN - hS) / dym * EX, 1.0));
      vec3 L = normalize(vec3(-0.6, 0.6, 0.55));
      float lit = dot(n, L) / dot(vec3(0.0, 0.0, 1.0), L);   // 1.0 on flat ground
      float shade = mix(1.0, clamp(lit, 0.45, 1.55), step(0.0, e));
      diffuseColor.rgb = col * shade;
    }`);
};
const globe = new THREE.Mesh(new THREE.SphereGeometry(1, SEG_W, SEG_H), mat);
globe.rotation.y = -Math.PI / 2;
const cityList = await (await fetch(import.meta.env.BASE_URL + 'cities.json')).json();
const connections = (await (await fetch(import.meta.env.BASE_URL + 'connections.json')).json()).connections;
const chains = connectionChains(connections);
const decor = createDecor(globe, { cls: classTex.image.data, cw: classTex.image.width, ch: classTex.image.height, hgt: hm.data, hw: W, hh: H, avoid: cityList,
  blockers: [{ chains: chains.rail.map((x) => x.chain), halfKm: 11.5 }, { chains: chains.road.map((x) => x.chain), halfKm: 9.5 }] });
const buildings = await (await fetch(import.meta.env.BASE_URL + 'buildings.json')).json();
const cityModels = createCityModels({ globe, decor, cities: cityList, buildings });
cityModels.root.visible = !(SELECT_MODE || NETWORK_MODE || ROUTES_MODE);   // the tool modes show city dots instead
const pivot = new THREE.Group();
pivot.add(globe);
scene.add(pivot);
const controls = new GlobeControls(camera, renderer.domElement, pivot, { min: 1.05, max: TOOL_MODE ? 4 : SHOW_BELOW - 0.01, maxLat: 80 });
{ // optional view override for testing: ?z=1.4&lon=10&lat=48
  const q = new URLSearchParams(location.search);
  camera.position.z = q.has('free') ? +q.get('z') : THREE.MathUtils.clamp(q.has('z') ? +q.get('z') : controls.max, controls.min, controls.max); // ?free skips the zoom clamp (debug)
  controls.setView(+q.get('lon') || 10, +q.get('lat') || 30);
}

// Atmosphere: a glow quad behind the globe, facing the camera (which always looks down -Z).
// Each frame it is scaled so its bright inner edge sits on the globe's projected silhouette and it
// fades out over GLOW_WIDTH. The globe (and its mountains) occlude it, so nothing can intersect.
const GLOW_PLANE_Z = -1.5, GLOW_WIDTH = 0.16; // width as a fraction of the globe radius, at the silhouette
const glowMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  uniforms: { uIn: { value: 1 }, uOut: { value: 1.2 } },
  vertexShader: 'varying vec2 vP;void main(){vP=(modelMatrix*vec4(position,1.)).xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: `varying vec2 vP; uniform float uIn, uOut;
    void main(){
      float t = clamp((uOut - length(vP)) / (uOut - uIn), 0.0, 1.0);
      float g = pow(t, 2.2);
      gl_FragColor = vec4(mix(vec3(0.25, 0.5, 1.0), vec3(0.65, 0.82, 1.0), g) * g, 1.0);
    }`,
});
const glow = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), glowMat);
glow.position.z = GLOW_PLANE_Z;
glow.renderOrder = -0.5;
scene.add(glow);
function updateGlow() {
  const d = camera.position.z, depth = d - GLOW_PLANE_Z;
  const plane = (r) => depth * Math.tan(Math.asin(Math.min(0.999, r / d))); // radius r seen on the glow plane
  const rIn = plane(1.0), rOut = plane(1.0 + GLOW_WIDTH);
  glowMat.uniforms.uIn.value = rIn;
  glowMat.uniforms.uOut.value = rOut;
  glow.scale.setScalar(rOut * 1.02); // plane is 2 wide, so half-size == scale
}

// Stars: a few hundred points on a distant sphere
{
  const N = 700, pos = new Float32Array(N * 3), colr = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
    pos.set([r * Math.cos(a) * 60, u * 60, r * Math.sin(a) * 60], i * 3);
    const br = 0.35 + Math.random() * 0.65, warm = Math.random();
    colr.set([br, br * (0.9 + 0.1 * warm), br * (1 - 0.15 * warm)], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colr, 3));
  const stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false }));
  stars.renderOrder = -1;
  scene.add(stars);
}

const rails = await createRails({ globe, decor, baseUrl: import.meta.env.BASE_URL });
const roads = createRoads({ globe, decor, chains });
const ferries = createFerries({ globe, decor, chains });
const netTool = NETWORK_MODE ? await createNetworkTool({ globe, camera, renderer, decor, controls, baseUrl: import.meta.env.BASE_URL }) : null;
if (NETWORK_MODE || ROUTES_MODE) rails.group.visible = roads.group.visible = ferries.group.visible = false;   // abstract view: no vehicles
const routesView = ROUTES_MODE ? await createRoutesViewer({ globe, camera, renderer, decor, controls, baseUrl: import.meta.env.BASE_URL }) : null;
const selector = SELECT_MODE ? await createCitySelector({ globe, camera, renderer, decor, baseUrl: import.meta.env.BASE_URL }) : null;

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
renderer.setAnimationLoop(() => { controls.update(); updateGlow(); if (!NETWORK_MODE && !ROUTES_MODE) { const t = performance.now() / 1000; rails.update(t); roads.update(t); ferries.update(t); } if (SELECT_MODE) selector.update(); else if (NETWORK_MODE) netTool.update(); else if (ROUTES_MODE) routesView.update(); else decor.update(camera); renderer.render(scene, camera); });
