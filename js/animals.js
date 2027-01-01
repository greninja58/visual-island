import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mulberry32, clamp } from './noise.js';
import {
  getMainIslandRadiusAt,
  eastRadiusAt,
  westRadiusAt,
  northRadiusAt,
  sampleMainTopHeight,
  sampleEastTopHeight,
  sampleWestTopHeight,
  sampleNorthTopHeight,
  streamCenterX,
  streamHalfWidth,
  STREAM_START_Z,
  WATER_LEVEL,
  PAVILION_POS,
} from './island.js';

// =========================================================
// Autonomous Textured Rigged Wildlife System
//   Species:
//     - 4 Foxes (fox.glb: Survey / Walk / Run crossfaded skeletal rigs)
//         · 2 Red Foxes on Main Island meadows
//         · 1 Mystical Ivory-Gold Shrine Kitsune on East Solstice Shrine
//         · 1 Silver Frost Fox in West Orchard Terrace
//     - 2 Wild Highland Horses (horse.glb: animated gallop rig + painted PBR coat textures)
//         · 1 Rich Chestnut Bay & 1 Dappled Palomino roaming the 2x Main Island plains
//     - 3 Tarn Pond Ducks (duck.glb: textured waterfowl paddling along the wide winding tarn)
//
//   Decoupled FSM + Steering AI:
//     Land: wander | sniff | dig | sit | sleep | seek_water | drink | play_prop | greet_animal | visit_campfire | survey_graze | flee_fire | storm_run
//     Duck: swim | preen | sleep_float | dabble
//   Full world integration:
//     - Terrain height + slope grounding + cozy belly-sink rest/sleep poses (zero floating feet!)
//     - Pooled earth/snow/pollen/breath particle emitter for digging, sniffing & cold-air sleep wisps
//     - Elementals (flees fire, warms near campfire at night/winter, seeks water, snow-dusted, wet in Monsoon)
//     - Rapier3D prop interaction (curious foxes/horses bump & push dynamic crates/orbs!)
//     - 3D HRTF Spatial Audio calls (yip, whinny, quack positioned at live world coords)
//     - Zero per-frame heap allocations!
// =========================================================

