import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

import { createSkyMaterial, CinematicLensShader } from './shaders.js';
import { buildIslandSystem, sampleMainTopHeight, samplePathMask } from './island.js';
import { buildFloraSystem } from './flora.js';
import { buildArchitectureSystem } from './architecture.js';
import { buildEffectsSystem } from './effects.js';
import { createPhysicsWorld } from './physics.js';
import { createSpatialAudioEngine } from './audio.js';
import { createElementalEngine } from './elements.js';
import { createAnimalSystem, ANIMAL_STATE_LABELS } from './animals.js';

// =========================================================
// Renderer, Scene, Camera, Linear HDR Post-Processing
// =========================================================
const canvas = document.querySelector('#scene');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: true,
});
const maxNativeDPR = Math.min(window.devicePixelRatio || 1, 1.5);
let currentDPR = Math.min(maxNativeDPR, 1.5);
renderer.setPixelRatio(currentDPR);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
// Shadow map updated on a clean 20 Hz cadence (huge GPU win as scene scales!)
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xdcc29e, 0.0042);

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.25, 620);
const BASE_FOV = 46;
// #12 Diegetic First-Person Explorer Lantern (strictly visible in Walk Mode, ~80 ms lag!)
const handLantern = new THREE.Group();
{
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x2c2724, roughness: 0.55, metalness: 0.72 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xffe4ad,
    emissive: 0xffaa44,
    emissiveIntensity: 1.55,
    roughness: 0.18,
    transparent: true,
    opacity: 0.92,
  });
  const basePlate = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.08, 0.025, 6), ironMat);
  basePlate.position.y = -0.07;
  const glassCore = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.052, 0.12, 6), glassMat);
  const topCap = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.065, 6), ironMat);
  topCap.position.y = 0.088;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.006, 6, 14), ironMat);
  ring.position.y = 0.135;
  const glow = new THREE.PointLight(0xffb45c, 2.2, 10.5, 1.6);
  glow.position.set(0, 0.0, 0.0);
  handLantern.add(basePlate, glassCore, topCap, ring, glow);
  handLantern.userData = { glow, glassMat };
  // Place on bottom-left so it never sits behind the right-side Controls drawer!
  handLantern.position.set(-0.34, -0.15, -0.62);
  handLantern.visible = false;
  camera.add(handLantern);
  scene.add(camera);
}
let _lanternPrevYaw = 0, _lanternPrevPitch = 0;
let _lanternLagX = 0, _lanternLagY = 0, _lanternBob = 0;
camera.position.set(36.0, 18.0, 49.0);

// #9 Give Metal a Sky: custom procedural outdoor Sky + Horizon + Sun + Dark Ground IBL (replaces indoor RoomEnvironment!)
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
const envSkyGeo = new THREE.SphereGeometry(20, 24, 16);
const envSkyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    varying vec3 vDir;
    void main() {
      vec3 d = normalize(vDir);
      float up = d.y;
      vec3 zenith = vec3(0.24, 0.50, 0.92);
      vec3 horiz = vec3(0.96, 0.78, 0.56);
      vec3 ground = vec3(0.09, 0.10, 0.08);
      vec3 col = up >= 0.0 ? mix(horiz, zenith, pow(up, 0.55)) : mix(horiz * 0.45, ground, pow(-up, 0.5));
      float sunDot = max(dot(d, normalize(vec3(0.6, 0.35, 0.7))), 0.0);
      col += vec3(3.2, 2.5, 1.5) * pow(sunDot, 28.0);
      // Soft cloud bands for metallic reflection breakup
      float clouds = smoothstep(0.05, 0.45, up) * (0.5 + 0.5 * sin(d.x * 9.0 + d.z * 5.0)) * 0.25;
      col += vec3(0.8, 0.84, 0.92) * clouds;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
envScene.add(new THREE.Mesh(envSkyGeo, envSkyMat));
const envTex = pmrem.fromScene(envScene, 0.03).texture;
envSkyGeo.dispose();
envSkyMat.dispose();
pmrem.dispose();
scene.environment = envTex;
scene.environmentIntensity = 0.58;

// Linear HDR EffectComposer (half-res bloom cuts fill-rate ~4x with identically soft filmic glow!)
const hdrTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
  type: THREE.HalfFloatType,
});
const composer = new EffectComposer(renderer, hdrTarget);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(Math.max(2, Math.floor(window.innerWidth * 0.5)), Math.max(2, Math.floor(window.innerHeight * 0.5))),
  0.24, // restrained natural filmic strength
  0.48, // soft radius
  1.22  // high HDR threshold so only lanterns, fire, sun glints & relics bloom cleanly
);
composer.addPass(bloomPass);
// #15 + #19 Lightweight combined Lens Pass (close-up peripheral focus + velocity-gated radial blur)
const lensPass = new ShaderPass(CinematicLensShader);
lensPass.uniforms.uTexel.value.set(1 / Math.max(1, window.innerWidth), 1 / Math.max(1, window.innerHeight));
composer.addPass(lensPass);
composer.addPass(new OutputPass());

// =========================================================
// Shared Atmospheric & Time-of-Day Uniforms
// =========================================================
const sharedUniforms = {
  uTime: { value: 0 },
  uWind: { value: 1.0 },
  uSunDir: { value: new THREE.Vector3(0.55, 0.42, 0.72).normalize() },
  uZenithColor: { value: new THREE.Color(0x1f4b86) },
  uHorizonColor: { value: new THREE.Color(0xe9ba82) },
  uBottomColor: { value: new THREE.Color(0x28384c) },
  uSunColor: { value: new THREE.Color(0xffdfa3) },
  uNightFactor: { value: 0.0 },
  uDryness: { value: 0.0 },
  uRain: { value: 0.0 },
  uSnowAccum: { value: 0.0 },
  uStorm: { value: 0.0 },
  // 4 localized ground scorch zones: (x, z, radius, intensity 0..1)
  uScorch0: { value: new THREE.Vector4(0, 0, 1, 0) },
  uScorch1: { value: new THREE.Vector4(0, 0, 1, 0) },
  uScorch2: { value: new THREE.Vector4(0, 0, 1, 0) },
  uScorch3: { value: new THREE.Vector4(0, 0, 1, 0) },
};

// Sky dome
const skyMesh = new THREE.Mesh(
  new THREE.SphereGeometry(260, 40, 24),
  createSkyMaterial(sharedUniforms)
);
scene.add(skyMesh);

// Lighting rig: Directional Sun (shadow caster) + Hemisphere Bounce GI + Rim Fill
const hemiLight = new THREE.HemisphereLight(0xaad0ff, 0x5c4832, 0.92);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xffe1ad, 3.1);
sunLight.position.set(22, 18, 16);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.bias = -0.00045;
sunLight.shadow.normalBias = 0.045;
const sc = sunLight.shadow.camera;
sc.near = 2;
sc.far = 200;
sc.left = -74;
sc.right = 74;
sc.top = 64;
sc.bottom = -64;
scene.add(sunLight);

const rimLight = new THREE.DirectionalLight(0x7caad9, 0.65);
rimLight.position.set(-20, 6, -18);
scene.add(rimLight);

// =========================================================
// Build Floating Archipelago World (attached to hover root)
// =========================================================
const islandRoot = new THREE.Group();
scene.add(islandRoot);

const { group: islandGeo, floatingShards, shrineOffset, islandOffsets, colliderMeshes, obstacleColliders } = buildIslandSystem(sharedUniforms);
islandRoot.add(islandGeo);

const { group: floraGroup, vineGroup, trunkColliders, groundableProps, flowerLifecycle } = buildFloraSystem(sharedUniforms, shrineOffset, islandOffsets);
islandRoot.add(floraGroup);

const arch = buildArchitectureSystem(sharedUniforms, shrineOffset, islandOffsets);
islandRoot.add(arch.group);

const fx = buildEffectsSystem(sharedUniforms, arch.chimneyWorldPos, arch.campfireWorldPos, islandOffsets.north);
islandRoot.add(fx.group);
scene.add(fx.worldFXGroup);

// 3D HRTF Spatial Audio & Adaptive Time-of-Day BGM Engine
const audio = createSpatialAudioEngine({
  onStateChange: (label) => {
    const el = document.querySelector('#audio-readout');
    if (el) el.textContent = label;
  },
});

// Lightweight Data-Driven Elemental Physics & Chemistry Engine (Fire · Water · Air · Stone · Flora)
const elemReadoutEl = document.querySelector('#elem-readout');
const elements = createElementalEngine({
  parentGroup: islandRoot,
  sharedUniforms,
  campfirePos: arch.campfireWorldPos,
  scorchUniforms: [sharedUniforms.uScorch0, sharedUniforms.uScorch1, sharedUniforms.uScorch2, sharedUniforms.uScorch3],
  flowerLifecycle,
  sampleHeight: sampleMainTopHeight,
  onIgnite: (worldPos) => audio.playIgnite(worldPos),
  onSizzle: (worldPos) => audio.playSizzle(worldPos),
});
elements.syncTrees(groundableProps);

// Async Rapier3D WASM Physics Engine (FULL static + dynamic collision + camera anti-clipping + Walk Mode!)
let physicsWorld = null;
const physicsReadout = document.querySelector('#physics-readout');
createPhysicsWorld({
  parentGroup: islandRoot,
  colliderMeshes,
  deckBoxes: arch.deckBoxes,
  solidCylinders: [...arch.solidCylinders, ...trunkColliders],
  obstacleColliders,
  islandOffsets,
  sampleMainTopHeight,
  onStatus: (label) => {
    if (physicsReadout) physicsReadout.textContent = label;
  },
  onImpact: (kind, worldPos, intensity) => {
    audio.playImpact(kind, worldPos, intensity);
    if (intensity > 0.52) {
      const weight = kind === 'boulder' ? 0.42 : kind === 'barrel' ? 0.24 : 0.16;
      addScreenShake(intensity * weight, worldPos);
    }
  },
  onRemoveBody: (entry) => {
    elements.removeEntityByMesh(entry.mesh);
  },
}).then((pw) => {
  physicsWorld = pw;
  // Automatically audit & enforce Rules of Nature on every placed tree so NOTHING can ever float in mid-air!
  pw.enforceRulesOfNature(groundableProps);
  // Register all dynamic crates, barrels, boulders & glass orbs in the Elemental Chemistry Engine!
  elements.syncDynamicBodies(pw.bodies);
});

// Autonomous Textured Rigged Wildlife (4 Foxes incl. Shrine Kitsune, 2 Highland Horses, 3 Tarn Ducks)
const wildlife = createAnimalSystem({
  parentGroup: islandRoot,
  islandOffsets,
  sharedUniforms,
  getDynamicBodies: () => physicsWorld?.bodies ?? [],
  getActiveFires: () => elements.getActiveFires(),
  solidObstacles: [...arch.solidCylinders, ...trunkColliders, ...obstacleColliders],
  trees: groundableProps,
  bridges: arch.walkableBridges,
  campfirePos: arch.campfireWorldPos,
  audio,
});

