import * as THREE from 'three';
import { GlobeControls } from './globeControls.js';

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
scene.add(sun, new THREE.AmbientLight(0x8090a0, 0.8));

// Terrarium elevation tiles (Web Mercator XYZ) composited into one canvas.
async function loadHeight() {
  const c = document.createElement('canvas');
  c.width = c.height = N * T;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  await Promise.all([...Array(N * N)].map(async (_, i) => {
    const x = i % N, y = (i / N) | 0;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`;
    await img.decode();
    ctx.drawImage(img, x * T, y * T);
  }));
  return ctx.getImageData(0, 0, c.width, c.height);
}

// Land-cover class ids (see scripts/landcover.py), class id in the R channel.
const WATER = 0, FOREST = 1, SHRUB = 2, GRASS = 3, FARM = 4, URBAN = 5, WETLAND = 6, SNOW = 7, DESERT = 8;
const PALETTE = {
  [FOREST]: [52, 110, 56], [SHRUB]: [150, 140, 80], [GRASS]: [140, 170, 75],
  [FARM]: [214, 196, 96], [URBAN]: [150, 140, 135], [WETLAND]: [80, 140, 120],
  [SNOW]: [240, 244, 250], [DESERT]: [222, 188, 122],
};
const ROCK = [128, 118, 108], PEAK = [245, 246, 250];

async function loadLandcover() {
  const img = new Image();
  img.src = import.meta.env.BASE_URL + 'landcover.png';
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Equirectangular height + stylized color, from Mercator elevation + land cover.
function bake(src, lc, W, H) {
  const h = new Float32Array(W * H), col = new Uint8Array(W * H * 4);
  const S = src.width;
  for (let j = 0; j < H; j++) {
    const lat = (0.5 - (j + 0.5) / H) * Math.PI;
    const m = 0.5 - Math.log(Math.tan(Math.PI / 4 + Math.max(-1.48, Math.min(1.48, lat)) / 2)) / (2 * Math.PI);
    const sy = Math.min(S - 1, Math.max(0, (m * S) | 0));
    const row = H - 1 - j; // DataTexture row 0 = bottom (south)
    for (let i = 0; i < W; i++) {
      const sx = Math.min(S - 1, ((i / W) * S) | 0);
      const p = (sy * S + sx) * 4;
      const e = src.data[p] * 256 + src.data[p + 1] + src.data[p + 2] / 256 - 32768;
      const cls = lc.data[((j * lc.width) + ((i / W * lc.width) | 0)) * 4];
      h[row * W + i] = e;
      let rgb;
      if (e < 0 || (cls === WATER && e < 5)) {
        const t = Math.max(0, 1 + e / 6000); rgb = [20 * t + 10, 70 * t + 30, 140 * t + 60];
        if (e >= 0) rgb = [60, 130, 190]; // lakes
      } else {
        rgb = PALETTE[cls] || PALETTE[GRASS];
        rgb = mix(rgb, ROCK, sm(1200, 2600, e) * (cls === SNOW ? 0 : 1)); // mountain
        rgb = mix(rgb, PEAK, sm(3600, 4800, e));
      }
      const q = (row * W + i) * 4;
      col[q] = rgb[0]; col[q + 1] = rgb[1]; col[q + 2] = rgb[2]; col[q + 3] = 255;
    }
  }
  return { h, col };
}

const W = 2048, H = 1024;
const [src, lc] = await Promise.all([loadHeight(), loadLandcover()]);
const { h, col } = bake(src, lc, W, H);
info.textContent = 'drag to rotate, scroll to zoom';

const colorTex = new THREE.DataTexture(col, W, H, THREE.RGBAFormat);
colorTex.colorSpace = THREE.SRGBColorSpace;
colorTex.minFilter = colorTex.magFilter = THREE.LinearFilter;
colorTex.needsUpdate = true;
const heightTex = new THREE.DataTexture(h, W, H, THREE.RedFormat, THREE.FloatType);
heightTex.minFilter = heightTex.magFilter = THREE.LinearFilter;
heightTex.needsUpdate = true;

const mat = new THREE.MeshStandardMaterial({ map: colorTex, roughness: 1, flatShading: false });
mat.onBeforeCompile = (sh) => {
  sh.uniforms.uHeight = { value: heightTex };
  sh.vertexShader = 'uniform sampler2D uHeight;\n' + sh.vertexShader.replace(
    '#include <begin_vertex>',
    `float e = texture2D(uHeight, uv).r;
     float d = max(e, 0.0) * 0.000016;
     vec3 transformed = position + normal * d;`);
};
const globe = new THREE.Mesh(new THREE.SphereGeometry(1, 256, 128), mat);
globe.rotation.y = -Math.PI / 2;
const pivot = new THREE.Group();
pivot.add(globe);
scene.add(pivot);
const controls = new GlobeControls(camera, renderer.domElement, pivot);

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
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
