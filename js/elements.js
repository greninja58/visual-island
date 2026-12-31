import * as THREE from 'three';
import { streamCenterX, streamHalfWidth, WATER_LEVEL } from './island.js';
import {
  createVolumetricFireShellMaterial,
  applyBurnCharShader,
  createSmokeParticleMaterial,
  createSparkParticleMaterial,
} from './shaders.js';

// =========================================================
// Autonomous Biome Lifecycle & Elemental Physics Engine
//   Lifecycles:
//     - Wood (crates/barrels): PRISTINE -> BURNING -> ASH_PILE -> (wind/rain dissolves to fertile soil)
//     - Trees (flora):         MATURE <-> THRIVING -> BURNING -> CHARRED_STUMP -> (rain!) -> REGROWING -> MATURE
//     - Grass & Wildflowers:   LUSH -> SCORCHED_ASH (wilted stubs, shrunk blooms) -> (rain!) -> SPROUTING -> LUSH
//     - Stone / Glass:         Fireproof heat sinks (absorb moisture, cool nearby flames)
//   Zero per-frame allocations · Fixed 12 Hz simulation · 4 pooled single-draw-call particle layers
// =========================================================

export const ELEMENT_RULES = {
  wood: {
    flammability: 0.92,
    absorbRate: 0.34,
    evapRate: 0.08,
    coolRate: 0.11,
    igniteTemp: 0.68,
    burnRate: 0.085,
    canGrow: false,
  },
  flora: {
    flammability: 1.08,
    absorbRate: 0.42,
    evapRate: 0.07,
    coolRate: 0.10,
    igniteTemp: 0.72,
    burnRate: 0.068,
    canGrow: true,
  },
  stone: {
    flammability: 0.0,
    absorbRate: 0.18,
    evapRate: 0.10,
    coolRate: 0.24,
    igniteTemp: 99.0,
    burnRate: 0.0,
    canGrow: false,
  },
  glass: {
    flammability: 0.0,
    absorbRate: 0.04,
    evapRate: 0.22,
    coolRate: 0.18,
    igniteTemp: 99.0,
    burnRate: 0.0,
    canGrow: false,
  },
};

function makeSoftDotTexture(sharp = false) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, sharp ? 4 : 2, 32, 32, 30);
  if (sharp) {
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.85)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
  } else {
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.35)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function createParticlePool({ count, size, color, additive = false, opacity = 0.85, vertexColors = false, sharp = false }) {
  const pos = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const life = new Float32Array(count);
  const col = vertexColors ? new Float32Array(count * 3) : null;

  for (let i = 0; i < count; i++) {
    pos[i * 3 + 1] = -999;
    life[i] = 0;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (col) geo.setAttribute('color', new THREE.BufferAttribute(col, 3));

  const mat = new THREE.PointsMaterial({
    map: makeSoftDotTexture(sharp),
    size,
    color: vertexColors ? 0xffffff : color,
    vertexColors,
    transparent: true,
    opacity,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 6;
  let cursor = 0;

  function spawn(x, y, z, vx, vy, vz, dur = 1.1, r = 1, g = 1, b = 1) {
    const i = cursor;
    cursor = (cursor + 1) % count;
    const j = i * 3;
    pos[j] = x; pos[j + 1] = y; pos[j + 2] = z;
    vel[j] = vx; vel[j + 1] = vy; vel[j + 2] = vz;
    life[i] = dur;
    if (col) {
      col[j] = r; col[j + 1] = g; col[j + 2] = b;
      geo.attributes.color.needsUpdate = true;
    }
  }

  function update(dt, windX = 0, gravity = 0, swirl = 0, elapsed = 0) {
    let anyActive = false;
    for (let i = 0; i < count; i++) {
      if (life[i] <= 0) continue;
      anyActive = true;
      life[i] -= dt;
      const j = i * 3;
      if (life[i] <= 0) {
        pos[j + 1] = -999;
        continue;
      }
      vel[j] += windX * dt;
      vel[j + 1] += gravity * dt;
      pos[j] += (vel[j] + Math.sin(elapsed * 2.8 + i) * swirl) * dt;
      pos[j + 1] += vel[j + 1] * dt;
      pos[j + 2] += (vel[j + 2] + Math.cos(elapsed * 2.3 + i * 1.3) * swirl) * dt;
    }
    if (anyActive) geo.attributes.position.needsUpdate = true;
  }

  return { points, spawn, update };
}

// Cute tender lime-green forked sapling sprout popping up beside a watered charred stump!
function createSaplingSprout() {
  const g = new THREE.Group();
  const stemMat = new THREE.MeshStandardMaterial({ color: 0x629e2a, roughness: 0.75 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x8ad13c, roughness: 0.62, side: THREE.DoubleSide });
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.055, 0.95, 6), stemMat);
  stem.position.y = 0.42;
  stem.rotation.z = 0.14;
  stem.castShadow = true;
  g.add(stem);
  const fork = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.032, 0.45, 5), stemMat);
  fork.position.set(0.14, 0.68, 0.06);
  fork.rotation.set(0.25, 0, -0.58);
  g.add(fork);
  const leafGeo = new THREE.SphereGeometry(0.18, 6, 5);
  leafGeo.scale(1.6, 0.26, 0.85);
  for (const [lx, ly, lz, ry, rz] of [
    [-0.14, 0.82, 0.0, 0.4, 0.48],
    [0.08, 0.94, 0.06, -0.6, -0.25],
    [0.28, 0.80, 0.14, 1.1, -0.42],
    [-0.08, 0.56, -0.14, 2.2, 0.35],
  ]) {
    const lf = new THREE.Mesh(leafGeo, leafMat);
    lf.position.set(lx, ly, lz);
    lf.rotation.set(0.15, ry, rz);
    lf.castShadow = true;
    g.add(lf);
  }
  return g;
}

// Sculpted flat-bottomed powdery grey-black ash mound replacing burned crates & barrels!
function createAshPileMesh(radius = 0.48) {
  const g = new THREE.Group();
  const baseGeo = new THREE.IcosahedronGeometry(radius, 1);
  const p = baseGeo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const lump = 0.8 + 0.25 * Math.sin(x * 7.2 + z * 5.4);
    p.setXYZ(i, x * 1.25 * lump, Math.max(-0.02, y * 0.34), z * 1.18 * lump);
  }
  baseGeo.computeVertexNormals();
  const ashMat = new THREE.MeshStandardMaterial({ color: 0x3b3835, roughness: 0.98, metalness: 0.0 });
  const mound = new THREE.Mesh(baseGeo, ashMat);
  mound.receiveShadow = true;
  g.add(mound);
  // Subtle cooling orange-red ember flecks nestled inside the ash mound
  const emberMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.38, 0.06) });
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + 0.4;
    const speck = new THREE.Mesh(new THREE.DodecahedronGeometry(0.045, 0), emberMat);
    speck.position.set(Math.cos(a) * radius * 0.42, 0.055, Math.sin(a) * radius * 0.42);
    g.add(speck);
  }
  return g;
}

