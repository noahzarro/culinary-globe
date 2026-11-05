import * as THREE from 'three';
import { GlobeControls } from './globeControls.js';
import { createDecor, SEG_W, SEG_H, SHOW_BELOW } from './decor.js';

const Z = 3, N = 2 ** Z, T = 256;
const info = document.getElementById('info');

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 100);
camera.position.set(0, 0, 3.2);
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(5, 3, 5);
scene.add(sun, new THREE.AmbientLight(0xa0b0c0, 1.3));

// Land-cover class ids (see scripts/landcover.py). Texture layer index == class id.
const LAYERS = ['water', 'forest', 'shrub', 'grass', 'farm', 'urban', 'wetland', 'snow', 'desert', 'rock'];
const TINT = [
  [1, 1, 1], [0.62, 0.82, 0.62], [0.95, 0.9, 0.75], [0.75, 1.1, 0.7], [1.45, 1.25, 0.6],
  [0.9, 0.9, 0.95], [0.6, 0.85, 0.85], [1, 1, 1], [1, 1, 1], [0.8, 0.78, 0.78],
].map((t) => new THREE.Vector3(...t));
const TEX_SIZE = 512, TEX_REPEAT = 220;

function loadImage(url) {
  const img = new Image();
  img.src = import.meta.env.BASE_URL + url;
  return img.decode().then(() => img);
}

async function loadLandcover() {
  const img = await loadImage('landcover.png');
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
  const imgs = await Promise.all(LAYERS.map((n) => loadImage(`tex/${n}.jpg`)));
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

const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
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
    uniform vec3 uTint[10]; uniform vec2 uClassSize, uHeightTexel; uniform float uRepeat;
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
      vec3 col = vec3(0.0);
      for (int k = 0; k < 4; k++) {
        vec2 o = vec2(float(k & 1), float(k >> 1));
        float w = (o.x < 0.5 ? 1.0 - f.x : f.x) * (o.y < 0.5 ? 1.0 - f.y : f.y);
        int c = int(texture2D(uClass, (ip + o + 0.5) / uClassSize).r * 255.0 + 0.5);
        col += w * (c == 0 ? waterColor(e) : layerColor(c, vec3(tuv, float(c)), dx, dy));
      }
      // mountains: rock above ~1500 m, snow caps above ~5000 m
      float rk = smoothstep(1500.0, 3200.0, e), sn = smoothstep(5000.0, 6200.0, e);
      col = mix(col, layerColor(9, vec3(tuv, 9.0), dx, dy), rk);
      col = mix(col, layerColor(7, vec3(tuv, 7.0), dx, dy), sn);
      // sea: below the coastline elevation decides, whatever the class map says
      col = mix(col, waterColor(min(e, -1.0)), 1.0 - smoothstep(-40.0, 5.0, e));
      // hillshade from the height map (light from the north-west, fixed to the map)
      float hE = texture2D(uHeight, vUvG + vec2(uHeightTexel.x, 0.0)).r;
      float hW = texture2D(uHeight, vUvG - vec2(uHeightTexel.x, 0.0)).r;
      float hN = texture2D(uHeight, vUvG + vec2(0.0, uHeightTexel.y)).r;
      float hS = texture2D(uHeight, vUvG - vec2(0.0, uHeightTexel.y)).r;
      float shade = clamp(1.0 + ((hE - hW) - (hN - hS)) * 0.0003 * step(0.0, e), 0.55, 1.45);
      diffuseColor.rgb = col * shade;
    }`);
};
const globe = new THREE.Mesh(new THREE.SphereGeometry(1, SEG_W, SEG_H), mat);
globe.rotation.y = -Math.PI / 2;
const decor = createDecor(globe, { cls: classTex.image.data, cw: classTex.image.width, ch: classTex.image.height, hgt: hm.data, hw: W, hh: H });
const pivot = new THREE.Group();
pivot.add(globe);
scene.add(pivot);
const controls = new GlobeControls(camera, renderer.domElement, pivot, { min: 1.05, max: SHOW_BELOW - 0.01, maxLat: 80 });
{ // optional view override for testing: ?z=1.4&lon=10&lat=48
  const q = new URLSearchParams(location.search);
  camera.position.z = THREE.MathUtils.clamp(q.has('z') ? +q.get('z') : controls.max, controls.min, controls.max);
  controls.setView(+q.get('lon') || 10, +q.get('lat') || 30);
}

// Atmosphere
scene.add(new THREE.Mesh(
  new THREE.SphereGeometry(1.04, 64, 32),
  new THREE.ShaderMaterial({
    transparent: true, side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false,
    vertexShader: 'varying vec3 n;void main(){n=normalize(normalMatrix*normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: 'varying vec3 n;void main(){float i=pow(0.7-n.z,3.);gl_FragColor=vec4(.4,.6,1.,1.)*i;}',
  })));

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
renderer.setAnimationLoop(() => { controls.update(); decor.update(camera); renderer.render(scene, camera); });