// Third-Person Animal Follow Camera State
const ANIMAL_ORDER = ['RedFoxEast', 'RedFoxWest', 'Kitsune', 'SilverFox', 'ChestnutHorse', 'PalominoHorse', 'PondDuck1', 'PondDuck2', 'PondDuck3'];
let followAnimalName = null;
let controlAnimalMode = false;
let followSnapPending = false;
let followCamYaw = 0;
let followYawOffset = 0.0;
let followPitchOffset = 0.24;
let followDist = 4.2;
let followDragging = false;
let followLastX = 0, followLastY = 0;
let lastFollowHudText = '';
const _followPosL = new THREE.Vector3();
const _followLookL = new THREE.Vector3();
const _followCamL = new THREE.Vector3();
const _followWorldPos = new THREE.Vector3();
const _followWorldLook = new THREE.Vector3();
const _ctrlFwd = new THREE.Vector3();
const _ctrlRight = new THREE.Vector3();
const _ctrlMove = new THREE.Vector3();
const followReadout = document.querySelector('#follow-readout');
const btnFollowControl = document.querySelector('#btn-follow-control');
const animalActionBar = document.querySelector('#animal-action-bar');

function setControlAnimalMode(on, silent = false) {
  if (on && !followAnimalName) return;
  controlAnimalMode = Boolean(on);
  if (controlAnimalMode && followAnimalName) {
    const a = wildlife.getAnimalByName(followAnimalName);
    if (a) {
      // Lock camera dead-center behind the animal's head looking forward — ZERO spin loop during WASD!
      followCamYaw = a.heading + Math.PI;
      followYawOffset = 0.0;
    }
  }
  if (btnFollowControl) {
    btnFollowControl.classList.toggle('active', controlAnimalMode);
    btnFollowControl.textContent = controlAnimalMode ? 'Release (Enter)' : 'Control (Enter)';
    btnFollowControl.disabled = !followAnimalName;
  }
  if (animalActionBar) {
    animalActionBar.style.display = controlAnimalMode ? 'grid' : 'none';
  }
  if (!silent && followAnimalName) {
    const a = wildlife.getAnimalByName(followAnimalName);
    showToast(controlAnimalMode
      ? `Controlling ${a?.label || 'Animal'}: WASD move · Shift sprint · Space jump · E dig · Q sit · Z sleep · X sniff`
      : `Released ${a?.label || 'Animal'} back to AI`);
  }
}

function defaultFollowDistFor(species) {
  return species === 'horse' ? 6.2 : species === 'duck' ? 2.8 : 4.2;
}

function setFollowAnimal(name, silent = false) {
  if (!name) {
    if (!followAnimalName) return;
    setControlAnimalMode(false, true);
    followAnimalName = null;
    if (btnFollowControl) btnFollowControl.disabled = true;
    if (followReadout) followReadout.textContent = 'Free Cam';
    lastFollowHudText = 'Free Cam';
    document.querySelectorAll('#animal-follow-buttons .chip').forEach((el) => el.classList.remove('active'));
    if (!walkMode) {
      controls.enabled = true;
      clearOrbitMomentum();
    }
    if (!silent) showToast('Exited Animal POV');
    return;
  }
  const targetAnimal = wildlife.getAnimalByName(name);
  if (!targetAnimal) {
    if (!silent) showToast('Wildlife still loading…');
    return;
  }
  if (walkMode) setWalkMode(false);
  tourActive = false;
  btnTour.classList.remove('active');
  btnTour.textContent = 'Free Orbit';
  activeShotTransition = null;
  controls.enabled = false;
  followAnimalName = name;
  followSnapPending = true;
  followYawOffset = 0.0;
  followCamYaw = targetAnimal.heading + Math.PI;
  followPitchOffset = targetAnimal.species === 'duck' ? 0.46 : 0.24;
  followDist = defaultFollowDistFor(targetAnimal.species);
  if (btnFollowControl) btnFollowControl.disabled = false;
  document.querySelectorAll('#animal-follow-buttons .chip').forEach((el) => {
    el.classList.toggle('active', el.dataset.animal === name);
  });
  document.querySelectorAll('#shot-buttons .chip').forEach((el) => el.classList.remove('active'));
  if (!silent) showToast(`Following ${targetAnimal.label} (3P POV) · Enter to control · Drag orbit · Esc exit`);
}

// =========================================================
// Interactive Camera: OrbitControls + WASD Free-Fly + Cinema Tour
// =========================================================
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.enableZoom = true;
controls.zoomSpeed = 1.45;
controls.zoomToCursor = true;
controls.touches = {
  ONE: THREE.TOUCH.ROTATE,
  TWO: THREE.TOUCH.DOLLY_ROTATE,
};
controls.minDistance = 4.0;
controls.maxDistance = 210;
controls.minPolarAngle = 0.08;
controls.maxPolarAngle = Math.PI * 0.94;
controls.screenSpacePanning = true;
controls.target.set(0.0, 2.0, -1.0);
controls.update();

// Decoupled unclipped OrbitControls state (prevents feedback loop / tug-of-war with anti-clipping!)
const orbitDesiredPos = camera.position.clone();
function clearOrbitMomentum() {
  const prevDamp = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = prevDamp;
  orbitDesiredPos.copy(camera.position);
  physicsWorld?.resetCameraSpring();
}

// Instant intuitive wheel & laptop trackpad pinch-to-zoom (prevents browser page zoom on ctrl+wheel!)
function zoomByFactor(factor) {
  if (walkMode) return;
  if (followAnimalName) {
    followDist = THREE.MathUtils.clamp(followDist * factor, 1.8, 18.0);
    return;
  }
  if (tourActive) setTour(false);
  activeShotTransition = null;
  controls.enabled = true;
  const offset = orbitDesiredPos.clone().sub(controls.target);
  const nextDist = THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance);
  offset.setLength(nextDist);
  orbitDesiredPos.copy(controls.target).add(offset);
  camera.position.copy(orbitDesiredPos);
}

canvas.addEventListener('wheel', (e) => {
  if (walkMode) return;
  if (tourActive || activeShotTransition) {
    tourActive = false;
    btnTour.classList.remove('active');
    btnTour.textContent = 'Free Orbit';
    activeShotTransition = null;
    controls.enabled = true;
    clearOrbitMomentum();
  }
  // Trackpad pinch on desktop fires wheel with ctrlKey=true — prevent browser zoom & zoom scene smoothly!
  if (e.ctrlKey) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const pinchFactor = Math.exp(Math.max(-180, Math.min(180, e.deltaY)) * 0.003);
    zoomByFactor(pinchFactor);
  } else {
    // Crisp direct mouse wheel zoom (consistent across mice & trackpads!)
    e.preventDefault();
    e.stopImmediatePropagation();
    const wheelFactor = Math.exp(Math.max(-180, Math.min(180, e.deltaY)) * 0.0012);
    zoomByFactor(wheelFactor);
  }
}, { passive: false, capture: true });

const SHOTS = {
  hero:     { pos: [58.0, 29.0, 82.0],    target: [4.5, 4.0, -1.5] },
  falls:    { pos: [5.5, -2.5, 55.0],     target: [-1.5, -3.5, 22.0] },
  pavilion: { pos: [-26.0, 15.0, 12.5],   target: [-8.6, 7.2, -6.8] },
  bridge:   { pos: [29.5, 13.5, 28.5],    target: [28.0, 4.4, 1.4] },
  orchard:  { pos: [-62.0, 14.5, 22.0],   target: [-42.5, 3.6, 2.8] },
  outpost:  { pos: [14.0, 13.6, -56.5],   target: [-3.2, 6.75, -38.8] },
  skiff:    { pos: [-34.0, 10.5, 32.0],   target: [-19.5, 4.0, 16.5] },
  under:    { pos: [-36.0, -24.0, 40.0],  target: [-2.5, -14.0, 8.0] },
  canopy:   { pos: [34.0, 38.0, -38.0],   target: [-1.0, 4.2, -2.0] },
  campfire: { pos: [12.4, 5.4, 12.2],     target: [8.2, 3.1, 7.8] },
  tarn:     { pos: [4.2, 5.6, 7.5],       target: [-1.0, 2.2, 0.0] },
  crates:   { pos: [10.8, 5.4, 10.6],     target: [6.8, 3.2, 6.4] },
};

// Smooth seamless looping Catmull-Rom cinematic camera path touring the 2x floating archipelago
const tourPosCurve = new THREE.CatmullRomCurve3(
  [
    new THREE.Vector3(58.0, 28.5, 80.0),
    new THREE.Vector3(12.0, 6.5, 64.0),
    new THREE.Vector3(-34.0, 10.5, 36.0),
    new THREE.Vector3(-64.0, 15.5, 18.0),
    new THREE.Vector3(-44.0, 23.0, -32.0),
    new THREE.Vector3(16.0, 27.0, -62.0),
    new THREE.Vector3(62.0, 16.0, -20.0),
    new THREE.Vector3(56.0, 8.5, 35.0),
  ],
  true,
  'centripetal'
);
const tourTargetCurve = new THREE.CatmullRomCurve3(
  [
    new THREE.Vector3(-1.0, 2.5, -1.0),
    new THREE.Vector3(-1.5, -2.5, 17.5),
    new THREE.Vector3(-21.0, 3.6, 18.5),
    new THREE.Vector3(-42.5, 2.8, 2.8),
    new THREE.Vector3(-8.6, 6.2, -6.8),
    new THREE.Vector3(-3.2, 7.0, -38.8),
    new THREE.Vector3(28.0, 3.6, 1.4),
    new THREE.Vector3(24.0, -1.5, 22.0),
  ],
  true,
  'centripetal'
);

let isPlaying = true;
let tourActive = true;
let walkMode = false;
let walkYaw = -0.35;
let walkPitch = -0.08;
let driftEnabled = true;
let windStrength = 1.0;
let baseWindStrength = 1.0;
let timeOfDay = 0.34;
let tourProgress = 0;
let activeShotTransition = null;
const keysPressed = new Set();

