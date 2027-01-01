import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mulberry32, smoothstep } from './noise.js';
import {
  streamCenterX,
  streamHalfWidth,
  getMainIslandRadiusAt,
  sampleMainTopHeight,
  northRadiusAt,
  sampleNorthTopHeight,
  WATER_LEVEL,
  STREAM_START_Z,
} from './island.js';
import {
  createWaterMaterial,
  createWaterfallMaterial,
  createSunbeamMaterial,
  createCloudSeaMaterial,
  createVolumetricFireShellMaterial,
  createEmberBedMaterial,
  createSmokeParticleMaterial,
  createSparkParticleMaterial,
} from './shaders.js';

function makeSoftCircleTexture(inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)') {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, inner);
  g.addColorStop(0.5, 'rgba(255,255,255,0.4)');
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// Find exact south cliff rim z where the stream exits the 2x island so water never floats past rock
function findStreamExitZ() {
  let z = 17.5;
  for (let i = 0; i < 180; i++) {
    const x = streamCenterX(z);
    const r = Math.hypot(x, z);
    const maxR = getMainIslandRadiusAt(Math.atan2(z, x));
    if (r >= maxR - 0.14) break;
    z += 0.08;
  }
  return z;
}

const STREAM_EXIT_Z = findStreamExitZ();

// Build winding highland stream & tarn surface ending cleanly at the cliff lip
function buildTarnWaterMesh(sharedUniforms) {
  const zMin = STREAM_START_Z + 0.15;
  const zMax = STREAM_EXIT_Z - 0.08;
  const segZ = 84;
  const segX = 20;

  const positions = [];
  const uvs = [];
  const foam = [];
  const indices = [];

  for (let iz = 0; iz <= segZ; iz++) {
    const vz = iz / segZ;
    const z = zMin + (zMax - zMin) * vz;
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z) * 1.06;
    for (let ix = 0; ix <= segX; ix++) {
      const vx = ix / segX;
      const sx = (vx - 0.5) * 2.0; // [-1, 1]
      const x = cx + sx * hw;
      positions.push(x, WATER_LEVEL, z);
      uvs.push(vx, vz);
      const edgeFoam = smoothstep(0.68, 1.0, Math.abs(sx));
      const lipFoam = smoothstep(zMax - 1.4, zMax, z);
      const springFoam = 1.0 - smoothstep(-8.2, -6.5, z);
      foam.push(Math.min(1, edgeFoam * 0.65 + lipFoam * 0.9 + springFoam * 0.55));
    }
  }
  const stride = segX + 1;
  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aFoam', new THREE.Float32BufferAttribute(foam, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = createWaterMaterial(sharedUniforms);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 2;
  return mesh;
}