function createShaderSmokePool({ count, colorDark, colorLight, baseOpacity, sizeMin = 0.45, sizeMax = 0.92 }) {
  const pos = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const life = new Float32Array(count);
  const maxLife = new Float32Array(count);
  const size = new Float32Array(count);
  const rot = new Float32Array(count);
  const aLife = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    pos[i * 3 + 1] = -999;
    life[i] = 0;
    maxLife[i] = 1;
    size[i] = sizeMin;
    rot[i] = Math.random() * Math.PI * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aLife', new THREE.BufferAttribute(aLife, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aRot', new THREE.BufferAttribute(rot, 1));

  const mat = createSmokeParticleMaterial({ colorDark, colorLight, baseOpacity });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 6;
  let cursor = 0;

  function spawn(x, y, z, vx, vy, vz, dur = 1.6, sz = null) {
    const i = cursor;
    cursor = (cursor + 1) % count;
    const j = i * 3;
    pos[j] = x; pos[j + 1] = y; pos[j + 2] = z;
    vel[j] = vx; vel[j + 1] = vy; vel[j + 2] = vz;
    life[i] = dur;
    maxLife[i] = dur;
    aLife[i] = 1.0;
    size[i] = sz ?? (sizeMin + Math.random() * (sizeMax - sizeMin));
    rot[i] = Math.random() * Math.PI * 2;
    geo.attributes.aSize.needsUpdate = true;
    geo.attributes.aRot.needsUpdate = true;
  }

  function update(dt, windX = 0, gravity = 0, swirl = 0, elapsed = 0) {
    let anyActive = false;
    for (let i = 0; i < count; i++) {
      if (life[i] <= 0) continue;
      anyActive = true;
      life[i] -= dt;
      const j = i * 3;
      if (life[i] <= 0) {
        pos[j + 1] = -999;
        aLife[i] = 0;
        continue;
      }
      aLife[i] = life[i] / maxLife[i];
      vel[j] += windX * 0.55 * dt;
      vel[j + 1] += gravity * dt;
      pos[j] += (vel[j] + Math.sin(elapsed * 2.2 + i * 1.1) * swirl) * dt;
      pos[j + 1] += vel[j + 1] * dt;
      pos[j + 2] += (vel[j + 2] + Math.cos(elapsed * 1.9 + i * 1.7) * swirl) * dt;
      rot[i] += (i % 2 === 0 ? 0.35 : -0.35) * dt;
    }
    if (anyActive) {
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aLife.needsUpdate = true;
      geo.attributes.aRot.needsUpdate = true;
    }
  }

  return { points, spawn, update };
}

function createShaderSparkPool({ count }) {
  const pos = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const life = new Float32Array(count);
  const maxLife = new Float32Array(count);
  const size = new Float32Array(count);
  const aLife = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    pos[i * 3 + 1] = -999;
    life[i] = 0;
    maxLife[i] = 1;
    size[i] = 0.08;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aLife', new THREE.BufferAttribute(aLife, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));

  const mat = createSparkParticleMaterial();
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 7;
  let cursor = 0;

  function spawn(x, y, z, vx, vy, vz, dur = 0.9, sz = 0.14) {
    const i = cursor;
    cursor = (cursor + 1) % count;
    const j = i * 3;
    pos[j] = x; pos[j + 1] = y; pos[j + 2] = z;
    vel[j] = vx; vel[j + 1] = vy; vel[j + 2] = vz;
    life[i] = dur;
    maxLife[i] = dur;
    aLife[i] = 1.0;
    size[i] = sz;
    geo.attributes.aSize.needsUpdate = true;
  }

  function update(dt, windX = 0, gravity = 0, swirl = 0, elapsed = 0) {
    let anyActive = false;
    for (let i = 0; i < count; i++) {
      if (life[i] <= 0) continue;
      anyActive = true;
      life[i] -= dt;
      const j = i * 3;
      if (life[i] <= 0) {
        pos[j + 1] = -999;
        aLife[i] = 0;
        continue;
      }
      aLife[i] = life[i] / maxLife[i];
      vel[j] += windX * dt;
      vel[j + 1] += gravity * dt;
      pos[j] += (vel[j] + Math.sin(elapsed * 5.2 + i * 2.1) * swirl) * dt;
      pos[j + 1] += vel[j + 1] * dt;
      pos[j + 2] += (vel[j + 2] + Math.cos(elapsed * 4.7 + i * 1.6) * swirl) * dt;
    }
    if (anyActive) {
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aLife.needsUpdate = true;
    }
  }

  return { points, spawn, update };
}

// Build closed sculpted 3D organic teardrop flame geometry (NEVER flat 2D planes or stickers!)
function createFlameVolumeGeo(radius = 0.55, height = 1.65, tipPinch = 0.88) {
  const geo = new THREE.SphereGeometry(1.0, 18, 16);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i); // [-1..1]
    const z = p.getZ(i);
    const t = (y + 1.0) * 0.5; // [0 base .. 1 tip]
    // Lush rounded bulbous base tapering cleanly upward to a dancing teardrop crest
    const taper = Math.pow(Math.max(0.03, 1.0 - t * tipPinch), 0.72) * (0.85 + 0.35 * Math.sin(t * Math.PI));
    const py = (t - 0.18) * height;
    const lobe = 1.0 + 0.14 * Math.sin(Math.atan2(z, x) * 3.0 + t * 2.8);
    p.setXYZ(i, x * radius * taper * lobe, py, z * radius * taper * lobe);
  }
  geo.computeVertexNormals();
  return geo;
}

// Nested 3D Volumetric Fire Assembly (3 concentric swirling seamless shells + curling 3D flame tongues!)
function createBurningFlameRig(kind, fireMats) {
  const rig = new THREE.Group();
  rig.visible = false;
  if (kind === 'tree') {
    const clusters = [
      { r: 1.55, h: 3.4, x: 0.0, y: 0.6, z: 0.0 },
      { r: 1.85, h: 3.8, x: 0.45, y: 2.2, z: 0.25 },
      { r: 1.65, h: 3.5, x: -0.55, y: 2.4, z: -0.32 },
    ];
    for (const c of clusters) {
      const outerGeo = createFlameVolumeGeo(c.r * 1.16, c.h * 1.08, 0.86);
      const midGeo = createFlameVolumeGeo(c.r * 0.88, c.h * 0.92, 0.90);
      const coreGeo = createFlameVolumeGeo(c.r * 0.54, c.h * 0.68, 0.92);
      const oM = new THREE.Mesh(outerGeo, fireMats[0]);
      const mM = new THREE.Mesh(midGeo, fireMats[1]);
      const cM = new THREE.Mesh(coreGeo, fireMats[2]);
      oM.position.set(c.x, c.y, c.z); oM.renderOrder = 6;
      mM.position.set(c.x, c.y + 0.08, c.z); mM.renderOrder = 7;
      cM.position.set(c.x, c.y + 0.14, c.z); cM.renderOrder = 8;
      rig.add(oM, mM, cM);
    }
  } else {
    // Closed 3D roaring combustion plume engulfing top & upper rim — ZERO flat side stickers!
    const baseOuter = createFlameVolumeGeo(0.56, 1.62, 0.86);
    const baseMid   = createFlameVolumeGeo(0.42, 1.38, 0.90);
    const baseCore  = createFlameVolumeGeo(0.26, 0.92, 0.92);
    const oM = new THREE.Mesh(baseOuter, fireMats[0]); oM.position.y = 0.04; oM.renderOrder = 6;
    const mM = new THREE.Mesh(baseMid, fireMats[1]);   mM.position.y = 0.12; mM.renderOrder = 7;
    const cM = new THREE.Mesh(baseCore, fireMats[2]);  cM.position.y = 0.18; cM.renderOrder = 8;
    rig.add(oM, mM, cM);

    // 4 sculpted 3D corner flame-tongue wisps licking gracefully out of the top rim
    const tongueGeo = createFlameVolumeGeo(0.18, 0.96, 0.94);
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + 0.45;
      const tMesh = new THREE.Mesh(tongueGeo, k % 2 === 0 ? fireMats[0] : fireMats[1]);
      tMesh.position.set(Math.cos(a) * 0.28, 0.12 + (k % 2) * 0.10, Math.sin(a) * 0.28);
      tMesh.rotation.set(Math.sin(a) * 0.24, a, -Math.cos(a) * 0.24);
      tMesh.renderOrder = 7;
      rig.add(tMesh);
    }
  }
  return rig;
}