// Dynamic lightweight Season & Weather presets affecting shaders, particles, audio & Rapier3D physics
const SEASON_ORDER = ['spring', 'summer', 'monsoon', 'winter', 'typhoon'];
const SEASONS = {
  spring:  { label: 'Spring',  rain: 0.0,  snow: 0.0,  storm: 0.0,  dryness: 0.0,  windBoost: 0.0, fogTint: null,     fogMul: 1.0,  sunMul: 1.0,  skyDesat: 0.0  },
  summer:  { label: 'Summer',  rain: 0.0,  snow: 0.0,  storm: 0.0,  dryness: 0.92, windBoost: 0.1, fogTint: 0xe3c28d, fogMul: 1.08, sunMul: 1.08, skyDesat: 0.05 },
  monsoon: { label: 'Monsoon', rain: 0.95, snow: 0.0,  storm: 0.12, dryness: 0.0,  windBoost: 0.7, fogTint: 0x6f8291, fogMul: 1.55, sunMul: 0.56, skyDesat: 0.52 },
  winter:  { label: 'Winter',  rain: 0.0,  snow: 0.95, storm: 0.0,  dryness: 0.0,  windBoost: 0.35, fogTint: 0xc8d8e8, fogMul: 1.38, sunMul: 0.82, skyDesat: 0.45 },
  typhoon: { label: 'Typhoon', rain: 0.65, snow: 0.0,  storm: 1.0,  dryness: 0.0,  windBoost: 2.2, fogTint: 0x4b463d, fogMul: 2.15, sunMul: 0.34, skyDesat: 0.68 },
};
let activeSeason = 'spring';
let autoCycleSeasons = true;
let autoCycleTime = true;
let seasonCycleTimer = 0;
let lightningFlash = 0;
let lightningCooldown = 3.8;
const weatherState = { rain: 0, snow: 0, storm: 0, dryness: 0, snowAccum: 0 };
const seasonFogColor = new THREE.Color();
const stormGrey = new THREE.Color(0x525d6b);

// Keyframed time-of-day atmospheric color stops (#6 Lower the Sun + #12 Warm/Cool Contrast!)
const TOD_STOPS = [
  { t: 0.00, label: 'Night',  sunElev: -0.25, sunAz: -0.8, zenith: 0x050f26, horizon: 0x152f59, bottom: 0x081329, sun: 0x82b4ff, sunInt: 0.62, hemi: 0.52, night: 0.96, exp: 1.12, fog: 0x102240 },
  { t: 0.14, label: 'Dawn',   sunElev: 0.17,  sunAz: 0.95, zenith: 0x214780, horizon: 0xf4a072, bottom: 0x283654, sun: 0xffb87e, sunInt: 2.55, hemi: 0.80, night: 0.28, exp: 1.06, fog: 0xdda180 },
  { t: 0.34, label: 'Golden', sunElev: 0.24,  sunAz: 0.72, zenith: 0x1a5096, horizon: 0xf0be82, bottom: 0x293f5a, sun: 0xffd592, sunInt: 3.35, hemi: 0.94, night: 0.0,  exp: 1.05, fog: 0xe2bc8e },
  { t: 0.50, label: 'Noon',   sunElev: 0.82,  sunAz: 0.18, zenith: 0x1a68be, horizon: 0xc2dcf2, bottom: 0x456b94, sun: 0xfff5e0, sunInt: 3.35, hemi: 1.1,  night: 0.0,  exp: 0.98, fog: 0xbcd6ee },
  { t: 0.64, label: 'Dusk',   sunElev: 0.14,  sunAz: -0.92, zenith: 0x1c2c68, horizon: 0xf07850, bottom: 0x1e203d, sun: 0xff9458, sunInt: 2.45, hemi: 0.70, night: 0.36, exp: 1.08, fog: 0xcf7758 },
  { t: 0.84, label: 'Night',  sunElev: -0.22, sunAz: -0.85, zenith: 0x050e24, horizon: 0x142c54, bottom: 0x071226, sun: 0x82b4ff, sunInt: 0.68, hemi: 0.54, night: 0.95, exp: 1.15, fog: 0x0f203d },
  { t: 1.00, label: 'Night',  sunElev: -0.25, sunAz: -0.8, zenith: 0x050f26, horizon: 0x152f59, bottom: 0x081329, sun: 0x82b4ff, sunInt: 0.62, hemi: 0.52, night: 0.96, exp: 1.12, fog: 0x102240 },
];

const cA = new THREE.Color();
const cB = new THREE.Color();
const cWhite = new THREE.Color(0xffffff);
const cFlashFog = new THREE.Color(0xcbdfff);
const cFlashHorizon = new THREE.Color(0xc8dcff);
const _sunDirTmp = new THREE.Vector3();
const _lightDirTmp = new THREE.Vector3();
const timeReadoutEl = document.querySelector('#time-readout');
let lastTimeLabel = '';
let lastAtmoSig = '';

function applyTimeOfDay(t) {
  let s0 = TOD_STOPS[0];
  let s1 = TOD_STOPS[TOD_STOPS.length - 1];
  for (let i = 0; i < TOD_STOPS.length - 1; i++) {
    if (t >= TOD_STOPS[i].t && t <= TOD_STOPS[i + 1].t) {
      s0 = TOD_STOPS[i];
      s1 = TOD_STOPS[i + 1];
      break;
    }
  }
  const f = (t - s0.t) / Math.max(s1.t - s0.t, 1e-4);

  const elev = THREE.MathUtils.lerp(s0.sunElev, s1.sunElev, f);
  const az = THREE.MathUtils.lerp(s0.sunAz, s1.sunAz, f);
  _sunDirTmp.set(Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev)).normalize();
  sharedUniforms.uSunDir.value.copy(_sunDirTmp);

  // Align directional shadow caster EXACTLY with the visible sky sun (day/dawn/dusk) or moon (night)!
  // Never flip X/Z during low sun angles — shadows must always fall straight away from the light in the sky.
  if (_sunDirTmp.y >= 0.0) {
    _lightDirTmp.copy(_sunDirTmp);
    if (_lightDirTmp.y < 0.16) {
      _lightDirTmp.y = 0.16;
      _lightDirTmp.normalize();
    }
  } else {
    // Exact same moonDir vector used in createSkyMaterial (shaders.js)
    _lightDirTmp.set(
      -_sunDirTmp.x * 0.8,
      Math.max(0.32, -_sunDirTmp.y * 0.85 + 0.28),
      -_sunDirTmp.z * 0.8
    ).normalize();
  }
  sunLight.position.copy(_lightDirTmp).multiplyScalar(32);

  sharedUniforms.uZenithColor.value.copy(cA.setHex(s0.zenith)).lerp(cB.setHex(s1.zenith), f);
  sharedUniforms.uHorizonColor.value.copy(cA.setHex(s0.horizon)).lerp(cB.setHex(s1.horizon), f);
  sharedUniforms.uBottomColor.value.copy(cA.setHex(s0.bottom)).lerp(cB.setHex(s1.bottom), f);
  sharedUniforms.uSunColor.value.copy(cA.setHex(s0.sun)).lerp(cB.setHex(s1.sun), f);
  sharedUniforms.uNightFactor.value = THREE.MathUtils.lerp(s0.night, s1.night, f);

  sunLight.color.copy(sharedUniforms.uSunColor.value);
  sunLight.intensity = THREE.MathUtils.lerp(s0.sunInt, s1.sunInt, f);
  hemiLight.intensity = THREE.MathUtils.lerp(s0.hemi, s1.hemi, f);
  hemiLight.color.copy(sharedUniforms.uZenithColor.value).lerp(cWhite, 0.35);
  scene.fog.color.copy(cA.setHex(s0.fog)).lerp(cB.setHex(s1.fog), f);
  renderer.toneMappingExposure = THREE.MathUtils.lerp(s0.exp, s1.exp, f);

  const nf = sharedUniforms.uNightFactor.value;
  // #12 Mix Warm and Cold: cool sapphire night sky fill vs rich warm campfire & lantern keys
  hemiLight.groundColor.setHex(0x5c4832).lerp(cA.setHex(0x1b2c4a), nf * 0.85);
  rimLight.color.setHex(0x6ea6f0).lerp(cA.setHex(0x5d8ee6), nf);
  rimLight.intensity = THREE.MathUtils.lerp(0.68, 1.05, nf);
  arch.porchLight.intensity = THREE.MathUtils.lerp(1.6, 5.2, nf);
  arch.beaconLight.intensity = THREE.MathUtils.lerp(1.8, 7.0, nf);
  if (arch.gazeboLight) arch.gazeboLight.intensity = THREE.MathUtils.lerp(1.4, 6.0, nf);
  if (arch.campfireLight) arch.campfireLight.intensity = THREE.MathUtils.lerp(3.2, 6.8, nf);
  bloomPass.strength = THREE.MathUtils.lerp(0.22, 0.34, nf);

  const nextLabel = f < 0.5 ? s0.label : s1.label;
  if (timeReadoutEl && nextLabel !== lastTimeLabel) {
    lastTimeLabel = nextLabel;
    timeReadoutEl.textContent = nextLabel;
  }

  // Layer active season atmosphere (overcast monsoon, cool winter mist, dark typhoon dust storm + lightning flash!)
  const sp = SEASONS[activeSeason];
  const blendAmt = Math.max(weatherState.rain, weatherState.snow, weatherState.storm, weatherState.dryness * 0.55);
  if (sp.fogTint && blendAmt > 0.01) {
    seasonFogColor.setHex(sp.fogTint);
    scene.fog.color.lerp(seasonFogColor, Math.min(0.86, blendAmt * 0.82));
    sharedUniforms.uZenithColor.value.lerp(stormGrey, sp.skyDesat * blendAmt * 0.72);
    sharedUniforms.uHorizonColor.value.lerp(seasonFogColor, sp.skyDesat * blendAmt * 0.78);
    sharedUniforms.uBottomColor.value.lerp(seasonFogColor, sp.skyDesat * blendAmt * 0.55);
  }
  scene.fog.density = 0.0042 * THREE.MathUtils.lerp(1.0, sp.fogMul, Math.min(1, blendAmt));
  sunLight.intensity = sunLight.intensity * THREE.MathUtils.lerp(1.0, sp.sunMul, Math.min(1, blendAmt)) + lightningFlash * 4.2;
  if (lightningFlash > 0.05) {
    scene.fog.color.lerp(cFlashFog, lightningFlash * 0.32);
    sharedUniforms.uHorizonColor.value.lerp(cFlashHorizon, lightningFlash * 0.25);
  }
  // Shadow map refreshed at 10 Hz via shadowTimer in render loop (stops 60 Hz shadow stalls!)
}

applyTimeOfDay(timeOfDay);

// =========================================================
// HUD Controls & Toast Notifications
// =========================================================
const btnPlay = document.querySelector('#btn-play');
const btnTour = document.querySelector('#btn-tour');
const btnPanel = document.querySelector('#btn-panel');
const btnRecord = document.querySelector('#btn-record');
const controlPanel = document.querySelector('#control-panel');
const timeSlider = document.querySelector('#time-slider');
const windSlider = document.querySelector('#wind-slider');
const windReadout = document.querySelector('#wind-readout');
const driftToggle = document.querySelector('#drift-toggle');
const statusToast = document.querySelector('#status-toast');
let toastTimer = null;

function showToast(msg) {
  statusToast.textContent = msg;
  statusToast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => statusToast.classList.remove('show'), 2400);
}

