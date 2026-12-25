import * as THREE from 'three';
import { fbm2, fbm3, ridged2, smoothstep, clamp, mulberry32 } from './noise.js';
import { applyIslandTerrainShader } from './shaders.js';

export const WATER_LEVEL = 1.68;
export const STREAM_START_Z = -12.4;

// Stream centerline x(z) winding cleanly from the north grotto spring across a wide tarn to the south spillway
export function streamCenterX(z) {
  return Math.sin(z * 0.16 + 0.45) * 3.0 - 0.95;
}

// Channel half-width (wide reflective tarn lake in the middle for ducks & fish, narrower spring & lip)
export function streamHalfWidth(z) {
  const tarn = Math.exp(-Math.pow((z + 0.5) / 6.2, 2)) * 3.95;
  const lip = smoothstep(13.0, 24.0, z) * 0.72;
  return 1.32 + tarn + lip;
}

// 2.1x expanded game-ready main island radius (~22.8 base vs prior 15.6 — massive roaming real estate!)
export function getMainIslandRadiusAt(angle) {
  const lobe1 = Math.cos(angle * 2.0 + 0.5) * 2.8;
  const lobe2 = Math.sin(angle * 3.0 - 0.8) * 2.0;
  const lobe3 = Math.cos(angle * 5.0 + 1.1) * 0.95;
  const southLip =
    Math.exp(
      -Math.pow(
        Math.atan2(Math.sin(angle - Math.PI * 0.5), Math.cos(angle - Math.PI * 0.5)) / 0.34,
        2
      )
    ) * 2.6;
  return 22.8 + lobe1 + lobe2 + lobe3 + southLip;
}

export const PAVILION_POS = { x: -8.6, z: -6.8 };

// Unified single-source-of-truth radius & top-height samplers for all satellite islands (2x area!)
export function eastRadiusAt(a) {
  return 9.4 + Math.cos(a * 3 + 0.4) * 0.95 + Math.sin(a * 2) * 0.72;
}
export function sampleEastTopHeight(x, z) {
  return 2.15 + (fbm2(x * 0.18 + 3, z * 0.18, 3, 73) - 0.5) * 0.65 - smoothstep(6.9, 9.6, Math.hypot(x, z)) * 0.58;
}
export function westRadiusAt(a) {
  return 11.8 + Math.cos(a * 2 - 0.5) * 1.2 + Math.sin(a * 3 + 0.9) * 0.85;
}
export function sampleWestTopHeight(x, z) {
  return 2.2 + (fbm2(x * 0.15 + 7, z * 0.15 - 3, 3, 107) - 0.5) * 0.62 - smoothstep(8.6, 12.1, Math.hypot(x, z)) * 0.58;
}
export function northRadiusAt(a) {
  return 9.8 + Math.cos(a * 3 + 1.1) * 0.95 + Math.sin(a * 2 - 0.4) * 0.72;
}
export function sampleNorthTopHeight(x, z) {
  return 2.0 + (fbm2(x * 0.17 - 2, z * 0.17 + 5, 3, 151) - 0.5) * 0.58 - smoothstep(7.2, 10.1, Math.hypot(x, z)) * 0.54;
}
export function southEastRadiusAt(a) {
  return 7.4 + Math.cos(a * 3 + 0.7) * 0.72 + Math.sin(a * 4) * 0.46;
}
export function sampleSouthEastTopHeight(x, z) {
  return 1.5 + (fbm2(x * 0.22 + 4, z * 0.22 + 9, 3, 193) - 0.5) * 0.48 - smoothstep(5.4, 7.6, Math.hypot(x, z)) * 0.45;
}