function makeHorseCoatTexture(palette = 'chestnut') {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  const rng = mulberry32(palette === 'chestnut' ? 4011 : 8093);

  const gr = ctx.createLinearGradient(0, 0, 0, size);
  if (palette === 'chestnut') {
    gr.addColorStop(0, '#5a2d18');
    gr.addColorStop(0.5, '#8c4924');
    gr.addColorStop(1, '#3c1f10');
  } else {
    gr.addColorStop(0, '#d8ccb4');
    gr.addColorStop(0.5, '#efe4cc');
    gr.addColorStop(1, '#b8a68a');
  }
  ctx.fillStyle = gr;
  ctx.fillRect(0, 0, size, size);

  // Subtle dappled coat mottling & muscular hair streaks
  for (let i = 0; i < 180; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 6 + rng() * 16;
    const ry = 3 + rng() * 8;
    ctx.fillStyle = palette === 'chestnut'
      ? `rgba(${rng() > 0.5 ? 168 : 48}, ${rng() > 0.5 ? 88 : 24}, 22, ${0.08 + rng() * 0.14})`
      : `rgba(${rng() > 0.45 ? 255 : 165}, ${rng() > 0.45 ? 248 : 148}, ${rng() > 0.45 ? 235 : 122}, ${0.12 + rng() * 0.18})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, (rng() - 0.5) * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeFoxfireGlowTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0.0, 'rgba(255, 245, 200, 1.0)');
  g.addColorStop(0.28, 'rgba(255, 196, 86, 0.85)');
  g.addColorStop(0.62, 'rgba(240, 128, 34, 0.28)');
  g.addColorStop(1.0, 'rgba(240, 100, 20, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const _foxfireGlowTex = makeFoxfireGlowTexture();

function makeSpiritHaloMesh() {
  const group = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.45, 1.08, 0.42),
    transparent: true,
    opacity: 0.62,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.022, 6, 28), mat);
  ring.rotation.x = Math.PI * 0.45;
  group.add(ring);

  // 3 orbiting Kitsunebi (feathered additive spirit-flame wisps — zero hard sphere edges!)
  const orbCoreGeo = new THREE.SphereGeometry(0.044, 10, 8);
  const foxfires = [];
  for (let i = 0; i < 3; i++) {
    const fg = new THREE.Group();
    const core = new THREE.Mesh(orbCoreGeo, new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.55, 1.18, 0.52),
    }));
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: _foxfireGlowTex,
      color: new THREE.Color(1.35, 0.92, 0.36),
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    sprite.scale.set(0.44, 0.44, 1);
    fg.add(core, sprite);
    group.add(fg);
    foxfires.push(fg);
  }
  const auraLight = new THREE.PointLight(0xffb84a, 1.25, 8.5, 1.6);
  auraLight.position.y = 0.25;
  group.add(auraLight);

  group.position.y = 0.72;
  group.userData = { ring, foxfires, auraLight };
  return group;
}

export const ANIMAL_STATE_LABELS = {
  cross_bridge: 'Crossing Bridge',
  wander: 'Wandering',
  sprint: 'Sprinting',
  sniff: 'Sniffing',
  dig: 'Digging',
  sit: 'Sitting',
  sleep: 'Sleeping',
  seek_shelter: 'Seeking Shelter',
  shelter_rest: 'Sheltered',
  huddle_storm: 'Bracing Storm',
  shade_rest: 'Resting in Shade',
  seek_water: 'Heading to Water',
  drink: 'Drinking',
  play_prop: 'Playing',
  greet_animal: 'Greeting',
  visit_campfire: 'Warming Up',
  survey_graze: 'Grazing',
  flee_fire: 'Fleeing Fire',
  storm_run: 'Galloping',
  swim: 'Swimming',
  preen: 'Preening',
  sleep_float: 'Napping',
  dabble: 'Foraging',
};

export function createAnimalSystem({
  parentGroup,
  islandOffsets,
  sharedUniforms,
  getDynamicBodies,
  getActiveFires,
  solidObstacles = [],
  trees = [],
  bridges = [],
  campfirePos = null,
  audio,
}) {
  const rng = mulberry32(771239);
  const group = new THREE.Group();
  parentGroup.add(group);

  const loader = new GLTFLoader();
  const animals = [];
  const mixers = [];

  // Shared wake ripple ring geometry for paddling ducks
  const wakeGeo = new THREE.RingGeometry(0.22, 0.30, 18);
  wakeGeo.rotateX(-Math.PI * 0.5);

  // Pooled 3D particle system for animal digging clods, sniffing pollen motes & sleeping breath wisps!
  const PARTICLE_COUNT = 96;
  const pPos = new Float32Array(PARTICLE_COUNT * 3);
  const pCol = new Float32Array(PARTICLE_COUNT * 3);
  const pVel = new Float32Array(PARTICLE_COUNT * 3);
  const pLife = new Float32Array(PARTICLE_COUNT);
  const pMaxLife = new Float32Array(PARTICLE_COUNT);
  const pGrav = new Float32Array(PARTICLE_COUNT);
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    pPos[i * 3 + 1] = -999;
    pMaxLife[i] = 1;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const pCanvas = document.createElement('canvas');
  pCanvas.width = 64; pCanvas.height = 64;
  const pCtx = pCanvas.getContext('2d');
  const pGrad = pCtx.createRadialGradient(32, 32, 4, 32, 32, 30);
  pGrad.addColorStop(0, 'rgba(255,255,255,1)');
  pGrad.addColorStop(0.55, 'rgba(255,255,255,0.78)');
  pGrad.addColorStop(1, 'rgba(255,255,255,0)');
  pCtx.fillStyle = pGrad;
  pCtx.fillRect(0, 0, 64, 64);
  const pSpriteTex = new THREE.CanvasTexture(pCanvas);
  const pMat = new THREE.PointsMaterial({
    size: 0.16,
    map: pSpriteTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.74,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const animalParticles = new THREE.Points(pGeo, pMat);
  animalParticles.frustumCulled = false;
  group.add(animalParticles);
  let pCursor = 0;
  function emitParticle(x, y, z, vx, vy, vz, r, g, b, life = 0.65, grav = 9.0) {
    const i = pCursor;
    pCursor = (pCursor + 1) % PARTICLE_COUNT;
    const i3 = i * 3;
    pPos[i3] = x; pPos[i3 + 1] = y; pPos[i3 + 2] = z;
    pVel[i3] = vx; pVel[i3 + 1] = vy; pVel[i3 + 2] = vz;
    pCol[i3] = r; pCol[i3 + 1] = g; pCol[i3 + 2] = b;
    pLife[i] = life;
    pMaxLife[i] = life;
    pGrav[i] = grav;
  }

  // ---- Pooled Sculpted 3D Dug-Soil Holes & Loose-Earth Rim Mounds ----
  function makeDugPitTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d');
    const hRng = mulberry32(5519);
    // Deep ambient-shadow center -> churned dark loam -> transparent feathered edge
    const g = ctx.createRadialGradient(size * 0.5, size * 0.5, 8, size * 0.5, size * 0.5, size * 0.48);
    g.addColorStop(0.0, 'rgba(18, 11, 7, 0.98)');
    g.addColorStop(0.42, 'rgba(46, 29, 17, 0.96)');
    g.addColorStop(0.70, 'rgba(78, 52, 30, 0.85)');
    g.addColorStop(0.90, 'rgba(94, 66, 38, 0.35)');
    g.addColorStop(1.0, 'rgba(94, 66, 38, 0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(size * 0.5, size * 0.5, size * 0.49, 0, Math.PI * 2);
    ctx.fill();
    // Organic soil granules & churned root specks inside the hollow
    for (let i = 0; i < 220; i++) {
      const a = hRng() * Math.PI * 2;
      const r = Math.sqrt(hRng()) * size * 0.40;
      const x = size * 0.5 + Math.cos(a) * r;
      const y = size * 0.5 + Math.sin(a) * r;
      const s = 1.5 + hRng() * 4.2;
      ctx.fillStyle = hRng() > 0.45 ? 'rgba(116, 82, 48, 0.32)' : 'rgba(24, 15, 9, 0.45)';
      ctx.beginPath();
      ctx.ellipse(x, y, s, s * 0.7, hRng() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  const MAX_HOLES = 12;
  const dugPitTex = makeDugPitTexture();
  const dugPitGeo = new THREE.PlaneGeometry(0.92, 0.92);
  dugPitGeo.rotateX(-Math.PI * 0.5);
  const dugRimGeo = new THREE.TorusGeometry(0.32, 0.088, 7, 18);
  dugRimGeo.rotateX(Math.PI * 0.5);
  const dPos = dugRimGeo.attributes.position;
  for (let vi = 0; vi < dPos.count; vi++) {
    const vx = dPos.getX(vi), vy = dPos.getY(vi), vz = dPos.getZ(vi);
    const n = 0.90 + 0.15 * Math.sin(vx * 6.5 + vz * 5.0) * Math.cos(vz * 7.0 - vy * 4.0);
    dPos.setXYZ(vi, vx * n, vy * (0.48 + 0.24 * Math.sin(vx * 5.5 + vz * 4.5)), vz * n);
  }
  dugRimGeo.computeVertexNormals();
  const clodGeo = new THREE.DodecahedronGeometry(0.055, 0);

  const dugHoles = [];
  const _holeBaseDry = new THREE.Color(0x6e4a2b);
  const _holeWet = new THREE.Color(0x3a2617);
  const _holeSnow = new THREE.Color(0xc8d2da);
  const _holeCol = new THREE.Color();

  function createDugHoleSlot() {
    const hg = new THREE.Group();
    hg.visible = false;
    const pitMat = new THREE.MeshStandardMaterial({
      map: dugPitTex,
      transparent: true,
      opacity: 0.96,
      roughness: 0.94,
      metalness: 0.0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const pit = new THREE.Mesh(dugPitGeo, pitMat);
    pit.position.y = 0.032;
    pit.receiveShadow = true;
    hg.add(pit);

    const rimMat = new THREE.MeshStandardMaterial({
      color: 0x6e4a2b,
      roughness: 0.95,
      metalness: 0.02,
    });
    const rim = new THREE.Mesh(dugRimGeo, rimMat);
    rim.position.y = 0.015;
    rim.receiveShadow = true;
    rim.castShadow = false; // tiny low berm — skip shadow caster pass for buttery FPS!
    hg.add(rim);

    // 4 scattered overturned soil clods beside the pit lip
    const clodAngs = [0.4, 1.9, 3.6, 5.1];
    for (const ca of clodAngs) {
      const clod = new THREE.Mesh(clodGeo, rimMat);
      const r = 0.38 + (ca % 0.5) * 0.25;
      clod.position.set(Math.cos(ca) * r, 0.032, Math.sin(ca) * r);
      clod.scale.set(1.2, 0.72, 1.0);
      clod.castShadow = false;
      clod.receiveShadow = true;
      hg.add(clod);
    }

    group.add(hg);
    return {
      group: hg,
      pitMat,
      rimMat,
      active: false,
      x: 0,
      z: 0,
      y: 0,
      depth: 0,    // grows 0 -> 1 while animal digs
      life: 0,     // lingers at 1.0, slowly heals -> 0
    };
  }
  for (let hi = 0; hi < MAX_HOLES; hi++) dugHoles.push(createDugHoleSlot());

  // ---- #16 Leave Footprints: 1-draw-call feathered radial paw/hoof depressions (zero hard coin discs!) ----
  function makeFootprintTexture() {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const x = c.getContext('2d');
    x.clearRect(0, 0, 64, 64);
    // Soft feathered recessed shadow pit
    const g = x.createRadialGradient(32, 34, 4, 32, 32, 26);
    g.addColorStop(0.0, 'rgba(30, 36, 46, 0.72)');
    g.addColorStop(0.55, 'rgba(42, 48, 58, 0.42)');
    g.addColorStop(0.82, 'rgba(220, 228, 238, 0.16)'); // subtle raised outer lip highlight
    g.addColorStop(1.0, 'rgba(220, 228, 238, 0.0)');
    x.fillStyle = g;
    x.beginPath();
    x.ellipse(32, 32, 22, 27, 0, 0, Math.PI * 2);
    x.fill();
    // 4 tiny organic toe/paw pad indents near front
    x.fillStyle = 'rgba(18, 24, 34, 0.55)';
    for (const [tx, ty, tr] of [[22, 18, 4.2], [29, 14, 4.2], [35, 14, 4.2], [42, 18, 4.2]]) {
      x.beginPath(); x.ellipse(tx, ty, tr, tr * 1.15, 0, 0, Math.PI * 2); x.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
  const MAX_PRINTS = 120;
  const printPitGeo = new THREE.PlaneGeometry(0.24, 0.30);
  printPitGeo.rotateX(-Math.PI * 0.5);
  const printPitMat = new THREE.MeshBasicMaterial({
    map: makeFootprintTexture(),
    color: 0xb0c2d6,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const printPitInst = new THREE.InstancedMesh(printPitGeo, printPitMat, MAX_PRINTS);
  printPitInst.frustumCulled = false;
  const printSlots = Array.from({ length: MAX_PRINTS }, () => ({ active: false, x: 0, y: -999, z: 0, yaw: 0, sx: 1, sz: 1, life: 0 }));
  let printCursor = 0;
  const _pMat = new THREE.Matrix4();
  const _pPos = new THREE.Vector3();
  const _pQuat = new THREE.Quaternion();
  const _pScale = new THREE.Vector3();
  const _pEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  for (let pi = 0; pi < MAX_PRINTS; pi++) {
    _pMat.makeScale(0, 0, 0);
    printPitInst.setMatrixAt(pi, _pMat);
  }
  printPitInst.instanceMatrix.needsUpdate = true;
  group.add(printPitInst);

  function stampFootprint(wx, gy, wz, yaw, size = 1.0) {
    const s = printSlots[printCursor];
    printCursor = (printCursor + 1) % MAX_PRINTS;
    s.active = true;
    s.x = wx;
    s.y = gy + 0.022;
    s.z = wz;
    s.yaw = yaw;
    s.sx = size;
    s.sz = size;
    s.life = 1.0;
  }

  // ---- #14 Darken the Corners: 1-draw-call InstancedMesh Contact AO under every land animal ----
  const MAX_ANIM_AO = 12;
  const aoC = document.createElement('canvas');
  aoC.width = 64; aoC.height = 64;
  const aoX = aoC.getContext('2d');
  const aoGrad = aoX.createRadialGradient(32, 32, 4, 32, 32, 30);
  aoGrad.addColorStop(0.0, 'rgba(12, 10, 8, 0.46)');
  aoGrad.addColorStop(0.55, 'rgba(14, 12, 10, 0.22)');
  aoGrad.addColorStop(1.0, 'rgba(14, 12, 10, 0.0)');
  aoX.fillStyle = aoGrad;
  aoX.fillRect(0, 0, 64, 64);
  const animAoGeo = new THREE.PlaneGeometry(1, 1);
  animAoGeo.rotateX(-Math.PI * 0.5);
  const animAoMat = new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(aoC),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const animAoInst = new THREE.InstancedMesh(animAoGeo, animAoMat, MAX_ANIM_AO);
  animAoInst.frustumCulled = false;
  for (let ai = 0; ai < MAX_ANIM_AO; ai++) {
    _pMat.makeScale(0, 0, 0);
    animAoInst.setMatrixAt(ai, _pMat);
  }
  animAoInst.instanceMatrix.needsUpdate = true;
  group.add(animAoInst);

  const _mudPitCol = new THREE.Color(0x523926);
  const _snowPitCol = new THREE.Color(0x9ab0c7);
  let _printRefreshAccum = 0;

  function digOrDeepenHole(wx, wz, info, growAmt, yaw) {
    // Reuse existing nearby hole within 1.15m so digging repeatedly widens the real hole!
    let slot = null;
    let bestD = 1.15;
    for (let hi = 0; hi < dugHoles.length; hi++) {
      const h = dugHoles[hi];
      if (!h.active) continue;
      const d = Math.hypot(h.x - wx, h.z - wz);
      if (d < bestD) { bestD = d; slot = h; }
    }
    if (!slot) {
      // Find inactive slot or recycle the most-healed/oldest hole
      slot = dugHoles.find((h) => !h.active);
      if (!slot) {
        slot = dugHoles.reduce((a, b) => (a.life < b.life ? a : b));
      }
      const lx = wx - info.offset.x;
      const lz = wz - info.offset.z;
      const gy = info.offset.y + info.topH(lx, lz);
      const gxPlus = info.offset.y + info.topH(lx + 0.3, lz);
      const gzPlus = info.offset.y + info.topH(lx, lz + 0.3);
      slot.active = true;
      slot.x = wx;
      slot.z = wz;
      slot.y = gy;
      slot.depth = 0.22;
      slot.life = 1.0;
      slot.group.position.set(wx, gy, wz);
      slot.group.rotation.set(
        Math.atan2(gy - gzPlus, 0.3) * 0.75,
        yaw,
        Math.atan2(gxPlus - gy, 0.3) * 0.75
      );
      slot.group.visible = true;
    }
    slot.depth = Math.min(1.0, slot.depth + growAmt);
    slot.life = 1.0;
    const sc = 0.38 + slot.depth * 0.78;
    slot.group.scale.set(sc, 0.45 + slot.depth * 0.85, sc);
  }

  function islandSampler(islandName) {
    if (islandName === 'east') {
      return { name: 'east', offset: islandOffsets.east, radiusAt: eastRadiusAt, topH: sampleEastTopHeight, safePad: 2.2 };
    }
    if (islandName === 'west') {
      return { name: 'west', offset: islandOffsets.west, radiusAt: westRadiusAt, topH: sampleWestTopHeight, safePad: 2.6 };
    }
    if (islandName === 'north') {
      return { name: 'north', offset: islandOffsets.north, radiusAt: northRadiusAt, topH: sampleNorthTopHeight, safePad: 2.2 };
    }
    return { name: 'main', offset: new THREE.Vector3(0, 0, 0), radiusAt: getMainIslandRadiusAt, topH: sampleMainTopHeight, safePad: 3.0 };
  }

  // Pre-sampled fast bridge lookup tables (zero per-frame heap allocations!)
  const bridgeTables = bridges.map((b) => {
    const N = 24;
    const pts = [], tangs = [], rights = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const p = b.curve.getPointAt(t);
      const tg = b.curve.getTangentAt(t).normalize();
      const rt = new THREE.Vector3(-tg.z, 0, tg.x).normalize();
      pts.push(p); tangs.push(tg); rights.push(rt);
    }
    return { ...b, N, pts, tangs, rights };
  });

  function queryBridgeAt(x, z, extraMargin = 0.35) {
    let best = null;
    let bestDist = Infinity;
    for (let bi = 0; bi < bridgeTables.length; bi++) {
      const b = bridgeTables[bi];
      const maxLat = b.halfWidth + extraMargin;
      for (let i = 0; i < b.N; i++) {
        const a = b.pts[i], c = b.pts[i + 1];
        const abx = c.x - a.x, abz = c.z - a.z;
        const lenSq = abx * abx + abz * abz;
        if (lenSq < 1e-6) continue;
        const s = clamp(((x - a.x) * abx + (z - a.z) * abz) / lenSq, 0, 1);
        const px = a.x + abx * s, pz = a.z + abz * s;
        const d = Math.hypot(x - px, z - pz);
        if (d <= maxLat && d < bestDist) {
          bestDist = d;
          const t = (i + s) / b.N;
          const py = a.y + (c.y - a.y) * s;
          const tg = b.tangs[i], rt = b.rights[i];
          const lat = (x - px) * rt.x + (z - pz) * rt.z;
          best = { bridge: b, t, px, py, pz, tg, rt, lat, dist: d };
        }
      }
    }
    return best;
  }

  function pickBridgeCrossingFor(a) {
    const curIsland = a.info.name || 'main';
    const cands = bridgeTables.filter((b) => b.fromIsland === curIsland || b.toIsland === curIsland);
    if (!cands.length) return null;
    const b = cands[Math.floor(rng() * cands.length)];
    const midIdx = Math.floor(b.N * 0.5);
    const goForward = b.fromIsland === curIsland && (b.toIsland !== curIsland || a.pos.x < b.pts[midIdx].x);
    // Build ordered waypoint path: approach -> entry -> arch quarter -> center -> arch 3/4 -> exit -> landing
    const idxs = goForward ? [0, Math.floor(b.N * 0.25), midIdx, Math.floor(b.N * 0.75), b.N] : [b.N, Math.floor(b.N * 0.75), midIdx, Math.floor(b.N * 0.25), 0];
    const startP = b.pts[idxs[0]], startT = b.tangs[idxs[0]];
    const endP = b.pts[idxs[idxs.length - 1]], endT = b.tangs[idxs[idxs.length - 1]];
    const sSign = goForward ? -1 : 1;
    const eSign = goForward ? 1 : -1;
    const waypoints = [
      { x: startP.x + startT.x * sSign * 2.1, z: startP.z + startT.z * sSign * 2.1, isBridge: true },
      ...idxs.map((k) => ({ x: b.pts[k].x, z: b.pts[k].z, isBridge: true })),
      { x: endP.x + endT.x * eSign * 2.6, z: endP.z + endT.z * eSign * 2.6, isBridge: false },
    ];
    return { bridge: b, goal: waypoints[waypoints.length - 1], waypoints };
  }

  // Clamp/push any candidate point out of water, windmill tower, boulders & cliff rim
  function sanitizeGoal(wx, wz, info, side, animalR = 0.72, allowWater = false) {
    const p = { x: wx, z: wz };
    const relX = p.x - info.offset.x, relZ = p.z - info.offset.z;
    const rad = Math.hypot(relX, relZ);
    const maxR = info.radiusAt(Math.atan2(relZ, relX)) - info.safePad - 0.8;
    if (rad > maxR && rad > 0.001) {
      p.x = info.offset.x + (relX / rad) * maxR;
      p.z = info.offset.z + (relZ / rad) * maxR;
    }
    if (info.offset.lengthSq() < 0.1) {
      if (!allowWater && isInMainWater(p.x, p.z)) {
        const cx = streamCenterX(p.z);
        const hw = streamHalfWidth(p.z) * 1.25 + 0.6;
        const s = side || (p.x >= cx ? 1 : -1);
        p.x = cx + s * hw;
      }
      const pdx = p.x - PAVILION_POS.x, pdz = p.z - PAVILION_POS.z;
      const pMin = 3.9 + animalR;
      const pd = Math.hypot(pdx, pdz);
      if (pd < pMin) {
        const nx = pd > 0.01 ? pdx / pd : 1, nz = pd > 0.01 ? pdz / pd : 0;
        p.x = PAVILION_POS.x + nx * pMin;
        p.z = PAVILION_POS.z + nz * pMin;
      }
    }
    const tmp = new THREE.Vector3(p.x, 0, p.z);
    pushOutOfObstacles(tmp, animalR + 0.15);
    return { x: tmp.x, z: tmp.z };
  }

  // 12-slot Context Steering ring (Andrew Fray GDC method — zero deadlocks, zero flip-flopping!)
  const CTX_N = 12;
  const CTX_DX = new Float32Array(CTX_N);
  const CTX_DZ = new Float32Array(CTX_N);
  const _ctxInt = new Float32Array(CTX_N);
  const _ctxDan = new Float32Array(CTX_N);
  for (let k = 0; k < CTX_N; k++) {
    const ang = (k / CTX_N) * Math.PI * 2;
    CTX_DX[k] = Math.sin(ang);
    CTX_DZ[k] = Math.cos(ang);
  }

  // Fast dry-land & obstacle collision helpers (keeps EVERY animal strictly dry and out of trees/boulders/pillars!)
  function isInMainWater(lx, lz) {
    if (lz > STREAM_START_Z + 0.3 && Math.abs(lx - streamCenterX(lz)) < streamHalfWidth(lz) * 1.02) return true;
    return sampleMainTopHeight(lx, lz) < WATER_LEVEL + 0.16;
  }

  function isBlockedByObstacle(wx, wz, animalR, ignoreDist = 0) {
    for (let oi = 0; oi < solidObstacles.length; oi++) {
      const ob = solidObstacles[oi];
      const ox = ob.pos.x, oz = ob.pos.z;
      const r = (ob.radius ?? 0.5) + animalR + ignoreDist;
      const dx = wx - ox, dz = wz - oz;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  // ---- Natural Shelter Registry (West Orchard Tea Gazebo shed, Windmill porch eave, & healthy leafy tree canopies!) ----
  const gazeboShelter = {
    x: islandOffsets.west.x - 0.5,
    z: islandOffsets.west.z - 0.3,
    roofR: 3.15,
    islandOffset: islandOffsets.west,
    kind: 'gazebo',
  };
  const pavilionEaveShelter = {
    x: PAVILION_POS.x + 2.4,
    z: PAVILION_POS.z + 2.6,
    roofR: 2.35,
    islandOffset: new THREE.Vector3(0, 0, 0),
    kind: 'shed',
  };

  function isHealthyLeafyTree(t, fires) {
    if (!t || t.kind !== 'tree' || !t.obj) return false;
    const ud = t.obj.userData;
    if (ud?.canopyMesh && ud.canopyMesh.visible === false) return false;
    const g = ud?.canopyMat?.uniforms?.uGrow?.value;
    if (typeof g === 'number' && g < 0.65) return false;
    const tx = t.obj.position.x, tz = t.obj.position.z;
    for (let fi = 0; fi < fires.length; fi++) {
      if (Math.hypot(tx - fires[fi].x, tz - fires[fi].z) < 5.0) return false;
    }
    return true;
  }

  function getShelterStatus(wx, wz, info, fires) {
    // 1. Check roofed Tea Gazebo shed (West Orchard)
    if (info.offset.distanceTo(gazeboShelter.islandOffset) < 1.0) {
      if (Math.hypot(wx - gazeboShelter.x, wz - gazeboShelter.z) <= gazeboShelter.roofR) {
        return { sheltered: true, kind: 'gazebo' };
      }
    }
    // 2. Check Windmill porch eave shelter (Main Island)
    if (info.offset.lengthSq() < 0.1) {
      if (Math.hypot(wx - pavilionEaveShelter.x, wz - pavilionEaveShelter.z) <= pavilionEaveShelter.roofR) {
        return { sheltered: true, kind: 'shed' };
      }
    }
    // 3. Check healthy unburned leafy tree canopies on the same island
    for (let ti = 0; ti < trees.length; ti++) {
      const t = trees[ti];
      if (!isHealthyLeafyTree(t, fires)) continue;
      if (t.islandCenter && t.islandCenter.distanceTo(info.offset) > 1.5) continue;
      const d = Math.hypot(wx - t.obj.position.x, wz - t.obj.position.z);
      if (d <= 2.95) return { sheltered: true, kind: 'tree' };
    }
    return { sheltered: false, kind: null };
  }

  function findNearestShelterSpot(a, fires, { preferSolidShed = false, shadeOnly = false } = {}) {
    const info = a.info;
    const animalR = a.colRadius ?? 0.65;
    let best = null;
    let bestScore = Infinity;

    function considerCandidate(cx, cz, standDist, kind) {
      if (shadeOnly && kind !== 'tree') return;
      // On main island, prefer shelters on the animal's own dry side of the tarn
      if (info.offset.lengthSq() < 0.1 && cz > STREAM_START_Z + 0.5) {
        const sSide = Math.sign(cx - streamCenterX(cz));
        if (a.side && sSide !== a.side) return;
      }
      const d = Math.hypot(cx - a.pos.x, cz - a.pos.z);
      // During Typhoon, solid stone/wood sheds win decisively over swaying trees!
      const isSolid = kind === 'gazebo' || kind === 'shed';
      const score = preferSolidShed ? (isSolid ? d : d + 40.0) : d;
      if (score >= bestScore) return;
      // Pick dry unobstructed standing spot right beneath the canopy/roof!
      for (let k = 0; k < 8; k++) {
        const ang = (k / 8) * Math.PI * 2 + Math.atan2(a.pos.z - cz, a.pos.x - cx);
        const sx = cx + Math.cos(ang) * standDist;
        const sz = cz + Math.sin(ang) * standDist;
        if (info.offset.lengthSq() < 0.1 && isInMainWater(sx, sz)) continue;
        if (isBlockedByObstacle(sx, sz, animalR, 0.1)) continue;
        best = { x: sx, z: sz, kind };
        bestScore = score;
        return;
      }
    }

    if (info.offset.distanceTo(gazeboShelter.islandOffset) < 1.0) {
      considerCandidate(gazeboShelter.x, gazeboShelter.z, 1.45, 'gazebo');
    }
    if (info.offset.lengthSq() < 0.1) {
      considerCandidate(pavilionEaveShelter.x, pavilionEaveShelter.z, 1.35, 'shed');
    }
    for (let ti = 0; ti < trees.length; ti++) {
      const t = trees[ti];
      if (!isHealthyLeafyTree(t, fires)) continue;
      if (t.islandCenter && t.islandCenter.distanceTo(info.offset) > 1.5) continue;
      const trunkR = t.radius ?? 0.45;
      considerCandidate(t.obj.position.x, t.obj.position.z, trunkR + animalR + 0.48, 'tree');
    }
    return best;
  }

  function pushOutOfObstacles(pos, animalR) {
    for (let pass = 0; pass < 2; pass++) {
      for (let oi = 0; oi < solidObstacles.length; oi++) {
        const ob = solidObstacles[oi];
        const dx = pos.x - ob.pos.x;
        const dz = pos.z - ob.pos.z;
        const minR = (ob.radius ?? 0.5) + animalR;
        const dSq = dx * dx + dz * dz;
        if (dSq < minR * minR) {
          const d = Math.max(0.001, Math.sqrt(dSq));
          pos.x = ob.pos.x + (dx / d) * minR;
          pos.z = ob.pos.z + (dz / d) * minR;
        }
      }
    }
  }

  function pushOutOfWater(pos, sideHint = 1) {
    const z = pos.z;
    if (z <= STREAM_START_Z + 0.25) return false;
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z) * 1.08;
    const dx = pos.x - cx;
    const inChannel = Math.abs(dx) < hw;
    const tooLow = sampleMainTopHeight(pos.x, z) < WATER_LEVEL + 0.16;
    if (inChannel || tooLow) {
      const side = Math.abs(dx) > 0.08 ? Math.sign(dx) : (sideHint || 1);
      pos.x = cx + side * (hw + 0.18);
      if (sampleMainTopHeight(pos.x, z) < WATER_LEVEL + 0.18) {
        pos.x = cx + side * (hw + 0.95);
      }
      return true;
    }
    return false;
  }

  function pickLandGoal(islandInfo, preferSide = 0, avoidPavilion = true, animalR = 0.72) {
    for (let attempt = 0; attempt < 36; attempt++) {
      const a = rng() * Math.PI * 2;
      const maxR = islandInfo.radiusAt(a) - islandInfo.safePad;
      const dist = 2.8 + Math.sqrt(rng()) * Math.max(1.5, maxR - 2.8);
      const lx = Math.cos(a) * dist;
      const lz = Math.sin(a) * dist;
      const wx = islandInfo.offset.x + lx;
      const wz = islandInfo.offset.z + lz;
      if (islandInfo.offset.lengthSq() < 0.1) {
        if (avoidPavilion && Math.hypot(lx - PAVILION_POS.x, lz - PAVILION_POS.z) < 5.8) continue;
        if (isInMainWater(lx, lz)) continue;
        if (preferSide !== 0 && Math.sign(lx - streamCenterX(lz)) !== preferSide) continue;
      }
      if (isBlockedByObstacle(wx, wz, animalR, 0.55)) continue;
      return { x: wx, z: wz };
    }
    return { x: islandInfo.offset.x + (preferSide < 0 ? -9.5 : 9.5), z: islandInfo.offset.z + 6.5 };
  }

  function pickWaterBankGoal(currentX) {
    const z = STREAM_START_Z + 4.5 + rng() * 20.0;
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z);
    const side = currentX >= cx ? 1 : -1;
    const wx = cx + side * (hw * 1.18 + 0.25);
    return { x: wx, z };
  }

  function pickDuckPoint() {
    const z = STREAM_START_Z + 3.2 + rng() * 22.0;
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z) * 0.62;
    return { x: cx + (rng() * 2 - 1) * hw, z };
  }

  function playFoxClip(a, clipName) {
    if (!a.clips || !a.clips[clipName] || a.activeClip === clipName) return;
    const prev = a.clips[a.activeClip];
    const next = a.clips[clipName];
    next.reset().setEffectiveTimeScale(clipName === 'Run' ? 1.15 : 1.0).setEffectiveWeight(1).play();
    if (prev) prev.crossFadeTo(next, 0.25, false);
    a.activeClip = clipName;
  }

  // ---- 1. Load & Spawn 4 Rigged Animated Foxes (MUST use SkeletonUtils.clone for SkinnedMesh + exact cm->m scale!) ----
  loader.load('./assets/fox.glb', (gltf) => {
    const tpl = gltf.scene;
    // Raw vertex bounds in fox.glb: length=154.7 units, height=79.0 units, minY=-0.12
    const normScale = 1.45 / 154.7;

    const specs = [
      { name: 'RedFoxEast', island: 'main', tint: 0xffffff, x: 10.5, z: 5.5, side: 1, spirit: false, frost: false, sc: 1.0 },
      { name: 'RedFoxWest', island: 'main', tint: 0xf4c49c, x: -12.5, z: 6.8, side: -1, spirit: false, frost: false, sc: 0.94 },
      { name: 'Kitsune', island: 'east', tint: 0xfff5e0, x: islandOffsets.east.x - 4.2, z: islandOffsets.east.z + 3.2, side: 0, spirit: true, frost: false, sc: 1.12 },
      { name: 'SilverFox', island: 'west', tint: 0xdceeff, x: islandOffsets.west.x + 4.0, z: islandOffsets.west.z + 3.5, side: 0, spirit: false, frost: true, sc: 0.96 },
    ];

    for (const sp of specs) {
      const model = SkeletonUtils.clone(tpl);
      const mats = [];
      model.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = true;
          c.receiveShadow = true;
          if (c.material) {
            c.material = c.material.clone();
            const isEye = /eye|pupil|cornea/i.test(`${c.name} ${c.material.name || ''}`);
            if (isEye) {
              // #4 Life in the Eyes: wet glossy corneal specular sheen
              c.material.roughness = 0.04;
              c.material.metalness = 0.08;
            } else {
              c.material.color.multiply(new THREE.Color(sp.tint));
              c.material.roughness = sp.spirit ? 0.46 : sp.frost ? 0.56 : 0.76;
              if (sp.spirit) {
                c.material.emissive = new THREE.Color(0xffb84d);
                c.material.emissiveIntensity = 0.28;
              } else if (sp.frost) {
                c.material.emissive = new THREE.Color(0x5da4dc);
                c.material.emissiveIntensity = 0.14;
              }
            }
            mats.push({ mat: c.material, baseColor: c.material.color.clone(), baseRough: c.material.roughness });
          }
        }
      });
      model.scale.setScalar(normScale * sp.sc);
      model.position.y = 0.0;

      const root = new THREE.Group();
      root.add(model);
      let halo = null;
      if (sp.spirit) {
        halo = makeSpiritHaloMesh();
        root.add(halo);
      }

      const info = islandSampler(sp.island);
      const spawnPos = new THREE.Vector3(sp.x, 0, sp.z);
      pushOutOfObstacles(spawnPos, 0.72);
      if (sp.island === 'main') pushOutOfWater(spawnPos, sp.side);
      const gy = info.offset.y + info.topH(spawnPos.x - info.offset.x, spawnPos.z - info.offset.z);
      root.position.set(spawnPos.x, gy, spawnPos.z);
      group.add(root);

      // Cache real skeletal bone references so digging, sitting, sleeping & sniffing animate REAL limbs!
      const bones = {};
      model.traverse((node) => {
        if (node.isBone || node.name.startsWith('b_')) bones[node.name] = node;
      });

      const mixer = new THREE.AnimationMixer(model);
      const clips = {};
      for (const cl of gltf.animations) {
        clips[cl.name] = mixer.clipAction(cl);
      }
      mixers.push(mixer);

      const animal = {
        species: 'fox',
        name: sp.name,
        label: sp.name === 'RedFoxEast' ? 'Red Fox' : sp.name === 'RedFoxWest' ? 'Ember Fox' : sp.name === 'Kitsune' ? 'Kitsune' : 'Silver Fox',
        spirit: sp.spirit,
        frost: sp.frost,
        spiritPulse: 0,
        spiritTrailTimer: 0,
        halo,
        stuckTimer: 0,
        stuckX: spawnPos.x,
        stuckZ: spawnPos.z,
        turnRate: 0,
        root,
        model,
        bones,
        colRadius: 0.56,
        mats,
        info,
        side: sp.side,
        pos: root.position,
        vel: new THREE.Vector3(),
        heading: rng() * Math.PI * 2,
        speed: 0,
        state: 'wander',
        stateTimer: 2 + rng() * 4,
        goal: pickLandGoal(info, sp.side, true, 0.65),
        thirst: rng() * 0.4,
        energy: 0.55 + rng() * 0.4,
        curiosity: 0.4 + rng() * 0.5,
        callCooldown: 6 + rng() * 14,
        bumpCooldown: 0,
        fxTimer: 0,
        shelterCheckTimer: rng() * 0.35,
        sheltered: false,
        shelterKind: null,
        jumpY: 0,
        jumpVel: 0,
        hopWindup: 0,
        landSpring: 0,
        landVel: 0,
        prevSpeed: 0,
        accelPitch: 0,
        slopePitchS: 0,
        slopeRollS: 0,
        inerSink: 0,
        inerPitch: 0,
        inerRoll: 0,
        prevAnimState: 'wander',
        tailLag: 0,
        tailLagVel: 0,
        stuckTimer: 0,
        stuckX: spawnPos.x,
        stuckZ: spawnPos.z,
        turnRate: 0,
        stridePhase: rng() * Math.PI * 2,
        poseSink: 0,
        posePitch: 0,
        poseRoll: 0,
        boneWeights: { dig: 0, sit: 0, sleep: 0, sniff: 0 },
        clips,
        activeClip: null,
        phase: rng() * Math.PI * 2,
        baseScaleY: normScale * sp.sc,
        baseScale: normScale * sp.sc,
      };
      playFoxClip(animal, 'Walk');
      animals.push(animal);
    }
  });

  // ---- 2. Load & Spawn 2 Rigged Skeletal Wild Highland Horses (Quaternius CC0, 50 bones, 13 clips!) ----
  function playHorseClip(a, clipName, loopOnce = false, timeScale = 1.0) {
    if (!a.clips || !a.clips[clipName]) return;
    if (a.activeClip === clipName) {
      a.clips[clipName].timeScale = timeScale;
      return;
    }
    const prev = a.clips[a.activeClip];
    const next = a.clips[clipName];
    next.reset();
    next.setLoop(loopOnce ? THREE.LoopOnce : THREE.LoopRepeat, loopOnce ? 1 : Infinity);
    next.clampWhenFinished = loopOnce;
    next.setEffectiveTimeScale(timeScale);
    next.setEffectiveWeight(1);
    next.play();
    if (prev) prev.crossFadeTo(next, clipName.includes('Death') ? 0.42 : 0.25, false);
    a.activeClip = clipName;
  }

  function spawnRiggedHorse(sp) {
    loader.load(sp.file, (gltf) => {
      const model = SkeletonUtils.clone(gltf.scene);
      // Measure real raw bounds with armature transforms applied (exact length=5.691 -> 2.85m!)
      const rawBox = new THREE.Box3().setFromObject(gltf.scene);
      const rawSz = rawBox.getSize(new THREE.Vector3());
      const normScale = 2.85 / Math.max(0.001, rawSz.x, rawSz.z);
      const minY = rawBox.min.y;

      const mats = [];
      model.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = true;
          c.receiveShadow = true;
          if (c.material) {
            const list = Array.isArray(c.material) ? c.material : [c.material];
            const cloned = list.map((m) => {
              const cm = m.clone();
              if (/Eye_Black/i.test(cm.name)) {
                cm.roughness = 0.08;
                cm.metalness = 0.1;
              } else if (/Hooves/i.test(cm.name)) {
                cm.roughness = 0.55;
              } else {
                cm.roughness = 0.72;
              }
              mats.push({ mat: cm, baseColor: cm.color.clone(), baseRough: cm.roughness });
              return cm;
            });
            c.material = Array.isArray(c.material) ? cloned : cloned[0];
          }
        }
      });

      model.scale.setScalar(normScale * sp.sc);
      model.position.y = (-minY * normScale * sp.sc) + 0.015;

      const root = new THREE.Group();
      root.add(model);
      const info = islandSampler('main');
      const spawnPos = new THREE.Vector3(sp.x, 0, sp.z);
      pushOutOfObstacles(spawnPos, 1.15);
      pushOutOfWater(spawnPos, sp.side);
      const gy = info.topH(spawnPos.x, spawnPos.z);
      root.position.set(spawnPos.x, gy, spawnPos.z);
      group.add(root);

      const bones = {};
      model.traverse((node) => {
        if (node.isBone || node.name) {
          if (/^(Body|Back|Torso|Neck|Head|Ear|Front|Back|Tail)/.test(node.name)) bones[node.name] = node;
        }
      });

      const mixer = new THREE.AnimationMixer(model);
      const clips = {};
      for (const cl of gltf.animations) {
        const shortName = cl.name.includes('|') ? cl.name.split('|').pop() : cl.name;
        clips[shortName] = mixer.clipAction(cl);
      }
      mixers.push(mixer);

      const horse = {
        species: 'horse',
        name: sp.name,
        label: sp.name === 'ChestnutHorse' ? 'Chestnut' : 'Palomino',
        root,
        model,
        bones,
        boneWeights: { dig: 0, sit: 0, sleep: 0, sniff: 0 },
        clips,
        activeClip: null,
        colRadius: 1.28,
        mats,
        info,
        side: sp.side,
        pos: root.position,
        vel: new THREE.Vector3(),
        heading: rng() * Math.PI * 2,
        speed: 0,
        state: 'wander',
        stateTimer: 4 + rng() * 5,
        goal: pickLandGoal(info, sp.side, true, 1.1),
        thirst: rng() * 0.4,
        energy: 0.6 + rng() * 0.35,
        curiosity: 0.35 + rng() * 0.4,
        callCooldown: 10 + rng() * 18,
        bumpCooldown: 0,
        fxTimer: 0,
        shelterCheckTimer: rng() * 0.35,
        sheltered: false,
        shelterKind: null,
        jumpY: 0,
        jumpVel: 0,
        hopWindup: 0,
        landSpring: 0,
        landVel: 0,
        prevSpeed: 0,
        accelPitch: 0,
        slopePitchS: 0,
        slopeRollS: 0,
        inerSink: 0,
        inerPitch: 0,
        inerRoll: 0,
        prevAnimState: 'wander',
        tailLag: 0,
        tailLagVel: 0,
        stuckTimer: 0,
        stuckX: spawnPos.x,
        stuckZ: spawnPos.z,
        turnRate: 0,
        stridePhase: rng() * Math.PI * 2,
        poseSink: 0,
        posePitch: 0,
        poseRoll: 0,
        baseModelY: (-minY * normScale * sp.sc) + 0.015,
        baseScale: normScale * sp.sc,
        phase: rng() * Math.PI * 2,
      };
      playHorseClip(horse, 'Walk', false, 1.0);
      animals.push(horse);
    });
  }

  spawnRiggedHorse({ name: 'ChestnutHorse', file: './assets/horse.glb', x: 12.2, z: -7.5, side: 1, sc: 1.0 });
  spawnRiggedHorse({ name: 'PalominoHorse', file: './assets/horse_white.glb', x: -13.5, z: -8.2, side: -1, sc: 0.94 });

  // ---- 3. Load & Spawn 3 Tarn Pond Ducks (duck.glb has internal 0.01 node matrix -> 1.65m native length!) ----
  loader.load('./assets/duck.glb', (gltf) => {
    const tpl = gltf.scene;
    const normScale = 0.74 / 1.65;
    const minY = 0.0993;

    for (let i = 0; i < 3; i++) {
      const model = tpl.clone(true);
      const mats = [];
      model.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = true;
          if (c.material) {
            c.material = c.material.clone();
            // Shift bright bath-toy yellow gently toward warm natural wild wood-duck plumage
            c.material.color.multiply(new THREE.Color(i === 0 ? 0xd2b076 : i === 1 ? 0xc09b68 : 0xdcc088));
            c.material.roughness = 0.56;
            mats.push({ mat: c.material, baseColor: c.material.color.clone(), baseRough: c.material.roughness });
          }
        }
      });
      // Duck.glb faces +X; rotate -PI/2 so its beak leads cleanly along +Z forward!
      // Float proudly ON TOP of the water surface so plumage & beak stay crisp above ripples
      const dScale = normScale * (0.94 + rng() * 0.18);
      model.scale.setScalar(dScale);
      model.rotation.y = -Math.PI * 0.5;
      model.position.y = -minY * dScale - 0.08;

      const root = new THREE.Group();
      root.add(model);
      const pt = pickDuckPoint();
      root.position.set(pt.x, WATER_LEVEL + 0.02, pt.z);
      group.add(root);

      const wakeMat = new THREE.MeshBasicMaterial({
        color: 0xe6f6fc,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const wake = new THREE.Mesh(wakeGeo, wakeMat);
      wake.position.set(pt.x, WATER_LEVEL + 0.03, pt.z);
      group.add(wake);

      animals.push({
        species: 'duck',
        name: `PondDuck${i + 1}`,
        label: `Duck ${i + 1}`,
        root,
        model,
        mats,
        wake,
        pos: root.position,
        heading: rng() * Math.PI * 2,
        speed: 0.72,
        state: 'swim',
        stateTimer: 3 + rng() * 5,
        goal: pickDuckPoint(),
        dipTimer: 0,
        callCooldown: 5 + rng() * 12,
        phase: rng() * Math.PI * 2,
      });
    }
  });

  // Hoisted scratch math (ZERO per-frame allocations!)
  const _wPos = new THREE.Vector3();
  const _toGoal = new THREE.Vector3();
  const _wetTint = new THREE.Color(0x6b6058);
  const _snowTint = new THREE.Color(0xeaf2fa);
  const _tmpCol = new THREE.Color();
  const _axisX = new THREE.Vector3(1, 0, 0);
  const _axisY = new THREE.Vector3(0, 1, 0);
  const _axisZ = new THREE.Vector3(0, 0, 1);
  const _dq = new THREE.Quaternion();
  const _touchedBones = [];
  let lastWeatherSig = '';

  function addBoneRot(bone, axis, angle) {
    if (!bone || Math.abs(angle) < 0.001) return;
    if (!bone.userData._addSaved) {
      if (!bone.userData._preAddQ) bone.userData._preAddQ = new THREE.Quaternion();
      bone.userData._preAddQ.copy(bone.quaternion);
      bone.userData._addSaved = true;
      _touchedBones.push(bone);
    }
    _dq.setFromAxisAngle(axis, angle);
    bone.quaternion.multiply(_dq);
  }

  function update(dt, elapsed, windStrength, weather = {}, playerControl = null) {
    if (dt <= 0) return;
    const rain = weather.rain ?? 0;
    const snow = weather.snow ?? 0;
    const storm = weather.storm ?? 0;
    const snowAccum = weather.snowAccum ?? 0;
    const nightFactor = sharedUniforms?.uNightFactor?.value ?? 0;

    // Step pooled animal particles (digging clods, sniff pollen, winter sleep breath wisps)
    let pDirty = false;
    for (let pi = 0; pi < PARTICLE_COUNT; pi++) {
      if (pLife[pi] <= 0) continue;
      pLife[pi] -= dt;
      const i3 = pi * 3;
      if (pLife[pi] <= 0) {
        pPos[i3 + 1] = -999;
      } else {
        pVel[i3 + 1] -= pGrav[pi] * dt;
        pPos[i3] += pVel[i3] * dt;
        pPos[i3 + 1] += pVel[i3 + 1] * dt;
        pPos[i3 + 2] += pVel[i3 + 2] * dt;
      }
      pDirty = true;
    }
    if (pDirty) pGeo.attributes.position.needsUpdate = true;

    // Update dug-soil holes: gradually heal/fill in over time (4x faster in rain!) & match seasonal mud/snow tint
    _holeCol.copy(_holeBaseDry).lerp(_holeWet, rain * 0.78).lerp(_holeSnow, snowAccum * 0.55);
    const healRate = 0.0045 + rain * 0.018 + storm * 0.012 + snowAccum * 0.006;
    for (let hi = 0; hi < dugHoles.length; hi++) {
      const h = dugHoles[hi];
      if (!h.active) continue;
      h.life -= dt * healRate;
      if (h.life <= 0.01) {
        h.active = false;
        h.group.visible = false;
        continue;
      }
      const fade = Math.min(1.0, h.life * 1.6);
      h.rimMat.color.copy(_holeCol);
      h.rimMat.roughness = THREE.MathUtils.lerp(0.95, 0.34, rain * 0.78);
      h.pitMat.opacity = 0.96 * fade;
      const sc = (0.38 + h.depth * 0.78) * (0.45 + 0.55 * fade);
      h.group.scale.set(sc, (0.45 + h.depth * 0.85) * fade, sc);
    }

    // Restore exact pre-additive bone quaternions before advancing AnimationMixers (zero drift or runaway tail spin!)
    for (let i = 0; i < _touchedBones.length; i++) {
      const b = _touchedBones[i];
      b.quaternion.copy(b.userData._preAddQ);
      b.userData._addSaved = false;
    }
    _touchedBones.length = 0;
    for (const m of mixers) m.update(dt);

    const fires = getActiveFires ? getActiveFires() : [];
    const bodies = getDynamicBodies ? getDynamicBodies() : [];
    const weatherSig = `${Math.round(rain * 10)}|${Math.round(snowAccum * 12)}`;
    const updateCoat = weatherSig !== lastWeatherSig;
    if (updateCoat) lastWeatherSig = weatherSig;

    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      a.callCooldown -= dt;

      // Subtle elemental coat response (drier when tucked under a Gazebo shed or leafy tree canopy!)
      if (updateCoat && a.mats) {
        const dryShield = a.sheltered ? 0.30 : 1.0;
        for (const cm of a.mats) {
          _tmpCol.copy(cm.baseColor).lerp(_wetTint, rain * 0.28 * dryShield).lerp(_snowTint, snowAccum * 0.26 * dryShield);
          cm.mat.color.copy(_tmpCol);
          cm.mat.roughness = THREE.MathUtils.lerp(cm.baseRough, 0.34, rain * 0.7 * dryShield);
        }
      }

      // ---- DUCK AI / OPTIONAL PLAYER CONTROL ----
      if (a.species === 'duck') {
        const isControlled = Boolean(playerControl && playerControl.name === a.name);
        a.stateTimer -= dt;
        if (isControlled && (Math.abs(playerControl.moveX) > 0.05 || Math.abs(playerControl.moveZ) > 0.05)) {
          const wantYaw = Math.atan2(playerControl.moveX, playerControl.moveZ);
          let diff = wantYaw - a.heading;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          a.heading += diff * Math.min(1, dt * 8.0);
          const spd = playerControl.sprint ? 2.5 : 1.45;
          a.pos.x += playerControl.moveX * spd * dt;
          a.pos.z = clamp(a.pos.z + playerControl.moveZ * spd * dt, STREAM_START_Z + 2.6, 20.5);
          const cx = streamCenterX(a.pos.z);
          const hw = streamHalfWidth(a.pos.z) * 0.72;
          a.pos.x = clamp(a.pos.x, cx - hw, cx + hw);
          a.state = 'swim';
          a.dipTimer = 0;
          a.pos.y = WATER_LEVEL + 0.06 + Math.sin(elapsed * 2.6 + a.phase) * 0.028;
          a.root.rotation.order = 'YXZ';
          a.root.rotation.y = a.heading;
          a.root.rotation.x = 0.05;
          a.root.rotation.z = 0;
          const wCyc = (elapsed * 0.95 + a.phase) % 1;
          a.wake.position.set(a.pos.x, WATER_LEVEL + 0.035, a.pos.z);
          a.wake.scale.setScalar(0.8 + wCyc * 2.0);
          a.wake.material.opacity = (1 - wCyc) * 0.32;
          continue;
        }
        const dx = a.goal.x - a.pos.x;
        const dz = a.goal.z - a.pos.z;
        const dist = Math.hypot(dx, dz);

        let fleeX = 0, fleeZ = 0;
        for (const f of fires) {
          const fd = Math.hypot(a.pos.x - f.x, a.pos.z - f.z);
          if (fd < 8.5 && fd > 0.1) {
            fleeX += (a.pos.x - f.x) / fd;
            fleeZ += (a.pos.z - f.z) / fd;
          }
        }
        // Loose duck flock cohesion/separation
        for (const o of animals) {
          if (o === a || o.species !== 'duck') continue;
          const ox = a.pos.x - o.pos.x;
          const oz = a.pos.z - o.pos.z;
          const od = Math.hypot(ox, oz);
          if (od < 1.35 && od > 0.05) {
            fleeX += (ox / od) * 0.9;
            fleeZ += (oz / od) * 0.9;
          }
        }

        if (dist < 1.1 || a.stateTimer <= 0) {
          a.goal = pickDuckPoint();
          const rAct = rng();
          if (nightFactor > 0.5 && rAct < 0.48) {
            a.state = 'sleep_float';
            a.stateTimer = 5.5 + rng() * 6.0;
          } else if (rAct < 0.22) {
            a.state = 'preen';
            a.stateTimer = 2.8 + rng() * 2.5;
          } else if (rAct < 0.48) {
            a.state = 'dabble';
            a.stateTimer = 2.2 + rng() * 1.5;
            a.dipTimer = 1.6;
            if (audio?.isEnabled?.()) {
              _wPos.copy(a.pos); parentGroup.localToWorld(_wPos);
              audio.playWaterPlop?.(_wPos, 0.72);
            }
          } else {
            a.state = 'swim';
            a.stateTimer = 4 + rng() * 6;
          }
        }

        const wantX = dx + fleeX * 3.0;
        const wantZ = dz + fleeZ * 3.0;
        const wantYaw = Math.atan2(wantX, wantZ);
        let diff = wantYaw - a.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        if (a.state !== 'sleep_float' && a.state !== 'preen') {
          a.heading += diff * Math.min(1, dt * 2.2);
        }

        const restingDuck = a.state === 'sleep_float' || a.state === 'preen';
        const spd = restingDuck ? 0.08 : (0.72 + storm * 0.45 + Math.hypot(fleeX, fleeZ) * 0.55) * (a.dipTimer > 0 ? 0.25 : 1.0);
        const nx = a.pos.x + Math.sin(a.heading) * spd * dt;
        const nz = clamp(a.pos.z + Math.cos(a.heading) * spd * dt, STREAM_START_Z + 2.6, 20.5);
        const cx = streamCenterX(nz);
        const hw = streamHalfWidth(nz) * (storm > 0.55 ? 0.48 : 0.72); // ducks hug calmer inner tarn during Typhoon!
        a.pos.x = clamp(nx, cx - hw, cx + hw);
        a.pos.z = nz;
        a.pos.y = WATER_LEVEL + 0.06 + Math.sin(elapsed * 2.6 + a.phase) * 0.028;
        a.root.rotation.order = 'YXZ';
        a.root.rotation.y = a.heading;
        if (a.dipTimer > 0) {
          a.dipTimer -= dt;
          a.root.rotation.x = Math.sin(a.dipTimer * Math.PI) * 0.48;
          a.root.rotation.z = 0;
        } else if (a.state === 'preen') {
          a.root.rotation.x = Math.sin(elapsed * 8.5 + a.phase) * 0.08;
          a.root.rotation.z = Math.sin(elapsed * 4.2 + a.phase) * 0.16;
        } else if (a.state === 'sleep_float') {
          a.root.rotation.x = 0.05;
          a.root.rotation.z = Math.sin(elapsed * 1.1 + a.phase) * 0.08;
        } else {
          a.root.rotation.x = Math.sin(elapsed * 1.9 + a.phase) * 0.04;
          a.root.rotation.z = 0;
        }

        // Expanding soft wake ripple behind paddling duck
        const wCyc = (elapsed * 0.75 + a.phase) % 1;
        a.wake.position.set(a.pos.x, WATER_LEVEL + 0.035, a.pos.z);
        a.wake.scale.setScalar(0.8 + wCyc * 1.9);
        a.wake.material.opacity = (1 - wCyc) * 0.28;

        // Spatial duck quacks (more lively in rain!)
        if (a.callCooldown <= 0 && audio?.isEnabled?.()) {
          _wPos.copy(a.pos);
          parentGroup.localToWorld(_wPos);
          audio.playDuckQuack?.(_wPos);
          a.callCooldown = (rain > 0.3 ? 4.5 : 9.0) + rng() * 14.0;
        }
        continue;
      }

      // ---- LAND ANIMAL AI / OPTIONAL PLAYER CONTROL ----
      const isControlled = Boolean(playerControl && playerControl.name === a.name);
      const isTyphoon = storm > 0.6;
      const isRainy   = rain > 0.25 && !isTyphoon;
      const isSnowy   = snow > 0.35 && !isTyphoon && !isRainy;
      const isHotSun  = (weather.dryness ?? 0) > 0.65 && !isTyphoon && !isRainy && !isSnowy;
      // Throttled shelter lookup (~3 Hz staggered) — 20x cheaper with identical responsiveness!
      a.shelterCheckTimer = (a.shelterCheckTimer ?? 0) - dt;
      if (a.shelterCheckTimer <= 0) {
        a.shelterCheckTimer = 0.32 + rng() * 0.08;
        const shelterInfo = getShelterStatus(a.pos.x, a.pos.z, a.info, fires);
        a.sheltered = shelterInfo.sheltered;
        a.shelterKind = shelterInfo.kind;
      }
      const nearWarmFire = campfirePos && Math.hypot(a.pos.x - campfirePos.x, a.pos.z - campfirePos.z) < 5.2;

      a.thirst = Math.min(1.0, a.thirst + dt * (isHotSun ? 0.036 : 0.018) * (1 - rain * 0.8));
      const isResting = a.state === 'sleep' || a.state === 'sit' || a.state === 'shelter_rest' || a.state === 'shade_rest' || a.state === 'huddle_storm';
      a.energy = clamp(
        a.energy + dt * (a.state === 'sleep' ? 0.14 : (a.state === 'sit' || a.state === 'shelter_rest' || a.state === 'shade_rest') ? 0.07 : a.speed > 3.0 ? -0.045 : -0.016),
        0,
        1
      );
      a.bumpCooldown = Math.max(0, a.bumpCooldown - dt);
      a.fxTimer = Math.max(0, a.fxTimer - dt);
      a.stateTimer -= dt;

      // Anticipation crouch wind-up -> buoyant hang-time apex -> snappy landing recovery!
      if ((a.hopWindup ?? 0) > 0) {
        a.hopWindup -= dt;
        if (a.hopWindup <= 0) {
          a.hopWindup = 0;
          a.jumpVel = a.species === 'horse' ? 6.6 : 5.6;
          a.jumpY = 0.05;
          a.landSpring = 0.06; // subtle stretch kick at launch
          a.landVel = 1.4;
          if (audio?.isEnabled?.()) {
            _wPos.copy(a.pos); parentGroup.localToWorld(_wPos);
            audio.playAnimalStep?.(_wPos, a.species, a.onBridge ? 'wood' : snowAccum > 0.25 ? 'snow' : 'grass');
          }
        }
      }
      // Vertical jump hop physics with Hang Time (lighter gravity near apex, snappier fall)
      if (a.jumpY > 0 || a.jumpVel > 0) {
        const apexBand = Math.abs(a.jumpVel) < 1.35;
        const gravScale = apexBand ? 0.62 : (a.jumpVel < 0 ? 1.12 : 1.0);
        const impactVy = a.jumpVel;
        a.jumpVel -= 15.5 * gravScale * dt;
        a.jumpY += a.jumpVel * dt;
        if (a.jumpY <= 0) {
          a.jumpY = 0;
          a.jumpVel = 0;
          // Landing Recovery spring + micro dust burst + foley synced to touch-down velocity!
          const hitStr = clamp(-impactVy / 7.5, 0.25, 1.0);
          a.landVel = (a.landVel ?? 0) - hitStr * (a.species === 'horse' ? 3.2 : 2.6);
          if (audio?.isEnabled?.()) {
            _wPos.copy(a.pos); parentGroup.localToWorld(_wPos);
            audio.playAnimalStep?.(_wPos, a.species, a.onBridge ? 'wood' : snowAccum > 0.25 ? 'snow' : 'grass');
          }
          const dustCol = snowAccum > 0.25 ? [0.92, 0.95, 1.0] : [0.76, 0.64, 0.46];
          for (let k = 0; k < 4; k++) {
            const da = (k / 4) * Math.PI * 2 + rng() * 0.8;
            emitParticle(
              a.pos.x + Math.cos(da) * 0.28, a.pos.y + 0.08, a.pos.z + Math.sin(da) * 0.28,
              Math.cos(da) * 1.1, 0.8 + rng() * 0.9, Math.sin(da) * 1.1,
              dustCol[0], dustCol[1], dustCol[2], 0.42, 4.5
            );
          }
        }
      }
      // Step critically-damped landing recovery spring (squash on land, subtle stretch on takeoff)
      {
        const springF = -92 * (a.landSpring ?? 0) - 13.5 * (a.landVel ?? 0);
        a.landVel = (a.landVel ?? 0) + springF * dt;
        a.landSpring = clamp((a.landSpring ?? 0) + a.landVel * dt, -0.22, 0.14);
      }

      if (isControlled) {
        const moveMag = Math.hypot(playerControl.moveX, playerControl.moveZ);
        if (moveMag > 0.05) {
          const wantYaw = Math.atan2(playerControl.moveX, playerControl.moveZ);
          let diff = wantYaw - a.heading;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          a.heading += diff * Math.min(1, dt * 10.0);
          const maxSpd = a.species === 'horse'
            ? (playerControl.sprint ? 6.2 : 3.5)
            : (playerControl.sprint ? 5.0 : 2.8);
          a.speed = THREE.MathUtils.lerp(a.speed, maxSpd * Math.min(1, moveMag), Math.min(1, dt * 9.0));
          a.pos.x += (playerControl.moveX / moveMag) * a.speed * dt;
          a.pos.z += (playerControl.moveZ / moveMag) * a.speed * dt;
          // Cancel resting/digging poses smoothly when moving
          a.state = playerControl.sprint ? 'sprint' : 'wander';
          a.stateTimer = 2.0;
          // Allow player to walk straight across any bridge corridor (bypass rim clamp!)
          const onB = queryBridgeAt(a.pos.x, a.pos.z, 0.55);
          if (!onB) {
            const relX = a.pos.x - a.info.offset.x;
            const relZ = a.pos.z - a.info.offset.z;
            const rad = Math.hypot(relX, relZ);
            const maxR = a.info.radiusAt(Math.atan2(relZ, relX)) - a.info.safePad;
            if (rad > maxR) {
              const sc = maxR / rad;
              a.pos.x = a.info.offset.x + relX * sc;
              a.pos.z = a.info.offset.z + relZ * sc;
            }
          }
        } else {
          a.speed = THREE.MathUtils.lerp(a.speed, 0, Math.min(1, dt * 9.0));
          if (a.state === 'storm_run' || a.state === 'sprint') a.state = 'wander';
        }
        // Skip autonomous FSM while player directly controls this animal!
      } else {

      // Priority 1: Immediate threat check — wake & flee active burning objects!
      let nearestFire = null;
      let nearestFireDist = 10.5;
      for (const f of fires) {
        const fd = Math.hypot(a.pos.x - f.x, a.pos.z - f.z);
        if (fd < nearestFireDist) {
          nearestFireDist = fd;
          nearestFire = f;
        }
      }

      if (nearestFire) {
        if (a.state !== 'flee_fire') {
          a.state = 'flee_fire';
          a.stateTimer = 2.6;
          if (audio?.isEnabled?.()) {
            _wPos.copy(a.pos); parentGroup.localToWorld(_wPos);
            if (a.species === 'fox') audio.playFoxYip?.(_wPos);
            else audio.playHorseWhinny?.(_wPos);
          }
        }
        const awayX = a.pos.x - nearestFire.x;
        const awayZ = a.pos.z - nearestFire.z;
        const len = Math.max(0.1, Math.hypot(awayX, awayZ));
        a.waypoints = null;
        a.goal = sanitizeGoal(a.pos.x + (awayX / len) * 9.0, a.pos.z + (awayZ / len) * 9.0, a.info, a.side, a.colRadius ?? 0.65);
      } else if (a.state === 'flee_fire' && a.stateTimer <= 0) {
        a.state = 'wander';
        a.waypoints = null;
        a.goal = pickLandGoal(a.info, a.side, true, (a.colRadius ?? 0.65) + 0.35);
        a.stateTimer = 6 + rng() * 6;
      } else if (isTyphoon) {
        // TYPHOON: extreme wind & driving rain — NO sleeping anywhere!
        const hasSolid = a.shelterKind === 'gazebo' || a.shelterKind === 'shed';
        const wantsSolid = a.info.offset.lengthSq() < 0.1 || a.info.offset.distanceTo(gazeboShelter.islandOffset) < 1.0;
        if (a.sheltered && (hasSolid || !wantsSolid)) {
          if (a.state !== 'huddle_storm') {
            a.state = 'huddle_storm';
            a.stateTimer = 6.5;
            a.waypoints = null;
          }
        } else if (a.state !== 'seek_shelter') {
          const spot = findNearestShelterSpot(a, fires, { preferSolidShed: true });
          if (spot) {
            a.state = 'seek_shelter';
            a.waypoints = null;
            a.goal = sanitizeGoal(spot.x, spot.z, a.info, a.side, a.colRadius ?? 0.65);
            a.stateTimer = 11.0;
          } else {
            a.state = 'huddle_storm';
            a.stateTimer = 5.5;
          }
        }
      } else if (isRainy && !a.sheltered) {
        if (a.state !== 'seek_shelter') {
          const spot = findNearestShelterSpot(a, fires);
          if (spot) {
            a.state = 'seek_shelter';
            a.waypoints = null;
            a.goal = sanitizeGoal(spot.x, spot.z, a.info, a.side, a.colRadius ?? 0.65);
            a.stateTimer = 11.0;
          } else if (a.state === 'sleep') {
            a.state = 'wander';
            a.stateTimer = 3.0;
          }
        }
      } else if (isRainy && a.sheltered && a.state !== 'shelter_rest' && a.state !== 'sleep') {
        a.state = (a.energy < 0.45 || nightFactor > 0.45 || rng() < 0.42) ? 'sleep' : 'shelter_rest';
        a.waypoints = null;
        a.stateTimer = 9.0 + rng() * 6.0;
      } else if (isSnowy && a.state === 'sleep' && !a.sheltered && !nearWarmFire) {
        if (campfirePos && a.info.offset.lengthSq() < 0.1) {
          a.state = 'visit_campfire';
          a.waypoints = null;
          const cAng = rng() * Math.PI * 2;
          a.goal = sanitizeGoal(campfirePos.x + Math.cos(cAng) * 3.8, campfirePos.z + Math.sin(cAng) * 3.8, a.info, a.side, a.colRadius ?? 0.65);
          a.stateTimer = 9.0;
        } else {
          const spot = findNearestShelterSpot(a, fires);
          if (spot) { a.state = 'seek_shelter'; a.waypoints = null; a.goal = sanitizeGoal(spot.x, spot.z, a.info, a.side, a.colRadius ?? 0.65); a.stateTimer = 11.0; }
          else { a.state = 'wander'; a.stateTimer = 5.0; }
        }
      } else if (!isRainy && !isTyphoon && (a.state === 'shelter_rest' || a.state === 'huddle_storm') && a.stateTimer <= 0) {
        a.state = 'wander';
        a.waypoints = null;
        a.goal = pickLandGoal(a.info, a.side, true, (a.colRadius ?? 0.65) + 0.35);
        a.stateTimer = 7.0 + rng() * 6.0;
      } else if (a.stateTimer <= 0 && !(a.state === 'cross_bridge' && a.waypoints && a.waypoints.length > 0)) {
        if (isRainy && a.sheltered) {
          a.state = (a.energy < 0.5 || nightFactor > 0.45 || rng() < 0.55) ? 'sleep' : 'shelter_rest';
          a.stateTimer = 7.0 + rng() * 6.0;
        } else {
        // Natural behavioral chaining so following any animal in 3rd-person POV feels alive!
        const prevState = a.state;
        let pickedProp = null;
        if (a.species === 'fox' && a.curiosity > 0.35 && bodies.length > 0 && rng() < 0.32) {
          let bestD = 12.0;
          for (const b of bodies) {
            if (b.kind !== 'orb' && b.kind !== 'crate') continue;
            const t = b.rb.translation();
            const bd = Math.hypot(t.x - a.pos.x, t.z - a.pos.z);
            if (bd < bestD && Math.hypot(t.x - a.info.offset.x, t.z - a.info.offset.z) < a.info.radiusAt(Math.atan2(t.z - a.info.offset.z, t.x - a.info.offset.x)) - 2.2) {
              bestD = bd;
              pickedProp = { x: t.x, z: t.z };
            }
          }
        }
        // Look for a friendly companion on the same island to greet & circle briefly
        let friendGoal = null;
        if (rng() < 0.22 && !isResting) {
          for (const o of animals) {
            if (o === a || o.species === 'duck' || o.info.offset.distanceTo(a.info.offset) > 1.0) continue;
            const fd = Math.hypot(o.pos.x - a.pos.x, o.pos.z - a.pos.z);
            if (fd > 3.0 && fd < 18.0) {
              friendGoal = { x: o.pos.x + (rng() - 0.5) * 1.8, z: o.pos.z + (rng() - 0.5) * 1.8 };
              break;
            }
          }
        }

        // Chain: sniff -> dig -> sit -> wander!
        const r = rng();
        if (prevState === 'sniff' && a.species === 'fox' && r < 0.62) {
          a.state = 'dig';
          a.stateTimer = 3.2 + rng() * 2.2;
        } else if (prevState === 'sniff' && a.species === 'horse' && r < 0.55) {
          a.state = 'survey_graze';
          a.stateTimer = 4.2 + rng() * 3.0;
        } else if (prevState === 'dig' && r < 0.55) {
          a.state = 'sit';
          a.stateTimer = 4.5 + rng() * 4.0;
        } else if ((a.energy < 0.28 || (nightFactor > 0.55 && r < 0.42)) && prevState !== 'sleep') {
          if (isSnowy && !a.sheltered && !nearWarmFire) {
            if (campfirePos && a.info.offset.lengthSq() < 0.1) {
              a.state = 'visit_campfire';
              const cAng = rng() * Math.PI * 2;
              a.goal = { x: campfirePos.x + Math.cos(cAng) * 3.6, z: campfirePos.z + Math.sin(cAng) * 3.6 };
              a.stateTimer = 8.0;
            } else {
              const spot = findNearestShelterSpot(a, fires);
              if (spot) { a.state = 'seek_shelter'; a.goal = { x: spot.x, z: spot.z }; a.stateTimer = 10.0; }
              else { a.state = 'wander'; a.goal = pickLandGoal(a.info, a.side); a.stateTimer = 5.0; }
            }
          } else if (isHotSun && !a.sheltered) {
            const shade = findNearestShelterSpot(a, fires, { shadeOnly: true });
            if (shade) { a.state = 'seek_shelter'; a.goal = { x: shade.x, z: shade.z }; a.stateTimer = 10.0; }
            else { a.state = 'sleep'; a.stateTimer = 7.0 + rng() * 5.0; }
          } else {
            a.state = 'sleep';
            a.stateTimer = 8.0 + rng() * 7.0;
          }
        } else if (isSnowy && a.species === 'fox' && r < 0.62 && prevState !== 'dig') {
          // Winter joy: foxes love pawing & digging through fresh snow!
          a.state = 'dig';
          a.stateTimer = 3.2 + rng() * 2.2;
        } else if (a.thirst > 0.68 && a.info.offset.lengthSq() < 0.1) {
          a.state = 'seek_water';
          a.goal = pickWaterBankGoal(a.pos.x);
          a.stateTimer = 8.0;
        } else if (campfirePos && (nightFactor > 0.45 || snowAccum > 0.4) && a.info.offset.lengthSq() < 0.1 && r < 0.35 && prevState !== 'visit_campfire') {
          a.state = 'visit_campfire';
          const cAng = rng() * Math.PI * 2;
          a.goal = { x: campfirePos.x + Math.cos(cAng) * 3.8, z: campfirePos.z + Math.sin(cAng) * 3.8 };
          a.stateTimer = 7.5;
        } else if (pickedProp) {
          a.state = 'play_prop';
          a.goal = pickedProp;
          a.stateTimer = 5.0;
        } else if (friendGoal) {
          a.state = 'greet_animal';
          a.goal = friendGoal;
          a.stateTimer = 5.5;
        } else if (r < 0.28 && prevState !== 'sniff') {
          a.state = 'sniff';
          a.waypoints = null;
          a.goal = sanitizeGoal(a.pos.x + (rng() - 0.5) * 6.0, a.pos.z + (rng() - 0.5) * 6.0, a.info, a.side, a.colRadius ?? 0.65);
          a.stateTimer = 4.2 + rng() * 3.0;
        } else if (r < 0.44 && prevState !== 'sit' && prevState !== 'sleep') {
          a.state = 'sit';
          a.waypoints = null;
          a.stateTimer = 5.5 + rng() * 5.0;
        } else if (r < 0.58 && a.species === 'fox' && prevState !== 'dig') {
          a.state = 'dig';
          a.waypoints = null;
          a.stateTimer = 3.2 + rng() * 2.4;
        } else if (r < 0.72 && prevState !== 'survey_graze') {
          a.state = 'survey_graze';
          a.waypoints = null;
          a.stateTimer = 4.5 + rng() * 4.0;
        } else if (bridgeTables.length > 0 && r < 0.84 && prevState !== 'cross_bridge') {
          const cross = pickBridgeCrossingFor(a);
          if (cross) {
            a.state = 'cross_bridge';
            a.waypoints = cross.waypoints;
            a.goal = cross.waypoints[0];
            a.stateTimer = 22.0;
          } else {
            a.state = 'wander';
            a.waypoints = null;
            a.goal = pickLandGoal(a.info, a.side, true, (a.colRadius ?? 0.65) + 0.35);
            a.stateTimer = 7.5 + rng() * 6.0;
          }
        } else {
          a.state = 'wander';
          a.waypoints = null;
          a.goal = pickLandGoal(a.info, a.side, true, (a.colRadius ?? 0.65) + 0.35);
          a.stateTimer = 7.5 + rng() * 6.0;
        }
        }
      }

      // Advance ordered bridge waypoint queue cleanly so animals walk down bridge centerlines!
      if (a.waypoints && a.waypoints.length > 0) {
        const curWp = a.waypoints[0];
        if (Math.hypot(curWp.x - a.pos.x, curWp.z - a.pos.z) < (curWp.isBridge ? 1.4 : 1.15)) {
          a.waypoints.shift();
        }
        if (a.waypoints.length > 0) {
          a.goal = a.waypoints[0];
        } else if (a.state === 'cross_bridge') {
          a.state = 'wander';
          a.goal = pickLandGoal(a.info, a.side, true, (a.colRadius ?? 0.65) + 0.35);
          a.stateTimer = 7.0 + rng() * 5.0;
        }
      }

      // Compute steering velocity with smooth Arrive deceleration (#3 Seek/Arrive!)
      _toGoal.set(a.goal.x - a.pos.x, 0, a.goal.z - a.pos.z);
      const distGoal = _toGoal.length();
      const hasMoreWaypoints = Boolean(a.waypoints && a.waypoints.length > 1);

      let targetSpd = 0;
      const stationary = a.state === 'survey_graze' || a.state === 'drink' || a.state === 'sit' || a.state === 'shelter_rest' || a.state === 'shade_rest' || a.state === 'huddle_storm' || a.state === 'sleep' || a.state === 'dig';
      if (stationary) {
        targetSpd = 0;
        if (a.state === 'drink') {
          a.thirst = Math.max(0, a.thirst - dt * 0.25);
          if (a.thirst <= 0.05) a.stateTimer = 0;
        }
      } else if (!hasMoreWaypoints && distGoal < 0.95) {
        if (a.state === 'seek_water') {
          a.state = 'drink';
          a.stateTimer = 4.2;
        } else if (a.state === 'seek_shelter') {
          if (isTyphoon) {
            a.state = 'huddle_storm';
            a.stateTimer = 7.5;
          } else if (isHotSun) {
            a.state = (a.energy < 0.5 || rng() < 0.4) ? 'sleep' : 'shade_rest';
            a.stateTimer = 8.5 + rng() * 6.0;
          } else {
            a.state = (a.energy < 0.5 || nightFactor > 0.45 || rng() < 0.45) ? 'sleep' : 'shelter_rest';
            a.stateTimer = 8.5 + rng() * 6.0;
          }
        } else if (a.state === 'visit_campfire') {
          a.state = (!isTyphoon && rng() < 0.65) ? 'sleep' : 'sit';
          a.stateTimer = 8.0 + rng() * 5.0;
        } else if (a.state === 'greet_animal') {
          a.state = 'sniff';
          a.stateTimer = 3.2;
        } else {
          a.stateTimer = 0;
        }
        targetSpd = 0;
      } else {
        const baseSpd = a.state === 'flee_fire'
          ? (a.species === 'horse' ? 5.4 : 4.2)
          : a.state === 'seek_shelter'
            ? (isTyphoon ? (a.species === 'horse' ? 4.8 : 3.8) : (a.species === 'horse' ? 3.5 : 2.9))
            : a.state === 'cross_bridge'
              ? (a.species === 'horse' ? 2.15 : 1.7)
              : a.state === 'storm_run'
                ? 4.6
                : a.state === 'play_prop'
                  ? 2.8
                  : a.state === 'sniff'
                    ? 0.65
                    : (a.species === 'horse' ? 2.25 : 1.65);
        // Smooth Arrive braking into final goal (no high-speed slamming or overshoot orbiting!)
        const slowR = a.species === 'horse' ? 3.2 : 2.1;
        targetSpd = (!hasMoreWaypoints && a.state !== 'flee_fire')
          ? baseSpd * clamp(distGoal / slowR, 0.28, 1.0)
          : baseSpd;
      }

      a.speed = THREE.MathUtils.lerp(a.speed, targetSpd, Math.min(1, dt * 3.8));

      if (a.speed > 0.14 && distGoal > 0.2) {
        const sniffWeave = a.state === 'sniff' ? Math.sin(elapsed * 3.2 + a.phase) * 0.28 : 0;
        const gxNorm = _toGoal.x / Math.max(0.01, distGoal);
        const gzNorm = _toGoal.z / Math.max(0.01, distGoal);
        const curFx = Math.sin(a.heading), curFz = Math.cos(a.heading);
        const isMain = a.info.offset.lengthSq() < 0.1;
        const nearR = (a.colRadius ?? 0.65) + 0.75;
        const farR = (a.colRadius ?? 0.65) + (a.species === 'horse' ? 2.4 : 1.75);
        const onBridgeWp = Boolean(a.goal?.isBridge && queryBridgeAt(a.pos.x, a.pos.z, 1.1));

        // 12-direction Context Steering Map: scores every direction for interest vs. danger (zero deadlocks/oscillation!)
        let bestIdx = 0;
        let bestScore = -999;
        for (let k = 0; k < CTX_N; k++) {
          const dx = CTX_DX[k], dz = CTX_DZ[k];
          // Interest: seek goal + gentle forward momentum + tiny sticky tie-breaker to prevent flip-flopping
          let intr = Math.max(0, dx * gxNorm + dz * gzNorm) + Math.max(0, dx * curFx + dz * curFz) * 0.28;
          if (a.steerBiasDir) {
            const crossCur = curFx * dz - curFz * dx;
            if (Math.sign(crossCur) === a.steerBiasDir) intr += 0.08;
          }

          let dan = 0;
          const p1x = a.pos.x + dx * nearR, p1z = a.pos.z + dz * nearR;
          const p2x = a.pos.x + dx * farR,  p2z = a.pos.z + dz * farR;

          // On an active bridge deck, steer gently along the centerline instead of dodging bridge railings!
          if (!onBridgeWp) {
            // 1. Solid obstacles (boulders, trunks, pillars)
            for (let oi = 0; oi < solidObstacles.length; oi++) {
              const ob = solidObstacles[oi];
              const reach = (ob.radius ?? 0.5) + (a.colRadius ?? 0.65) + 0.28;
              const rSq = reach * reach;
              const d1 = (p1x - ob.pos.x) ** 2 + (p1z - ob.pos.z) ** 2;
              if (d1 < rSq) { dan = Math.max(dan, 1.35); break; }
              const d2 = (p2x - ob.pos.x) ** 2 + (p2z - ob.pos.z) ** 2;
              if (d2 < rSq) dan = Math.max(dan, 0.72 * (1 - Math.sqrt(d2) / reach));
            }
            // 2. Windmill tower avoidance (never grind into the masonry base!)
            if (isMain && dan < 1.3) {
              const wMin = 3.85 + (a.colRadius ?? 0.65);
              if ((p1x - PAVILION_POS.x) ** 2 + (p1z - PAVILION_POS.z) ** 2 < wMin * wMin) dan = Math.max(dan, 1.45);
              else if ((p2x - PAVILION_POS.x) ** 2 + (p2z - PAVILION_POS.z) ** 2 < (wMin + 0.9) ** 2) dan = Math.max(dan, 0.78);
            }
            // 3. Water channel avoidance (unless thirsty & seeking water bank)
            if (isMain && a.state !== 'seek_water' && dan < 1.3) {
              if (isInMainWater(p1x, p1z)) dan = Math.max(dan, 1.4);
              else if (isInMainWater(p2x, p2z)) dan = Math.max(dan, 0.75);
            }
            // 4. Cliff rim / void avoidance (unless entering a bridge!)
            const r2x = p2x - a.info.offset.x, r2z = p2z - a.info.offset.z;
            const maxR2 = a.info.radiusAt(Math.atan2(r2z, r2x)) - a.info.safePad;
            if (Math.hypot(r2x, r2z) > maxR2 && !queryBridgeAt(p2x, p2z, 0.9)) {
              dan = Math.max(dan, 1.15);
            }
          }
          // 5. Active burning fire avoidance
          for (let fi = 0; fi < fires.length; fi++) {
            const fd = Math.hypot(p2x - fires[fi].x, p2z - fires[fi].z);
            if (fd < 6.5) dan = Math.max(dan, 1.2 * (1 - fd / 6.5));
          }
          // 6. Soft animal separation
          for (let j = 0; j < animals.length; j++) {
            if (j === i || animals[j].species === 'duck') continue;
            const o = animals[j];
            const sepR = (a.colRadius ?? 0.6) + (o.colRadius ?? 0.6) + 0.8;
            const d1 = Math.hypot(p1x - o.pos.x, p1z - o.pos.z);
            if (d1 < sepR) dan = Math.max(dan, 0.58 * (1 - d1 / sepR));
          }
          _ctxInt[k] = intr;
          _ctxDan[k] = dan;
        }
        // Smooth blend using neighbor scores so steering arcs gracefully around rocks!
        for (let k = 0; k < CTX_N; k++) {
          const prevK = (k + CTX_N - 1) % CTX_N;
          const nextK = (k + 1) % CTX_N;
          const s = (_ctxInt[k] - _ctxDan[k] * 1.35) * 0.64
            + (_ctxInt[prevK] - _ctxDan[prevK] * 1.35) * 0.18
            + (_ctxInt[nextK] - _ctxDan[nextK] * 1.35) * 0.18;
          if (s > bestScore) { bestScore = s; bestIdx = k; }
        }
        const winX = CTX_DX[bestIdx], winZ = CTX_DZ[bestIdx];
        const wantYaw = Math.atan2(winX, winZ) + sniffWeave;
        let diff = wantYaw - a.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        if (Math.abs(diff) > 0.25) a.steerBiasDir = Math.sign(diff);
        else if (Math.abs(diff) < 0.08) a.steerBiasDir = 0;

        const maxTurnRate = (a.species === 'horse' ? 2.6 : a.state === 'flee_fire' ? 5.2 : 3.8);
        const turnGain = a.species === 'horse' ? 3.8 : (a.state === 'flee_fire' ? 5.8 : 4.2);
        const dHeading = clamp(diff * Math.min(1, dt * turnGain), -maxTurnRate * dt, maxTurnRate * dt);
        a.heading += dHeading;
        a.turnRate = THREE.MathUtils.lerp(a.turnRate ?? 0, dHeading / Math.max(0.001, dt), Math.min(1, dt * 6));

        // Slow slightly during sharp hairpin turns so horses never pivot clumsily sideways!
        const turnSlow = clamp(1.0 - Math.abs(diff) * 0.34, 0.45, 1.0);
        const stepSpd = a.speed * turnSlow;
        const nx = a.pos.x + Math.sin(a.heading) * stepSpd * dt;
        const nz = a.pos.z + Math.cos(a.heading) * stepSpd * dt;

        // Only bypass island rim clamp when GENUINELY on a bridge corridor!
        if (queryBridgeAt(nx, nz, 0.72)) {
          a.pos.x = nx;
          a.pos.z = nz;
        } else {
          const relX = nx - a.info.offset.x;
          const relZ = nz - a.info.offset.z;
          const rad = Math.hypot(relX, relZ);
          const maxR = a.info.radiusAt(Math.atan2(relZ, relX)) - a.info.safePad;
          if (rad < maxR) {
            a.pos.x = nx;
            a.pos.z = nz;
          } else {
            const clampScale = maxR / rad;
            a.pos.x = a.info.offset.x + relX * clampScale;
            a.pos.z = a.info.offset.z + relZ * clampScale;
            a.waypoints = null;
            a.goal = pickLandGoal(a.info, a.side, true, (a.colRadius ?? 0.65) + (a.species === 'horse' ? 0.9 : 0.25));
          }
        }

        // Calm anti-stuck recovery (2.2s window -> pick clean validated goal, never blind 109° spin!)
        a.stuckTimer = (a.stuckTimer ?? 0) + dt;
        if (a.stuckTimer >= 2.2) {
          const progressed = Math.hypot(a.pos.x - (a.stuckX ?? a.pos.x), a.pos.z - (a.stuckZ ?? a.pos.z));
          a.stuckX = a.pos.x;
          a.stuckZ = a.pos.z;
          a.stuckTimer = 0;
          if (progressed < 0.42 && a.state !== 'drink' && a.state !== 'dig') {
            a.steerBiasDir = -(a.steerBiasDir || 1);
            a.waypoints = null;
            a.goal = pickLandGoal(a.info, a.side, true, (a.colRadius ?? 0.65) + (a.species === 'horse' ? 1.15 : 0.35));
            if (a.state === 'cross_bridge') a.state = 'wander';
            a.stateTimer = 6.5;
          }
        }
      } else {
        a.turnRate = THREE.MathUtils.lerp(a.turnRate ?? 0, 0, Math.min(1, dt * 6));
      }

      // Bridge-aware clamping, deck elevation & seamless island handoff (works for BOTH AI and WASD control!)
      const activeBridge = queryBridgeAt(a.pos.x, a.pos.z, 0.45);
      if (activeBridge) {
        a.onBridge = activeBridge.bridge.name;
        const maxLat = Math.max(0.15, activeBridge.bridge.halfWidth - 0.18);
        if (Math.abs(activeBridge.lat) > maxLat) {
          const clampedLat = clamp(activeBridge.lat, -maxLat, maxLat);
          a.pos.x = activeBridge.px + activeBridge.rt.x * clampedLat;
          a.pos.z = activeBridge.pz + activeBridge.rt.z * clampedLat;
        }
        // Smooth handoff between origin and destination islands at bridge endpoints
        if (activeBridge.t <= 0.06) {
          a.info = islandSampler(activeBridge.bridge.fromIsland);
          if (a.info.name === 'main') a.side = a.pos.x >= streamCenterX(a.pos.z) ? 1 : -1;
        } else if (activeBridge.t >= 0.94) {
          a.info = islandSampler(activeBridge.bridge.toIsland);
          if (a.info.name === 'main') a.side = a.pos.x >= streamCenterX(a.pos.z) ? 1 : -1;
        }
      } else {
        a.onBridge = null;
        pushOutOfObstacles(a.pos, a.colRadius ?? 0.65);
        if (a.info.offset.lengthSq() < 0.1) {
          const hitWater = pushOutOfWater(a.pos, a.side || 1);
          if (!isControlled) {
            if (hitWater && a.state === 'seek_water') {
              a.state = 'drink';
              a.stateTimer = 3.8;
              a.speed = 0;
            } else if (hitWater && a.state !== 'drink') {
              a.side = a.pos.x >= streamCenterX(a.pos.z) ? 1 : -1;
              a.goal = pickLandGoal(a.info, a.side, true, a.colRadius ?? 0.65);
            }
          }
          const pdx = a.pos.x - PAVILION_POS.x;
          const pdz = a.pos.z - PAVILION_POS.z;
          const pMin = 3.55 + (a.colRadius ?? 0.6);
          const pdSq = pdx * pdx + pdz * pdz;
          if (pdSq < pMin * pMin) {
            const pd = Math.max(0.001, Math.sqrt(pdSq));
            a.pos.x = PAVILION_POS.x + (pdx / pd) * pMin;
            a.pos.z = PAVILION_POS.z + (pdz / pd) * pMin;
          }
        }
      }
      } // end if (!isControlled) — apply shared bridge/terrain/obstacle safety to controlled animals too!

      if (isControlled) {
        const cBridge = queryBridgeAt(a.pos.x, a.pos.z, 0.45);
        if (cBridge) {
          a.onBridge = cBridge.bridge.name;
          const maxLat = Math.max(0.15, cBridge.bridge.halfWidth - 0.18);
          if (Math.abs(cBridge.lat) > maxLat) {
            const clampedLat = clamp(cBridge.lat, -maxLat, maxLat);
            a.pos.x = cBridge.px + cBridge.rt.x * clampedLat;
            a.pos.z = cBridge.pz + cBridge.rt.z * clampedLat;
          }
          if (cBridge.t <= 0.06) {
            a.info = islandSampler(cBridge.bridge.fromIsland);
            if (a.info.name === 'main') a.side = a.pos.x >= streamCenterX(a.pos.z) ? 1 : -1;
          } else if (cBridge.t >= 0.94) {
            a.info = islandSampler(cBridge.bridge.toIsland);
            if (a.info.name === 'main') a.side = a.pos.x >= streamCenterX(a.pos.z) ? 1 : -1;
          }
        } else {
          a.onBridge = null;
          pushOutOfObstacles(a.pos, a.colRadius ?? 0.65);
          if (a.info.offset.lengthSq() < 0.1) {
            pushOutOfWater(a.pos, a.side || 1);
            const pdx = a.pos.x - PAVILION_POS.x;
            const pdz = a.pos.z - PAVILION_POS.z;
            const pMin = 3.55 + (a.colRadius ?? 0.6);
            const pdSq = pdx * pdx + pdz * pdz;
            if (pdSq < pMin * pMin) {
              const pd = Math.max(0.001, Math.sqrt(pdSq));
              a.pos.x = PAVILION_POS.x + (pdx / pd) * pMin;
              a.pos.z = PAVILION_POS.z + (pdz / pd) * pMin;
            }
          }
        }
      }

      // Smooth bridge-or-terrain grounding + 4-point Surface Normal alignment (pitch + roll!)
      const lx = a.pos.x - a.info.offset.x;
      const lz = a.pos.z - a.info.offset.z;
      const fwdX = Math.sin(a.heading);
      const fwdZ = Math.cos(a.heading);
      const rightX = Math.cos(a.heading);
      const rightZ = -Math.sin(a.heading);
      const finalBridge = a.onBridge ? queryBridgeAt(a.pos.x, a.pos.z, 0.55) : null;
      let gy, rawPitch, rawRoll = 0;
      if (finalBridge) {
        gy = finalBridge.py + finalBridge.bridge.surfaceOffset;
        const alignSign = (fwdX * finalBridge.tg.x + fwdZ * finalBridge.tg.z) >= 0 ? -1 : 1;
        rawPitch = Math.atan2(finalBridge.tg.y, Math.hypot(finalBridge.tg.x, finalBridge.tg.z)) * alignSign * 0.85;
        rawRoll = 0;
      } else {
        const halfLen = a.species === 'horse' ? 0.92 : 0.55;
        const halfWid = a.species === 'horse' ? 0.44 : 0.28;
        const hC = a.info.offset.y + a.info.topH(lx, lz);
        const hF = a.info.offset.y + a.info.topH(lx + fwdX * halfLen, lz + fwdZ * halfLen);
        const hB = a.info.offset.y + a.info.topH(lx - fwdX * halfLen, lz - fwdZ * halfLen);
        const hL = a.info.offset.y + a.info.topH(lx - rightX * halfWid, lz - rightZ * halfWid);
        const hR = a.info.offset.y + a.info.topH(lx + rightX * halfWid, lz + rightZ * halfWid);
        gy = hC;
        rawPitch = clamp(Math.atan2(hB - hF, halfLen * 2.0) * 0.78, -0.45, 0.45);
        // Clamp steep cliff drops so animals never roll sideways upside-down
        // (+rotation.z lifts local +X, so use hR - hL where hR samples local +X!)
        const rollDiff = clamp(hR - hL, -0.55, 0.55);
        rawRoll = clamp(Math.atan2(rollDiff, halfWid * 2.0) * 0.62, -0.28, 0.28);
      }
      const normAlpha = Math.min(1, dt * 9.5);
      a.slopePitchS = THREE.MathUtils.lerp(a.slopePitchS ?? rawPitch, rawPitch, normAlpha);
      a.slopeRollS = THREE.MathUtils.lerp(a.slopeRollS ?? rawRoll, rawRoll, normAlpha);
      const slopePitch = a.slopePitchS;
      const slopeRoll = a.slopeRollS;

      // Target body sink, pitch & curl roll per state (foxes sit upright, curl cozy sideways asleep, nose-dip to sniff/dig!)
      let tgtSink = 0, tgtPitch = 0, tgtRoll = 0;
      if ((a.hopWindup ?? 0) > 0) {
        // Anticipation crouch wind-up right before launch!
        tgtSink = a.species === 'fox' ? -0.13 : -0.10;
        tgtPitch = a.species === 'fox' ? 0.14 : 0.08;
      } else if (a.state === 'sleep') {
        // Real skeletal curled sleep clip (Death clamped flat on grass) for horses!
        tgtSink = a.species === 'fox' ? -0.14 : 0.0;
        tgtPitch = a.species === 'fox' ? 0.04 : 0.0;
        tgtRoll = a.species === 'fox' ? 0.20 : 0.0;
      } else if (a.state === 'sit' || a.state === 'shelter_rest' || a.state === 'shade_rest') {
        tgtSink = a.species === 'fox' ? -0.08 : 0.0;
        tgtPitch = a.species === 'fox' ? -0.06 : 0.0;
      } else if (a.state === 'huddle_storm') {
        // Keep horse braced & legs clearly visible in rain/storm (never shoved underground!)
        tgtSink = a.species === 'fox' ? -0.14 : 0.0;
        tgtPitch = (a.species === 'fox' ? 0.22 : 0.0) + Math.sin(elapsed * 5.5 + a.phase) * (a.species === 'fox' ? 0.025 : 0.01);
        tgtRoll = Math.sin(elapsed * 4.2 + a.phase) * (a.species === 'fox' ? 0.03 : 0.015);
      } else if (a.state === 'dig') {
        tgtSink = a.species === 'fox' ? -0.04 + Math.sin(elapsed * 20.0 + a.phase) * 0.025 : 0.0;
        tgtPitch = a.species === 'fox' ? 0.24 + Math.sin(elapsed * 20.0 + a.phase) * 0.05 : 0.0;
        tgtRoll = a.species === 'fox' ? Math.sin(elapsed * 20.0 + a.phase) * 0.05 : 0.0;
      } else if (a.state === 'sniff') {
        tgtPitch = a.species === 'fox' ? (0.24 + Math.sin(elapsed * 11.0 + a.phase) * 0.03) : 0.0;
        tgtRoll = a.species === 'fox' ? Math.sin(elapsed * 5.2 + a.phase) * 0.03 : 0.0;
      } else if (a.state === 'drink') {
        tgtPitch = a.species === 'fox' ? (0.28 + Math.sin(elapsed * 4.5 + a.phase) * 0.02) : 0.0;
      } else if (a.state === 'survey_graze' && a.species === 'horse') {
        // Eating skeletal clip already lowers neck & muzzle straight into grass!
        tgtPitch = 0.0;
      }

      // Inertialization (#13): capture residual pose delta on state switches & decay smoothly without pops!
      if (a.prevAnimState !== a.state) {
        a.inerSink = clamp((a.poseSink ?? 0) - tgtSink, -0.35, 0.35);
        a.inerPitch = clamp((a.posePitch ?? 0) - tgtPitch, -0.35, 0.35);
        a.inerRoll = clamp((a.poseRoll ?? 0) - tgtRoll, -0.35, 0.35);
        a.prevAnimState = a.state;
      }
      const inerDecay = Math.exp(-dt * 9.5) * (1.0 + dt * 9.5);
      a.inerSink = (a.inerSink ?? 0) * inerDecay;
      a.inerPitch = (a.inerPitch ?? 0) * inerDecay;
      a.inerRoll = (a.inerRoll ?? 0) * inerDecay;

      a.poseSink = THREE.MathUtils.lerp(a.poseSink, tgtSink, Math.min(1, dt * 7.5)) + a.inerSink * 0.12;
      a.posePitch = THREE.MathUtils.lerp(a.posePitch, tgtPitch, Math.min(1, dt * 8.5)) + a.inerPitch * 0.12;
      a.poseRoll = THREE.MathUtils.lerp(a.poseRoll, tgtRoll, Math.min(1, dt * 6.5)) + a.inerRoll * 0.12;

      // Additive Lean (#5): softer on horses so gallop morph clip isn't destabilized!
      const accel = dt > 0.001 ? (a.speed - (a.prevSpeed ?? a.speed)) / dt : 0;
      a.prevSpeed = a.speed;
      const maxLean = a.species === 'horse' ? 0.05 : 0.14;
      const wantAccelPitch = a.state === 'sleep' ? 0 : clamp(accel * (a.species === 'horse' ? 0.008 : 0.022), -maxLean, maxLean);
      a.accelPitch = THREE.MathUtils.lerp(a.accelPitch ?? 0, wantAccelPitch, Math.min(1, dt * 7.0));

      // Smoothly clamp root ground height strictly above water level (+ player hop height!)
      const minDryY = a.info.offset.lengthSq() < 0.1 ? WATER_LEVEL + 0.12 : -99;
      const baseGroundY = Math.max(gy, minDryY);
      a.pos.y = THREE.MathUtils.lerp(a.pos.y, baseGroundY, Math.min(1, dt * 12)) + (a.jumpY > 0 ? a.jumpY - (a.prevJumpY ?? 0) : -(a.prevJumpY ?? 0));
      a.prevJumpY = a.jumpY ?? 0;
      // Offset model child slightly down so root.position stays strictly on the terrain surface (+ landing recovery squash!)
      const ls = a.landSpring ?? 0;
      a.model.position.y = (a.baseModelY ?? 0) + a.poseSink + ls * 0.55;
      const breathFreq = a.state === 'sleep' ? 1.15 : (a.state === 'sit' || a.state === 'shelter_rest') ? 1.65 : isHotSun ? 3.4 : a.state === 'huddle_storm' ? 3.8 : 2.8;
      const breathAmp = a.state === 'sleep' ? 0.045 : a.state === 'sit' ? 0.025 : isHotSun ? 0.022 : 0.012;
      const bs = a.baseScale ?? 1;
      const squashY = 1 + ls * 0.42;
      const squashXZ = 1 - ls * 0.22;
      const br = Math.sin(elapsed * breathFreq + a.phase) * breathAmp;
      a.model.scale.set(bs * (1 + br * 0.45) * squashXZ, bs * (1 + br) * squashY, bs * squashXZ);

      a.root.rotation.order = 'YXZ';
      a.root.rotation.y = a.heading;
      // Fluid banking roll into sweeping turns + multi-phase gait cadence bob/pitch (#1 Gait, #5 Additive Lean)!
      const maxBank = a.species === 'horse' ? 0.12 : 0.18;
      const bankRoll = clamp(-(a.turnRate ?? 0) * a.speed * (a.species === 'horse' ? 0.012 : 0.022), -maxBank, maxBank);
      const turnTailWant = clamp(-(a.turnRate ?? 0) * 0.22, -0.45, 0.45);
      const tailSpringF = 48 * (turnTailWant - (a.tailLag ?? 0)) - 9.5 * (a.tailLagVel ?? 0);
      a.tailLagVel = (a.tailLagVel ?? 0) + tailSpringF * dt;
      a.tailLag = (a.tailLag ?? 0) + a.tailLagVel * dt;

      let gaitPitch = 0;
      if (a.speed > 0.2 && a.state !== 'sleep') {
        const isHorse = a.species === 'horse';
        const isGallop = a.speed > (isHorse ? 4.2 : 3.1);
        const cadence = isHorse ? (3.0 + a.speed * 1.25) : (4.2 + a.speed * 2.1);
        a.stridePhase = (a.stridePhase ?? 0) + dt * cadence;
        const amp = Math.min(1, a.speed / (isHorse ? 3.5 : 2.6));
        if (!isHorse) {
          // Foxes benefit from subtle bounding pitch during trot/sprint;
          // horse.glb already bakes full gallop lift & pitch into its 15-frame morph clip!
          gaitPitch = Math.cos(a.stridePhase) * (isGallop ? 0.048 : 0.02) * amp;
        }
      }
      const airPitch = (a.jumpY > 0.04) ? clamp(-a.jumpVel * 0.042, -0.26, 0.26) : 0;
      const effSlopePitch = a.species === 'horse' ? clamp(slopePitch, -0.32, 0.32) : slopePitch;
      a.root.rotation.x = effSlopePitch + a.posePitch + gaitPitch + a.accelPitch + airPitch;
      a.root.rotation.z = slopeRoll + a.poseRoll + bankRoll;

      // ---- REAL SKELETAL BONE ARTICULATION FOR FOXES ----
      // Includes: #3 Counter Rotation, #4 Overlapping Action, #14 Kinetic Chain + existing dig/sit/sleep/sniff!
      if (a.species === 'fox' && a.bones && a.boneWeights) {
        const bw = a.boneWeights;
        const blendSpd = Math.min(1, dt * 7.5);
        bw.dig   = THREE.MathUtils.lerp(bw.dig,   a.state === 'dig'   ? 1 : 0, blendSpd);
        bw.sit   = THREE.MathUtils.lerp(bw.sit,   (a.state === 'sit' || a.state === 'shelter_rest' || a.state === 'shade_rest') ? 1 : 0, blendSpd);
        bw.sleep = THREE.MathUtils.lerp(bw.sleep, a.state === 'sleep' ? 1 : 0, blendSpd);
        bw.sniff = THREE.MathUtils.lerp(bw.sniff, a.state === 'sniff' ? 1 : 0, blendSpd);
        const bn = a.bones;

        // Locomotion Counter Rotation + Overlapping Action tail wave + Kinetic Chain!
        if (a.speed > 0.18 && a.state !== 'sleep') {
          const locoAmt = clamp(a.speed / 3.2, 0.12, 1.0) * (1 - bw.dig * 0.85) * (1 - bw.sit);
          const phi = a.stridePhase ?? 0;
          const hipTwist = Math.sin(phi) * 0.09 * locoAmt;
          addBoneRot(bn.b_Spine01_02, _axisY, hipTwist);
          addBoneRot(bn.b_Spine02_03, _axisY, -hipTwist * 0.95);
          addBoneRot(bn.b_Neck_04,    _axisY, hipTwist * 0.42 - (a.tailLag ?? 0) * 0.25);
          addBoneRot(bn.b_Head_05,    _axisY, -hipTwist * 0.28 - (a.tailLag ?? 0) * 0.22);
          // Progressive phase-lagged tail follow-through whip (0.52 rad delay per segment!)
          const tl = a.tailLag ?? 0;
          addBoneRot(bn.b_Tail01_012, _axisY, Math.sin(phi - 0.52) * 0.22 * locoAmt + tl * 0.72);
          addBoneRot(bn.b_Tail02_013, _axisY, Math.sin(phi - 1.04) * 0.28 * locoAmt + tl * 0.65);
          addBoneRot(bn.b_Tail03_014, _axisY, Math.sin(phi - 1.56) * 0.34 * locoAmt + tl * 0.58);
          // Kinetic pitch ripple along spine during bounding sprints
          addBoneRot(bn.b_Spine02_03, _axisZ, Math.cos(phi) * 0.055 * locoAmt);
          addBoneRot(bn.b_Tail01_012, _axisZ, Math.cos(phi - 0.65) * 0.08 * locoAmt);
        }

        if (bw.dig > 0.01) {
          const w = bw.dig;
          const cycL = elapsed * 12.5 + a.phase;
          const cycR = cycL + Math.PI;
          const swingL = Math.sin(cycL);
          const swingR = Math.sin(cycR);
          const bendL = Math.max(0, Math.cos(cycL));
          const bendR = Math.max(0, Math.cos(cycR));
          // Alternating front shoulders reaching forward & clawing earth backward!
          addBoneRot(bn.b_LeftUpperArm_09,  _axisZ, w * (0.28 + swingL * 0.68));
          addBoneRot(bn.b_LeftForeArm_010,  _axisZ, w * (-0.32 - bendL * 0.72));
          addBoneRot(bn.b_LeftHand_011,     _axisZ, w * (-0.25 - bendL * 0.45));
          addBoneRot(bn.b_RightUpperArm_06, _axisZ, w * (0.28 + swingR * 0.68));
          addBoneRot(bn.b_RightForeArm_07,  _axisZ, w * (-0.32 - bendR * 0.72));
          addBoneRot(bn.b_RightHand_08,     _axisZ, w * (-0.25 - bendR * 0.45));
          // Kinetic Chain (#14): paw strokes recoil through spine -> neck -> head -> tail!
          addBoneRot(bn.b_Spine01_02,       _axisZ, w * (0.08 + swingL * 0.06));
          addBoneRot(bn.b_Spine02_03,       _axisY, w * (swingL * 0.09));
          addBoneRot(bn.b_Neck_04,          _axisZ, w * (0.34 - swingL * 0.05));
          addBoneRot(bn.b_Head_05,          _axisZ, w * (0.16 + Math.sin(cycL * 2) * 0.06));
          addBoneRot(bn.b_Tail01_012,       _axisY, w * Math.sin(elapsed * 9.0 + a.phase) * 0.35);
          addBoneRot(bn.b_Tail02_013,       _axisY, w * Math.sin(elapsed * 9.0 + a.phase - 0.55) * 0.30);
          addBoneRot(bn.b_Tail03_014,       _axisY, w * Math.sin(elapsed * 9.0 + a.phase - 1.1) * 0.26);
        }
        if (bw.sit > 0.01) {
          const w = bw.sit;
          // Real folded rear haunches + proud upright chest + gracefully curled tail!
          addBoneRot(bn.b_LeftLeg01_015,    _axisZ, w * 0.88);
          addBoneRot(bn.b_LeftLeg02_016,    _axisZ, w * -1.08);
          addBoneRot(bn.b_LeftFoot01_017,   _axisZ, w * 0.36);
          addBoneRot(bn.b_RightLeg01_019,   _axisZ, w * 0.88);
          addBoneRot(bn.b_RightLeg02_020,   _axisZ, w * -1.08);
          addBoneRot(bn.b_RightFoot01_021,  _axisZ, w * 0.36);
          addBoneRot(bn.b_Spine01_02,       _axisZ, w * 0.24);
          addBoneRot(bn.b_Neck_04,          _axisZ, w * -0.18);
          addBoneRot(bn.b_Tail01_012,       _axisY, w * 0.48);
          addBoneRot(bn.b_Tail02_013,       _axisY, w * 0.42);
        }
        if (bw.sleep > 0.01) {
          const w = bw.sleep;
          // Classic cozy curled fox donut: all 4 limbs tucked + spine/neck/tail wrapped into a ball!
          addBoneRot(bn.b_LeftUpperArm_09,  _axisZ, w * 0.68);
          addBoneRot(bn.b_LeftForeArm_010,  _axisZ, w * -1.05);
          addBoneRot(bn.b_RightUpperArm_06, _axisZ, w * 0.68);
          addBoneRot(bn.b_RightForeArm_07,  _axisZ, w * -1.05);
          addBoneRot(bn.b_LeftLeg01_015,    _axisZ, w * 0.92);
          addBoneRot(bn.b_LeftLeg02_016,    _axisZ, w * -1.18);
          addBoneRot(bn.b_RightLeg01_019,   _axisZ, w * 0.92);
          addBoneRot(bn.b_RightLeg02_020,   _axisZ, w * -1.18);
          addBoneRot(bn.b_Spine01_02,       _axisY, w * 0.32);
          addBoneRot(bn.b_Spine02_03,       _axisY, w * 0.34);
          addBoneRot(bn.b_Neck_04,          _axisY, w * 0.38);
          addBoneRot(bn.b_Head_05,          _axisY, w * 0.26);
          addBoneRot(bn.b_Head_05,          _axisZ, w * 0.16);
          addBoneRot(bn.b_Tail01_012,       _axisY, w * 0.56);
          addBoneRot(bn.b_Tail02_013,       _axisY, w * 0.52);
          addBoneRot(bn.b_Tail03_014,       _axisY, w * 0.44);
        }
        if (bw.sniff > 0.01) {
          const w = bw.sniff;
          // Lowered sweeping scent-tracking head & neck!
          addBoneRot(bn.b_Neck_04,          _axisZ, w * 0.36);
          addBoneRot(bn.b_Head_05,          _axisY, w * Math.sin(elapsed * 4.8 + a.phase) * 0.30);
          addBoneRot(bn.b_Head_05,          _axisZ, w * (-0.08 + Math.sin(elapsed * 12.0 + a.phase) * 0.05));
        }
      }

      // ---- REAL SKELETAL BONE ARTICULATION FOR HORSES (pawing dig leg, folded sit rest, overlapping tail/head!) ----
      if (a.species === 'horse' && a.bones && a.boneWeights) {
        const bw = a.boneWeights;
        const blendSpd = Math.min(1, dt * 7.0);
        bw.dig   = THREE.MathUtils.lerp(bw.dig,   a.state === 'dig'   ? 1 : 0, blendSpd);
        bw.sit   = THREE.MathUtils.lerp(bw.sit,   (a.state === 'sit' || a.state === 'shelter_rest' || a.state === 'shade_rest') ? 1 : 0, blendSpd);
        bw.sniff = THREE.MathUtils.lerp(bw.sniff, a.state === 'sniff' ? 1 : 0, blendSpd);
        const bn = a.bones;

        if (a.speed > 0.2 && a.state !== 'sleep') {
          const locoAmt = clamp(a.speed / 3.8, 0.12, 1.0);
          const phi = a.stridePhase ?? 0;
          const tl = a.tailLag ?? 0;
          addBoneRot(bn.Neck2, _axisY, -tl * 0.18);
          addBoneRot(bn.Head,  _axisY, -tl * 0.14);
          addBoneRot(bn.Tail1, _axisY, Math.sin(phi - 0.5) * 0.09 * locoAmt + tl * 0.28);
          addBoneRot(bn.Tail2, _axisY, Math.sin(phi - 1.0) * 0.11 * locoAmt + tl * 0.22);
          addBoneRot(bn.Tail3, _axisY, Math.sin(phi - 1.5) * 0.13 * locoAmt + tl * 0.18);
        }
        if (bw.dig > 0.01) {
          // Real alternating front hoof pawing scoop (right foreleg lifts, reaches forward, scrapes dirt back!)
          const w = bw.dig;
          const cyc = elapsed * 8.5 + a.phase;
          const lift = Math.max(0, Math.sin(cyc));
          const sweep = Math.cos(cyc);
          addBoneRot(bn['FrontUpperLeg.R'], _axisX, w * (-0.52 * lift + 0.18 * sweep));
          addBoneRot(bn['FrontLowerLeg.R'], _axisX, w * (0.68 * lift));
          addBoneRot(bn['FrontUpperLeg.L'], _axisX, w * (-0.08 * (1 - lift)));
          addBoneRot(bn.Neck2, _axisX, w * (0.14 + 0.06 * lift));
          addBoneRot(bn.Head,  _axisX, w * (0.10 + 0.05 * sweep));
          addBoneRot(bn.Tail1, _axisY, w * Math.sin(elapsed * 5.0 + a.phase) * 0.24);
        }
        if (bw.sniff > 0.01) {
          const w = bw.sniff;
          addBoneRot(bn.Head,  _axisY, w * Math.sin(elapsed * 3.6 + a.phase) * 0.28);
          addBoneRot(bn.Neck2, _axisY, w * Math.sin(elapsed * 3.6 + a.phase - 0.4) * 0.14);
        }
      }

      // Expressive particle bursts synced to real digging paw-strokes (warm loam/snow clods, sniffing pollen, sleep breath!)
      if (a.state === 'dig' && a.fxTimer <= 0) {
        a.fxTimer = 0.11;
        const isSnow = snowAccum > 0.35;
        const isWet = rain > 0.35;
        const cr = isSnow ? 0.92 : isWet ? 0.48 : 0.74;
        const cg = isSnow ? 0.94 : isWet ? 0.38 : 0.58;
        const cb = isSnow ? 0.98 : isWet ? 0.26 : 0.38;
        const rightX = Math.cos(a.heading), rightZ = -Math.sin(a.heading);
        const pawSide = Math.sin(elapsed * 12.5 + a.phase) >= 0 ? -0.16 : 0.16;
        const holeX = a.pos.x + fwdX * (a.species === 'fox' ? 0.48 : 0.92);
        const holeZ = a.pos.z + fwdZ * (a.species === 'fox' ? 0.48 : 0.92);
        const snoutX = holeX + rightX * pawSide;
        const snoutZ = holeZ + rightZ * pawSide;
        // Carve & widen a persistent overturned soil hollow right beneath the digging paws!
        digOrDeepenHole(holeX, holeZ, a.info, 0.14, a.heading);
        if (audio?.isEnabled?.()) {
          _wPos.set(holeX, gy, holeZ); parentGroup.localToWorld(_wPos);
          audio.playDigFoley?.(_wPos, snowAccum > 0.25 ? 'snow' : rain > 0.3 ? 'mud' : 'dirt');
        }
        for (let k = 0; k < 2; k++) {
          emitParticle(
            snoutX + (rng() - 0.5) * 0.28,
            gy + 0.08,
            snoutZ + (rng() - 0.5) * 0.28,
            -fwdX * (1.2 + rng() * 1.4) + (rng() - 0.5) * 1.0,
            1.6 + rng() * 1.5,
            -fwdZ * (1.2 + rng() * 1.4) + (rng() - 0.5) * 1.0,
            cr, cg, cb, 0.55 + rng() * 0.25, 8.8
          );
        }
      } else if (a.state === 'sniff' && a.fxTimer <= 0) {
        a.fxTimer = 0.26;
        const nxP = a.pos.x + fwdX * (a.species === 'fox' ? 0.65 : 1.25);
        const nzP = a.pos.z + fwdZ * (a.species === 'fox' ? 0.65 : 1.25);
        emitParticle(
          nxP + (rng() - 0.5) * 0.22,
          gy + 0.14,
          nzP + (rng() - 0.5) * 0.22,
          (rng() - 0.5) * 0.28, 0.35 + rng() * 0.25, (rng() - 0.5) * 0.28,
          0.95, 0.88, 0.62, 0.7, 0.15
        );
      } else if (a.state === 'sleep' && a.fxTimer <= 0 && (snowAccum > 0.25 || nightFactor > 0.35 || a.spirit)) {
        a.fxTimer = 0.55;
        const nxP = a.pos.x + fwdX * (a.species === 'fox' ? 0.42 : 0.82);
        const nzP = a.pos.z + fwdZ * (a.species === 'fox' ? 0.42 : 0.82);
        emitParticle(
          nxP, gy + (a.species === 'fox' ? 0.24 : 0.52), nzP,
          (rng() - 0.5) * 0.12, 0.42 + rng() * 0.18, (rng() - 0.5) * 0.12,
          a.spirit ? 1.0 : 0.86, a.spirit ? 0.86 : 0.92, a.spirit ? 0.52 : 0.98, 1.4, -0.05
        );
      } else if (isSnowy && a.fxTimer <= 0 && a.state !== 'sleep') {
        // Subtle warm frosty breath puffs in Winter snow!
        a.fxTimer = 0.72;
        const nxP = a.pos.x + fwdX * (a.species === 'fox' ? 0.58 : 1.15);
        const nzP = a.pos.z + fwdZ * (a.species === 'fox' ? 0.58 : 1.15);
        emitParticle(
          nxP, gy + (a.species === 'fox' ? 0.38 : 0.95), nzP,
          (rng() - 0.5) * 0.14, 0.38 + rng() * 0.14, (rng() - 0.5) * 0.14,
          0.90, 0.94, 1.0, 1.1, -0.08
        );
      }

      // Animation clips synced accurately to locomotion & rest states + Stride Warping (#6)!
      if (a.species === 'fox') {
        if (a.speed > 3.0) {
          playFoxClip(a, 'Run');
          if (a.clips?.Run) a.clips.Run.timeScale = clamp(a.speed / 4.2, 0.72, 1.48);
        } else if (a.speed > 0.25) {
          playFoxClip(a, 'Walk');
          if (a.clips?.Walk) a.clips.Walk.timeScale = clamp(a.speed / 1.9, 0.45, 1.48);
        } else {
          playFoxClip(a, 'Survey');
        }
        if (a.clips?.Survey) {
          a.clips.Survey.timeScale = a.state === 'sleep' ? 0.08 : a.state === 'sit' ? 0.42 : a.state === 'dig' ? 1.65 : 1.0;
        }
        if (a.halo && a.halo.userData?.foxfires) {
          const ud = a.halo.userData;
          a.spiritPulse = Math.max(0, (a.spiritPulse ?? 0) - dt * 1.4);
          const sprintFast = a.speed > 3.0;
          const isSleeping = a.state === 'sleep';
          ud.ring.rotation.z += dt * (isSleeping ? 0.35 : sprintFast ? 2.4 : 1.05);
          ud.ring.rotation.x = Math.PI * 0.45 - a.posePitch * 0.45;
          ud.ring.rotation.y = -a.poseRoll * 0.8;
          a.halo.position.y = (isSleeping ? 0.48 : a.state === 'sit' ? 0.68 : 0.78) + Math.sin(elapsed * 2.2 + a.phase) * 0.05;

          const baseOrbitR = (isSleeping ? 0.56 : a.state === 'sit' ? 0.68 : sprintFast ? 0.76 : 0.54) + a.spiritPulse * 0.52;
          const orbitSpd = isSleeping ? 0.55 : sprintFast ? 3.2 : 1.35;
          for (let fi = 0; fi < ud.foxfires.length; fi++) {
            const ang = elapsed * orbitSpd + (fi / 3) * Math.PI * 2;
            const fy = isSleeping
              ? -0.22 + Math.sin(elapsed * 1.4 + fi * 2.0) * 0.04
              : Math.sin(elapsed * 2.6 + fi * 2.1) * 0.14 + a.spiritPulse * 0.16;
            ud.foxfires[fi].position.set(Math.cos(ang) * baseOrbitR, fy, Math.sin(ang) * baseOrbitR);
            const ps = 0.85 + Math.sin(elapsed * 6.5 + fi) * 0.16 + a.spiritPulse * 0.45;
            ud.foxfires[fi].scale.setScalar(ps);
          }
          ud.auraLight.intensity = (isSleeping ? 0.95 : 1.35) + Math.sin(elapsed * 4.5) * 0.18 + a.spiritPulse * 2.2;

          // Trailing shimmering golden Kitsune spirit motes!
          a.spiritTrailTimer = (a.spiritTrailTimer ?? 0) - dt;
          if (a.spiritTrailTimer <= 0 && (a.speed > 0.25 || isSleeping || a.spiritPulse > 0.1)) {
            a.spiritTrailTimer = sprintFast ? 0.08 : 0.24;
            emitParticle(
              a.pos.x - fwdX * 0.35 + (rng() - 0.5) * 0.35,
              gy + (isSleeping ? 0.28 : 0.42 + rng() * 0.25),
              a.pos.z - fwdZ * 0.35 + (rng() - 0.5) * 0.35,
              (rng() - 0.5) * 0.35, 0.45 + rng() * 0.45, (rng() - 0.5) * 0.35,
              1.0, 0.86, 0.42, 0.95, -0.18
            );
          }
        }
        // Subtle moonlight frost crystal wisps trailing the West Orchard Silver Fox!
        if (a.frost) {
          a.spiritTrailTimer = (a.spiritTrailTimer ?? 0) - dt;
          if (a.spiritTrailTimer <= 0 && (a.speed > 0.3 || snowAccum > 0.2 || nightFactor > 0.4)) {
            a.spiritTrailTimer = 0.32;
            emitParticle(
              a.pos.x + (rng() - 0.5) * 0.42,
              gy + 0.25 + rng() * 0.2,
              a.pos.z + (rng() - 0.5) * 0.42,
              (rng() - 0.5) * 0.22, 0.32 + rng() * 0.22, (rng() - 0.5) * 0.22,
              0.72, 0.88, 1.0, 0.85, -0.06
            );
          }
        }
      } else if (a.species === 'horse' && a.clips) {
        // Real 13-clip skeletal state machine with Stride Warping!
        if (a.jumpY > 0.06) {
          playHorseClip(a, 'Gallop_Jump', true, 1.0);
        } else if (a.state === 'sleep') {
          playHorseClip(a, 'Death', true, 1.0); // real folded lying-on-grass sleep pose!
        } else if (a.state === 'sit' || a.state === 'shelter_rest' || a.state === 'shade_rest') {
          // Pause Death clip cleanly halfway (mid-kneel tucked sternal rest) so horse genuinely kneels down!
          playHorseClip(a, 'Death', true, 0.0);
          const dc = a.clips.Death;
          if (dc) {
            const targetT = dc.getClip().duration * 0.56;
            dc.time = THREE.MathUtils.lerp(dc.time, targetT, Math.min(1, dt * 6.0));
          }
        } else if (a.state === 'survey_graze' || a.state === 'drink') {
          playHorseClip(a, 'Eating', false, 0.95);
        } else if (a.state === 'dig' || a.state === 'sniff' || a.state === 'huddle_storm') {
          playHorseClip(a, 'Idle_Headlow', false, 0.85);
        } else if (a.speed > 3.6) {
          playHorseClip(a, 'Gallop', false, clamp(a.speed / 4.8, 0.72, 1.38));
        } else if (a.speed > 0.25) {
          playHorseClip(a, 'Walk', false, clamp(a.speed / 2.2, 0.52, 1.52));
        } else {
          playHorseClip(a, 'Idle', false, 1.0);
        }
      }

      // Physical collision & gentle realistic nudge impulses against dynamic Rapier3D props
      // (resting/sleeping animals never punt objects; boulders barely budge!)
      if (a.bumpCooldown <= 0 && a.speed > 0.12 && bodies.length > 0) {
        const hitR = a.species === 'horse' ? 1.38 : 0.88;
        for (const b of bodies) {
          const t = b.rb.translation();
          const dx = t.x - a.pos.x;
          const dz = t.z - a.pos.z;
          const d = Math.hypot(dx, dz);
          if (d < hitR && Math.abs(t.y - a.pos.y) < 1.25 && d > 0.05) {
            const basePwr = a.species === 'horse' ? 0.85 : (a.state === 'play_prop' ? 0.58 : 0.34);
            const massScale = b.kind === 'boulder' ? 0.18 : b.kind === 'barrel' ? 0.65 : b.kind === 'crate' ? 0.72 : 1.0;
            const pwr = basePwr * massScale;
            const lift = b.kind === 'orb' ? 0.12 : 0.04;
            b.rb.applyImpulse({ x: (dx / d) * pwr, y: lift, z: (dz / d) * pwr }, true);
            b.rb.applyTorqueImpulse({ x: 0.025 * massScale, y: 0.035 * massScale, z: -0.025 * massScale }, true);
            a.bumpCooldown = 1.35;
            if (a.state === 'play_prop') a.stateTimer = 0;
            break;
          }
        }
      }

      // Ambient 3D HRTF spatial animal vocalizations!
      if (a.callCooldown <= 0 && audio?.isEnabled?.()) {
        _wPos.copy(a.pos);
        parentGroup.localToWorld(_wPos);
        if (a.species === 'fox') {
          audio.playFoxYip?.(_wPos);
          a.callCooldown = 11.0 + rng() * 18.0;
        } else if (a.species === 'horse') {
          audio.playHorseWhinny?.(_wPos);
          a.callCooldown = 16.0 + rng() * 24.0;
        }
      }

      // #16 Leave Footprints + Sync-Point Animal Step Foley!
      if (a.speed > 0.28) {
        a._printDist = (a._printDist ?? 0) + a.speed * dt;
        const stride = a.species === 'horse' ? 0.92 : 0.56;
        if (a._printDist >= stride) {
          a._printDist = 0;
          a._printSide = -(a._printSide ?? 1);
          const sideOff = (a.species === 'horse' ? 0.24 : 0.14) * a._printSide;
          const px = a.pos.x + Math.cos(a.heading) * sideOff;
          const pz = a.pos.z - Math.sin(a.heading) * sideOff;
          if ((snowAccum > 0.16 || rain > 0.24) && !a.onBridge) {
            stampFootprint(px, a.pos.y, pz, a.heading, a.species === 'horse' ? 1.32 : 0.78);
          }
          if (audio?.isEnabled?.()) {
            _wPos.set(px, a.pos.y, pz); parentGroup.localToWorld(_wPos);
            const aSurf = a.onBridge ? 'wood' : snowAccum > 0.25 ? 'snow' : rain > 0.35 ? 'water' : 'grass';
            audio.playAnimalStep?.(_wPos, a.species, aSurf);
          }
        }
      }
    }

    // Update #14 Animal Contact AO InstancedMesh (1 draw call for all land animals!)
    let aoIdx = 0;
    for (let i = 0; i < animals.length && aoIdx < MAX_ANIM_AO; i++) {
      const a = animals[i];
      if (a.species === 'duck') continue;
      const sx = a.species === 'horse' ? 1.55 : 0.88;
      const sz = a.species === 'horse' ? 2.65 : 1.48;
      const hopFade = Math.max(0.35, 1.0 - (a.jumpY ?? 0) * 0.45);
      _pPos.set(a.pos.x, a.pos.y + 0.032, a.pos.z);
      _pEuler.set(0, a.heading, 0);
      _pQuat.setFromEuler(_pEuler);
      _pScale.set(sx * hopFade, 1, sz * hopFade);
      _pMat.compose(_pPos, _pQuat, _pScale);
      animAoInst.setMatrixAt(aoIdx++, _pMat);
    }
    while (aoIdx < MAX_ANIM_AO) {
      _pMat.makeScale(0, 0, 0);
      animAoInst.setMatrixAt(aoIdx++, _pMat);
    }
    animAoInst.instanceMatrix.needsUpdate = true;

    // Update #16 Footprints fade/refill (snow refills tracks gradually, dry ground clears quickly!)
    const isSoftGround = snowAccum > 0.16 || rain > 0.24;
    const pFadeRate = isSoftGround ? (0.045 + snow * 0.055 + rain * 0.075) : 0.45;
    _printRefreshAccum += dt;
    if (_printRefreshAccum >= 0.06) {
      const stepFade = _printRefreshAccum * pFadeRate;
      _printRefreshAccum = 0;
      const snowMix = Math.min(1.0, Math.max(0.0, snowAccum * 1.4));
      printPitMat.color.copy(_mudPitCol).lerp(_snowPitCol, snowMix);
      printPitMat.opacity = isSoftGround ? THREE.MathUtils.lerp(0.38, 0.56, snowMix) : 0.18;
      for (let pi = 0; pi < MAX_PRINTS; pi++) {
        const s = printSlots[pi];
        if (!s.active) continue;
        s.life -= stepFade;
        if (s.life <= 0.02) {
          s.active = false;
          _pMat.makeScale(0, 0, 0);
          printPitInst.setMatrixAt(pi, _pMat);
          continue;
        }
        const scFade = Math.min(1.0, s.life * 1.6);
        _pPos.set(s.x, s.y, s.z);
        _pEuler.set(0, s.yaw, 0);
        _pQuat.setFromEuler(_pEuler);
        _pScale.set(s.sx * (0.78 + 0.22 * scFade), 1, s.sz * (0.78 + 0.22 * scFade));
        _pMat.compose(_pPos, _pQuat, _pScale);
        printPitInst.setMatrixAt(pi, _pMat);
      }
      printPitInst.instanceMatrix.needsUpdate = true;
    }
  }

  function getAnimalByName(name) {
    return animals.find((a) => a.name === name) || null;
  }

  function setAnimalState(name, nextState, duration = 6.0) {
    const a = getAnimalByName(name);
    if (!a) return false;
    a.state = nextState;
    a.stateTimer = duration;
    if (nextState === 'sniff') {
      a.goal = { x: a.pos.x + Math.sin(a.heading) * 4.0, z: a.pos.z + Math.cos(a.heading) * 4.0 };
    }
    return true;
  }

  function getDugHoles() {
    return dugHoles.filter((h) => h.active).map((h) => ({
      x: Math.round(h.x * 10) / 10,
      z: Math.round(h.z * 10) / 10,
      depth: Math.round(h.depth * 100) / 100,
    }));
  }

  function triggerAction(name, actionName, weather = {}) {
    const a = getAnimalByName(name);
    if (!a) return { ok: false, msg: 'Animal not loaded' };
    if (actionName === 'call') {
      if (a.spirit) {
        // Trigger radiant Kitsune foxfire burst + golden blossom sparkles!
        a.spiritPulse = 1.0;
        for (let k = 0; k < 12; k++) {
          const ka = (k / 12) * Math.PI * 2;
          emitParticle(
            a.pos.x + Math.cos(ka) * 0.32, a.pos.y + 0.52, a.pos.z + Math.sin(ka) * 0.32,
            Math.cos(ka) * (1.2 + rng() * 0.8), 1.0 + rng() * 0.8, Math.sin(ka) * (1.2 + rng() * 0.8),
            1.0, 0.86, 0.42, 1.15, 0.8
          );
        }
      }
      if (audio?.isEnabled?.()) {
        _wPos.copy(a.pos); parentGroup.localToWorld(_wPos);
        if (a.species === 'fox') audio.playFoxYip?.(_wPos);
        else if (a.species === 'horse') audio.playHorseWhinny?.(_wPos);
        else audio.playDuckQuack?.(_wPos);
      }
      return { ok: true, msg: `${a.label} called!` };
    }
    if (a.species === 'duck') {
      if (actionName === 'jump' || actionName === 'dig' || actionName === 'sniff') {
        a.state = 'dabble'; a.stateTimer = 2.0; a.dipTimer = 1.6;
        if (audio?.isEnabled?.()) {
          _wPos.copy(a.pos); parentGroup.localToWorld(_wPos);
          audio.playWaterPlop?.(_wPos, 0.85);
        }
        return { ok: true, msg: `${a.label} splashed!` };
      }
      if (actionName === 'sit') { a.state = 'preen'; a.stateTimer = 4.0; return { ok: true, msg: `${a.label} preening` }; }
      if (actionName === 'sleep') { a.state = 'sleep_float'; a.stateTimer = 8.0; return { ok: true, msg: `${a.label} napping` }; }
      return { ok: false, msg: 'Try Jump, Sit, Sleep or Call' };
    }
    if (actionName === 'jump') {
      if ((a.jumpY ?? 0) < 0.05 && (a.hopWindup ?? 0) <= 0) {
        // #7 Anticipation: crouch 95 ms before takeoff impulse fires!
        a.hopWindup = 0.095;
        if (a.state === 'sleep' || a.state === 'sit') a.state = 'wander';
      }
      return { ok: true, msg: `${a.label} hopped!` };
    }
    if (actionName === 'dig') {
      a.state = 'dig'; a.stateTimer = 6.0; a.speed = 0;
      return { ok: true, msg: `${a.label} digging!` };
    }
    if (actionName === 'sit') {
      a.state = 'sit'; a.stateTimer = 10.0; a.speed = 0;
      return { ok: true, msg: `${a.label} sitting` };
    }
    if (actionName === 'sniff') {
      a.state = 'sniff'; a.stateTimer = 5.0;
      a.goal = { x: a.pos.x + Math.sin(a.heading) * 3.0, z: a.pos.z + Math.cos(a.heading) * 3.0 };
      return { ok: true, msg: `${a.label} sniffing` };
    }
    if (actionName === 'sleep') {
      const storm = weather.storm ?? 0;
      const rain = weather.rain ?? 0;
      const snow = weather.snow ?? 0;
      const fires = getActiveFires ? getActiveFires() : [];
      const sInfo = getShelterStatus(a.pos.x, a.pos.z, a.info, fires);
      if (storm > 0.6) return { ok: false, msg: 'Too stormy to sleep — find a shed!' };
      if (rain > 0.25 && !sInfo.sheltered) return { ok: false, msg: 'Move under a shed or tree to sleep in rain!' };
      if (snow > 0.35 && !sInfo.sheltered) return { ok: false, msg: 'Find shelter or campfire to sleep in snow!' };
      a.state = 'sleep'; a.stateTimer = 14.0; a.speed = 0;
      return { ok: true, msg: `${a.label} sleeping` };
    }
    return { ok: false, msg: 'Unknown action' };
  }

  return { group, animals, update, getAnimalByName, setAnimalState, getDugHoles, triggerAction };
}