function setTour(on) {
  if (on && followAnimalName) setFollowAnimal(null, true);
  tourActive = on;
  btnTour.classList.toggle('active', on);
  btnTour.textContent = on ? 'Cinema Tour' : 'Free Orbit';
  if (on) {
    activeShotTransition = null;
  } else {
    clearOrbitMomentum();
  }
}

function jumpToShot(name) {
  const shot = SHOTS[name];
  if (!shot) return;
  if (followAnimalName) setFollowAnimal(null, true);
  if (walkMode) setWalkMode(false);
  tourActive = false;
  btnTour.classList.remove('active');
  btnTour.textContent = 'Free Orbit';
  controls.enabled = false;
  activeShotTransition = {
    startPos: camera.position.clone(),
    endPos: new THREE.Vector3(...shot.pos),
    startTarget: controls.target.clone(),
    endTarget: new THREE.Vector3(...shot.target),
    t: 0,
    dur: 1.05,
  };
  document.querySelectorAll('#shot-buttons .chip').forEach((el) => {
    el.classList.toggle('active', el.dataset.shot === name);
  });
}

btnPlay.addEventListener('click', () => {
  isPlaying = !isPlaying;
  btnPlay.classList.toggle('active', isPlaying);
  btnPlay.textContent = isPlaying ? 'Pause' : 'Play';
  showToast(isPlaying ? 'Animation resumed' : 'Animation paused');
});

btnTour.addEventListener('click', () => {
  setTour(!tourActive);
  showToast(tourActive ? 'Cinematic camera tour active' : 'Free movement enabled — drag or WASD');
});

btnPanel.addEventListener('click', () => {
  controlPanel.classList.toggle('collapsed');
});

document.querySelectorAll('#shot-buttons .chip').forEach((btn) => {
  btn.addEventListener('click', () => jumpToShot(btn.dataset.shot));
});
document.querySelectorAll('#animal-follow-buttons .chip').forEach((btn) => {
  btn.addEventListener('click', () => setFollowAnimal(btn.dataset.animal));
});
document.querySelector('#btn-follow-exit')?.addEventListener('click', () => setFollowAnimal(null));
btnFollowControl?.addEventListener('click', () => setControlAnimalMode(!controlAnimalMode));
document.querySelectorAll('#animal-action-bar .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!followAnimalName) return;
    const res = wildlife.triggerAction(followAnimalName, btn.dataset.aact, weatherState);
    if (res?.msg) showToast(res.msg);
  });
});

timeSlider.addEventListener('input', (e) => {
  timeOfDay = parseFloat(e.target.value);
  applyTimeOfDay(timeOfDay);
  document.querySelectorAll('#time-presets .chip').forEach((el) => el.classList.remove('active'));
});

document.querySelectorAll('#time-presets .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    timeOfDay = parseFloat(btn.dataset.time);
    timeSlider.value = String(timeOfDay);
    applyTimeOfDay(timeOfDay);
    document.querySelectorAll('#time-presets .chip').forEach((el) => el.classList.toggle('active', el === btn));
  });
});

windSlider.addEventListener('input', (e) => {
  baseWindStrength = parseFloat(e.target.value);
  windStrength = baseWindStrength + SEASONS[activeSeason].windBoost;
  sharedUniforms.uWind.value = windStrength;
  windReadout.textContent = `${windStrength.toFixed(1)}x`;
});

const seasonReadout = document.querySelector('#season-readout');
function setSeason(name, instant = false) {
  if (!SEASONS[name]) return;
  activeSeason = name;
  seasonCycleTimer = 0;
  if (seasonReadout) seasonReadout.textContent = SEASONS[name].label;
  document.querySelectorAll('#season-buttons .chip').forEach((el) => {
    el.classList.toggle('active', el.dataset.season === name);
  });
  if (instant) {
    const p = SEASONS[name];
    weatherState.rain = p.rain;
    weatherState.snow = p.snow;
    weatherState.storm = p.storm;
    weatherState.dryness = p.dryness;
    weatherState.snowAccum = name === 'winter' ? 0.92 : 0.0;
    sharedUniforms.uRain.value = weatherState.rain;
    sharedUniforms.uSnowAccum.value = weatherState.snowAccum;
    sharedUniforms.uStorm.value = weatherState.storm;
    sharedUniforms.uDryness.value = weatherState.dryness;
    windStrength = baseWindStrength + p.windBoost;
    sharedUniforms.uWind.value = windStrength;
    if (windReadout) windReadout.textContent = `${windStrength.toFixed(1)}x`;
    applyTimeOfDay(timeOfDay);
  }
  showToast(`Season: ${SEASONS[name].label}`);
}

document.querySelectorAll('#season-buttons .chip').forEach((btn) => {
  btn.addEventListener('click', () => setSeason(btn.dataset.season, false));
});
document.querySelector('#season-auto')?.addEventListener('change', (e) => {
  autoCycleSeasons = e.target.checked;
  seasonCycleTimer = 0;
  showToast(autoCycleSeasons ? 'Auto season cycle enabled' : 'Auto season cycle paused');
});
document.querySelector('#time-auto')?.addEventListener('change', (e) => {
  autoCycleTime = e.target.checked;
  showToast(autoCycleTime ? 'Auto time-of-day cycle enabled' : 'Time of day paused');
});

driftToggle.addEventListener('change', (e) => {
  driftEnabled = e.target.checked;
});

// Physics action HUD controls
document.querySelector('#btn-crate')?.addEventListener('click', () => {
  if (!physicsWorld) return showToast('Physics still initializing…');
  physicsWorld.dropRandom('crate');
  elements.syncDynamicBodies(physicsWorld.bodies);
  showToast('Dropped wooden crate');
});
document.querySelector('#btn-orb')?.addEventListener('click', () => {
  if (!physicsWorld) return showToast('Physics still initializing…');
  physicsWorld.dropRandom('orb');
  elements.syncDynamicBodies(physicsWorld.bodies);
  showToast('Dropped glowing solstice orb');
});
const btnAudio = document.querySelector('#btn-audio');
const audioReadout = document.querySelector('#audio-readout');
function toggleAudio(forceState, silent = false) {
  const next = typeof forceState === 'boolean' ? forceState : !audio.isEnabled();
  audio.setEnabled(next);
  btnAudio?.classList.toggle('active', next);
  if (btnAudio) btnAudio.textContent = next ? 'Sound On' : 'Sound Off';
  if (audioReadout) audioReadout.textContent = next ? (audio.isRunning() ? 'HRTF Active' : 'Tap for Sound') : 'Muted';
  if (!silent) showToast(next ? '3D HRTF Spatial Audio & BGM enabled (best on headphones)' : 'Audio muted');
}
btnAudio?.addEventListener('click', () => toggleAudio());
// Enable spatial audio by default and unlock cleanly on ANY cross-browser user gesture (+ tab visibility return!)
toggleAudio(true, true);
function unlockAudioGesture() { audio.resumeIfNeeded(); }
for (const ev of ['pointerdown', 'pointerup', 'click', 'keydown', 'touchstart']) {
  window.addEventListener(ev, unlockAudioGesture, { passive: true });
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && audio.isEnabled()) audio.resumeIfNeeded();
});
document.querySelectorAll('.chip, .pill-btn').forEach((el) => {
  if (el.id !== 'btn-audio') el.addEventListener('click', () => audio.playUIClick?.());
});
for (const bus of ['master', 'music', 'ambience', 'sfx']) {
  document.querySelector(`#vol-${bus}`)?.addEventListener('input', (e) => {
    audio.setBusVolume(bus, parseFloat(e.target.value));
  });
}

// @gognaa #3 Combo Meter + #6 Synergy + #20 Systems That Collide (lightweight Elemental Chain Tracker!)
let elemChain = 0;
let elemChainTimer = 0;
let lastElemAction = '';
function recordElemChain(kind, label) {
  const fresh = elemChainTimer > 0 && lastElemAction && lastElemAction !== kind;
  elemChain = fresh ? Math.min(6, elemChain + 1) : 1;
  elemChainTimer = 6.0;
  lastElemAction = kind;
  if (elemChain >= 2) {
    audio.playChainChime?.(elemChain);
    showToast(`Chain ×${elemChain} · ${label}`);
    if (elemChain >= 3) {
      elements.triggerWindPluck(18);
    }
  } else {
    showToast(label);
  }
}

document.querySelector('#btn-gust')?.addEventListener('click', () => {
  if (!physicsWorld) return showToast('Physics still initializing…');
  physicsWorld.applyWindGust();
  elements.triggerWindPluck(32);
  const fanned = elements.fanActiveFires ? elements.fanActiveFires(1.0) : 0;
  audio.playWindGust();
  if (fanned > 0) recordElemChain('wind', `Wind fanned ${fanned} fire(s) downwind!`);
  else showToast('Wind gust! Petals plucked & carried downwind');
});
document.querySelector('#btn-ignite')?.addEventListener('click', () => {
  const hit = elements.igniteNearest();
  if (hit) recordElemChain('fire', `Ignited ${hit}! Rising heat & sparks spread downwind`);
  else showToast('No dry flammable props left');
});
document.querySelector('#btn-splash')?.addEventListener('click', () => {
  const res = elements.splashWater();
  if (res.sprouted > 0) recordElemChain('water', `Rain awakened ${res.sprouted} stump(s) & washed ash clean!`);
  else if (res.extinguished > 0) recordElemChain('steam', `Steam! Doused ${res.extinguished} fire(s) & watered trees`);
  else showToast('Watered biome (regrowth & soil healing boosted)');
});
document.querySelector('#btn-elem-reset')?.addEventListener('click', () => {
  elements.resetAll();
  showToast('Restored burned wood & dried props');
});
document.querySelector('#btn-reset-props')?.addEventListener('click', () => {
  if (!physicsWorld) return;
  physicsWorld.resetProps();
  showToast('Physics props reset');
});
document.querySelector('#lowg-toggle')?.addEventListener('change', (e) => {
  if (!physicsWorld) return;
  physicsWorld.setLowGravity(e.target.checked);
  showToast(e.target.checked ? 'Low-G sky float enabled' : 'Normal gravity restored');
});

const btnWalk = document.querySelector('#btn-walk');

function setWalkMode(on) {
  if (on && !physicsWorld) {
    showToast('Physics still loading…');
    return;
  }
  if (on && followAnimalName) setFollowAnimal(null, true);
  walkMode = on;
  btnWalk?.classList.toggle('active', on);
  if (on) {
    setTour(false);
    activeShotTransition = null;
    controls.enabled = false;
    // Sync walk look angle seamlessly from current camera forward direction
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    walkYaw = Math.atan2(-fwd.x, -fwd.z);
    walkPitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(fwd.y, -0.95, 0.95)), -1.0, 1.0);
    physicsWorld.player.pos.copy(physicsWorld.player.spawn);
    physicsWorld.player.velY = 0;
    showToast('Walk Mode: WASD move · Drag look · Space jump · V exit');
  } else {
    // Sync OrbitControls target forward from current view so exiting Walk Mode never jumps
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    controls.target.copy(camera.position).addScaledVector(fwd, 12.0);
    controls.enabled = true;
    clearOrbitMomentum();
    showToast('Orbit / Free-Fly Mode');
  }
}