export function sampleMainTopHeight(x, z) {
  const r = Math.hypot(x, z);
  const angle = Math.atan2(z, x);
  const maxR = getMainIslandRadiusAt(angle);
  const nr = r / maxR;

  // Broad, gently terraced rolling meadows ideal for roaming foxes & galloping wild horses!
  const hillNW = Math.exp(-Math.pow((x + 8.6) / 9.8, 2) - Math.pow((z + 6.8) / 9.2, 2)) * 2.75;
  const hillNE = Math.exp(-Math.pow((x - 10.2) / 9.2, 2) - Math.pow((z + 5.8) / 8.8, 2)) * 1.95;
  const southMeadow = Math.exp(-Math.pow((x - 5.2) / 9.5, 2) - Math.pow((z - 9.8) / 8.0, 2)) * 0.65;
  const gentleRoll = (fbm2(x * 0.08 + 4.2, z * 0.08 - 2.1, 4, 19) - 0.48) * 1.25;
  const micro = (fbm2(x * 0.34, z * 0.34, 3, 41) - 0.5) * 0.16;

  let h = 2.18 + hillNW + hillNE + southMeadow + gentleRoll + micro;

  // Wide flat courtyard pad around the Windmill Keeper's Pavilion
  const padDist = Math.hypot(x - PAVILION_POS.x, z - PAVILION_POS.z);
  const padFlatten = 1.0 - smoothstep(3.4, 6.8, padDist);
  h = h * (1.0 - padFlatten) + 4.15 * padFlatten;

  // Gentle rim shoulder dropoff
  const rimDrop = smoothstep(0.82, 1.03, nr) * 0.85;
  h -= rimDrop;

  // Carve winding highland spring -> broad tarn -> waterfall spillway
  if (z > STREAM_START_Z - 0.2) {
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z);
    const dStream = Math.abs(x - cx) / hw;
    const northFade = smoothstep(STREAM_START_Z - 0.2, STREAM_START_Z + 4.4, z);
    const carve = (1.0 - smoothstep(0.60, 1.28, dStream)) * northFade;
    const targetBed = WATER_LEVEL - 0.86 + (z > 14.0 ? smoothstep(14.0, 23.5, z) * 0.32 : 0);
    h = h * (1.0 - carve) + Math.min(h, targetBed) * carve;
  }

  return h;
}

export function sampleWetness(x, z, y) {
  if (z <= STREAM_START_Z) return 0;
  const cx = streamCenterX(z);
  const hw = streamHalfWidth(z);
  const dStream = Math.abs(x - cx) / hw;
  const inChannel = 1.0 - smoothstep(0.68, 1.22, dStream);
  if (inChannel <= 0.001) return 0;
  const waterLine = 1.0 - smoothstep(WATER_LEVEL - 0.12, WATER_LEVEL + 0.36, y);
  return clamp(inChannel * Math.max(0.68, waterLine), 0, 1);
}

export function samplePathMask(x, z) {
  // Spacious winding cobble promenade linking Pavilion -> Bridge -> South Campfire -> West Skybridge
  const paths = [
    [
      [-6.8, -3.2],
      [-3.5, 0.8],
      [1.8, 2.8],
      [6.8, 3.0],
      [12.6, 2.1],
      [19.2, 1.2],
    ],
    [
      [6.8, 3.0],
      [6.4, 5.8],
      [4.6, 8.2],
    ],
    [
      [-6.8, -3.2],
      [-11.8, -0.8],
      [-16.8, 1.4],
      [-21.2, 2.2],
    ],
  ];
  let minD = 999;
  for (const pts of paths) {
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0], az = pts[i][1];
      const bx = pts[i + 1][0], bz = pts[i + 1][1];
      const abx = bx - ax, abz = bz - az;
      const t = clamp(((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz), 0, 1);
      minD = Math.min(minD, Math.hypot(x - (ax + abx * t), z - (az + abz * t)));
    }
  }
  const inStream = Math.abs(x - streamCenterX(z)) < streamHalfWidth(z) * 0.92 && z > STREAM_START_Z + 3.2;
  if (inStream) return 0;
  return 1.0 - smoothstep(0.75, 1.65, minD);
}