export function createElementalEngine({
  parentGroup,
  sharedUniforms,
  campfirePos,
  scorchUniforms = [],
  flowerLifecycle = null,
  sampleHeight = null,
  onIgnite,
  onSizzle,
}) {
  const entities = [];
  const registeredMeshes = new Set();
  const ashPiles = [];
  const scorchZones = [
    { x: 0, z: 0, r: 2.2, w: 0 },
    { x: 0, z: 0, r: 2.2, w: 0 },
    { x: 0, z: 0, r: 2.2, w: 0 },
    { x: 0, z: 0, r: 2.2, w: 0 },
  ];
  let scorchCursor = 0;

  const group = new THREE.Group();
  parentGroup.add(group);

  // 3 nested seamless 3D volumetric fire shell materials + pooled dynamic PointLights (max 3 active!)
  const fireShellMats = sharedUniforms
    ? [
        createVolumetricFireShellMaterial(sharedUniforms, { layer: 0, speed: 1.0 }),
        createVolumetricFireShellMaterial(sharedUniforms, { layer: 1, speed: 1.18 }),
        createVolumetricFireShellMaterial(sharedUniforms, { layer: 2, speed: 1.35 }),
      ]
    : null;
  const fireLights = [];
  for (let i = 0; i < 3; i++) {
    const fl = new THREE.PointLight(0xff7722, 0, 11, 1.6);
    fl.position.set(0, -999, 0);
    group.add(fl);
    fireLights.push(fl);
  }
  const activeFlameRigs = new Map();

  // 4 compact single-draw-call shader-driven particle pools
  const firePool = createShaderSparkPool({ count: 220 });
  const smokePool = createShaderSmokePool({
    count: 160, colorDark: 0x262321, colorLight: 0x807972, baseOpacity: 0.44, sizeMin: 0.42, sizeMax: 0.88,
  });
  const steamPool = createShaderSmokePool({
    count: 120, colorDark: 0xbfc8d0, colorLight: 0xedf3f8, baseOpacity: 0.30, sizeMin: 0.45, sizeMax: 0.85,
  });
  const petalPool = createParticlePool({
    count: 180, size: 0.22, vertexColors: true, sharp: true, opacity: 0.92,
  });
  const ashPool = createParticlePool({
    count: 160, size: 0.14, color: 0x3b3835, additive: false, opacity: 0.82, sharp: true,
  });
  group.add(firePool.points, smokePool.points, steamPool.points, petalPool.points, ashPool.points);

  const petalPalette = [
    [0.98, 0.86, 0.42],
    [0.94, 0.56, 0.56],
    [0.74, 0.62, 0.92],
    [1.00, 0.94, 0.82],
    [0.94, 0.58, 0.22],
  ];

  function addScorchZone(x, z, r = 2.4, intensity = 0.85) {
    // Reuse existing nearby zone if within 1.8m
    for (const sz of scorchZones) {
      if (sz.w > 0.05 && Math.hypot(sz.x - x, sz.z - z) < 1.8) {
        sz.r = Math.max(sz.r, r);
        sz.w = Math.min(1.0, Math.max(sz.w, intensity));
        return;
      }
    }
    const slot = scorchZones[scorchCursor];
    scorchCursor = (scorchCursor + 1) % scorchZones.length;
    slot.x = x; slot.z = z; slot.r = r; slot.w = intensity;
  }

  function syncScorchUniforms() {
    for (let i = 0; i < 4; i++) {
      if (scorchUniforms[i]) {
        scorchUniforms[i].value.set(scorchZones[i].x, scorchZones[i].z, scorchZones[i].r, scorchZones[i].w);
      }
    }
  }

  function captureColorTargets(root) {
    const targets = [];
    root.traverse((c) => {
      if (c.isMesh && c.material && c.material.color && !c.material.uniforms) {
        c.material = c.material.clone();
        targets.push({ mat: c.material, baseColor: c.material.color.clone() });
      }
    });
    return targets;
  }

  function registerEntity({ mesh, kind, material, body = null, radius = 0.6 }) {
    if (!mesh || registeredMeshes.has(mesh)) return;
    registeredMeshes.add(mesh);
    const rules = ELEMENT_RULES[material] ?? ELEMENT_RULES.stone;
    const isDynamic = Boolean(body);
    entities.push({
      mesh,
      body,
      kind,
      material,
      rules,
      radius,
      isDynamic,
      state: 'alive', // 'alive' | 'burning' | 'ash' | 'stump' | 'regrowing'
      temp: 0.18,
      wetness: 0.0,
      burn: 0.0,
      burning: false,
      hydration: 0.4,
      growth: 1.0,
      regrowProgress: 1.0,
      ashFade: 1.0,
      baseScale: mesh.scale.clone(),
      colorTargets: material === 'flora' ? [] : captureColorTargets(mesh),
      burnUniform: { value: 0.0 },
      charInstalled: false,
      lastVisualSig: '',
      steamCooldown: 0,
      seedCooldown: 6 + Math.random() * 10,
      ashMesh: null,
      saplingMesh: null,
    });
    // Install procedural charring + molten ember crack shader on flammable wood props!
    if (sharedUniforms && material === 'wood') {
      const entry = entities[entities.length - 1];
      for (const ct of entry.colorTargets) {
        applyBurnCharShader(ct.mat, sharedUniforms, entry.burnUniform);
        ct.mat.needsUpdate = true;
      }
      entry.charInstalled = true;
    }
  }

  const _cDarkWet = new THREE.Color(0x3b352d);
  const _cChar = new THREE.Color(0x1b1512);
  const _cEmberGlow = new THREE.Color(0xff4a0a);
  const _cBlack = new THREE.Color(0x000000);
  const _cTmp = new THREE.Color();
  const _pos = new THREE.Vector3();
  const _worldTmp = new THREE.Vector3();
  const _fDummy = new THREE.Object3D();

  function syncDynamicBodies(bodies = []) {
    for (const b of bodies) {
      if (!b || !b.mesh) continue;
      const matType = b.kind === 'crate' || b.kind === 'barrel' ? 'wood' : b.kind === 'orb' ? 'glass' : 'stone';
      registerEntity({
        mesh: b.mesh,
        body: b.rb,
        kind: b.kind,
        material: matType,
        radius: b.kind === 'boulder' ? 0.7 : 0.55,
      });
    }
  }

  function syncTrees(groundableProps = []) {
    for (const item of groundableProps) {
      if (!item || !item.obj || item.kind !== 'tree') continue;
      registerEntity({
        mesh: item.obj,
        kind: 'tree',
        material: 'flora',
        radius: 1.8,
      });
    }
  }

  function getEntityPos(e) {
    if (e.body) {
      if (typeof e.body.isValid === 'function' && !e.body.isValid()) {
        _pos.copy(e.mesh.position);
        return _pos;
      }
      const t = e.body.translation();
      _pos.set(t.x, t.y, t.z);
    } else {
      _pos.copy(e.mesh.position);
      if (e.kind === 'tree') _pos.y += 2.2;
    }
    return _pos;
  }

  // Safely purge recycled physics bodies so Rapier3D WASM removal NEVER leaves a dangling reference!
  function removeEntityByMesh(mesh) {
    if (!mesh) return false;
    const idx = entities.findIndex((e) => e.mesh === mesh);
    if (idx === -1) return false;
    const e = entities[idx];
    entities.splice(idx, 1);
    registeredMeshes.delete(mesh);
    const rig = activeFlameRigs.get(e);
    if (rig) {
      group.remove(rig);
      activeFlameRigs.delete(e);
    }
    if (e.ashMesh) {
      group.remove(e.ashMesh);
      e.ashMesh = null;
    }
    if (e.saplingMesh) {
      group.remove(e.saplingMesh);
      e.saplingMesh = null;
    }
    for (const ct of e.colorTargets) {
      ct.mat?.dispose?.();
    }
    e.colorTargets.length = 0;
    return true;
  }

  function applyBotanicalGrowth(e, p) {
    // Stage 1 (0..0.32): tender lime-green sapling pops out of soil right next to stump!
    if (!e.saplingMesh && e.kind === 'tree') {
      const sp = createSaplingSprout();
      sp.position.set(e.mesh.position.x + 0.52, e.mesh.position.y, e.mesh.position.z + 0.28);
      group.add(sp);
      e.saplingMesh = sp;
    }
    if (e.saplingMesh) {
      const sGrow = Math.min(1, p / 0.30);
      const sFade = p > 0.58 ? Math.max(0.01, 1 - (p - 0.58) / 0.34) : 1.0;
      e.saplingMesh.visible = p > 0.02 && p < 0.92;
      e.saplingMesh.scale.setScalar(Math.max(0.01, sGrow * sFade * 1.15));
    }

    // Stage 2 (0.14..0.68): trunk & branches elongate smoothly and heal from charcoal -> warm bark
    const woodT = Math.max(0, Math.min(1, (p - 0.14) / 0.54));
    const easeWood = woodT * woodT * (3 - 2 * woodT);
    const trunkH = 0.36 + easeWood * 0.64;
    const trunkW = 0.68 + easeWood * 0.32;
    e.mesh.scale.set(e.baseScale.x * trunkW, e.baseScale.y * trunkH, e.baseScale.z * trunkW);
    if (e.mesh.userData.barkMat && e.mesh.userData.baseBarkColor) {
      e.mesh.userData.barkMat.color.copy(_cChar).lerp(e.mesh.userData.baseBarkColor, easeWood);
    }

    // Stage 3 (0.26..1.0): individual leaf clusters pop open staggered off branch tips via GPU uGrow!
    if (e.mesh.userData.canopyMesh && e.mesh.userData.canopyMat?.uniforms?.uGrow) {
      const leafT = Math.max(0, Math.min(1, (p - 0.26) / 0.74));
      e.mesh.userData.canopyMesh.visible = leafT > 0.01;
      e.mesh.userData.canopyMesh.scale.set(1, 1, 1);
      e.mesh.userData.canopyMat.uniforms.uGrow.value = leafT;
    }
  }

  function turnToAshOrStump(e) {
    e.burning = false;
    e.burn = 1.0;
    const oldRig = activeFlameRigs.get(e);
    if (oldRig) oldRig.visible = false;
    for (const ct of e.colorTargets) {
      if (ct.mat.emissive) { ct.mat.emissive.setHex(0x000000); ct.mat.emissiveIntensity = 0; }
    }
    const p = getEntityPos(e);
    const px = p.x, py = p.y, pz = p.z;

    // Emit a generous burst of grey drifting ash flakes!
    for (let k = 0; k < 24; k++) {
      ashPool.spawn(
        px + (Math.random() - 0.5) * (e.kind === 'tree' ? 2.0 : 0.6),
        py + (e.kind === 'tree' ? Math.random() * 2.2 : 0.2),
        pz + (Math.random() - 0.5) * (e.kind === 'tree' ? 2.0 : 0.6),
        0.4 + Math.random() * 0.9,
        0.5 + Math.random() * 1.1,
        (Math.random() - 0.5) * 0.6,
        2.2 + Math.random() * 1.4
      );
    }

    if (e.kind === 'tree') {
      // Tree becomes a bare charred blackened stump until watered by rain/Monsoon!
      e.state = 'stump';
      e.regrowProgress = 0.0;
      e.hydration = 0.05;
      if (e.mesh.userData.canopyMesh) e.mesh.userData.canopyMesh.visible = false;
      if (e.mesh.userData.canopyMat?.uniforms?.uGrow) e.mesh.userData.canopyMat.uniforms.uGrow.value = 0.0;
      if (e.mesh.userData.barkMat) e.mesh.userData.barkMat.color.setHex(0x181310);
      e.mesh.scale.set(e.baseScale.x * 0.95, e.baseScale.y * 0.36, e.baseScale.z * 0.95);
      addScorchZone(e.mesh.position.x, e.mesh.position.z, 3.6, 1.0);
    } else {
      // Crate / barrel collapses into a sculpted ash mound resting cleanly on ground!
      e.state = 'ash';
      e.ashFade = 1.0;
      e.mesh.visible = false;
      const gY = sampleHeight ? sampleHeight(px, pz) : py - 0.24;
      const mound = createAshPileMesh(e.kind === 'barrel' ? 0.44 : 0.52);
      mound.position.set(px, gY, pz);
      group.add(mound);
      e.ashMesh = mound;
      ashPiles.push(mound);
      addScorchZone(px, pz, 2.2, 0.92);
    }
    syncScorchUniforms();
  }

  function igniteEntity(e, notify = true) {
    if (!e || e.rules.flammability <= 0 || e.burning || e.state === 'ash' || e.state === 'stump') return false;
    e.wetness = Math.max(0, e.wetness - 0.35);
    e.temp = Math.max(e.temp, e.rules.igniteTemp + 0.32);
    e.burning = true;
    e.state = 'burning';
    if (notify && onIgnite) {
      _worldTmp.copy(getEntityPos(e));
      parentGroup.localToWorld(_worldTmp);
      onIgnite(_worldTmp);
    }
    return true;
  }

  function igniteNearest(preferKind = null) {
    const candidates = entities.filter((e) => e.rules.flammability > 0 && !e.burning && e.state !== 'ash' && e.state !== 'stump');
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      if (preferKind) {
        const pa = a.kind === preferKind ? 0 : 1;
        const pb = b.kind === preferKind ? 0 : 1;
        if (pa !== pb) return pa - pb;
      }
      const da = a.isDynamic ? 0 : 1;
      const db = b.isDynamic ? 0 : 1;
      return da - db || a.wetness - b.wetness;
    });
    const pick = candidates[0];
    pick.wetness = 0;
    igniteEntity(pick, true);
    return pick.kind;
  }

  // Fast-forward active fires straight to ash piles / charred stumps (great for testing lifecycle!)
  function finishBurn() {
    let converted = 0;
    for (const e of entities) {
      if (e.burning) {
        turnToAshOrStump(e);
        converted++;
      }
    }
    return converted;
  }

  function splashWater() {
    let extinguished = 0;
    let sprouted = 0;
    for (const e of entities) {
      e.wetness = Math.min(1.0, e.wetness + 0.85);
      e.hydration = Math.min(1.0, e.hydration + 0.85);
      if (e.burning) {
        e.burning = false;
        e.state = 'alive';
        e.temp = 0.2;
        extinguished++;
        const p = getEntityPos(e);
        for (let k = 0; k < 8; k++) {
          steamPool.spawn(p.x + (Math.random() - 0.5) * 0.6, p.y + 0.2, p.z + (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6, 1.4 + Math.random() * 1.1, (Math.random() - 0.5) * 0.6, 1.4 + Math.random() * 0.6);
        }
        if (onSizzle) {
          _worldTmp.copy(p);
          parentGroup.localToWorld(_worldTmp);
          onSizzle(_worldTmp);
        }
      }
      // Rain Splash awakens dormant charred tree stumps into young green saplings!
      if (e.state === 'stump' && e.hydration >= 0.55) {
        e.state = 'regrowing';
        e.regrowProgress = 0.14;
        applyBotanicalGrowth(e, e.regrowProgress);
        sprouted++;
      }
      if (e.rules.canGrow && e.state !== 'stump') {
        e.growth = Math.min(1.28, e.growth + 0.08);
      }
      // Wash away ash mounds slightly faster
      if (e.state === 'ash' && e.ashMesh) {
        e.ashFade = Math.max(0.0, e.ashFade - 0.35);
        e.ashMesh.scale.setScalar(Math.max(0.01, e.ashFade));
        if (e.ashFade <= 0.02) e.ashMesh.visible = false;
      }
    }
    // Rain washes scorch zones clean so grass & flowers bloom back!
    for (const sz of scorchZones) {
      sz.w = Math.max(0, sz.w - 0.42);
    }
    syncScorchUniforms();

    for (let i = 0; i < 24; i++) {
      steamPool.spawn((Math.random() - 0.5) * 18, 4.2 + Math.random() * 2.5, (Math.random() - 0.5) * 14, 0.3, -1.8 - Math.random(), 0, 0.9);
    }
    return { extinguished, sprouted };
  }

  function triggerWindPluck(count = 28) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const rad = 2.0 + Math.random() * 11.5;
      const c = petalPalette[Math.floor(Math.random() * petalPalette.length)];
      petalPool.spawn(
        Math.cos(a) * rad,
        2.6 + Math.random() * 2.8,
        Math.sin(a) * rad,
        2.2 + Math.random() * 2.6,
        0.9 + Math.random() * 1.4,
        (Math.random() - 0.5) * 1.6,
        2.4 + Math.random() * 1.6,
        c[0], c[1], c[2]
      );
    }
  }

  function resetAll() {
    for (const e of entities) {
      e.temp = 0.18;
      e.wetness = 0.0;
      e.burn = 0.0;
      e.burning = false;
      e.state = 'alive';
      e.hydration = 0.4;
      e.growth = 1.0;
      e.regrowProgress = 1.0;
      e.ashFade = 1.0;
      e.mesh.visible = true;
      e.mesh.scale.copy(e.baseScale);
      if (e.kind === 'tree') {
        if (e.mesh.userData.canopyMesh) {
          e.mesh.userData.canopyMesh.visible = true;
          e.mesh.userData.canopyMesh.scale.set(1, 1, 1);
        }
        if (e.mesh.userData.canopyMat?.uniforms?.uGrow) {
          e.mesh.userData.canopyMat.uniforms.uGrow.value = 1.0;
        }
        if (e.mesh.userData.barkMat && e.mesh.userData.baseBarkColor) {
          e.mesh.userData.barkMat.color.copy(e.mesh.userData.baseBarkColor);
        }
        if (e.saplingMesh) {
          group.remove(e.saplingMesh);
          e.saplingMesh = null;
        }
      }
      if (e.ashMesh) {
        group.remove(e.ashMesh);
        e.ashMesh = null;
      }
      const rig = activeFlameRigs.get(e);
      if (rig) rig.visible = false;
      e.burnUniform.value = 0.0;
      for (const ct of e.colorTargets) {
        ct.mat.color.copy(ct.baseColor);
        if (ct.mat.emissive) { ct.mat.emissive.setHex(0x000000); ct.mat.emissiveIntensity = 0; }
      }
      e.lastVisualSig = '';
    }
    ashPiles.length = 0;
    for (const sz of scorchZones) sz.w = 0;
    syncScorchUniforms();
    // Restore all wildflowers immediately
    if (flowerLifecycle) {
      for (let i = 0; i < flowerLifecycle.meta.length; i++) {
        const fm = flowerLifecycle.meta[i];
        fm.scaleNow = 1.0;
        _fDummy.position.set(fm.x, fm.y, fm.z);
        _fDummy.rotation.set(fm.rotX, fm.rotY, fm.rotZ);
        _fDummy.scale.setScalar(fm.baseS);
        _fDummy.updateMatrix();
        flowerLifecycle.stemInst.setMatrixAt(i, _fDummy.matrix);
        flowerLifecycle.petalInst.setMatrixAt(i, _fDummy.matrix);
        flowerLifecycle.centerInst.setMatrixAt(i, _fDummy.matrix);
      }
      flowerLifecycle.stemInst.instanceMatrix.needsUpdate = true;
      flowerLifecycle.petalInst.instanceMatrix.needsUpdate = true;
      flowerLifecycle.centerInst.instanceMatrix.needsUpdate = true;
    }
  }

  function getStats() {
    let burning = 0, wet = 0, ash = 0, stumps = 0, regrowing = 0, gSum = 0, gCount = 0;
    for (const e of entities) {
      if (e.burning) burning++;
      if (e.wetness > 0.35) wet++;
      if (e.state === 'ash') ash++;
      if (e.state === 'stump') stumps++;
      if (e.state === 'regrowing') regrowing++;
      if (e.rules.canGrow) { gSum += e.state === 'stump' ? 0.35 : e.growth; gCount++; }
    }
    return {
      total: entities.length,
      burning,
      wet,
      ash,
      stumps,
      regrowing,
      avgGrowth: gCount > 0 ? +(gSum / gCount).toFixed(2) : 1.0,
    };
  }

  let chemAccum = 0;
  let petalTimer = 0;
  let flowerDirty = false;
  const CHEM_DT = 1 / 12;

  function update(dt, elapsed, windStrength, weather = {}) {
    if (dt <= 0) return;
    const rain = weather.rain ?? 0;
    const snow = weather.snow ?? 0;
    const storm = weather.storm ?? 0;
    const dryness = weather.dryness ?? 0;
    const ambientTemp = snow > 0.3 ? 0.04 : rain > 0.3 ? 0.14 : dryness > 0.4 ? 0.28 : 0.18;

    const airFactor = Math.max(0, windStrength - 1.15) + storm * 1.4;
    if (airFactor > 0.15 && snow < 0.4) {
      petalTimer -= dt;
      if (petalTimer <= 0) {
        triggerWindPluck(Math.min(8, Math.ceil(airFactor * 2.5)));
        petalTimer = Math.max(0.14, 0.72 / (0.6 + airFactor));
      }
    }

    chemAccum += dt;
    while (chemAccum >= CHEM_DT) {
      chemAccum -= CHEM_DT;
      const stepDt = CHEM_DT;
      const rainRate = rain * 0.42 + storm * 0.34;
      const dryBoost = (0.04 + dryness * 0.12 + windStrength * 0.03) * (1 - rain * 0.9);

      // Rain slowly heals scorched ash meadows back to fertile green grass!
      let scorchChanged = false;
      if (rainRate > 0.05) {
        for (const sz of scorchZones) {
          if (sz.w > 0) {
            sz.w = Math.max(0, sz.w - rainRate * 0.14 * stepDt);
            scorchChanged = true;
          }
        }
      }

      const burners = [];
      for (const e of entities) {
        const p = getEntityPos(e);
        const px = p.x, py = p.y, pz = p.z;

        // Ash piles gradually blow away / dissolve in rain & high wind
        if (e.state === 'ash') {
          if (e.ashMesh && e.ashMesh.visible) {
            const erode = (rainRate * 0.28 + Math.max(0, windStrength - 1.2) * 0.12) * stepDt;
            if (erode > 0) {
              e.ashFade = Math.max(0, e.ashFade - erode);
              e.ashMesh.scale.setScalar(Math.max(0.01, e.ashFade));
              if (Math.random() < 0.25) ashPool.spawn(px, py - 0.1, pz, windStrength * 0.8, 0.3, 0, 1.5);
              if (e.ashFade <= 0.02) e.ashMesh.visible = false;
            }
          }
          continue;
        }

        // Stream/pond water immersion check
        const cx = streamCenterX(pz);
        const hw = streamHalfWidth(pz);
        const inWater = pz > -8.2 && pz < 12.2 && Math.abs(px - cx) < hw * 0.96 && py < WATER_LEVEL + 0.38;

        if (inWater) {
          e.wetness = Math.min(1.0, e.wetness + 0.95 * stepDt);
          e.hydration = Math.min(1.0, e.hydration + 0.6 * stepDt);
          e.temp = Math.max(0.1, e.temp - 0.8 * stepDt);
        } else {
          e.wetness = Math.max(0, Math.min(1.0, e.wetness + (rainRate * e.rules.absorbRate - dryBoost * e.rules.evapRate) * stepDt));
          e.hydration = Math.max(0, Math.min(1.0, e.hydration + (rainRate * 0.35 - dryness * 0.03) * stepDt));
        }

        // Charred tree stump awakens & sprouts ONLY when watered by Monsoon / Typhoon / Rain Splash!
        if (e.state === 'stump') {
          if (e.hydration >= 0.58 && snow < 0.4) {
            e.state = 'regrowing';
            e.regrowProgress = 0.14;
            applyBotanicalGrowth(e, e.regrowProgress);
          }
          continue;
        }

        if (e.state === 'regrowing') {
          const rRate = (0.045 + e.hydration * 0.11) * (1 - snow * 0.85);
          e.regrowProgress = Math.min(1.0, e.regrowProgress + rRate * stepDt);
          applyBotanicalGrowth(e, e.regrowProgress);
          if (e.regrowProgress >= 1.0) {
            e.state = 'alive';
            e.burn = 0.0;
            e.growth = 1.0;
            if (e.saplingMesh) e.saplingMesh.visible = false;
          }
          continue;
        }

        // Campfire heat radiation
        if (campfirePos) {
          const dFire = Math.hypot(px - campfirePos.x, py - campfirePos.y, pz - campfirePos.z);
          if (dFire < 3.4) {
            const heat = Math.pow(1 - dFire / 3.4, 1.8) * 1.45;
            e.temp += heat * stepDt;
            e.wetness = Math.max(0, e.wetness - heat * 0.6 * stepDt);
          }
        }

        // Active fire combustion -> transitions directly to Ash Pile or Charred Stump at burn >= 1.0!
        if (e.burning) {
          if (e.wetness > 0.42 || rain > 0.62 || inWater) {
            e.burning = false;
            e.state = 'alive';
            e.temp = Math.max(ambientTemp, e.temp - 0.55);
            for (let k = 0; k < 5; k++) steamPool.spawn(px + (Math.random() - 0.5) * 0.4, py + 0.25, pz + (Math.random() - 0.5) * 0.4, 0.2, 1.2 + Math.random(), 0, 1.3);
            if (onSizzle) {
              _worldTmp.set(px, py, pz);
              parentGroup.localToWorld(_worldTmp);
              onSizzle(_worldTmp);
            }
          } else {
            e.temp = Math.min(1.85, e.temp + 0.35 * stepDt);
            e.burn = Math.min(1.0, e.burn + e.rules.burnRate * stepDt);
            e.wetness = Math.max(0, e.wetness - 0.35 * stepDt);
            burners.push({ x: px, y: py, z: pz, radius: e.kind === 'tree' ? 5.6 : 3.2 });
            addScorchZone(px, pz, e.kind === 'tree' ? 3.4 : 2.1, Math.min(1.0, e.burn * 1.2));
            scorchChanged = true;
            if (e.burn >= 1.0) {
              turnToAshOrStump(e);
              continue;
            }
          }
        } else {
          e.temp += (ambientTemp - e.temp) * Math.min(1, e.rules.coolRate * stepDt * (1 + snow * 1.4));
          if (e.rules.flammability > 0 && e.burn < 0.85 && e.wetness < 0.16 && e.temp >= e.rules.igniteTemp) {
            igniteEntity(e, true);
          }
        }

        // Steam puff while wet hot props dry
        e.steamCooldown = Math.max(0, e.steamCooldown - stepDt);
        if (!e.burning && e.wetness > 0.12 && e.temp > 0.42 && e.steamCooldown <= 0) {
          e.steamCooldown = 0.22;
          steamPool.spawn(px, py + 0.3, pz, 0.15 * windStrength, 1.1, 0, 1.0);
        }

        // Autonomous tree growth & occasional seed dispersal when thriving!
        if (e.rules.canGrow) {
          const targetG = Math.min(1.28, 0.94 + e.hydration * 0.34);
          e.growth += (targetG - e.growth) * stepDt * (snow > 0.35 ? 0.0 : 0.08);
          const s = e.growth;
          e.mesh.scale.set(e.baseScale.x * (0.94 + s * 0.06), e.baseScale.y * s, e.baseScale.z * (0.94 + s * 0.06));
          if (e.growth > 1.12 && snow < 0.3) {
            e.seedCooldown -= stepDt;
            if (e.seedCooldown <= 0) {
              e.seedCooldown = 9 + Math.random() * 10;
              petalPool.spawn(px, py + 1.8, pz, 1.2 + windStrength * 0.8, 0.2, (Math.random() - 0.5) * 0.6, 2.8, 0.98, 0.92, 0.55);
            }
          }
        }

        // Dirty-checked wetness darkening (and fallback tint only if char shader isn't installed)
        if (e.colorTargets.length > 0) {
          const sig = `${Math.round(e.wetness * 15)}|${e.charInstalled ? 0 : Math.round(e.burn * 20)}`;
          if (sig !== e.lastVisualSig) {
            e.lastVisualSig = sig;
            for (const ct of e.colorTargets) {
              _cTmp.copy(ct.baseColor).lerp(_cDarkWet, e.wetness * 0.42);
              if (!e.charInstalled) _cTmp.lerp(_cChar, e.burn * 0.88);
              ct.mat.color.copy(_cTmp);
            }
          }
        }
      }

      // Active Elemental Solstice Relic Orbs (Tide · Ember · Bloom) exert real biome power on nearby world!
      for (const e of entities) {
        if (e.kind !== 'orb' || !e.mesh?.userData?.relicType) continue;
        const rType = e.mesh.userData.relicType;
        const rp = getEntityPos(e);
        if (rType === 'tide') {
          // Tide Orb cools fires & hydrates nearby trees / charred stumps into young sprouts!
          for (const other of entities) {
            if (other === e || other.state === 'ash') continue;
            const op = getEntityPos(other);
            const d = Math.hypot(op.x - rp.x, op.z - rp.z);
            if (d < 4.8) {
              other.wetness = Math.min(1.0, other.wetness + 0.55 * stepDt);
              other.hydration = Math.min(1.0, other.hydration + 0.5 * stepDt);
              if (other.burning) {
                other.burning = false; other.state = 'alive'; other.temp = 0.2;
                for (let k = 0; k < 6; k++) steamPool.spawn(op.x, op.y + 0.3, op.z, 0.2, 1.4, 0, 1.2);
                if (onSizzle) { _worldTmp.set(op.x, op.y, op.z); parentGroup.localToWorld(_worldTmp); onSizzle(_worldTmp); }
              }
            }
          }
          if (Math.random() < 0.08) steamPool.spawn(rp.x, rp.y + 0.25, rp.z, 0.1, 0.65, 0, 0.85, 0.22);
        } else if (rType === 'ember') {
          // Ember Orb radiates warm hearth energy (dries wet wood & warms nearby props!)
          for (const other of entities) {
            if (other === e || other.rules.flammability <= 0 || other.state === 'ash') continue;
            const op = getEntityPos(other);
            const d = Math.hypot(op.x - rp.x, op.z - rp.z);
            if (d < 3.4) {
              other.wetness = Math.max(0, other.wetness - 0.55 * stepDt);
              other.temp += 0.26 * stepDt;
            }
          }
          if (Math.random() < 0.12) firePool.spawn(rp.x, rp.y + 0.22, rp.z, 0.12, 0.9, 0, 0.55, 0.10);
        } else if (rType === 'bloom') {
          // Bloom Orb gently heals scorch ash zones & releases swirling petals!
          for (const sz of scorchZones) {
            if (sz.w > 0 && Math.hypot(sz.x - rp.x, sz.z - rp.z) < 6.0) {
              sz.w = Math.max(0, sz.w - 0.22 * stepDt);
              scorchChanged = true;
            }
          }
          if (Math.random() < 0.15) {
            const pc = petalPalette[Math.floor(Math.random() * petalPalette.length)];
            petalPool.spawn(rp.x, rp.y + 0.3, rp.z, 0.6 + windStrength * 0.4, 0.8, (Math.random() - 0.5) * 0.6, 1.8, pc[0], pc[1], pc[2]);
          }
        }
      }

      if (scorchChanged) syncScorchUniforms();

      // Update wildflowers inside scorch zones: burn down to 0, regrow smoothly as rain washes ash away!
      if (flowerLifecycle) {
        flowerDirty = false;
        for (let i = 0; i < flowerLifecycle.meta.length; i++) {
          const fm = flowerLifecycle.meta[i];
          let sc = 0;
          for (const sz of scorchZones) {
            if (sz.w <= 0.02) continue;
            const d = Math.hypot(fm.x - sz.x, fm.z - sz.z);
            if (d < sz.r) sc = Math.max(sc, (1 - d / sz.r) * sz.w);
          }
          const targetS = Math.max(0, 1 - sc * 1.4);
          if (Math.abs(fm.scaleNow - targetS) > 0.015) {
            fm.scaleNow += (targetS - fm.scaleNow) * Math.min(1, stepDt * (targetS < fm.scaleNow ? 3.5 : 0.7));
            _fDummy.position.set(fm.x, fm.y, fm.z);
            _fDummy.rotation.set(fm.rotX, fm.rotY, fm.rotZ);
            _fDummy.scale.setScalar(Math.max(0.001, fm.baseS * fm.scaleNow));
            _fDummy.updateMatrix();
            flowerLifecycle.stemInst.setMatrixAt(i, _fDummy.matrix);
            flowerLifecycle.petalInst.setMatrixAt(i, _fDummy.matrix);
            flowerLifecycle.centerInst.setMatrixAt(i, _fDummy.matrix);
            flowerDirty = true;
          }
        }
        if (flowerDirty) {
          flowerLifecycle.stemInst.instanceMatrix.needsUpdate = true;
          flowerLifecycle.petalInst.instanceMatrix.needsUpdate = true;
          flowerLifecycle.centerInst.instanceMatrix.needsUpdate = true;
        }
      }

      // Wind-fanned downwind fire spread
      if (burners.length > 0) {
        const windBias = 1.0 + windStrength * 0.65 + storm * 0.8;
        for (const e of entities) {
          if (e.burning || e.state === 'ash' || e.state === 'stump' || e.rules.flammability <= 0) continue;
          const p = getEntityPos(e);
          for (const b of burners) {
            const dx = p.x - b.x;
            const dz = p.z - b.z;
            const dist = Math.hypot(dx, p.y - b.y, dz);
            const downwind = dx > 0 ? windBias : 0.72;
            const reach = b.radius * (dx > 0 ? Math.min(1.8, 0.95 + windStrength * 0.25) : 0.85);
            if (dist < reach) {
              const rate = (1 - dist / reach) * 0.34 * downwind * e.rules.flammability;
              e.temp += rate * stepDt;
              e.wetness = Math.max(0, e.wetness - rate * 0.45 * stepDt);
            }
          }
        }
      }
    }

    // Active volumetric fire rigs + pooled dynamic PointLights + cooling sparks + billowing dark smoke!
    let lightIdx = 0;
    for (const e of entities) {
      let rig = activeFlameRigs.get(e);
      if (!e.burning) {
        if (rig && rig.visible) rig.visible = false;
        if (e.colorTargets.length > 0) {
          for (const ct of e.colorTargets) {
            if (ct.mat.emissive && ct.mat.emissiveIntensity > 0) ct.mat.emissiveIntensity = Math.max(0, ct.mat.emissiveIntensity - dt * 2.0);
          }
        }
        continue;
      }

      const p = getEntityPos(e);
      const px = p.x, py = p.y, pz = p.z;

      // Lazy-create closed 3D volumetric fire shells engulfing this burning prop/tree (ZERO 2D stickers!)
      if (fireShellMats && !rig) {
        rig = createBurningFlameRig(e.kind, fireShellMats);
        group.add(rig);
        activeFlameRigs.set(e, rig);
      }
      if (rig) {
        rig.visible = true;
        const flare = 0.78 + 0.36 * Math.sin(Math.min(1, e.burn) * Math.PI * 0.9) + 0.06 * Math.sin(elapsed * 11.0 + e.temp * 4.0);
        rig.position.set(px, e.kind === 'tree' ? py - 1.25 : py + 0.06, pz);
        rig.scale.set(flare * (0.96 + 0.05 * Math.sin(elapsed * 12.0)), flare * (1.0 + 0.07 * Math.cos(elapsed * 9.0)), flare);
        rig.rotation.y += dt * 0.42; // subtle spiraling updraft rotation
      }

      // Progressive tree bark charring & slight canopy withering during active burn
      if (e.kind === 'tree') {
        if (e.mesh.userData.barkMat && e.mesh.userData.baseBarkColor) {
          e.mesh.userData.barkMat.color.copy(e.mesh.userData.baseBarkColor).lerp(_cChar, Math.min(1, e.burn * 1.15));
        }
        if (e.mesh.userData.canopyMesh) {
          const wither = Math.max(0.55, 1.0 - e.burn * 0.38);
          e.mesh.userData.canopyMesh.scale.set(wither, wither, wither);
        }
      }

      // Sync procedural bottom-to-top wood charring + pulsing glowing ember fissures!
      e.burnUniform.value = Math.min(1.0, Math.max(0.22, e.burn * 1.25));

      // Dynamic flickering orange firelight illuminating surrounding grass/cobbles/trees (pooled max 3)
      if (lightIdx < fireLights.length) {
        const fl = fireLights[lightIdx++];
        fl.position.set(px, py + (e.kind === 'tree' ? 2.2 : 0.92), pz);
        fl.intensity = (e.kind === 'tree' ? 5.4 : 3.6) * (0.85 + 0.22 * Math.sin(elapsed * 14.0 + lightIdx * 2.1));
      }

      // Crisp cooling white-gold -> orange -> deep-red sparks flying downwind
      if (Math.random() < Math.min(0.95, dt * (e.kind === 'tree' ? 36 : 22))) {
        const spread = e.kind === 'tree' ? 1.55 : 0.36;
        firePool.spawn(
          px + (Math.random() - 0.5) * spread,
          py + (e.kind === 'tree' ? Math.random() * 2.0 : 0.15),
          pz + (Math.random() - 0.5) * spread,
          windStrength * 0.65 + (Math.random() - 0.5) * 0.85,
          1.9 + Math.random() * 1.9,
          (Math.random() - 0.5) * 0.65,
          0.65 + Math.random() * 0.55,
          e.kind === 'tree' ? 0.18 : 0.13
        );
      }
      // Realistic billowing dark charcoal -> warm-grey wood smoke plume
      if (Math.random() < Math.min(0.95, dt * (e.kind === 'tree' ? 18 : 11))) {
        smokePool.spawn(
          px + (Math.random() - 0.5) * (e.kind === 'tree' ? 1.2 : 0.35),
          py + (e.kind === 'tree' ? 2.2 : 0.68),
          pz + (Math.random() - 0.5) * (e.kind === 'tree' ? 1.2 : 0.35),
          windStrength * 0.75 + (Math.random() - 0.5) * 0.35,
          1.5 + Math.random() * 0.9,
          (Math.random() - 0.5) * 0.3,
          2.2 + Math.random() * 1.1,
          e.kind === 'tree' ? 0.95 : 0.48
        );
      }
      if (Math.random() < Math.min(0.55, dt * 8)) {
        ashPool.spawn(px + (Math.random() - 0.5) * 0.7, py + (e.kind === 'tree' ? 1.5 : 0.45), pz + (Math.random() - 0.5) * 0.7, windStrength * 0.95, 0.8, 0, 2.2);
      }
    }
    while (lightIdx < fireLights.length) {
      fireLights[lightIdx++].intensity = 0;
    }

    firePool.update(dt, windStrength * 0.75, 0.45, 0.55, elapsed);
    smokePool.update(dt, windStrength * 0.95, 0.25, 0.35, elapsed);
    steamPool.update(dt, windStrength * 0.85, 0.35, 0.22, elapsed);
    petalPool.update(dt, (windStrength * 0.7 + storm * 2.2) * 1.4, -0.75, 0.85, elapsed);
    ashPool.update(dt, windStrength * 0.9 + storm * 1.5, -0.35, 0.55, elapsed);
  }

  function setRegrowStage(progress) {
    let count = 0;
    for (const e of entities) {
      if (e.kind === 'tree' && (e.state === 'stump' || e.state === 'regrowing')) {
        e.state = progress >= 1 ? 'alive' : 'regrowing';
        e.regrowProgress = progress;
        applyBotanicalGrowth(e, progress);
        count++;
      }
    }
    return count;
  }

  function getActiveFires() {
    const out = [];
    for (const e of entities) {
      if (e.burning) {
        const p = getEntityPos(e);
        out.push({ x: p.x, y: p.y, z: p.z, kind: e.kind });
      }
    }
    return out;
  }

  // @gognaa #6 Synergy + #20 Systems That Collide: Wind gusts fan active fires hotter & cast extra sparks downwind!
  function fanActiveFires(boost = 1.0) {
    let fanned = 0;
    for (const e of entities) {
      if (!e.burning) continue;
      e.burn = Math.min(1.0, e.burn + 0.14 * boost);
      e.temp = Math.min(1.5, e.temp + 0.35 * boost);
      const p = getEntityPos(e);
      for (let k = 0; k < 14; k++) {
        firePool.spawn(
          p.x + (Math.random() - 0.5) * 0.6,
          p.y + 0.4 + Math.random() * 0.8,
          p.z + (Math.random() - 0.5) * 0.6,
          3.2 + Math.random() * 2.5,
          1.6 + Math.random() * 1.8,
          (Math.random() - 0.5) * 1.8,
          0.95 + Math.random() * 0.5,
          0.16
        );
      }
      fanned++;
    }
    return fanned;
  }

  return {
    syncDynamicBodies,
    syncTrees,
    removeEntityByMesh,
    getActiveFires,
    igniteNearest,
    fanActiveFires,
    finishBurn,
    setRegrowStage,
    splashWater,
    triggerWindPluck,
    resetAll,
    getStats,
    update,
  };
}
