import * as THREE from 'three';
import { GlobeControls } from './globeControls.js';
import { createRails } from './rails.js';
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

const [hm, classTex, layerTex] = await Promise.all([loadHeight(), loadLandcover(), loadTextureArray()]);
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
const decor = createDecor(globe, { cls: classTex.image.data, cw: classTex.image.width, ch: classTex.image.height, hgt: hm.data, hw: W, hh: H, avoid: cityList });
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
const netTool = NETWORK_MODE ? await createNetworkTool({ globe, camera, renderer, decor, controls, baseUrl: import.meta.env.BASE_URL }) : null;
if (NETWORK_MODE || ROUTES_MODE) rails.group.visible = false;   // abstract view: no 3D tracks or trains
const routesView = ROUTES_MODE ? await createRoutesViewer({ globe, camera, renderer, decor, controls, baseUrl: import.meta.env.BASE_URL }) : null;
const selector = SELECT_MODE ? await createCitySelector({ globe, camera, renderer, decor, baseUrl: import.meta.env.BASE_URL }) : null;

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
renderer.setAnimationLoop(() => { controls.update(); updateGlow(); if (!NETWORK_MODE && !ROUTES_MODE) rails.update(performance.now() / 1000); if (SELECT_MODE) selector.update(); else if (NETWORK_MODE) netTool.update(); else if (ROUTES_MODE) routesView.update(); else decor.update(camera); renderer.render(scene, camera); });