function buildSculptedIslandMesh({
  radiusFn,
  topHeightFn,
  bottomDepth,
  wetnessFn,
  pathFn,
  seed,
  radialSegs = 84,
  topRings = 22,
  bottomRings = 22,
  terrainMat,
}) {
  const positions = [];
  const uvs = [];
  const wetness = [];
  const paths = [];
  const indices = [];

  const totalRings = topRings + bottomRings;
  const ringVerts = radialSegs + 1;

  const cH = topHeightFn(0, 0);
  positions.push(0, cH, 0);
  uvs.push(0.5, 0.5);
  wetness.push(wetnessFn ? wetnessFn(0, 0, cH) : 0);
  paths.push(pathFn ? pathFn(0, 0) : 0);

  for (let ri = 1; ri <= totalRings; ri++) {
    for (let si = 0; si <= radialSegs; si++) {
      const a = (si / radialSegs) * Math.PI * 2;
      const baseR = radiusFn(a);
      let x, y, z;

      if (ri <= topRings) {
        const t = ri / topRings;
        const r = baseR * Math.pow(t, 0.88);
        x = Math.cos(a) * r;
        z = Math.sin(a) * r;
        y = topHeightFn(x, z);
        uvs.push(x * 0.05 + 0.5, z * 0.05 + 0.5);
      } else {
        const v = (ri - topRings) / bottomRings;
        // Watertight karst profile: noise vanishes at both rim (v=0) and tip (v=1)
        const env = Math.sin(v * Math.PI);
        const taper = Math.pow(1.0 - v, 0.78);
        const overhang = v < 0.24 ? Math.sin((v / 0.24) * Math.PI) * 0.12 : 0;
        const ledgeStep = Math.sin(v * Math.PI * 4.0 + seed) * 0.045 * env;
        const cragNoise = (fbm3(Math.cos(a) * 1.9 + seed, v * 3.1, Math.sin(a) * 1.9, 4, seed + 13) - 0.5) * 0.36 * env;
        const ridgedCrag = (ridged2(Math.cos(a) * 1.8 + v * 0.9 + seed, Math.sin(a) * 1.8 + v * 2.5, 3, seed + 37) - 0.45) * 0.2 * env;

        const rScale = Math.max(0.04, taper + overhang + ledgeStep + cragNoise + ridgedCrag);
        const r = baseR * rScale * (1.0 - Math.pow(v, 3.0) * 0.88);
        x = Math.cos(a) * r + Math.sin(seed * 0.4) * v * 0.15;
        z = Math.sin(a) * r;
        const rimY = topHeightFn(Math.cos(a) * baseR, Math.sin(a) * baseR);
        const spillOffset = Math.pow(v, 1.28) * bottomDepth;
        const dropJitter = (fbm2(Math.cos(a) * 2.4 + seed, v * 3.5, 3, seed + 71) - 0.5) * 0.95 * env;
        y = rimY - spillOffset + dropJitter;
        uvs.push((si / radialSegs) * 4.0, v * 2.5);
      }

      positions.push(x, y, z);
      const isTop = ri <= topRings;
      wetness.push(isTop && wetnessFn ? wetnessFn(x, z, y) : 0);
      paths.push(isTop && pathFn ? pathFn(x, z) : 0);
    }
  }

  const tipIndex = positions.length / 3;
  const tipY = cH - bottomDepth - 1.1;
  positions.push(Math.sin(seed * 0.4) * 0.15, tipY, 0);
  uvs.push(0.5, 0);
  wetness.push(0);
  paths.push(0);

  for (let si = 0; si < radialSegs; si++) {
    indices.push(0, 1 + si + 1, 1 + si);
  }
  for (let ri = 0; ri < totalRings - 1; ri++) {
    const rowA = 1 + ri * ringVerts;
    const rowB = 1 + (ri + 1) * ringVerts;
    for (let si = 0; si < radialSegs; si++) {
      const a = rowA + si;
      const b = rowA + si + 1;
      const c = rowB + si;
      const d = rowB + si + 1;
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }
  const lastRow = 1 + (totalRings - 1) * ringVerts;
  for (let si = 0; si < radialSegs; si++) {
    indices.push(lastRow + si, tipIndex, lastRow + si + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aWetness', new THREE.Float32BufferAttribute(wetness, 1));
  geo.setAttribute('aPath', new THREE.Float32BufferAttribute(paths, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, terrainMat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function buildIslandSystem(sharedUniforms) {
  const rng = mulberry32(202612);
  const group = new THREE.Group();

  const terrainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.02,
  });
  applyIslandTerrainShader(terrainMat, { ...sharedUniforms, waterLevel: WATER_LEVEL });

  // 1. Expansive 2x Main Highland Island (~46m across!)
  const mainIsland = buildSculptedIslandMesh({
    radiusFn: getMainIslandRadiusAt,
    topHeightFn: sampleMainTopHeight,
    bottomDepth: 25.5,
    wetnessFn: sampleWetness,
    pathFn: samplePathMask,
    seed: 11,
    radialSegs: 112,
    topRings: 28,
    bottomRings: 24,
    terrainMat,
  });
  group.add(mainIsland);

  // 2. Spacious East Solstice Shrine Crag (2x area!)
  const shrineOffset = new THREE.Vector3(38.8, 0.5, 1.5);
  const shrineIsland = buildSculptedIslandMesh({
    radiusFn: eastRadiusAt,
    topHeightFn: sampleEastTopHeight,
    bottomDepth: 14.2,
    seed: 29,
    radialSegs: 60,
    topRings: 14,
    bottomRings: 16,
    terrainMat,
  });
  shrineIsland.position.copy(shrineOffset);
  group.add(shrineIsland);

  // 3. Expansive West Orchard & Tea-Gazebo Terrace (2x area!)
  const westOffset = new THREE.Vector3(-42.5, -0.5, 2.8);
  const westIsland = buildSculptedIslandMesh({
    radiusFn: westRadiusAt,
    topHeightFn: sampleWestTopHeight,
    bottomDepth: 17.0,
    seed: 107,
    radialSegs: 68,
    topRings: 16,
    bottomRings: 18,
    terrainMat,
  });
  westIsland.position.copy(westOffset);
  group.add(westIsland);

  // 4. Spacious North Bell-Arch Outpost Crag (2x area!)
  const northOffset = new THREE.Vector3(-3.2, 1.95, -38.8);
  const northIsland = buildSculptedIslandMesh({
    radiusFn: northRadiusAt,
    topHeightFn: sampleNorthTopHeight,
    bottomDepth: 15.8,
    seed: 151,
    radialSegs: 60,
    topRings: 14,
    bottomRings: 16,
    terrainMat,
  });
  northIsland.position.copy(northOffset);
  group.add(northIsland);

  // 5. Spacious South-East Torii Lantern Islet (2x area!)
  const southEastOffset = new THREE.Vector3(28.5, -3.5, 29.5);
  const southEastIsland = buildSculptedIslandMesh({
    radiusFn: southEastRadiusAt,
    topHeightFn: sampleSouthEastTopHeight,
    bottomDepth: 11.8,
    seed: 193,
    radialSegs: 48,
    topRings: 12,
    bottomRings: 14,
    terrainMat,
  });
  southEastIsland.position.copy(southEastOffset);
  group.add(southEastIsland);

  // Walkable floating stepping stones arcing dynamically between East Shrine and South-East Torii Islet
  const stepStoneSpecs = [0.32, 0.50, 0.68].map((t, idx) => ({
    pos: [
      THREE.MathUtils.lerp(shrineOffset.x - 1.5, southEastOffset.x + 1.5, t),
      THREE.MathUtils.lerp(shrineOffset.y + 0.6, southEastOffset.y + 0.4, t),
      THREE.MathUtils.lerp(shrineOffset.z + 8.5, southEastOffset.z - 6.5, t),
    ],
    r: 1.75 - idx * 0.08,
    d: 2.9,
    seed: 211 + idx * 12,
  }));

  // Surrounding sky shards for rich depth parallax across the 2x horizon
  const floatingShards = [];
  const shardSpecs = [
    { pos: [-32.0, -5.0, 21.0], r: 3.1, d: 6.4, seed: 43, speed: 0.52, amp: 0.45 },
    { pos: [-28.5, -10.5, -22.5], r: 2.8, d: 5.8, seed: 61, speed: 0.64, amp: 0.55 },
    { pos: [21.0, -11.5, -25.0], r: 2.5, d: 5.2, seed: 79, speed: 0.58, amp: 0.5 },
    { pos: [52.0, -5.5, -16.0], r: 2.6, d: 5.2, seed: 97, speed: 0.72, amp: 0.6 },
    { pos: [52.5, -9.8, 16.5], r: 2.2, d: 4.5, seed: 113, speed: 0.8, amp: 0.65 },
    { pos: [-7.5, -26.5, 4.0], r: 1.9, d: 4.0, seed: 131, speed: 0.9, amp: 0.7 },
    { pos: [-30.0, 5.0, -21.0], r: 2.5, d: 5.1, seed: 149, speed: 0.48, amp: 0.38 },
    { pos: [-59.0, -4.2, 13.5], r: 2.9, d: 6.0, seed: 163, speed: 0.54, amp: 0.5 },
    { pos: [-55.0, 4.0, -13.0], r: 2.3, d: 4.8, seed: 173, speed: 0.62, amp: 0.42 },
    { pos: [18.5, 7.5, -42.0], r: 2.8, d: 5.6, seed: 181, speed: 0.5, amp: 0.46 },
    { pos: [-24.0, 3.8, -46.0], r: 2.5, d: 5.2, seed: 199, speed: 0.68, amp: 0.48 },
    { pos: [41.0, -10.5, 36.5], r: 2.2, d: 4.4, seed: 233, speed: 0.75, amp: 0.55 },
    ...stepStoneSpecs.map((s) => ({ ...s, speed: 0.36, amp: 0.14 })),
  ];

  const shardMeshes = [];
  for (const spec of shardSpecs) {
    const shard = buildSculptedIslandMesh({
      radiusFn: (a) => spec.r + Math.cos(a * 3 + spec.seed) * spec.r * 0.16,
      topHeightFn: (x, z) => 0.45 + (fbm2(x * 0.45 + spec.seed, z * 0.45, 3, spec.seed) - 0.5) * 0.35,
      bottomDepth: spec.d,
      seed: spec.seed,
      radialSegs: 28,
      topRings: 5,
      bottomRings: 9,
      terrainMat,
    });
    shard.position.set(...spec.pos);
    shard.userData = { baseY: spec.pos[1], speed: spec.speed, amp: spec.amp, phase: rng() * Math.PI * 2 };
    group.add(shard);
    floatingShards.push(shard);
    if (spec.seed >= 211) shardMeshes.push(shard); // stepping stones get colliders!
  }

  // Embedded limestone stalactites beneath main overhang
  const stalMat = new THREE.MeshStandardMaterial({ color: 0x5c5346, roughness: 0.9, metalness: 0.03 });
  for (let i = 0; i < 20; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = 2.4 + rng() * 7.8;
    const sx = Math.cos(ang) * dist;
    const sz = Math.sin(ang) * dist;
    const topAttach = 0.6 - Math.pow(1.0 - dist / 14.0, 1.2) * 5.0;
    const h = 4.6 + rng() * 6.2;
    const rad = 0.58 + rng() * 0.78;
    const geo = new THREE.ConeGeometry(rad, h, 9, 4);
    const pos = geo.attributes.position;
    const wetAttr = new Float32Array(pos.count);
    const pathAttr = new Float32Array(pos.count);
    for (let vi = 0; vi < pos.count; vi++) {
      const vx = pos.getX(vi), vy = pos.getY(vi), vz = pos.getZ(vi);
      const t = (vy + h * 0.5) / h;
      const bulge = 1.0 + Math.pow(Math.max(0, 1.0 - t), 1.5) * 0.25;
      const n = (0.76 + fbm3(vx * 0.9 + i, vy * 0.5, vz * 0.9, 3, 17 + i) * 0.48) * bulge;
      pos.setXYZ(vi, vx * n, vy, vz * n);
    }
    geo.setAttribute('aWetness', new THREE.BufferAttribute(wetAttr, 1));
    geo.setAttribute('aPath', new THREE.BufferAttribute(pathAttr, 1));
    geo.computeVertexNormals();
    const cone = new THREE.Mesh(geo, terrainMat);
    cone.rotation.x = Math.PI;
    cone.position.set(sx, topAttach - h * 0.22, sz);
    cone.castShadow = true;
    cone.receiveShadow = true;
    group.add(cone);
  }

  // Mossy grotto arch framing the northern springhead
  const grottoRockMat = new THREE.MeshStandardMaterial({ color: 0x5c5548, roughness: 0.92, metalness: 0.02 });
  const grottoGroup = new THREE.Group();
  const gx = streamCenterX(STREAM_START_Z + 0.6);
  const gz = STREAM_START_Z - 0.1;
  const gBaseY = sampleMainTopHeight(gx, gz);
  const archPts = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const a = t * Math.PI;
    archPts.push(new THREE.Vector3(Math.cos(a) * 2.35, Math.sin(a) * 2.6, Math.sin(t * Math.PI * 2) * 0.2));
  }
  const archGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(archPts), 22, 0.78, 8, false);
  const ap = archGeo.attributes.position;
  for (let i = 0; i < ap.count; i++) {
    const n = 0.8 + fbm3(ap.getX(i) * 1.2, ap.getY(i) * 1.2, ap.getZ(i) * 1.2, 3, 91) * 0.44;
    ap.setXYZ(i, ap.getX(i) * n, ap.getY(i) * n, ap.getZ(i) * n);
  }
  archGeo.computeVertexNormals();
  const archMesh = new THREE.Mesh(archGeo, grottoRockMat);
  archMesh.position.set(gx, gBaseY - 0.2, gz);
  archMesh.castShadow = true;
  archMesh.receiveShadow = true;
  grottoGroup.add(archMesh);

  const caveBack = new THREE.Mesh(
    new THREE.SphereGeometry(1.55, 12, 10),
    new THREE.MeshStandardMaterial({ color: 0x263230, roughness: 0.96, metalness: 0.0 })
  );
  caveBack.scale.set(1.0, 1.05, 0.55);
  caveBack.position.set(gx, gBaseY + 0.65, gz - 0.85);
  grottoGroup.add(caveBack);
  group.add(grottoGroup);

  // Scattered limestone boulders (avoiding paths, pavilion pad, and stream center)
  const obstacleColliders = [];
  const boulderGeoBase = new THREE.IcosahedronGeometry(0.65, 2);
  for (let i = 0; i < 64; i++) {
    const ang = rng() * Math.PI * 2;
    const maxR = getMainIslandRadiusAt(ang);
    const dist = 3.2 + Math.pow(rng(), 0.75) * (maxR - 4.2);
    const bx = Math.cos(ang) * dist;
    const bz = Math.sin(ang) * dist;
    if (Math.hypot(bx - PAVILION_POS.x, bz - PAVILION_POS.z) < 5.2) continue;
    if (samplePathMask(bx, bz) > 0.25) continue;
    // Keep West Rope Bridge landing clear of boulders
    if (bx < -16.5 && Math.abs(bz - 2.4) < 3.4) continue;
    if (Math.abs(bx - streamCenterX(bz)) < streamHalfWidth(bz) * 0.78 && bz > STREAM_START_Z) continue;

    const by = sampleMainTopHeight(bx, bz);
    const scale = 0.5 + rng() * 1.15;
    const geo = boulderGeoBase.clone();
    const gp = geo.attributes.position;
    for (let k = 0; k < gp.count; k++) {
      const x = gp.getX(k), y = gp.getY(k), z = gp.getZ(k);
      const n = 0.72 + fbm3(x * 1.9 + i, y * 1.9, z * 1.9, 2, 12 + i) * 0.58;
      gp.setXYZ(k, x * n * 1.15, y * n * 0.72, z * n);
    }
    geo.computeVertexNormals();
    const rock = new THREE.Mesh(geo, i % 3 === 0 ? grottoRockMat : stalMat);
    rock.scale.setScalar(scale);
    rock.position.set(bx, by + scale * 0.14, bz);
    rock.rotation.set(rng() * 0.35, rng() * Math.PI * 2, rng() * 0.35);
    rock.castShadow = true;
    rock.receiveShadow = true;
    group.add(rock);
    obstacleColliders.push({ pos: new THREE.Vector3(bx, by + scale * 0.12, bz), radius: scale * 0.42 });
  }

  const colliderMeshes = [mainIsland, shrineIsland, westIsland, northIsland, southEastIsland, ...shardMeshes];
  const islandOffsets = {
    east: shrineOffset,
    west: westOffset,
    north: northOffset,
    southEast: southEastOffset,
  };

  return { group, floatingShards, shrineOffset, islandOffsets, colliderMeshes, obstacleColliders, terrainMat };
}