btnWalk?.addEventListener('click', () => setWalkMode(!walkMode));

// Mouse-drag look support when in Walk Mode
let walkDragging = false;
let walkLastX = 0, walkLastY = 0;
canvas.addEventListener('pointerdown', (e) => {
  downXY = [e.clientX, e.clientY];
  if (walkMode) {
    walkDragging = true;
    walkLastX = e.clientX;
    walkLastY = e.clientY;
  } else if (followAnimalName) {
    followDragging = true;
    followLastX = e.clientX;
    followLastY = e.clientY;
  }
});
window.addEventListener('pointermove', (e) => {
  if (walkMode && walkDragging) {
    walkYaw -= (e.clientX - walkLastX) * 0.0045;
    walkPitch = THREE.MathUtils.clamp(walkPitch - (e.clientY - walkLastY) * 0.004, -1.1, 1.1);
    walkLastX = e.clientX;
    walkLastY = e.clientY;
  } else if (followAnimalName && followDragging) {
    const dyaw = (e.clientX - followLastX) * 0.006;
    if (controlAnimalMode) followCamYaw -= dyaw;
    else followYawOffset -= dyaw;
    followPitchOffset = THREE.MathUtils.clamp(followPitchOffset + (e.clientY - followLastY) * 0.0045, 0.06, 1.15);
    followLastX = e.clientX;
    followLastY = e.clientY;
  }
});
window.addEventListener('pointerup', () => { walkDragging = false; followDragging = false; });

// Click any dynamic crate, barrel, orb, or boulder to toss it physically!
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
let downXY = null;
canvas.addEventListener('pointerup', (e) => {
  if (!physicsWorld || !downXY) return;
  const dist = Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]);
  if (dist > 6) return; // ignore orbit drags
  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  if (physicsWorld.tryImpulseAtRaycast(raycaster)) {
    showToast('Tossed prop!');
  }
});

// Disengage Cinema Tour automatically when user drags or scrolls
controls.addEventListener('start', () => {
  if (tourActive) {
    setTour(false);
    showToast('Free movement enabled');
  }
  activeShotTransition = null;
});

// =========================================================
// Built-In WebM Video Recording (canvas.captureStream + MediaRecorder)
// =========================================================
let mediaRecorder = null;
let recordedChunks = [];

