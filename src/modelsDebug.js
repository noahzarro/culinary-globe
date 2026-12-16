import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MODELS } from './cityModels.js';

// Debug page (models.html, dev server only): the five city models side by side on flat ground.
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fc3e6);
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.1, 100);
const q = new URLSearchParams(location.search), el = +q.get('el') || 32, az = +q.get('az') || 0;
const R = 5.2, a = (el * Math.PI) / 180, b = (az * Math.PI) / 180;
camera.position.set(Math.sin(b) * Math.cos(a) * R, Math.sin(a) * R, Math.cos(b) * Math.cos(a) * R);
camera.lookAt(0, 0.25, 0);
const controls = new OrbitControls(camera, renderer.domElement); controls.target.set(0, 0.25, 0); controls.update();
const sun = new THREE.DirectionalLight(0xfff4e0, 1.6); sun.position.set(-3, 4, 3);
scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x9a9484, 2.0));
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x7fa05a })).translateY(-0.45));
const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
Object.values(MODELS).forEach((f, i) => { const m = new THREE.Mesh(f(), mat); m.position.x = (i - 2) * 1.35; scene.add(m); });
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
renderer.setAnimationLoop(() => { renderer.render(scene, camera); document.title = 'ready'; });