// Build a TRUE closed 3D volumetric waterfall column (rounded D-section core + outer frothy spray sheath)
// so waterfalls look thick, sculptural, and heavy from front, 3/4, side profile, and underside!
function buildVolumetricColumnMesh({ lipX, lipY, lipZ, width, thickness, drop, curveOut, mat, isOuter = false }) {
  const segR = 24;
  const segH = 30;
  const pos = [];
  const uvs = [];
  const idx = [];
  const wMul = isOuter ? 1.24 : 1.0;
  const tMul = isOuter ? 1.32 : 1.0;

  for (let iy = 0; iy <= segH; iy++) {
    const v = iy / segH; // 0 = bottom mist, 1 = spillway crest
    const fallT = 1.0 - v;
    const crestT = Math.min(1, fallT / 0.12);
    const plungeT = Math.max(0, (fallT - 0.12) / 0.88);
    // Parabolic centerline path tumbling over a rounded crest
    const cy = lipY - (1.0 - Math.cos(crestT * Math.PI * 0.5)) * 0.42 - Math.pow(plungeT, 1.48) * drop;
    const cz = lipZ + crestT * 0.52 + Math.sin(plungeT * Math.PI * 0.5) * curveOut + plungeT * 0.25;
    // Slight tangent vector along the fall so the elliptical cross-section bends cleanly over the lip
    const pitch = Math.atan2(
      Math.max(0.05, crestT < 1 ? Math.sin(crestT * Math.PI * 0.5) * 0.65 : 1.0),
      Math.max(0.05, crestT < 1 ? Math.cos(crestT * Math.PI * 0.5) : 0.14 * (1 - plungeT))
    );
    const nY = Math.cos(pitch);
    const nZ = Math.sin(pitch);
    // Column fans out naturally as it breaks into spray while staying thick in depth
    const rx = width * 0.5 * wMul * (0.94 + plungeT * (isOuter ? 0.62 : 0.42));
    const rz = thickness * 0.5 * tMul * (0.85 + plungeT * (isOuter ? 0.72 : 0.46));

    for (let ix = 0; ix <= segR; ix++) {
      const u = ix / segR;
      const theta = u * Math.PI * 2;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      // Organic bundled vertical water ribs so column feels turbulent rather than a smooth tube
      const rib = 1.0 + Math.sin(theta * 5.0 + fallT * 6.0) * 0.08 + Math.cos(theta * 3.0 - fallT * 9.0) * 0.06;
      const px = ct * rx * rib;
      // Rounded full front bulge & slightly flattened rear hugging the rock notch
      const backScale = st < 0 ? 0.58 : 1.05;
      const pd = st * rz * rib * backScale;
      pos.push(lipX + px, cy + pd * nY, cz + pd * nZ);
      uvs.push(u, v);
    }
  }
  const stride = segR + 1;
  for (let iy = 0; iy < segH; iy++) {
    for (let ix = 0; ix < segR; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      // Outward winding for FrontSide shading
      idx.push(a, c, b);
      idx.push(b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = isOuter ? 4 : 3;
  return mesh;
}

// Build churning 3D foam cushions rolling across a spillway lip (varied frothy scale, no giant snowballs)
function buildCrestFoamRollers(lipX, lipY, lipZ, width, count, foamMat, rollersOut, rng) {
  const baseGeo = new THREE.IcosahedronGeometry(0.18, 1);
  const bp = baseGeo.attributes.position;
  for (let k = 0; k < bp.count; k++) {
    const vx = bp.getX(k), vy = bp.getY(k), vz = bp.getZ(k);
    const n = 0.78 + 0.32 * Math.sin(vx * 9.0 + vy * 7.0) * Math.cos(vz * 8.5);
    bp.setXYZ(k, vx * n, vy * n, vz * n);
  }
  baseGeo.computeVertexNormals();
  for (let i = 0; i < count; i++) {
    const m = new THREE.Mesh(baseGeo, foamMat);
    const t = count === 1 ? 0.5 : i / (count - 1);
    const fx = lipX + (t - 0.5) * width * 0.84;
    const sc = 0.65 + rng() * 0.55;
    m.scale.set(sc * 1.35, sc * 0.58, sc * 1.0);
    m.position.set(fx, lipY - 0.02, lipZ + 0.10 + (rng() - 0.5) * 0.18);
    m.userData = { baseX: fx, baseY: lipY - 0.02, baseZ: lipZ + 0.10, phase: rng() * Math.PI * 2, baseS: sc };
    m.renderOrder = 5;
    rollersOut.push(m);
  }
}

// Continuous volumetric 3D waterfall hugging the south cliff notch
function buildWaterfallGroup(sharedUniforms, foamRollers, rng) {
  const wfGroup = new THREE.Group();
  const matCore = createWaterfallMaterial(sharedUniforms, { isOuter: false });
  const matOuter = createWaterfallMaterial(sharedUniforms, { isOuter: true });
  const foamMat = new THREE.MeshStandardMaterial({
    color: 0xeef7fa,
    roughness: 0.65,
    metalness: 0.0,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
  });

  const lipZ = STREAM_EXIT_Z - 0.22;
  const lipX = streamCenterX(lipZ);
  const lipWidth = streamHalfWidth(lipZ) * 1.92;

  // Inner dense turquoise volume + outer billowing frothy spray veil
  wfGroup.add(buildVolumetricColumnMesh({
    lipX, lipY: WATER_LEVEL, lipZ,
    width: lipWidth, thickness: 1.08, drop: 29.5, curveOut: 1.65,
    mat: matCore, isOuter: false,
  }));
  wfGroup.add(buildVolumetricColumnMesh({
    lipX, lipY: WATER_LEVEL, lipZ: lipZ + 0.08,
    width: lipWidth, thickness: 1.12, drop: 27.2, curveOut: 1.92,
    mat: matOuter, isOuter: true,
  }));

  // 3D churning crest foam cushions tumbling across the lip
  buildCrestFoamRollers(lipX, WATER_LEVEL, lipZ, lipWidth, 6, foamMat, foamRollers, rng);
  for (const r of foamRollers) wfGroup.add(r);

  // Flanking wet mossy limestone boulders framing the spillway mouth (organic crag roughness)
  const wetRockMat = new THREE.MeshStandardMaterial({ color: 0x504c42, roughness: 0.48, metalness: 0.02 });
  for (const side of [-1, 1]) {
    const rGeo = new THREE.IcosahedronGeometry(0.68, 2);
    const rp = rGeo.attributes.position;
    for (let k = 0; k < rp.count; k++) {
      const vx = rp.getX(k), vy = rp.getY(k), vz = rp.getZ(k);
      const n = 0.8 + 0.24 * Math.sin(vx * 5.2 + side) * Math.cos(vz * 4.7);
      rp.setXYZ(k, vx * n, vy * n, vz * n);
    }
    rGeo.computeVertexNormals();
    const rock = new THREE.Mesh(rGeo, wetRockMat);
    rock.scale.set(1.22, 0.72, 1.42);
    rock.position.set(lipX + side * (lipWidth * 0.54), WATER_LEVEL + 0.05, lipZ - 0.14);
    rock.rotation.set(rng() * 0.35, rng() * Math.PI, rng() * 0.25);
    rock.castShadow = true;
    rock.receiveShadow = true;
    wfGroup.add(rock);
  }

  return { wfGroup, lipX, lipZ, matCore, matOuter, foamMat };
}

export function buildEffectsSystem(sharedUniforms, chimneyWorldPos, campfireWorldPos, northOffset) {
  const rng = mulberry32(314159);
  const group = new THREE.Group();
  const softTex = makeSoftCircleTexture();

  // 1. Tarn & stream water
  const waterMesh = buildTarnWaterMesh(sharedUniforms);
  group.add(waterMesh);

  // 2. Volumetric 3D cascading waterfall
  const foamRollers = [];
  const { wfGroup, lipX, lipZ, matCore, matOuter, foamMat } = buildWaterfallGroup(sharedUniforms, foamRollers, rng);
  group.add(wfGroup);

  // 2b. Proper North Outpost cliffside stone springhead + mossy spillway trough + volumetric 3D cascade!
  // Positioned flush at the REAL southern cliff edge (northRadiusAt(PI/2) ≈ 8.06m), NEVER inside dry grass!
  let northLipLocal = null;
  if (northOffset) {
    const northLocalR = northRadiusAt(Math.PI * 0.5);
    const northRimY = northOffset.y + sampleNorthTopHeight(0, northLocalR);
    const northBaseY = northOffset.y + sampleNorthTopHeight(0, northLocalR - 2.6);
    const spoutY = Math.max(northRimY, northBaseY) + 0.16;
    const lipX2 = northOffset.x;
    const lipZ2 = northOffset.z + northLocalR + 0.18;
    northLipLocal = new THREE.Vector3(lipX2, spoutY - 2.0, lipZ2 + 0.5);

    const springGroup = new THREE.Group();
    const carvedStoneMat = new THREE.MeshStandardMaterial({ color: 0x5c574e, roughness: 0.72, metalness: 0.04 });
    const wetBedMat = new THREE.MeshStandardMaterial({ color: 0x2a3334, roughness: 0.22, metalness: 0.05 });

    // Raised carved stone spillway trough reaching from mossy springhead mound straight past cliff rim
    const troughLen = 3.15;
    const troughZ = northOffset.z + northLocalR - troughLen * 0.5 + 0.28;
    const bed = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.72, troughLen), carvedStoneMat);
    bed.position.set(lipX2, spoutY - 0.42, troughZ);
    bed.castShadow = true;
    bed.receiveShadow = true;
    springGroup.add(bed);

    const wetFloor = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.08, troughLen - 0.15), wetBedMat);
    wetFloor.position.set(lipX2, spoutY - 0.08, troughZ + 0.04);
    springGroup.add(wetFloor);

    // Left & right mossy stone cheek walls framing the water cleanly so grass never penetrates!
    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.46, troughLen + 0.08), carvedStoneMat);
      wall.position.set(lipX2 + side * 0.76, spoutY + 0.06, troughZ);
      wall.castShadow = true;
      wall.receiveShadow = true;
      springGroup.add(wall);
    }

    // Back springhead sculpted craggy rock grotto arch (irregular displaced stone, zero smooth spheres!)
    const gRockGeo = new THREE.IcosahedronGeometry(0.95, 2);
    const grp = gRockGeo.attributes.position;
    for (let k = 0; k < grp.count; k++) {
      const vx = grp.getX(k), vy = grp.getY(k), vz = grp.getZ(k);
      const n = 0.76 + 0.28 * Math.sin(vx * 3.9 + vz * 2.7) * Math.cos(vy * 3.4);
      grp.setXYZ(k, vx * n, vy * n, vz * n);
    }
    gRockGeo.computeVertexNormals();
    const grottoMound = new THREE.Mesh(gRockGeo, carvedStoneMat);
    grottoMound.scale.set(1.32, 0.86, 0.9);
    grottoMound.position.set(lipX2, spoutY + 0.34, northOffset.z + northLocalR - troughLen + 0.22);
    grottoMound.castShadow = true;
    grottoMound.receiveShadow = true;
    springGroup.add(grottoMound);

    const darkOpening = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.48, 0.26, 12),
      new THREE.MeshBasicMaterial({ color: 0x0c1b20 })
    );
    darkOpening.rotation.x = Math.PI * 0.5;
    darkOpening.position.set(lipX2, spoutY + 0.12, northOffset.z + northLocalR - troughLen + 0.76);
    springGroup.add(darkOpening);

    // Sculpted jagged limestone side boulders framing the trough rim organically
    for (const [rx, ry, rz, rs, seedR] of [
      [-1.08, spoutY - 0.04, northOffset.z + northLocalR - 1.55, 0.48, 1.3],
      [1.10, spoutY + 0.02, northOffset.z + northLocalR - 1.05, 0.46, 2.7],
      [-0.92, spoutY - 0.08, northOffset.z + northLocalR - 0.18, 0.34, 4.1],
      [0.95, spoutY - 0.08, northOffset.z + northLocalR - 0.12, 0.36, 5.5],
    ]) {
      const rGeo = new THREE.IcosahedronGeometry(rs, 2);
      const rp = rGeo.attributes.position;
      for (let k = 0; k < rp.count; k++) {
        const vx = rp.getX(k), vy = rp.getY(k), vz = rp.getZ(k);
        const n = 0.76 + 0.26 * Math.sin(vx * 5.2 + seedR) * Math.cos(vz * 4.8 + vy * 3.1);
        rp.setXYZ(k, vx * n, vy * n, vz * n);
      }
      rGeo.computeVertexNormals();
      const rock = new THREE.Mesh(rGeo, carvedStoneMat);
      rock.scale.set(1.22, 0.66, 1.24);
      rock.position.set(lipX2 + rx, ry, rz);
      rock.rotation.set(0.12 * seedR, seedR * 0.9, 0.08 * seedR);
      rock.castShadow = true;
      rock.receiveShadow = true;
      springGroup.add(rock);
    }

    // Animated clear flowing trough water sheet matching the main stream shader
    const troughWaterGeo = new THREE.PlaneGeometry(1.18, troughLen - 0.35, 8, 16);
    troughWaterGeo.rotateX(-Math.PI * 0.5);
    const tFoam = new Float32Array(troughWaterGeo.attributes.position.count);
    const tp = troughWaterGeo.attributes.position;
    for (let i = 0; i < tp.count; i++) {
      const lz = tp.getZ(i);
      tFoam[i] = Math.min(1, smoothstep(0.4, 1.25, lz) * 0.85 + 0.12);
    }
    troughWaterGeo.setAttribute('aFoam', new THREE.BufferAttribute(tFoam, 1));
    const troughWater = new THREE.Mesh(troughWaterGeo, waterMesh.material);
    troughWater.position.set(lipX2, spoutY + 0.08, troughZ + 0.25);
    troughWater.renderOrder = 2;
    springGroup.add(troughWater);

    // Thick closed 3D volumetric plunging water column + outer spray veil + crest foam rollers!
    springGroup.add(buildVolumetricColumnMesh({
      lipX: lipX2, lipY: spoutY + 0.05, lipZ: lipZ2,
      width: 1.24, thickness: 0.62, drop: 25.0, curveOut: 1.35,
      mat: matCore, isOuter: false,
    }));
    springGroup.add(buildVolumetricColumnMesh({
      lipX: lipX2, lipY: spoutY + 0.05, lipZ: lipZ2 + 0.04,
      width: 1.24, thickness: 0.66, drop: 23.2, curveOut: 1.56,
      mat: matOuter, isOuter: true,
    }));

    const northRollers = [];
    buildCrestFoamRollers(lipX2, spoutY + 0.04, lipZ2, 1.15, 5, foamMat, northRollers, rng);
    for (const r of northRollers) {
      springGroup.add(r);
      foamRollers.push(r);
    }

    group.add(springGroup);
  }

  // 2c. Real layered domain-warped campfire flames + cracked glowing ember ash bed + fine sparks + subtle smoke wisp
  const sparkCount = 34;
  const sparkPos = new Float32Array(sparkCount * 3);
  const sparkLifeAttr = new Float32Array(sparkCount);
  const sparkSizeAttr = new Float32Array(sparkCount);
  const sparkMeta = [];
  if (campfireWorldPos) {
    const cfMats = [
      createVolumetricFireShellMaterial(sharedUniforms, { layer: 0, speed: 0.92 }),
      createVolumetricFireShellMaterial(sharedUniforms, { layer: 1, speed: 1.08 }),
      createVolumetricFireShellMaterial(sharedUniforms, { layer: 2, speed: 1.24 }),
    ];
    const flameGroup = new THREE.Group();
    flameGroup.position.set(campfireWorldPos.x, campfireWorldPos.y - 0.14, campfireWorldPos.z);

    // Closed sculpted 3D nested volumetric campfire plume (ZERO flat 2D cards from any angle!)
    function makeCampFlameGeo(rad, h, pinch) {
      const geo = new THREE.SphereGeometry(1.0, 16, 14);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const t = (y + 1.0) * 0.5;
        const taper = Math.pow(Math.max(0.03, 1.0 - t * pinch), 0.75) * (0.85 + 0.35 * Math.sin(t * Math.PI));
        const lobe = 1.0 + 0.14 * Math.sin(Math.atan2(z, x) * 3.0 + t * 2.5);
        p.setXYZ(i, x * rad * taper * lobe, (t - 0.12) * h, z * rad * taper * lobe);
      }
      geo.computeVertexNormals();
      return geo;
    }
    const cfOut = new THREE.Mesh(makeCampFlameGeo(0.28, 0.92, 0.88), cfMats[0]); cfOut.position.y = 0.08; cfOut.renderOrder = 5;
    const cfMid = new THREE.Mesh(makeCampFlameGeo(0.20, 0.74, 0.90), cfMats[1]); cfMid.position.y = 0.12; cfMid.renderOrder = 6;
    const cfCore = new THREE.Mesh(makeCampFlameGeo(0.12, 0.48, 0.92), cfMats[2]); cfCore.position.y = 0.16; cfCore.renderOrder = 7;
    flameGroup.add(cfOut, cfMid, cfCore);
    const cfTongue = makeCampFlameGeo(0.10, 0.56, 0.94);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.25;
      const tMesh = new THREE.Mesh(cfTongue, i % 2 === 0 ? cfMats[0] : cfMats[1]);
      tMesh.position.set(Math.cos(a) * 0.14, 0.10, Math.sin(a) * 0.14);
      tMesh.rotation.set(Math.sin(a) * 0.2, a, -Math.cos(a) * 0.2);
      tMesh.renderOrder = 6;
      flameGroup.add(tMesh);
    }

    // Procedural cracked ash & pulsing hot-ember bed (replaces flat solid orange pancake!)
    const coalGeo = new THREE.CylinderGeometry(0.32, 0.36, 0.08, 16);
    const coalMat = createEmberBedMaterial(sharedUniforms);
    const coalBed = new THREE.Mesh(coalGeo, coalMat);
    coalBed.position.y = 0.03;
    flameGroup.add(coalBed);
    // Darker charred charcoal chunks breaking up the ember bed
    const charMat = new THREE.MeshStandardMaterial({ color: 0x1a1310, roughness: 0.96 });
    for (let c = 0; c < 7; c++) {
      const a = (c / 7) * Math.PI * 2 + 0.3;
      const chunk = new THREE.Mesh(new THREE.DodecahedronGeometry(0.085, 0), charMat);
      chunk.position.set(Math.cos(a) * 0.19, 0.065, Math.sin(a) * 0.19);
      chunk.scale.set(1.25, 0.62, 0.95);
      flameGroup.add(chunk);
    }
    group.add(flameGroup);

    for (let i = 0; i < sparkCount; i++) {
      sparkMeta.push({ age: rng(), life: 0.8 + rng() * 1.1, ox: (rng() - 0.5) * 0.28, oz: (rng() - 0.5) * 0.28, phase: rng() * Math.PI * 2 });
      sparkPos[i * 3] = campfireWorldPos.x;
      sparkPos[i * 3 + 1] = campfireWorldPos.y;
      sparkPos[i * 3 + 2] = campfireWorldPos.z;
      sparkLifeAttr[i] = 1.0 - sparkMeta[i].age;
      sparkSizeAttr[i] = 0.09 + rng() * 0.08;
    }
  }
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  sparkGeo.setAttribute('aLife', new THREE.BufferAttribute(sparkLifeAttr, 1));
  sparkGeo.setAttribute('aSize', new THREE.BufferAttribute(sparkSizeAttr, 1));
  const sparkMat = createSparkParticleMaterial();
  const sparks = new THREE.Points(sparkGeo, sparkMat);
  sparks.renderOrder = 6;
  if (campfireWorldPos) group.add(sparks);

  // Subtle soft campfire smoke plume rising above the flames
  const cfSmokeCount = 16;
  const cfSmokePos = new Float32Array(cfSmokeCount * 3);
  const cfSmokeLife = new Float32Array(cfSmokeCount);
  const cfSmokeSize = new Float32Array(cfSmokeCount);
  const cfSmokeRot = new Float32Array(cfSmokeCount);
  const cfSmokeMeta = [];
  for (let i = 0; i < cfSmokeCount; i++) {
    cfSmokeMeta.push({ age: i / cfSmokeCount, life: 3.4 + rng() * 1.2, phase: rng() * Math.PI * 2, driftX: (rng() - 0.5) * 0.45, driftZ: (rng() - 0.5) * 0.45 });
    cfSmokeSize[i] = 0.28 + rng() * 0.16;
    cfSmokeRot[i] = rng() * Math.PI * 2;
  }
  const cfSmokeGeo = new THREE.BufferGeometry();
  cfSmokeGeo.setAttribute('position', new THREE.BufferAttribute(cfSmokePos, 3));
  cfSmokeGeo.setAttribute('aLife', new THREE.BufferAttribute(cfSmokeLife, 1));
  cfSmokeGeo.setAttribute('aSize', new THREE.BufferAttribute(cfSmokeSize, 1));
  cfSmokeGeo.setAttribute('aRot', new THREE.BufferAttribute(cfSmokeRot, 1));
  const cfSmokePoints = new THREE.Points(cfSmokeGeo, createSmokeParticleMaterial({ colorDark: 0x3b3532, colorLight: 0x9c948c, baseOpacity: 0.24 }));
  if (campfireWorldPos) group.add(cfSmokePoints);

  // 3. Waterfall mist spray particles (delicate soft spray at crest & plunge base, no giant white blob)
  const mistCount = 56;
  const mistPos = new Float32Array(mistCount * 3);
  const mistMeta = [];
  for (let i = 0; i < mistCount; i++) {
    const isLip = i < 20;
    mistMeta.push({
      isLip,
      age: rng(),
      life: 1.5 + rng() * 1.6,
      xOff: (rng() - 0.5) * (isLip ? 1.8 : 3.2),
      zOff: (rng() - 0.5) * (isLip ? 0.65 : 1.8),
      speed: isLip ? 0.6 + rng() * 0.5 : 1.2 + rng() * 1.0,
    });
    mistPos[i * 3] = lipX;
    mistPos[i * 3 + 1] = WATER_LEVEL - (isLip ? 0.35 : 12);
    mistPos[i * 3 + 2] = lipZ + 0.55;
  }
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute('position', new THREE.BufferAttribute(mistPos, 3));
  const mistMat = new THREE.PointsMaterial({
    map: softTex,
    size: 1.35,
    color: 0xe6f6fa,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const mistPoints = new THREE.Points(mistGeo, mistMat);
  mistPoints.renderOrder = 4;
  group.add(mistPoints);

  // 4. Chimney expanding billowing smoke puffs (shader-driven, ZERO rigid dotted bead lines!)
  const smokeCount = 24;
  const smokePos = new Float32Array(smokeCount * 3);
  const smokeLife = new Float32Array(smokeCount);
  const smokeSize = new Float32Array(smokeCount);
  const smokeRot = new Float32Array(smokeCount);
  const smokeMeta = [];
  for (let i = 0; i < smokeCount; i++) {
    smokeMeta.push({ age: i / smokeCount, life: 4.8 + rng() * 1.6, phase: rng() * Math.PI * 2, jitterX: (rng() - 0.5) * 0.85, jitterZ: (rng() - 0.5) * 0.85 });
    smokePos[i * 3] = chimneyWorldPos.x;
    smokePos[i * 3 + 1] = chimneyWorldPos.y;
    smokePos[i * 3 + 2] = chimneyWorldPos.z;
    smokeLife[i] = 1 - i / smokeCount;
    smokeSize[i] = 0.52 + rng() * 0.32;
    smokeRot[i] = rng() * Math.PI * 2;
  }
  const smokeGeo = new THREE.BufferGeometry();
  smokeGeo.setAttribute('position', new THREE.BufferAttribute(smokePos, 3));
  smokeGeo.setAttribute('aLife', new THREE.BufferAttribute(smokeLife, 1));
  smokeGeo.setAttribute('aSize', new THREE.BufferAttribute(smokeSize, 1));
  smokeGeo.setAttribute('aRot', new THREE.BufferAttribute(smokeRot, 1));
  const smokeMat = createSmokeParticleMaterial({ colorDark: 0x7b756d, colorLight: 0xd8d2c8, baseOpacity: 0.28 });
  const smokePoints = new THREE.Points(smokeGeo, smokeMat);
  group.add(smokePoints);

  // 5. Golden pollen motes (day) / glowing amber fireflies (dusk & night)
  const moteCount = 190;
  const motePos = new Float32Array(moteCount * 3);
  const moteSeeds = [];
  for (let i = 0; i < moteCount; i++) {
    const a = rng() * Math.PI * 2;
    const rad = 2.5 + rng() * 28.0;
    const by = -6.5 + rng() * 18.0;
    moteSeeds.push({
      bx: Math.cos(a) * rad,
      by,
      bz: Math.sin(a) * rad,
      speed: 0.35 + rng() * 0.65,
      phase: rng() * Math.PI * 2,
      swirlR: 0.6 + rng() * 1.4,
    });
    motePos[i * 3] = Math.cos(a) * rad;
    motePos[i * 3 + 1] = by;
    motePos[i * 3 + 2] = Math.sin(a) * rad;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({
    map: softTex,
    size: 0.28,
    color: new THREE.Color(2.6, 2.0, 0.9),
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  group.add(motes);

  // 6. Real rigged, animated CC0 GLB birds (Stork.glb + Parrot.glb via GLTFLoader + AnimationMixer!)
  const gltfLoader = new GLTFLoader();
  const birds = [];
  const mixers = [];

  function spawnAnimatedBirds(url, count, targetSpan, baseHeight) {
    gltfLoader.load(
      url,
      (gltf) => {
        const template = gltf.scene;
        const clip = gltf.animations[0];
        const box = new THREE.Box3().setFromObject(template);
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z, 0.01);
        const normScale = targetSpan / maxDim;

        for (let i = 0; i < count; i++) {
          const clone = template.clone(true);
          clone.scale.setScalar(normScale * (0.85 + rng() * 0.32));
          clone.traverse((child) => {
            if (child.isMesh) {
              child.castShadow = true;
            }
          });
          const pivot = new THREE.Group();
          pivot.add(clone);
          pivot.userData = {
            radius: 22.0 + rng() * 19.0,
            height: baseHeight + rng() * 8.5,
            speed: 0.14 + rng() * 0.12,
            phase: rng() * Math.PI * 2,
            isParrot: url.includes('parrot'),
          };
          group.add(pivot);
          birds.push(pivot);

          if (clip) {
            const mixer = new THREE.AnimationMixer(clone);
            const action = mixer.clipAction(clip);
            action.time = rng() * clip.duration;
            action.timeScale = 0.85 + rng() * 0.35;
            action.play();
            mixers.push(mixer);
          }
        }
      },
      undefined,
      (err) => console.warn('Could not load bird GLB:', url, err)
    );
  }
  spawnAnimatedBirds('./assets/stork.glb', 5, 2.2, 10.5);
  spawnAnimatedBirds('./assets/parrot.glb', 4, 1.45, 8.2);
  spawnAnimatedBirds('./assets/flamingo.glb', 3, 2.35, 13.0);

  // 6a. Sculpted alpha-cutout swallowtail/morpho butterflies with veins, scalloped wings, body & antennae!
  const bfCanvas = document.createElement('canvas');
  bfCanvas.width = 256; bfCanvas.height = 256;
  const bCtx = bfCanvas.getContext('2d');
  bCtx.clearRect(0, 0, 256, 256);
  // Left edge (x=0) is hinge attaching to thorax!
  bCtx.save();
  // Upper sweeping forewing
  const fwGrad = bCtx.createLinearGradient(0, 20, 240, 140);
  fwGrad.addColorStop(0, '#ffffff');
  fwGrad.addColorStop(0.65, '#f0f0f0');
  fwGrad.addColorStop(0.84, '#2a2220');
  fwGrad.addColorStop(1, '#181412');
  bCtx.fillStyle = fwGrad;
  bCtx.beginPath();
  bCtx.moveTo(4, 118);
  bCtx.bezierCurveTo(45, 25, 195, 6, 242, 48);
  bCtx.bezierCurveTo(250, 96, 178, 146, 4, 134);
  bCtx.closePath();
  bCtx.fill();
  // Lower scalloped hindwing
  const hwGrad = bCtx.createLinearGradient(0, 130, 190, 240);
  hwGrad.addColorStop(0, '#ffffff');
  hwGrad.addColorStop(0.72, '#e8e8e8');
  hwGrad.addColorStop(0.92, '#28201e');
  hwGrad.addColorStop(1, '#161210');
  bCtx.fillStyle = hwGrad;
  bCtx.beginPath();
  bCtx.moveTo(4, 132);
  bCtx.bezierCurveTo(130, 128, 198, 165, 166, 214);
  bCtx.bezierCurveTo(138, 246, 86, 244, 52, 216);
  bCtx.bezierCurveTo(24, 192, 8, 165, 4, 132);
  bCtx.closePath();
  bCtx.fill();
  // Delicate dark wing veins
  bCtx.strokeStyle = 'rgba(26, 18, 16, 0.72)';
  bCtx.lineWidth = 4;
  for (const [ex, ey] of [[218, 52], [202, 84], [156, 112], [148, 178], [116, 216]]) {
    bCtx.beginPath();
    bCtx.moveTo(8, 126);
    bCtx.quadraticCurveTo(ex * 0.55, (126 + ey) * 0.5 - 8, ex, ey);
    bCtx.stroke();
  }
  // Tiny pearly margin dots along outer black border
  bCtx.fillStyle = '#faf7f0';
  for (const [dx, dy] of [[228, 52], [218, 76], [198, 98], [152, 188], [128, 216], [96, 224]]) {
    bCtx.beginPath();
    bCtx.arc(dx, dy, 5, 0, Math.PI * 2);
    bCtx.fill();
  }
  bCtx.restore();
  const bfTex = new THREE.CanvasTexture(bfCanvas);
  bfTex.colorSpace = THREE.SRGBColorSpace;

  const butterflies = [];
  const bfWingGeo = new THREE.PlaneGeometry(0.24, 0.28);
  bfWingGeo.translate(0.12, 0, 0);
  bfWingGeo.rotateX(-Math.PI * 0.5); // wings spread horizontally from thorax!
  const bfBodyGeo = new THREE.CylinderGeometry(0.011, 0.008, 0.16, 5);
  bfBodyGeo.rotateX(Math.PI * 0.5);
  const bfBodyMat = new THREE.MeshStandardMaterial({ color: 0x1e1815, roughness: 0.7 });
  const bfAntGeo = new THREE.CylinderGeometry(0.002, 0.002, 0.07, 4);
  const bfColors = [0xf29f38, 0x4ca8e8, 0xf2e4c2, 0xe87ea8];
  for (let i = 0; i < 12; i++) {
    const mat = new THREE.MeshStandardMaterial({
      color: bfColors[i % bfColors.length],
      map: bfTex,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.52,
    });
    const bg = new THREE.Group();
    const lw = new THREE.Mesh(bfWingGeo, mat);
    const rw = new THREE.Mesh(bfWingGeo, mat);
    rw.scale.x = -1;
    const body = new THREE.Mesh(bfBodyGeo, bfBodyMat);
    const antL = new THREE.Mesh(bfAntGeo, bfBodyMat);
    antL.position.set(0.016, 0.02, 0.10); antL.rotation.set(0.75, 0, -0.35);
    const antR = new THREE.Mesh(bfAntGeo, bfBodyMat);
    antR.position.set(-0.016, 0.02, 0.10); antR.rotation.set(0.75, 0, 0.35);
    bg.add(body, antL, antR, lw, rw);
    const ang = rng() * Math.PI * 2;
    const rad = 2.8 + rng() * 9.5;
    bg.userData = {
      bx: Math.cos(ang) * rad,
      bz: Math.sin(ang) * rad,
      by: 2.9 + rng() * 2.2,
      speed: 0.45 + rng() * 0.45,
      phase: rng() * Math.PI * 2,
      flapSpeed: 14.0 + rng() * 6.0,
      lw,
      rw,
    };
    group.add(bg);
    butterflies.push(bg);
  }

  // 6b. Real CC0 textured PBR fish swimming smoothly across the wide 2x tarn lake
  const fishList = [];
  const fishCurves = [];
  for (let i = 0; i < 6; i++) {
    const zSpan = 5.4 + (i % 3) * 1.4;
    const xSpread = 1.25 + (i % 2) * 0.72;
    const pts = [];
    const segs = 12;
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const z = Math.sin(a) * zSpan;
      const x = streamCenterX(z) + Math.cos(a) * xSpread * (i % 2 === 0 ? 1 : -1);
      pts.push(new THREE.Vector3(x, WATER_LEVEL - 0.34 - (i % 3) * 0.05, z));
    }
    fishCurves.push(new THREE.CatmullRomCurve3(pts, true, 'centripetal'));
  }

  gltfLoader.load(
    './assets/fish.glb',
    (gltf) => {
      const template = gltf.scene;
      const box = new THREE.Box3().setFromObject(template);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.01);
      const normScale = 0.95 / maxDim; // generous readable scale underwater
      const rotY = size.x > size.z ? Math.PI * 0.5 : 0;

      for (let i = 0; i < 6; i++) {
        const fishModel = template.clone(true);
        fishModel.position.sub(center);
        // Subtle sunlit lift so natural scales/fins read clearly under translucent water
        fishModel.traverse((c) => {
          if (c.isMesh && c.material) {
            c.material = c.material.clone();
            c.material.roughness = 0.32;
            c.material.envMapIntensity = 1.4;
          }
        });
        const holder = new THREE.Group();
        holder.add(fishModel);
        holder.rotation.y = rotY;
        // Make body 1.65x plumper laterally so it reads as a solid 3D fish even from overhead!
        holder.scale.set(normScale * 1.65, normScale * 1.05, normScale * 1.05);

        const pivot = new THREE.Group();
        pivot.add(holder);
        pivot.userData = {
          curve: fishCurves[i],
          t: i / 6,
          speed: 0.048 + (i % 3) * 0.012,
          phase: i * 1.15,
          holder,
          baseRotY: rotY,
        };
        group.add(pivot);
        fishList.push(pivot);
      }
    },
    undefined,
    (err) => console.warn('Could not load fish GLB:', err)
  );

  // 6c. Expanding concentric splash ring decals at grotto springhead & waterfall crest
  const splashRings = [];
  const ringGeo = new THREE.RingGeometry(0.18, 0.25, 24);
  ringGeo.rotateX(-Math.PI * 0.5);
  const ringSpots = [
    { x: streamCenterX(STREAM_START_Z + 1.4), z: STREAM_START_Z + 1.4, baseS: 1.5, speed: 0.85 },
    { x: streamCenterX(-5.2), z: -5.2, baseS: 1.4, speed: 0.72 },
    { x: streamCenterX(2.4), z: 2.4, baseS: 1.8, speed: 0.65 },
    { x: lipX, z: lipZ - 0.25, baseS: 1.4, speed: 1.1 },
  ];
  for (let i = 0; i < ringSpots.length; i++) {
    const rMat = new THREE.MeshBasicMaterial({
      color: 0xeaf8fc,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const rm = new THREE.Mesh(ringGeo, rMat);
    rm.position.set(ringSpots[i].x, WATER_LEVEL + 0.035, ringSpots[i].z);
    rm.userData = { ...ringSpots[i], phase: i * 0.27 };
    group.add(rm);
    splashRings.push(rm);
  }

  // 6d. Splash droplet spray bursting upward at the grotto spring entry
  const splashCount = 34;
  const splashPos = new Float32Array(splashCount * 3);
  const splashMeta = [];
  const spX = streamCenterX(STREAM_START_Z + 1.5);
  for (let i = 0; i < splashCount; i++) {
    splashMeta.push({
      age: rng(),
      life: 0.65 + rng() * 0.55,
      vx: (rng() - 0.5) * 1.4,
      vz: 0.6 + rng() * 1.4,
      vy: 1.2 + rng() * 1.5,
    });
    splashPos[i * 3] = spX;
    splashPos[i * 3 + 1] = WATER_LEVEL;
    splashPos[i * 3 + 2] = STREAM_START_Z + 1.5;
  }
  const splashGeo = new THREE.BufferGeometry();
  splashGeo.setAttribute('position', new THREE.BufferAttribute(splashPos, 3));
  const splashMat = new THREE.PointsMaterial({
    map: softTex,
    size: 0.34,
    color: 0xeefbff,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  group.add(new THREE.Points(splashGeo, splashMat));

  // 7. Volumetric sunbeam shafts streaming across the island crest, shrine & orchard (#13)
  const beamGroup = new THREE.Group();
  const beamMat = createSunbeamMaterial(sharedUniforms);
  const beamSpecs = [
    { pos: [-1.5, 5.2, -0.5], rTop: 1.4, rBot: 4.8, h: 20 },
    { pos: [4.2, 4.8, 1.5], rTop: 1.1, rBot: 4.0, h: 18 },
    { pos: [-4.0, 5.6, 3.2], rTop: 0.95, rBot: 3.5, h: 17 },
    { pos: [35.5, 5.4, 2.0], rTop: 1.15, rBot: 4.1, h: 18 }, // East Solstice Shrine shaft
    { pos: [-29.0, 5.1, 1.2], rTop: 1.05, rBot: 3.7, h: 17 }, // West Orchard shaft
  ];
  for (const b of beamSpecs) {
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(b.rTop, b.rBot, b.h, 16, 1, true), beamMat);
    cone.position.set(...b.pos);
    beamGroup.add(cone);
  }
  group.add(beamGroup);

  // 7a. Warm golden drifting dust motes floating inside sunbeams (#13)
  const BEAM_MOTE_COUNT = 96;
  const beamMotePos = new Float32Array(BEAM_MOTE_COUNT * 3);
  const beamMoteSeed = [];
  for (let i = 0; i < BEAM_MOTE_COUNT; i++) {
    const bx = i < 64 ? (rng() - 0.5) * 28 : i < 80 ? 35.5 + (rng() - 0.5) * 9 : -29.0 + (rng() - 0.5) * 9;
    const by = 2.0 + rng() * 9.5;
    const bz = (rng() - 0.5) * 20;
    beamMoteSeed.push({ x: bx, y: by, z: bz, ph: rng() * Math.PI * 2, sp: 0.35 + rng() * 0.45 });
    beamMotePos[i * 3] = bx; beamMotePos[i * 3 + 1] = by; beamMotePos[i * 3 + 2] = bz;
  }
  const beamMoteGeo = new THREE.BufferGeometry();
  beamMoteGeo.setAttribute('position', new THREE.BufferAttribute(beamMotePos, 3));
  const beamMoteMat = new THREE.PointsMaterial({
    map: softTex,
    size: 0.22,
    color: 0xffdf9a,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const beamMotePoints = new THREE.Points(beamMoteGeo, beamMoteMat);
  group.add(beamMotePoints);

  // 7b. GPU-Driven Layered Volumetric Rain Curtain (zero CPU loop! 1 draw call, tapered glowing tails, camera-wrapped!)
  function createRainSheet(count, boxW, boxH, dropW, dropLen, speedMin, speedVar, alphaMul) {
    const baseQuad = new THREE.PlaneGeometry(dropW, dropLen);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = baseQuad.index;
    geo.attributes.position = baseQuad.attributes.position;
    geo.attributes.uv = baseQuad.attributes.uv;
    baseQuad.dispose();
    const seeds = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      seeds[i * 4] = rng() * boxW;
      seeds[i * 4 + 1] = rng() * boxH;
      seeds[i * 4 + 2] = rng() * boxW;
      seeds[i * 4 + 3] = speedMin + rng() * speedVar;
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    geo.instanceCount = count;

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: sharedUniforms.uTime,
        uSunColor: sharedUniforms.uSunColor,
        uHorizonColor: sharedUniforms.uHorizonColor,
        uNightFactor: sharedUniforms.uNightFactor,
        uRainIntensity: { value: 0.0 },
        uSlant: { value: 0.25 },
        uCamLocal: { value: new THREE.Vector3() },
        uBox: { value: new THREE.Vector3(boxW, boxH, boxW) },
        uAlphaMul: { value: alphaMul },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime;
        uniform float uSlant;
        uniform vec3 uCamLocal;
        uniform vec3 uBox;
        varying vec2 vUv;
        varying float vDepthFade;

        void main() {
          vUv = uv;
          vec3 p = aSeed.xyz;
          float fall = uTime * aSeed.w;
          p.y -= fall;
          p.x += fall * uSlant;

          // Wrap seamlessly around camera XZ and world Y so rain is lush at ANY zoom!
          vec3 rel = p - vec3(uCamLocal.x, 4.0, uCamLocal.z);
          vec3 halfB = uBox * 0.5;
          rel.x = mod(rel.x + halfB.x, uBox.x) - halfB.x;
          rel.y = mod(rel.y + halfB.y, uBox.y) - halfB.y;
          rel.z = mod(rel.z + halfB.z, uBox.z) - halfB.z;
          vec3 center = rel + vec3(uCamLocal.x, 4.0, uCamLocal.z);

          // Billboard horizontally toward camera while pitching streak accurately along fall+wind vector!
          vec3 velDir = normalize(vec3(uSlant, -1.0, 0.0));
          vec3 toCam = normalize(cameraPosition - (modelMatrix * vec4(center, 1.0)).xyz);
          vec3 right = normalize(cross(velDir, toCam) + vec3(1e-4, 0.0, 0.0));
          vec3 up = -velDir;
          vec3 worldOffset = right * position.x + up * position.y;

          vec4 mv = modelViewMatrix * vec4(center + worldOffset, 1.0);
          float dist = -mv.z;
          vDepthFade = smoothstep(0.6, 3.2, dist) * smoothstep(halfB.x * 1.15, halfB.x * 0.35, dist);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunColor;
        uniform vec3 uHorizonColor;
        uniform float uNightFactor;
        uniform float uRainIntensity;
        uniform float uAlphaMul;
        varying vec2 vUv;
        varying float vDepthFade;

        void main() {
          // Soft tapered droplet profile: feathered tail at top (v=1), crisp bright droplet tip at bottom (v=0)
          float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
          across = pow(clamp(across, 0.0, 1.0), 1.6);
          float along = smoothstep(0.0, 0.12, vUv.y) * smoothstep(1.0, 0.18, vUv.y);
          float tipSpark = smoothstep(0.32, 0.05, vUv.y) * 0.45;
          float a = across * (along + tipSpark * across) * vDepthFade * uRainIntensity * uAlphaMul;
          if (a < 0.004) discard;
          vec3 col = mix(vec3(0.76, 0.87, 0.96), mix(uHorizonColor, uSunColor, 0.35), 0.38);
          col *= mix(1.05, 0.72, uNightFactor);
          gl_FragColor = vec4(col, clamp(a, 0.0, 0.72));
        }
      `,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return { mesh, mat };
  }
  const rainNear = createRainSheet(680, 26, 26, 0.032, 1.38, 22, 10, 0.44);
  const rainWide = createRainSheet(980, 68, 34, 0.052, 2.05, 19, 11, 0.30);
  group.add(rainNear.mesh);
  group.add(rainWide.mesh);

  // Ground & pond rain-impact splash crowns (110 instanced soft popping rings across terrain & water!)
  const SPLASH_GROUND_COUNT = 110;
  const gSplashGeo = new THREE.RingGeometry(0.08, 0.22, 12);
  gSplashGeo.rotateX(-Math.PI * 0.5);
  const gSplashMat = new THREE.MeshBasicMaterial({
    color: 0xdff0fa,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const gSplashInst = new THREE.InstancedMesh(gSplashGeo, gSplashMat, SPLASH_GROUND_COUNT);
  gSplashInst.frustumCulled = false;
  const gSplashMeta = [];
  for (let i = 0; i < SPLASH_GROUND_COUNT; i++) {
    const a = rng() * Math.PI * 2;
    const rad = Math.sqrt(rng()) * getMainIslandRadiusAt(a) * 0.92;
    const sx = Math.cos(a) * rad;
    const sz = Math.sin(a) * rad;
    const gy = Math.max(WATER_LEVEL + 0.03, sampleMainTopHeight(sx, sz) + 0.04);
    gSplashMeta.push({ x: sx, y: gy, z: sz, ph: rng(), sp: 1.8 + rng() * 1.6, sc: 0.65 + rng() * 0.75 });
  }
  const _gsMat = new THREE.Matrix4();
  const _gsPos = new THREE.Vector3();
  const _gsQ = new THREE.Quaternion();
  const _gsS = new THREE.Vector3();
  group.add(gSplashInst);

  // Low drifting Monsoon rain-mist wisps skimming across cliff rims & meadow
  const RMIST_COUNT = 34;
  const rMistPos = new Float32Array(RMIST_COUNT * 3);
  const rMistSeed = [];
  for (let i = 0; i < RMIST_COUNT; i++) {
    const mx = (rng() - 0.5) * 66;
    const my = 1.6 + rng() * 5.2;
    const mz = (rng() - 0.5) * 52;
    rMistSeed.push({ x: mx, y: my, z: mz, sp: 1.8 + rng() * 2.2, ph: rng() * Math.PI * 2 });
    rMistPos[i * 3] = mx; rMistPos[i * 3 + 1] = my; rMistPos[i * 3 + 2] = mz;
  }
  const rMistGeo = new THREE.BufferGeometry();
  rMistGeo.setAttribute('position', new THREE.BufferAttribute(rMistPos, 3));
  const rMistMat = new THREE.PointsMaterial({
    map: softTex,
    size: 8.5,
    color: 0xbcd0df,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const rMistPoints = new THREE.Points(rMistGeo, rMistMat);
  group.add(rMistPoints);

  const SNOW_COUNT = 420;
  const snowPos = new Float32Array(SNOW_COUNT * 3);
  const snowSeed = [];
  for (let i = 0; i < SNOW_COUNT; i++) {
    snowSeed.push({ x: (rng() - 0.5) * 76, y: rng() * 34 - 4, z: (rng() - 0.5) * 68, sp: 1.8 + rng() * 1.4, ph: rng() * Math.PI * 2 });
  }
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  const snowMat = new THREE.PointsMaterial({ map: softTex, size: 0.42, color: 0xf4f8ff, transparent: true, opacity: 0.0, depthWrite: false });
  const snowPoints = new THREE.Points(snowGeo, snowMat);
  group.add(snowPoints);

  const DUST_COUNT = 260;
  const dustPos = new Float32Array(DUST_COUNT * 3);
  const dustSeed = [];
  for (let i = 0; i < DUST_COUNT; i++) {
    dustSeed.push({ x: (rng() - 0.5) * 80, y: rng() * 18 - 1, z: (rng() - 0.5) * 70, sp: 14 + rng() * 12, ph: rng() * Math.PI * 2 });
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustMat = new THREE.PointsMaterial({ map: softTex, size: 1.45, color: 0xc7aa82, transparent: true, opacity: 0.0, depthWrite: false });
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  group.add(dustPoints);

  // 8. Expansive Cloud Sea drifting softly beneath the archipelago
  const cloudSeaGeo = new THREE.PlaneGeometry(520, 520, 1, 1);
  cloudSeaGeo.rotateX(-Math.PI * 0.5);
  const cloudSeaMat = createCloudSeaMaterial(sharedUniforms);
  const cloudSeaUpper = new THREE.Mesh(cloudSeaGeo, cloudSeaMat);
  cloudSeaUpper.position.y = -32.0;

  const cloudSeaLower = new THREE.Mesh(cloudSeaGeo, cloudSeaMat);
  cloudSeaLower.position.y = -40.0;
  cloudSeaLower.rotation.y = 1.2;

  const worldFXGroup = new THREE.Group();
  // Single rich layered cloud sea cuts full-screen transparent overdraw in half!
  worldFXGroup.add(cloudSeaUpper);

  // Hoisted scratch math objects (ZERO per-frame GC allocation!)
  const _fPos = new THREE.Vector3();
  const _fTan = new THREE.Vector3();
  const _upY = new THREE.Vector3(0, 1, 0);
  const _sunNorm = new THREE.Vector3();
  const _beamQ = new THREE.Quaternion();

  function update(dt, elapsed, wind, sunDir, nightFactor, weather = {}, camLocalPos = null) {
    const rainAmt = weather.rain ?? 0;
    const snowAmt = weather.snow ?? 0;
    const stormAmt = weather.storm ?? 0;
    const drynessAmt = weather.dryness ?? 0;
    // Animate churning 3D waterfall crest foam rollers tumbling over lips
    for (const r of foamRollers) {
      const u = r.userData;
      const pulse = Math.sin(elapsed * 4.8 + u.phase);
      r.position.y = u.baseY + pulse * 0.09;
      r.position.z = u.baseZ + Math.cos(elapsed * 4.2 + u.phase) * 0.08;
      r.rotation.x += dt * 2.2;
      r.scale.set(u.baseS * (1.25 + pulse * 0.14), u.baseS * (0.68 + pulse * 0.12), u.baseS * 1.05);
    }

    // Update waterfall mist spray
    const mp = mistGeo.attributes.position.array;
    for (let i = 0; i < mistCount; i++) {
      const m = mistMeta[i];
      m.age += dt / m.life;
      if (m.age >= 1) m.age -= 1;
      const t = m.age;
      if (m.isLip) {
        mp[i * 3] = lipX + m.xOff + Math.sin(elapsed * 0.8 + i) * 0.22 + wind * t * 0.5;
        mp[i * 3 + 1] = WATER_LEVEL - 0.45 + t * 0.85;
        mp[i * 3 + 2] = lipZ + 0.42 + m.zOff + t * 0.55;
      } else {
        mp[i * 3] = lipX + m.xOff * (0.7 + t * 0.7) + wind * t * 1.1;
        mp[i * 3 + 1] = WATER_LEVEL - 14.2 + t * 3.8 + Math.sin(elapsed + i) * 0.35;
        mp[i * 3 + 2] = lipZ + 1.55 + m.zOff + t * 0.9;
      }
    }
    mistGeo.attributes.position.needsUpdate = true;
    mistMat.opacity = 0.16 - nightFactor * 0.06;

    // Update expanding chimney smoke puffs with gentle organic curl spread
    const sp = smokeGeo.attributes.position.array;
    const sl = smokeGeo.attributes.aLife.array;
    const sr = smokeGeo.attributes.aRot.array;
    for (let i = 0; i < smokeCount; i++) {
      const s = smokeMeta[i];
      s.age += dt / s.life;
      if (s.age >= 1) s.age -= 1;
      const t = s.age;
      sl[i] = 1.0 - t;
      sr[i] += dt * (i % 2 === 0 ? 0.25 : -0.25);
      sp[i * 3] = chimneyWorldPos.x + t * (1.1 + wind * 2.2) + s.jitterX * t * 1.6 + Math.sin(elapsed * 1.1 + s.phase + t * 4.0) * 0.65 * t;
      sp[i * 3 + 1] = chimneyWorldPos.y + t * 4.6 + Math.sin(elapsed * 0.7 + s.phase) * 0.22 * t;
      sp[i * 3 + 2] = chimneyWorldPos.z + s.jitterZ * t * 1.6 + Math.cos(elapsed * 0.9 + s.phase + t * 3.0) * 0.58 * t + t * 0.45 * wind;
    }
    smokeGeo.attributes.position.needsUpdate = true;
    smokeGeo.attributes.aLife.needsUpdate = true;
    smokeGeo.attributes.aRot.needsUpdate = true;

    // Update pollen / fireflies with gentle curl-like trigonometric swirl
    const mo = moteGeo.attributes.position.array;
    for (let i = 0; i < moteCount; i++) {
      const s = moteSeeds[i];
      const tt = elapsed * s.speed + s.phase;
      mo[i * 3] = s.bx + Math.sin(tt) * s.swirlR + Math.cos(tt * 0.5) * 0.5 * wind;
      mo[i * 3 + 1] = s.by + Math.sin(tt * 0.72 + s.phase) * 0.85;
      mo[i * 3 + 2] = s.bz + Math.cos(tt * 0.91) * s.swirlR;
    }
    moteGeo.attributes.position.needsUpdate = true;
    moteMat.size = THREE.MathUtils.lerp(0.24, 0.42, nightFactor);
    moteMat.opacity = THREE.MathUtils.lerp(0.58, 1.0, nightFactor);

    // Update campfire cooling ember sparks & gentle curling smoke plume
    if (campfireWorldPos) {
      const spk = sparkGeo.attributes.position.array;
      const spkL = sparkGeo.attributes.aLife.array;
      for (let i = 0; i < sparkCount; i++) {
        const s = sparkMeta[i];
        s.age += dt / s.life;
        if (s.age >= 1) s.age -= 1;
        const t = s.age;
        spkL[i] = 1.0 - t;
        spk[i * 3] = campfireWorldPos.x + s.ox * (1 + t * 1.1) + Math.sin(elapsed * 5.0 + s.phase) * 0.18 * t + wind * t * 0.45;
        spk[i * 3 + 1] = campfireWorldPos.y + t * 1.75;
        spk[i * 3 + 2] = campfireWorldPos.z + s.oz * (1 + t * 1.1) + Math.cos(elapsed * 4.2 + s.phase) * 0.16 * t;
      }
      sparkGeo.attributes.position.needsUpdate = true;
      sparkGeo.attributes.aLife.needsUpdate = true;

      const cfp = cfSmokeGeo.attributes.position.array;
      const cfl = cfSmokeGeo.attributes.aLife.array;
      const cfr = cfSmokeGeo.attributes.aRot.array;
      for (let i = 0; i < cfSmokeCount; i++) {
        const s = cfSmokeMeta[i];
        s.age += dt / s.life;
        if (s.age >= 1) s.age -= 1;
        const t = s.age;
        cfl[i] = 1.0 - t;
        cfr[i] += dt * (i % 2 === 0 ? 0.32 : -0.32);
        cfp[i * 3] = campfireWorldPos.x + t * (0.45 + wind * 0.95) + s.driftX * t + Math.sin(elapsed * 1.4 + s.phase) * 0.25 * t;
        cfp[i * 3 + 1] = campfireWorldPos.y + 0.55 + t * 2.6;
        cfp[i * 3 + 2] = campfireWorldPos.z + s.driftZ * t + Math.cos(elapsed * 1.2 + s.phase) * 0.22 * t;
      }
      cfSmokeGeo.attributes.position.needsUpdate = true;
      cfSmokeGeo.attributes.aLife.needsUpdate = true;
      cfSmokeGeo.attributes.aRot.needsUpdate = true;
    }

    // Update rigged GLB bird wing animations + banking flight paths (pure local yaw/pitch — never world lookAt!)
    for (const m of mixers) m.update(dt);
    for (const b of birds) {
      const u = b.userData;
      const a = elapsed * u.speed * (0.75 + wind * 0.25) + u.phase;
      const nx = Math.cos(a) * u.radius;
      const nz = Math.sin(a) * u.radius * 0.84;
      const ny = u.height + Math.sin(a * 2.0 + u.phase) * 1.1;
      const vx = -Math.sin(a) * u.radius;
      const vz = Math.cos(a) * u.radius * 0.84;
      b.position.set(nx, ny, nz);
      b.rotation.order = 'YXZ';
      b.rotation.y = Math.atan2(vx, vz);
      b.rotation.x = -Math.cos(a * 2.0 + u.phase) * 0.08;
      b.rotation.z = -0.18; // graceful banking tilt inward along turn
    }

    // Smooth, zero-jitter closed-loop Catmull-Rom swimming circuits for plump 3D fish
    for (const f of fishList) {
      const u = f.userData;
      // Gentle living glide-and-cruise variation (never sudden flips or snaps!)
      const glide = 0.78 + 0.28 * Math.sin(elapsed * 0.9 + u.phase);
      u.t = (u.t + dt * u.speed * glide) % 1;
      u.curve.getPointAt(u.t, _fPos);
      u.curve.getTangentAt(u.t, _fTan);
      f.position.copy(_fPos);
      f.rotation.order = 'YXZ';
      f.rotation.y = Math.atan2(_fTan.x, _fTan.z);
      f.rotation.x = 0; // strictly horizontal, nose leading cleanly forward
      f.rotation.z = Math.sin(elapsed * 1.4 + u.phase) * 0.04;
      // Subtle slow natural lateral swim undulation (no high-frequency buzzing!)
      u.holder.rotation.y = u.baseRotY + Math.sin(elapsed * 3.8 + u.phase) * 0.065;
    }

    // Update fluttering meadow butterflies (hide gently in Winter / heavy Monsoon / Typhoon / Night)
    const bfVis = (1 - snowAmt) * (1 - rainAmt * 0.9) * (1 - stormAmt) * (1 - nightFactor * 0.92);
    for (const b of butterflies) {
      b.visible = bfVis > 0.15;
      if (!b.visible) continue;
      const u = b.userData;
      const tt = elapsed * u.speed + u.phase;
      b.position.set(
        u.bx + Math.sin(tt) * 2.2,
        u.by + Math.sin(tt * 2.4 + u.phase) * 0.65,
        u.bz + Math.cos(tt * 0.85) * 2.0
      );
      b.rotation.y = Math.atan2(Math.cos(tt) * 2.2, -Math.sin(tt * 0.85) * 1.7);
      const flap = Math.sin(elapsed * u.flapSpeed + u.phase) * 0.85;
      u.lw.rotation.z = flap;
      u.rw.rotation.z = -flap;
    }

    // Update GPU-driven layered volumetric rain curtain + ground splash crowns + drifting monsoon mist
    const rIntensity = Math.min(1, rainAmt + stormAmt * 0.78);
    rainNear.mesh.visible = rIntensity > 0.025;
    rainWide.mesh.visible = rIntensity > 0.025;
    gSplashInst.visible = rIntensity > 0.04;
    rMistPoints.visible = rIntensity > 0.04;
    if (rainNear.mesh.visible) {
      const slant = 0.08 + wind * 0.14 + stormAmt * 0.28;
      rainNear.mat.uniforms.uRainIntensity.value = rIntensity;
      rainWide.mat.uniforms.uRainIntensity.value = rIntensity;
      rainNear.mat.uniforms.uSlant.value = slant;
      rainWide.mat.uniforms.uSlant.value = slant;
      if (camLocalPos) {
        rainNear.mat.uniforms.uCamLocal.value.copy(camLocalPos);
        rainWide.mat.uniforms.uCamLocal.value.copy(camLocalPos);
      }
      // Ground & pond splash crowns popping dynamically across fresh random spots every cycle!
      gSplashMat.opacity = rIntensity * 0.36;
      for (let i = 0; i < SPLASH_GROUND_COUNT; i++) {
        const m = gSplashMeta[i];
        const cyc = (elapsed * m.sp + m.ph) % 1.0;
        if (m.prevCyc !== undefined && cyc < m.prevCyc) {
          // Cycle wrapped: jump this splash crown to a brand-new organic spot on the island!
          const a = Math.random() * Math.PI * 2;
          const rad = Math.sqrt(Math.random()) * getMainIslandRadiusAt(a) * 0.92;
          m.x = Math.cos(a) * rad;
          m.z = Math.sin(a) * rad;
          m.y = Math.max(WATER_LEVEL + 0.03, sampleMainTopHeight(m.x, m.z) + 0.04);
          m.sc = 0.55 + Math.random() * 0.85;
          m.sp = 1.6 + Math.random() * 1.9;
        }
        m.prevCyc = cyc;
        const rad = cyc * m.sc * 1.45;
        const sVis = cyc < 0.78 ? rad * (1.0 - cyc * 0.3) : 0.0;
        _gsPos.set(m.x, m.y, m.z);
        _gsS.set(sVis, 1, sVis);
        _gsMat.compose(_gsPos, _gsQ, _gsS);
        gSplashInst.setMatrixAt(i, _gsMat);
      }
      gSplashInst.instanceMatrix.needsUpdate = true;
      // Low monsoon mist skimming gently downwind across meadow & cliff rim
      rMistMat.opacity = rIntensity * 0.085;
      const rmp = rMistGeo.attributes.position.array;
      for (let i = 0; i < RMIST_COUNT; i++) {
        const s = rMistSeed[i];
        s.x += (s.sp + wind * 1.8) * dt;
        if (s.x > 34) s.x = -34;
        rmp[i * 3] = s.x;
        rmp[i * 3 + 1] = s.y + Math.sin(elapsed * 0.55 + s.ph) * 0.35;
        rmp[i * 3 + 2] = s.z;
      }
      rMistGeo.attributes.position.needsUpdate = true;
    }

    // Update drifting Snowflakes (Winter)
    snowPoints.visible = snowAmt > 0.03;
    if (snowPoints.visible) {
      snowMat.opacity = snowAmt * 0.85;
      const sp = snowGeo.attributes.position.array;
      for (let i = 0; i < SNOW_COUNT; i++) {
        const s = snowSeed[i];
        s.y -= s.sp * dt;
        s.x += (Math.sin(elapsed * 0.9 + s.ph) * 0.8 + wind * 0.9) * dt;
        if (s.y < -6) s.y = 30;
        if (s.x > 38) s.x -= 76;
        sp[i * 3] = s.x; sp[i * 3 + 1] = s.y; sp[i * 3 + 2] = s.z;
      }
      snowGeo.attributes.position.needsUpdate = true;
    }

    // Update Typhoon swirling dust & debris clouds
    dustPoints.visible = stormAmt > 0.03 || drynessAmt > 0.45;
    if (dustPoints.visible) {
      dustMat.opacity = Math.max(stormAmt * 0.34, Math.max(0, drynessAmt - 0.45) * 0.14);
      const dp = dustGeo.attributes.position.array;
      const dSpd = 0.25 + stormAmt * 1.4;
      for (let i = 0; i < DUST_COUNT; i++) {
        const s = dustSeed[i];
        s.x += s.sp * dSpd * dt;
        s.y += Math.sin(elapsed * 2.1 + s.ph) * dt * (1.2 + stormAmt * 2.0);
        if (s.x > 40) s.x = -40;
        dp[i * 3] = s.x; dp[i * 3 + 1] = s.y; dp[i * 3 + 2] = s.z;
      }
      dustGeo.attributes.position.needsUpdate = true;
    }

    // Update expanding splash rings
    for (const rm of splashRings) {
      const u = rm.userData;
      const cyc = (elapsed * u.speed + u.phase) % 1;
      const sc = 0.6 + cyc * u.baseS * 2.1;
      rm.scale.set(sc, 1, sc);
      rm.material.opacity = (1 - cyc) * 0.24;
    }

    // Update springhead splash droplets
    const sd = splashGeo.attributes.position.array;
    for (let i = 0; i < splashCount; i++) {
      const s = splashMeta[i];
      s.age += dt / s.life;
      if (s.age >= 1) s.age -= 1;
      const t = s.age;
      sd[i * 3] = spX + s.vx * t;
      sd[i * 3 + 1] = WATER_LEVEL + s.vy * t - 2.6 * t * t;
      sd[i * 3 + 2] = STREAM_START_Z + 1.5 + s.vz * t;
    }
    splashGeo.attributes.position.needsUpdate = true;

    // Align volumetric sunbeams gently toward sun vector (zero allocation!) + drift dust motes (#13)
    _sunNorm.copy(sunDir).normalize();
    _beamQ.setFromUnitVectors(_upY, _sunNorm);
    beamGroup.quaternion.copy(_beamQ);
    const beamVis = Math.max(0.0, 1.0 - sharedUniforms.uNightFactor.value * 0.92 - sharedUniforms.uRain.value * 0.65 - sharedUniforms.uStorm.value * 0.75);
    beamGroup.visible = beamVis > 0.04;
    beamMoteMat.opacity = beamVis * 0.52;
    if (beamVis > 0.04) {
      const mp = beamMoteGeo.attributes.position.array;
      for (let i = 0; i < BEAM_MOTE_COUNT; i++) {
        const s = beamMoteSeed[i];
        mp[i * 3] = s.x + Math.sin(elapsed * s.sp + s.ph) * 0.85;
        mp[i * 3 + 1] = s.y + Math.cos(elapsed * s.sp * 0.7 + s.ph) * 0.45;
        mp[i * 3 + 2] = s.z + Math.sin(elapsed * s.sp * 0.5 + s.ph * 1.3) * 0.65;
      }
      beamMoteGeo.attributes.position.needsUpdate = true;
    }
  }

  return { group, worldFXGroup, update, birds, mainFallsLocalPos: new THREE.Vector3(lipX, WATER_LEVEL - 4.0, lipZ + 0.8) };
}