btnRecord.addEventListener('click', () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    return;
  }
  if (!canvas.captureStream || typeof MediaRecorder === 'undefined') {
    showToast('Video recording is not supported in this browser');
    return;
  }
  const stream = canvas.captureStream(60);
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) =>
    MediaRecorder.isTypeSupported(m)
  );
  recordedChunks = [];
  mediaRecorder = new MediaRecorder(stream, {
    mimeType: mime || undefined,
    videoBitsPerSecond: 10_000_000,
  });
  mediaRecorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
  };
  mediaRecorder.onstop = () => {
    const blob = new Blob(recordedChunks, { type: mime || 'video/webm' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `solstice-terrace-${Date.now()}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    btnRecord.classList.remove('recording');
    btnRecord.textContent = 'Record Video';
    showToast('Saved WebM video download');
  };
  mediaRecorder.start();
  btnRecord.classList.add('recording');
  btnRecord.textContent = 'Stop Rec';
  showToast('Recording video… click again to save');
});

// Keyboard shortcuts for smooth flying & director control
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  keysPressed.add(k);
  if (k === 'enter' && followAnimalName) {
    e.preventDefault();
    setControlAnimalMode(!controlAnimalMode);
    return;
  }
  if (controlAnimalMode && followAnimalName) {
    if (k === 'escape') { setFollowAnimal(null); return; }
    if (k === 'e') { const res = wildlife.triggerAction(followAnimalName, 'dig', weatherState); if (res?.msg) showToast(res.msg); return; }
    if (k === 'q') { const res = wildlife.triggerAction(followAnimalName, 'sit', weatherState); if (res?.msg) showToast(res.msg); return; }
    if (k === 'z') { const res = wildlife.triggerAction(followAnimalName, 'sleep', weatherState); if (res?.msg) showToast(res.msg); return; }
    if (k === 'x') { const res = wildlife.triggerAction(followAnimalName, 'sniff', weatherState); if (res?.msg) showToast(res.msg); return; }
    if (k === 'r') { const res = wildlife.triggerAction(followAnimalName, 'call', weatherState); if (res?.msg) showToast(res.msg); return; }
    if (k === ' ') { e.preventDefault(); const res = wildlife.triggerAction(followAnimalName, 'jump', weatherState); if (res?.msg) showToast(res.msg); return; }
  }
  if (k === ' ') {
    if (!walkMode) {
      e.preventDefault();
      btnPlay.click();
    } else {
      e.preventDefault();
    }
  } else if (k === 'm') {
    toggleAudio();
  } else if (k === 'v') {
    setWalkMode(!walkMode);
  } else if (k === 'c') {
    btnTour.click();
  } else if (k === 'r') {
    jumpToShot('hero');
  } else if (k === 'h') {
    document.body.classList.toggle('hud-hidden');
  } else if (k === 'escape' && followAnimalName) {
    setFollowAnimal(null);
  } else if (k === '0') {
    const idx = followAnimalName ? (ANIMAL_ORDER.indexOf(followAnimalName) + 1) % ANIMAL_ORDER.length : 0;
    setFollowAnimal(ANIMAL_ORDER[idx]);
  } else if (k === '1') jumpToShot('hero');
  else if (k === '2') jumpToShot('falls');
  else if (k === '3') jumpToShot('pavilion');
  else if (k === '4') jumpToShot('bridge');
  else if (k === '5') jumpToShot('orchard');
  else if (k === '6') jumpToShot('outpost');
  else if (k === '7') jumpToShot('skiff');
  else if (k === '8') jumpToShot('under');
  else if (k === '9') jumpToShot('canopy');
  else if (k === 'b' && physicsWorld) { physicsWorld.dropRandom('crate'); elements.syncDynamicBodies(physicsWorld.bodies); }
  else if (k === 'o' && physicsWorld) { physicsWorld.dropRandom('orb'); elements.syncDynamicBodies(physicsWorld.bodies); }
  else if (k === 'g' && physicsWorld) { physicsWorld.applyWindGust(); elements.triggerWindPluck(32); audio.playWindGust(); showToast('Wind gust!'); }
  else if (k === 'f') { const h = elements.igniteNearest(); showToast(h ? `Ignited ${h}!` : 'Nothing dry to ignite'); }
  else if (k === 'u') { const r = elements.splashWater(); showToast(r.sprouted > 0 ? `Sprouted ${r.sprouted} tree(s)!` : r.extinguished > 0 ? `Doused ${r.extinguished} fire(s)` : 'Watered biome'); }
  else if (k === 'p' && physicsWorld) { physicsWorld.resetProps(); showToast('Props reset'); }
  else if (k === '=' || k === '+') zoomByFactor(0.84);
  else if (k === '-' || k === '_') zoomByFactor(1.19);
});
window.addEventListener('keyup', (e) => keysPressed.delete(e.key.toLowerCase()));

function applyFreeFly(dt) {
  const moveKeys = ['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'];
  if (!moveKeys.some((k) => keysPressed.has(k))) return;

  if (tourActive) setTour(false);
  activeShotTransition = null;

  const speed = (keysPressed.has('shift') ? 22 : 10) * dt;
  const fwd = new THREE.Vector3();
  camera.getWorldDirection(fwd);
  const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
  const move = new THREE.Vector3();

  if (keysPressed.has('w') || keysPressed.has('arrowup')) move.addScaledVector(fwd, speed);
  if (keysPressed.has('s') || keysPressed.has('arrowdown')) move.addScaledVector(fwd, -speed);
  if (keysPressed.has('d') || keysPressed.has('arrowright')) move.addScaledVector(right, speed);
  if (keysPressed.has('a') || keysPressed.has('arrowleft')) move.addScaledVector(right, -speed);
  if (keysPressed.has('e')) move.y += speed;
  if (keysPressed.has('q')) move.y -= speed;

  // Sliding collision check in island-local space so free-fly never enters rock, walls, or terrain
  if (physicsWorld) {
    islandRoot.updateMatrixWorld();
    const curLocal = islandRoot.worldToLocal(orbitDesiredPos.clone());
    const nextLocal = islandRoot.worldToLocal(orbitDesiredPos.clone().add(move));
    const safeDeltaLocal = physicsWorld.resolveFreeFlyMoveLocal(curLocal, nextLocal.sub(curLocal), 0.72);
    const safeNextWorld = islandRoot.localToWorld(curLocal.clone().add(safeDeltaLocal));
    const appliedMove = safeNextWorld.sub(orbitDesiredPos);
    orbitDesiredPos.add(appliedMove);
    camera.position.copy(orbitDesiredPos);
    controls.target.add(appliedMove);
  } else {
    orbitDesiredPos.add(move);
    camera.position.copy(orbitDesiredPos);
    controls.target.add(move);
  }
}

// =========================================================
// Main Render Loop (using THREE.Timer — modern r186 API)
// =========================================================
let lastTimeMs = null;
let elapsed = 0;
let stepDistAccum = 0;
let lastFootPos = new THREE.Vector3();
let wasOnGround = true;
const _audioFwd = new THREE.Vector3();
const _audioUp = new THREE.Vector3(0, 1, 0);
const _localWindmill = new THREE.Vector3(-8.6, 7.2, -6.8);
const _localNorthFalls = new THREE.Vector3(islandOffsets.north.x, islandOffsets.north.y - 0.5, islandOffsets.north.z + 10.6);
const _localTarn = new THREE.Vector3(-0.8, 1.7, 0.0);
const _localBell = new THREE.Vector3(islandOffsets.north.x, islandOffsets.north.y + 4.5, islandOffsets.north.z - 0.25);
const _localShrine = new THREE.Vector3(islandOffsets.east.x, islandOffsets.east.y + 3.8, islandOffsets.east.z);
const _camOriginL = new THREE.Vector3();
const _camDesiredL = new THREE.Vector3();
const _camSafeW = new THREE.Vector3();
const _wMainFalls = new THREE.Vector3();
const _wNorthFalls = new THREE.Vector3();
const _wTarn = new THREE.Vector3();
const _wCampfire = new THREE.Vector3();
const _wWindmill = new THREE.Vector3();
const _wBell = new THREE.Vector3();
const _wShrine = new THREE.Vector3();
const _audioPositions = {
  mainFalls: _wMainFalls,
  northFalls: _wNorthFalls,
  tarn: _wTarn,
  campfire: _wCampfire,
  windmill: _wWindmill,
  bell: _wBell,
  shrine: _wShrine,
};
const _birdWorldPool = [];
const perfReadoutEl = document.querySelector('#perf-readout');
let shadowTimer = 0;
let perfAccum = 0;
let perfFrames = 0;
let perfCooldown = 1.2;

// Expose tiny debug handle for deterministic Playwright verification
window.__ISLAND_DEBUG__ = {
  setShot(name) {
    const s = SHOTS[name];
    if (!s) return;
    tourActive = false;
    btnTour.classList.remove('active');
    btnTour.textContent = 'Free Orbit';
    activeShotTransition = null;
    controls.enabled = true;
    camera.position.set(...s.pos);
    controls.target.set(...s.target);
    clearOrbitMomentum();
  },
  setCamera(pos, target) {
    tourActive = false;
    btnTour.classList.remove('active');
    btnTour.textContent = 'Free Orbit';
    activeShotTransition = null;
    controls.enabled = true;
    camera.position.set(...pos);
    controls.target.set(...target);
    clearOrbitMomentum();
  },
  getCamera() {
    return {
      pos: [camera.position.x, camera.position.y, camera.position.z],
      orbit: [orbitDesiredPos.x, orbitDesiredPos.y, orbitDesiredPos.z],
      target: [controls.target.x, controls.target.y, controls.target.z],
      tourActive,
      transition: Boolean(activeShotTransition),
    };
  },
  setTime(val) {
    timeOfDay = val;
    timeSlider.value = String(val);
    applyTimeOfDay(val);
  },
  setHudHidden(flag) {
    document.body.classList.toggle('hud-hidden', flag);
  },
  togglePanel(collapsed) {
    controlPanel.classList.toggle('collapsed', collapsed);
  },
  setSeason(name, instantSnow = true) {
    setSeason(name, instantSnow);
  },
  setAutoCycles(seasonOn, timeOn) {
    autoCycleSeasons = Boolean(seasonOn);
    autoCycleTime = Boolean(timeOn);
    const sEl = document.querySelector('#season-auto');
    const tEl = document.querySelector('#time-auto');
    if (sEl) sEl.checked = autoCycleSeasons;
    if (tEl) tEl.checked = autoCycleTime;
  },
  getState() {
    return { activeSeason, ...weatherState, bodies: physicsWorld?.bodies?.length ?? 0 };
  },
  auditGrounding() {
    return physicsWorld ? physicsWorld.enforceRulesOfNature(groundableProps) : null;
  },
  ignite(preferKind) {
    return elements.igniteNearest(preferKind);
  },
  finishBurn() {
    return elements.finishBurn();
  },
  setRegrowStage(p) {
    return elements.setRegrowStage(p);
  },
  splashWater() {
    return elements.splashWater();
  },
  pluckPetals() {
    elements.triggerWindPluck(42);
  },
  getElemStats() {
    return elements.getStats();
  },
  getAnimals() {
    return wildlife.animals.map((a) => ({
      name: a.name,
      species: a.species,
      state: a.state,
      sheltered: Boolean(a.sheltered),
      shelterKind: a.shelterKind ?? null,
      clip: a.activeClip ?? null,
      pos: [Math.round(a.pos.x * 10) / 10, Math.round(a.pos.y * 10) / 10, Math.round(a.pos.z * 10) / 10],
    }));
  },
  setFollowAnimal(name, yawOff = null, dist = null) {
    setFollowAnimal(name, true);
    if (yawOff !== null) followYawOffset = yawOff;
    if (dist !== null) followDist = dist;
  },
  setAnimalState(name, stateName, dur = 12.0) {
    return wildlife.setAnimalState(name, stateName, dur);
  },
  getFollowState() {
    const a = followAnimalName ? wildlife.getAnimalByName(followAnimalName) : null;
    return a ? { name: a.name, label: a.label, state: a.state, dist: followDist } : null;
  },
  getDugHoles() {
    return wildlife.getDugHoles();
  },
  setControlAnimal(on) {
    setControlAnimalMode(on, true);
  },
  triggerAnimalAction(actionName) {
    return followAnimalName ? wildlife.triggerAction(followAnimalName, actionName, weatherState) : null;
  },
};

function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloomPass.setSize(Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5)));
  lensPass.uniforms.uTexel.value.set(1 / Math.max(1, w), 1 / Math.max(1, h));
}
window.addEventListener('resize', onResize);
const _prevCamPos = new THREE.Vector3().copy(camera.position);
let _lensSpeedSmooth = 0;
// #3 Decaying Screen Shake (zero camera drift: removed at frame start, re-applied strictly before render!)
let camTrauma = 0;
const _shakeOffset = new THREE.Vector3();
const _shakeRight = new THREE.Vector3();
const _shakeUp = new THREE.Vector3();
const _followDeadPos = new THREE.Vector3();
let _followDeadInit = false;
function addScreenShake(amount, worldPos = null) {
  let atten = 1.0;
  if (worldPos) {
    const d = camera.position.distanceTo(worldPos);
    atten = Math.max(0, 1.0 - d / 44.0);
    atten = atten * atten;
  }
  camTrauma = Math.min(1.0, camTrauma + amount * atten);
}

let firstFrame = true;
renderer.setAnimationLoop((now) => {
  if (_shakeOffset.lengthSq() > 0) {
    camera.position.sub(_shakeOffset);
    _shakeOffset.set(0, 0, 0);
  }
  if (lastTimeMs === null) lastTimeMs = now;
  const deltaSec = (now - lastTimeMs) * 0.001;
  lastTimeMs = now;
  const rawDt = Number.isFinite(deltaSec) ? Math.min(Math.max(deltaSec, 0), 0.05) : 0.016;
  const dt = isPlaying ? rawDt : 0;
  elapsed += dt;

  sharedUniforms.uTime.value = elapsed;

  // Smoothly blend active season weather + gradual snow buildup/melt + typhoon lightning
  if (autoCycleTime && isPlaying) {
    timeOfDay = (timeOfDay + dt * 0.0085) % 1.0; // full Dawn->Golden->Dusk->Night->Dawn loop in ~118s!
    timeSlider.value = String(timeOfDay);
  }
  if (autoCycleSeasons && isPlaying) {
    seasonCycleTimer += dt;
    if (seasonCycleTimer > 22.0) {
      const idx = (SEASON_ORDER.indexOf(activeSeason) + 1) % SEASON_ORDER.length;
      setSeason(SEASON_ORDER[idx], false);
    }
  }
  const targetSeason = SEASONS[activeSeason];
  const wLerp = 1 - Math.exp(-rawDt * 0.9);
  weatherState.rain = THREE.MathUtils.lerp(weatherState.rain, targetSeason.rain, wLerp);
  weatherState.snow = THREE.MathUtils.lerp(weatherState.snow, targetSeason.snow, wLerp);
  weatherState.storm = THREE.MathUtils.lerp(weatherState.storm, targetSeason.storm, wLerp);
  weatherState.dryness = THREE.MathUtils.lerp(weatherState.dryness, targetSeason.dryness, wLerp);
  // Realistic gradual snow accumulation on roofs/bridges/trees/ground (melts slowly in other seasons)
  if (weatherState.snow > 0.2) {
    weatherState.snowAccum = Math.min(1.0, weatherState.snowAccum + rawDt * 0.14);
  } else {
    weatherState.snowAccum = Math.max(0.0, weatherState.snowAccum - rawDt * 0.18);
  }
  sharedUniforms.uRain.value = weatherState.rain;
  sharedUniforms.uSnowAccum.value = weatherState.snowAccum;
  sharedUniforms.uStorm.value = weatherState.storm;
  sharedUniforms.uDryness.value = weatherState.dryness;

  // Dynamic wind boost from season (Monsoon/Winter/Typhoon)
  windStrength = THREE.MathUtils.lerp(windStrength, baseWindStrength + targetSeason.windBoost, 1 - Math.exp(-rawDt * 1.1));
  sharedUniforms.uWind.value = windStrength;

  // Periodic soft lightning flash during Typhoon + realistic speed-of-sound thunder sync delay!
  if (weatherState.storm > 0.45 && isPlaying) {
    lightningCooldown -= rawDt;
    if (lightningCooldown <= 0) {
      lightningFlash = 0.85 + Math.random() * 0.35;
      lightningCooldown = 4.2 + Math.random() * 5.8;
      if (audio.isEnabled()) {
        const delayMs = 220 + Math.random() * 560;
        const pwr = 0.72 + Math.random() * 0.28;
        setTimeout(() => {
          if (audio.isEnabled()) audio.playThunder(pwr);
          addScreenShake(0.28 * pwr);
        }, delayMs);
      } else {
        addScreenShake(0.22);
      }
    }
  }
  lightningFlash = Math.max(0, lightningFlash - rawDt * 3.4);
  // Dirty-checked atmosphere update (quantized to avoid 60 Hz sky/fog thrashing during smooth transitions!)
  const atmoSig = `${activeSeason}|${Math.round(timeOfDay * 200)}|${Math.round(weatherState.rain * 20)}|${Math.round(weatherState.snow * 20)}|${Math.round(weatherState.storm * 20)}|${Math.round(weatherState.dryness * 20)}|${Math.round(lightningFlash * 16)}`;
  if (atmoSig !== lastAtmoSig) {
    lastAtmoSig = atmoSig;
    applyTimeOfDay(timeOfDay);
  }

  // Refresh shadow map at ~10 Hz instead of every frame (cuts shadow GPU time in half!)
  shadowTimer += rawDt;
  if (shadowTimer >= 0.10) {
    shadowTimer = 0;
    renderer.shadowMap.needsUpdate = true;
  }

  // Smooth auto-DPR governor with wide hysteresis & 4s cooldown (eliminates periodic resize stutter!)
  perfAccum += rawDt;
  perfFrames++;
  if (perfAccum >= 1.1) {
    const fps = perfFrames / perfAccum;
    const avgMs = (perfAccum / perfFrames) * 1000;
    perfCooldown -= perfAccum;
    if (perfCooldown <= 0) {
      let nextDPR = currentDPR;
      if (avgMs > 30.0 && currentDPR > 0.78) nextDPR = Math.max(0.75, currentDPR - 0.15);
      else if (avgMs < 11.0 && currentDPR < maxNativeDPR) nextDPR = Math.min(maxNativeDPR, currentDPR + 0.1);
      if (Math.abs(nextDPR - currentDPR) >= 0.05) {
        currentDPR = nextDPR;
        renderer.setPixelRatio(currentDPR);
        renderer.setSize(window.innerWidth, window.innerHeight);
        composer.setSize(window.innerWidth, window.innerHeight);
        bloomPass.setSize(Math.max(2, Math.floor(window.innerWidth * 0.5)), Math.max(2, Math.floor(window.innerHeight * 0.5)));
        perfCooldown = 4.0;
      }
    }
    if (perfReadoutEl) perfReadoutEl.textContent = `${Math.round(fps)} fps · DPR ${currentDPR.toFixed(2)}`;
    if (elemReadoutEl) {
      const es = elements.getStats();
      elemReadoutEl.textContent = es.burning > 0
        ? `${es.burning} burning`
        : es.stumps > 0
          ? `${es.stumps} stump · ${es.ash} ash`
          : es.regrowing > 0
            ? `${es.regrowing} regrowing`
            : es.ash > 0
              ? `${es.ash} ash mound`
              : es.wet > 0
                ? `${es.wet} wet · g${es.avgGrowth.toFixed(2)}`
                : `Thriving · g${es.avgGrowth.toFixed(2)}`;
    }
    perfAccum = 0;
    perfFrames = 0;
  }

  // Gentle floating island hover oscillation + subtle roll
  if (driftEnabled) {
    islandRoot.position.y = Math.sin(elapsed * 0.55) * 0.38;
    islandRoot.rotation.z = Math.sin(elapsed * 0.27) * 0.008;
  }

  // Independent bobbing of satellite rock shards
  for (const shard of floatingShards) {
    const u = shard.userData;
    shard.position.y = u.baseY + Math.sin(elapsed * u.speed + u.phase) * u.amp;
  }

  // Gentle ivy vine sway
  for (const vine of vineGroup.children) {
    const u = vine.userData;
    vine.rotation.z = Math.sin(elapsed * 1.15 + u.phase) * u.amp * (0.4 + windStrength * 0.7);
  }

  // Windmill sail rotation + floating shrine crystal bob + halo spin + swinging wind-bell + bobbing sky-skiff + campfire flicker
  arch.windmillBlades.rotation.z -= dt * (0.45 + windStrength * 0.85);
  const cBobY = 2.42 + Math.sin(elapsed * 1.8) * 0.14;
  arch.beaconCrystal.rotation.y += dt * 0.9;
  arch.beaconCrystal.position.y = cBobY;
  if (arch.beaconHalo) {
    arch.beaconHalo.position.y = cBobY;
    arch.beaconHalo.rotation.z += dt * 0.55;
    arch.beaconHalo.rotation.y = Math.sin(elapsed * 0.45) * 0.35;
  }
  if (arch.bellPivot) {
    arch.bellPivot.rotation.z = Math.sin(elapsed * 1.75) * 0.14 * (0.35 + windStrength * 0.75);
  }
  if (arch.skySkiff) {
    arch.skySkiff.position.y = (arch.skySkiffBaseY ?? 2.8) + Math.sin(elapsed * 0.92) * 0.24;
    arch.skySkiff.rotation.z = Math.sin(elapsed * 0.65) * 0.045;
  }
  if (arch.campfireLight) {
    const cfNight = sharedUniforms.uNightFactor.value;
    arch.campfireLight.intensity = THREE.MathUtils.lerp(2.6, 6.4, cfNight) + Math.sin(elapsed * 13.0) * 0.5 + Math.sin(elapsed * 21.0) * 0.25;
  }

  // Step Rapier3D rigid-body physics in island-local space + seasonal friction/wind drag + buoyant fire thermals
  if (physicsWorld) {
    physicsWorld.applyWeatherPhysics(dt, weatherState, elapsed);
    physicsWorld.applyThermalUpdrafts?.(elements.getActiveFires(), arch.campfireWorldPos, dt, walkMode);
    physicsWorld.step(dt);
  }

  // Atmospheric particles, mist, birds, smoke, fish, butterflies, weather, splash rings, sunbeams
  _camDesiredL.copy(camera.position);
  islandRoot.worldToLocal(_camDesiredL);
  fx.update(dt, elapsed, windStrength, sharedUniforms.uSunDir.value, sharedUniforms.uNightFactor.value, weatherState, _camDesiredL);

  // Elemental Physics & Chemistry simulation (Fire · Water · Air · Stone · Flora at 12 Hz)
  elements.update(dt, elapsed, windStrength, weatherState);

  // Autonomous Textured Rigged Wildlife (with optional decoupled camera-relative player control!)
  let animalCtrl = null;
  if (controlAnimalMode && followAnimalName) {
    // Strictly decoupled from animal.heading -> ZERO dizzying camera spin when pressing A/S/D!
    _ctrlFwd.set(-Math.sin(followCamYaw), 0, -Math.cos(followCamYaw));
    _ctrlRight.set(Math.cos(followCamYaw), 0, -Math.sin(followCamYaw));
    _ctrlMove.set(0, 0, 0);
    if (keysPressed.has('w') || keysPressed.has('arrowup'))    _ctrlMove.add(_ctrlFwd);
    if (keysPressed.has('s') || keysPressed.has('arrowdown'))  _ctrlMove.sub(_ctrlFwd);
    if (keysPressed.has('d') || keysPressed.has('arrowright')) _ctrlMove.add(_ctrlRight);
    if (keysPressed.has('a') || keysPressed.has('arrowleft'))  _ctrlMove.sub(_ctrlRight);
    if (_ctrlMove.lengthSq() > 1e-4) _ctrlMove.normalize();
    animalCtrl = {
      name: followAnimalName,
      moveX: _ctrlMove.x,
      moveZ: _ctrlMove.z,
      sprint: keysPressed.has('shift'),
    };
  }
  wildlife.update(dt, elapsed, windStrength, weatherState, animalCtrl);

  // Update world matrix of hover-drifting islandRoot before all physics/camera transforms
  islandRoot.updateMatrixWorld();

  if (walkMode && physicsWorld) {
    const fwd = new THREE.Vector3(-Math.sin(walkYaw), 0, -Math.cos(walkYaw));
    const right = new THREE.Vector3(Math.cos(walkYaw), 0, -Math.sin(walkYaw));
    const localEye = physicsWorld.stepPlayer(
      rawDt,
      fwd,
      right,
      {
        fwd: keysPressed.has('w') || keysPressed.has('arrowup'),
        back: keysPressed.has('s') || keysPressed.has('arrowdown'),
        right: keysPressed.has('d') || keysPressed.has('arrowright'),
        left: keysPressed.has('a') || keysPressed.has('arrowleft'),
        jump: keysPressed.has(' '),
        sprint: keysPressed.has('shift'),
      }
    );
    // Transform local eye position cleanly into world space so player rides the hovering island seamlessly!
    camera.position.copy(islandRoot.localToWorld(localEye.clone()));
    const lookDir = new THREE.Vector3(
      -Math.sin(walkYaw) * Math.cos(walkPitch),
      Math.sin(walkPitch),
      -Math.cos(walkYaw) * Math.cos(walkPitch)
    );
    // Surface-aware Walk Mode 3-layer footsteps & jump landing thud (snow / water / wood / stone / grass!)
    const movedStep = Math.hypot(localEye.x - lastFootPos.x, localEye.z - lastFootPos.z);
    lastFootPos.copy(localEye);
    const getWalkSurface = () => {
      if (weatherState.snowAccum > 0.28) return 'snow';
      if (Math.abs(localEye.x) > 11.5) return 'wood';
      if (weatherState.rain > 0.38 && samplePathMask(localEye.x, localEye.z) < 0.25) return 'water';
      return samplePathMask(localEye.x, localEye.z) > 0.3 ? 'stone' : 'grass';
    };
    if (physicsWorld.player.onGround && movedStep > 0.01 && movedStep < 2.0) {
      stepDistAccum += movedStep;
      if (stepDistAccum >= 1.55) {
        stepDistAccum = 0;
        audio.playFootstep(getWalkSurface(), 0.82);
      }
    }
    if (!wasOnGround && physicsWorld.player.onGround) {
      audio.playFootstep(getWalkSurface(), 1.18);
      addScreenShake(Math.min(0.24, (physicsWorld.player.landingDip ?? 0.08) * 1.1));
    }
    wasOnGround = physicsWorld.player.onGround;

    // #12 Update swaying brass Walk Mode lantern (~80 ms lag behind camera turns + step bob + landing dip!)
    handLantern.visible = true;
    const dyaw = Math.max(-0.4, Math.min(0.4, walkYaw - _lanternPrevYaw));
    const dpitch = Math.max(-0.4, Math.min(0.4, walkPitch - _lanternPrevPitch));
    _lanternPrevYaw = walkYaw;
    _lanternPrevPitch = walkPitch;
    const lagAlpha = 1 - Math.exp(-rawDt * 12.0); // ~83 ms follow lag
    _lanternLagX = THREE.MathUtils.lerp(_lanternLagX, -dyaw * 0.85, lagAlpha);
    _lanternLagY = THREE.MathUtils.lerp(_lanternLagY, dpitch * 0.65, lagAlpha);
    if (movedStep > 0.005 && physicsWorld.player.onGround) {
      _lanternBob += movedStep * 2.1;
    }
    const dip = physicsWorld.player.landingDip ?? 0;
    const lBobY = Math.sin(_lanternBob * 2.0) * 0.012;
    const lBobX = Math.cos(_lanternBob) * 0.010;
    handLantern.position.set(-0.34 + _lanternLagX * 0.09 + lBobX, -0.15 + _lanternLagY * 0.08 + lBobY - dip * 0.22, -0.62);
    handLantern.rotation.set(-dip * 0.55 + _lanternLagY * 0.35, 0, -_lanternLagX * 0.85 - lBobX * 1.6);
    const nf = sharedUniforms.uNightFactor.value;
    handLantern.userData.glow.intensity = THREE.MathUtils.lerp(0.85, 3.8, nf) + Math.sin(elapsed * 9.5) * 0.14;

    camera.lookAt(camera.position.clone().add(lookDir));
  } else {
    handLantern.visible = false;
  }
  if (walkMode && physicsWorld) {
    // (handled above)
  } else if (followAnimalName) {
    const fa = wildlife.getAnimalByName(followAnimalName);
    if (fa) {
      const lookH = fa.species === 'horse' ? 0.92 : fa.species === 'duck' ? 0.16 : 0.42;
      const sinkAdj = fa.state === 'sleep' ? (fa.species === 'horse' ? -0.35 : -0.18) : fa.state === 'sit' ? -0.08 : 0.0;
      // #4 Smooth Camera Follow: subtle velocity look-ahead + 0.06m deadzone so sniffing/grazing twitches don't jitter cam!
      const ahead = Math.min(1.25, Math.max(0, (fa.speed ?? 0) * 0.24));
      const rawTx = fa.pos.x + Math.sin(fa.heading) * ahead;
      const rawTy = fa.pos.y + Math.max(0.14, lookH + sinkAdj);
      const rawTz = fa.pos.z + Math.cos(fa.heading) * ahead;
      if (!_followDeadInit || followSnapPending) {
        _followDeadPos.set(rawTx, rawTy, rawTz);
        _followDeadInit = true;
      } else {
        const dx = rawTx - _followDeadPos.x;
        const dz = rawTz - _followDeadPos.z;
        if (Math.hypot(dx, dz) > 0.06) {
          _followDeadPos.x = rawTx;
          _followDeadPos.z = rawTz;
        }
        _followDeadPos.y = rawTy;
      }
      _followLookL.copy(_followDeadPos);
      // In Control Mode, followCamYaw stays locked to YOUR chosen aim angle (never spins with animal turns!)
      // In AI Watch Mode, gently glides behind the animal's heading + optional drag offset.
      if (!controlAnimalMode) {
        const wantCamYaw = fa.heading + Math.PI + followYawOffset;
        let yDiff = wantCamYaw - followCamYaw;
        while (yDiff > Math.PI) yDiff -= Math.PI * 2;
        while (yDiff < -Math.PI) yDiff += Math.PI * 2;
        followCamYaw += yDiff * (followSnapPending ? 1 : Math.min(1, rawDt * 4.0));
      }
      const camYaw = followCamYaw;
      const hDist = Math.cos(followPitchOffset) * followDist;
      const vDist = Math.sin(followPitchOffset) * followDist;
      _followPosL.set(
        fa.pos.x + Math.sin(camYaw) * hDist,
        fa.pos.y + lookH + vDist,
        fa.pos.z + Math.cos(camYaw) * hDist
      );
      if (physicsWorld && !window.__SKIP_CAM_SPRING__) {
        _followCamL.copy(physicsWorld.constrainCameraLocal(_followLookL, _followPosL, rawDt, 0.55));
      } else {
        _followCamL.copy(_followPosL);
      }
      _followWorldPos.copy(_followCamL); islandRoot.localToWorld(_followWorldPos);
      _followWorldLook.copy(_followLookL); islandRoot.localToWorld(_followWorldLook);
      if (followSnapPending) {
        camera.position.copy(_followWorldPos);
        controls.target.copy(_followWorldLook);
        followSnapPending = false;
      } else {
        const lerpAlpha = 1 - Math.exp(-rawDt * 6.5);
        camera.position.lerp(_followWorldPos, lerpAlpha);
        controls.target.lerp(_followWorldLook, lerpAlpha);
      }
      camera.lookAt(controls.target);
      orbitDesiredPos.copy(camera.position);
      const stLabel = ANIMAL_STATE_LABELS[fa.state] || fa.state;
      const nextText = `${fa.label} · ${controlAnimalMode ? 'YOU · ' : ''}${stLabel}`;
      if (followReadout && nextText !== lastFollowHudText) {
        followReadout.textContent = nextText;
        lastFollowHudText = nextText;
      }
    }
  } else {
    // Strictly exclusive camera mode ownership — ZERO fighting between Tour, Transitions, OrbitControls & Spring-Arm!
    if (activeShotTransition) {
      activeShotTransition.t += rawDt / activeShotTransition.dur;
      const ease = 1 - Math.pow(1 - Math.min(activeShotTransition.t, 1), 3);
      camera.position.lerpVectors(activeShotTransition.startPos, activeShotTransition.endPos, ease);
      controls.target.lerpVectors(activeShotTransition.startTarget, activeShotTransition.endTarget, ease);
      camera.lookAt(controls.target);
      orbitDesiredPos.copy(camera.position);
      physicsWorld?.resetCameraSpring();
      if (activeShotTransition.t >= 1) {
        camera.position.copy(activeShotTransition.endPos);
        controls.target.copy(activeShotTransition.endTarget);
        activeShotTransition = null;
        controls.enabled = true;
        clearOrbitMomentum();
      }
    } else if (tourActive && isPlaying) {
      tourProgress = ((tourProgress + dt * 0.024) % 1 + 1) % 1;
      const u = Number.isFinite(tourProgress) ? Math.min(0.9999, Math.max(0, tourProgress)) : 0;
      const desiredPos = tourPosCurve.getPointAt(u);
      const desiredTarget = tourTargetCurve.getPointAt(u);
      camera.position.lerp(desiredPos, 1 - Math.exp(-rawDt * 3.0));
      controls.target.lerp(desiredTarget, 1 - Math.exp(-rawDt * 3.0));
      camera.lookAt(controls.target);
      orbitDesiredPos.copy(camera.position);
      physicsWorld?.resetCameraSpring();
    } else {
      // Free-fly WASD (keeps orbitDesiredPos & controls.target in sync!)
      applyFreeFly(rawDt);

      // 1. Restore OrbitControls' OWN unclipped position BEFORE updating damping
      //    so OrbitControls NEVER sees the temporary anti-clipping pull-in!
      camera.position.copy(orbitDesiredPos);
      controls.update();
      // 2. Save clean damped orbit position
      orbitDesiredPos.copy(camera.position);

      // 3. Apply read-only spring-arm anti-clipping to the rendered camera position
      if (physicsWorld && !window.__SKIP_CAM_SPRING__) {
        _camOriginL.copy(controls.target);
        islandRoot.worldToLocal(_camOriginL);
        _camDesiredL.copy(orbitDesiredPos);
        islandRoot.worldToLocal(_camDesiredL);
        const safeLocal = physicsWorld.constrainCameraLocal(_camOriginL, _camDesiredL, rawDt, 0.72);
        _camSafeW.copy(safeLocal);
        islandRoot.localToWorld(_camSafeW);
        camera.position.copy(_camSafeW);
      }
    }
  }
  // Update 3D HRTF Spatial Audio & Adaptive Time-of-Day BGM (zero per-frame heap allocations!)
  if (audio.isEnabled()) {
    camera.getWorldDirection(_audioFwd);
    const bCount = fx.birds.length;
    while (_birdWorldPool.length < bCount) _birdWorldPool.push(new THREE.Vector3());
    _birdWorldPool.length = bCount;
    for (let i = 0; i < bCount; i++) {
      fx.birds[i].getWorldPosition(_birdWorldPool[i]);
      _birdWorldPool[i].isParrot = fx.birds[i].userData.isParrot;
    }
    _wMainFalls.copy(fx.mainFallsLocalPos); islandRoot.localToWorld(_wMainFalls);
    _wNorthFalls.copy(_localNorthFalls); islandRoot.localToWorld(_wNorthFalls);
    _wTarn.copy(_localTarn); islandRoot.localToWorld(_wTarn);
    _wCampfire.copy(arch.campfireWorldPos); islandRoot.localToWorld(_wCampfire);
    _wWindmill.copy(_localWindmill); islandRoot.localToWorld(_wWindmill);
    _wBell.copy(_localBell); islandRoot.localToWorld(_wBell);
    _wShrine.copy(_localShrine); islandRoot.localToWorld(_wShrine);
    audio.update({
      dt: rawDt,
      elapsed,
      camera,
      forwardVec: _audioFwd,
      upVec: _audioUp,
      wind: windStrength,
      nightFactor: sharedUniforms.uNightFactor.value,
      sailAngle: arch.windmillBlades.rotation.z,
      bellAngle: arch.bellPivot?.rotation.z ?? 0,
      positions: _audioPositions,
      birdPositions: _birdWorldPool,
      weather: weatherState,
    });
  }

  // Decay elemental chain combo timer (#3 Combo Meter)
  if (elemChainTimer > 0) {
    elemChainTimer = Math.max(0, elemChainTimer - rawDt);
    if (elemChainTimer === 0) { elemChain = 0; lastElemAction = ''; }
  }

  // #15 Close-up peripheral focus (strictly Animal Follow POV) + #19 velocity-gated radial speed blur
  // + #8 Dynamic FOV widening on sprints/swoops + #13 Monsoon/Typhoon lens rain droplets!
  const camVel = rawDt > 0.001 ? camera.position.distanceTo(_prevCamPos) / rawDt : 0;
  _prevCamPos.copy(camera.position);
  const wantSpeedBlur = Math.min(1.0, Math.max(0.0, (camVel - 16.0) / 30.0));
  _lensSpeedSmooth = THREE.MathUtils.lerp(_lensSpeedSmooth, wantSpeedBlur, 1 - Math.exp(-rawDt * 8.0));
  const wantFocus = followAnimalName && !tourActive ? 0.52 : 0.0;
  lensPass.uniforms.uFocusAmt.value = THREE.MathUtils.lerp(lensPass.uniforms.uFocusAmt.value, wantFocus, 1 - Math.exp(-rawDt * 5.0));
  lensPass.uniforms.uSpeedBlur.value = _lensSpeedSmooth;
  const rLensTarget = Math.min(1.0, Math.max(0.0, (weatherState.rain + weatherState.storm * 0.85 - 0.18) * 1.15));
  lensPass.uniforms.uRainLens.value = THREE.MathUtils.lerp(lensPass.uniforms.uRainLens.value, rLensTarget, 1 - Math.exp(-rawDt * 2.5));
  lensPass.uniforms.uTime.value = elapsed;

  // #8 Dynamic FOV widening (46° -> 55° during fast sprints, leaps, or swoops; zero change when still!)
  let moveFovSpeed = camVel;
  if (walkMode && keysPressed.has('shift')) moveFovSpeed = Math.max(moveFovSpeed, 12.0);
  if (followAnimalName && controlAnimalMode && keysPressed.has('shift')) moveFovSpeed = Math.max(moveFovSpeed, 11.5);
  const wantFovBoost = Math.min(9.0, Math.max(0.0, (moveFovSpeed - 5.5) * 0.65));
  const nextFov = THREE.MathUtils.lerp(camera.fov, BASE_FOV + wantFovBoost, 1 - Math.exp(-rawDt * 4.5));
  if (Math.abs(nextFov - camera.fov) > 0.04) {
    camera.fov = nextFov;
    camera.updateProjectionMatrix();
  }

  // #3 Apply exponentially decaying Screen Shake right before rendering (does not affect speed blur or OrbitControls!)
  if (camTrauma > 0.002) {
    const mag = camTrauma * camTrauma * 0.24;
    _shakeRight.setFromMatrixColumn(camera.matrixWorld, 0);
    _shakeUp.setFromMatrixColumn(camera.matrixWorld, 1);
    const sx = (Math.sin(now * 0.071) + (Math.random() - 0.5) * 0.6) * mag;
    const sy = (Math.cos(now * 0.089) + (Math.random() - 0.5) * 0.6) * mag;
    _shakeOffset.copy(_shakeRight).multiplyScalar(sx).addScaledVector(_shakeUp, sy);
    camera.position.add(_shakeOffset);
    camTrauma *= Math.exp(-rawDt * 8.5);
    if (camTrauma < 0.002) camTrauma = 0;
  }

  composer.render();

  if (firstFrame) {
    firstFrame = false;
    setTimeout(() => document.querySelector('#loader')?.classList.add('done'), 180);
  }
});
