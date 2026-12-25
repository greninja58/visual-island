import * as THREE from 'three';
import { mulberry32, poissonDisk2D, fbm3 } from './noise.js';
import {
  getMainIslandRadiusAt,
  sampleMainTopHeight,
  sampleEastTopHeight,
  sampleWestTopHeight,
  sampleNorthTopHeight,
  sampleSouthEastTopHeight,
  streamCenterX,
  streamHalfWidth,
  samplePathMask,
  WATER_LEVEL,
  PAVILION_POS,
} from './island.js';
import { createFoliageMaterial } from './shaders.js';
import { runParametricLSystem, groundedBaseY } from './grammar.js';

// Build a slender, graceful 4-segment curved grass blade (root anchored below y=0 so hills never show floating roots)
function createCurvedGrassBladeGeometry() {
  const segs = 4;
  const h = 0.56;
  const baseW = 0.044;
  const pos = [];
  const windW = [];
  const idx = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const y = t * h - 0.08;
    const zCurve = Math.pow(t, 2.15) * 0.20;
    const w = baseW * (1.0 - Math.pow(t, 0.82) * 0.94);
    if (i < segs) {
      pos.push(-w, y, zCurve);
      pos.push(w, y, zCurve);
      windW.push(t, t);
    } else {
      pos.push(0, y, zCurve + 0.018);
      windW.push(1.0);
    }
  }
  for (let i = 0; i < segs - 1; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, b, c, b, d, c);
  }
  const lastBase = (segs - 1) * 2;
  idx.push(lastBase, lastBase + 1, lastBase + 2);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aWindWeight', new THREE.Float32BufferAttribute(windW, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// Painted crimson/russet woodland mushroom cap texture with warm cream spots
function createMushroomCapTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, '#8a2318');
  g.addColorStop(0.5, '#c63d26');
  g.addColorStop(1, '#e87848');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 128);
  const rng = mulberry32(55101);
  for (let i = 0; i < 28; i++) {
    ctx.fillStyle = `rgba(246, 236, 212, ${0.72 + rng() * 0.25})`;
    ctx.beginPath();
    ctx.ellipse(rng() * 256, 18 + rng() * 88, 6 + rng() * 8, 4 + rng() * 6, rng() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Merged green wildflower stem + 2 curved basal leaves (rooted below y=0!)
function createFlowerStemGeometry() {
  const pos = [], idx = [];
  let vOff = 0;
  function pushGeo(g) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) pos.push(p.getX(i), p.getY(i), p.getZ(i));
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i) + vOff);
    else for (let i = 0; i < p.count; i++) idx.push(vOff + i);
    vOff += p.count;
    g.dispose();
  }
  const stem = new THREE.CylinderGeometry(0.011, 0.015, 0.42, 5);
  stem.translate(0, 0.07, 0);
  pushGeo(stem);
  for (const side of [-1, 1]) {
    const leaf = new THREE.ConeGeometry(0.032, 0.14, 4);
    leaf.scale(1.0, 1.0, 0.35);
    leaf.rotateZ(side * 1.15);
    leaf.translate(side * 0.055, 0.06, 0);
    pushGeo(leaf);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setIndex(idx);
  out.computeVertexNormals();
  return out;
}

// Sculpted 6-petal cupped wildflower blossom (daisy / cosmos silhouette)
function createFlowerPetalGeometry() {
  const pos = [], idx = [];
  const petals = 6;
  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _e = new THREE.Euler();
  const _v = new THREE.Vector3();
  const _p = new THREE.Vector3();
  const _s = new THREE.Vector3(1.0, 1.0, 0.25);

  const single = new THREE.SphereGeometry(0.052, 6, 4);
  const sp = single.attributes.position;
  const si = single.index;
  let vOff = 0;
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    _e.set(0.32, a, 0, 'YXZ');
    _q.setFromEuler(_e);
    _p.set(Math.sin(a) * 0.058, 0.285, Math.cos(a) * 0.058);
    _m.compose(_p, _q, _s);
    for (let k = 0; k < sp.count; k++) {
      _v.set(sp.getX(k), sp.getY(k), sp.getZ(k));
      _v.z *= 1.45; // elongated soft petal tip
      _v.applyMatrix4(_m);
      pos.push(_v.x, _v.y, _v.z);
    }
    for (let k = 0; k < si.count; k++) idx.push(si.getX(k) + vOff);
    vOff += sp.count;
  }
  single.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setIndex(idx);
  out.computeVertexNormals();
  return out;
}

// Build a folded 3D teardrop vine leaf (no flat square paper rectangles!)
function createTeardropLeafGeometry() {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array([
    0.0, 0.0, 0.0,
    -0.09, -0.1, 0.03,
    0.0, -0.12, -0.01,
    0.09, -0.1, 0.03,
    0.0, -0.28, 0.035,
  ]);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex([0, 1, 2, 0, 2, 3, 1, 4, 2, 2, 4, 3]);
  geo.computeVertexNormals();
  return geo;
}

// Paint a lush, crisp botanical leaf-sprig cluster texture (512x512 alpha-cutout rosette).
// Channels: R/G = individual leaf brightness & midrib detail, B = leaf vs dark twig mask, A = sharp cutout!
function createLeafClusterTexture(isNeedle = false) {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const rng = mulberry32(isNeedle ? 44123 : 88217);

  // Subtle dark woody branchlets radiating inside the cluster
  ctx.strokeStyle = 'rgb(70, 55, 25)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + (rng() - 0.5) * 0.3;
    const len = 125 + rng() * 55;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
    ctx.stroke();
  }

  // Paint layered botanical leaves from deep shadowed inner ring -> bright sun-kissed outer sprigs!
  const leafCount = isNeedle ? 96 : 48;
  for (let i = 0; i < leafCount; i++) {
    const ringT = i / leafCount;
    const a = i * 2.39996 + (rng() - 0.5) * 0.25; // golden angle natural phyllotaxis!
    const dist = (0.14 + Math.pow(ringT, 0.72) * 0.72) * 195;
    const lx = cx + Math.cos(a) * dist;
    const ly = cy + Math.sin(a) * dist;
    const lw = isNeedle ? 14 + rng() * 12 : 34 + rng() * 24;
    const ll = isNeedle ? 56 + rng() * 34 : 62 + rng() * 34;

    const shade = Math.round(92 + ringT * 135 + (rng() - 0.5) * 42);
    const sCl = Math.max(55, Math.min(252, shade));

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(a + (rng() - 0.5) * 0.55);

    // Almond/teardrop botanical leaf silhouette
    ctx.beginPath();
    ctx.moveTo(-ll * 0.28, 0);
    ctx.bezierCurveTo(-ll * 0.08, -lw * 0.85, ll * 0.42, -lw * 0.65, ll * 0.72, 0);
    ctx.bezierCurveTo(ll * 0.42, lw * 0.65, -ll * 0.08, lw * 0.85, -ll * 0.28, 0);
    ctx.closePath();

    // Base fill: R/G = brightness value, B = 240 (pure leaf, distinct from twig stems B=25)
    const gr = ctx.createLinearGradient(-ll * 0.25, 0, ll * 0.7, 0);
    const sLo = Math.max(40, sCl - 48);
    const sHi = Math.min(255, sCl + 28);
    gr.addColorStop(0, `rgb(${sLo},${Math.max(45, sLo - 6)},235)`);
    gr.addColorStop(0.55, `rgb(${sCl},${Math.min(255, sCl + 10)},245)`);
    gr.addColorStop(1, `rgb(${sHi},${Math.min(255, sHi + 14)},255)`);
    ctx.fillStyle = gr;
    ctx.fill();

    // Crisp painted leaf mid-rib vein highlight
    ctx.strokeStyle = `rgb(${Math.min(255, sHi + 18)},${Math.min(255, sHi + 20)},255)`;
    ctx.lineWidth = isNeedle ? 1.5 : 2.6;
    ctx.beginPath();
    ctx.moveTo(-ll * 0.2, 0);
    ctx.lineTo(ll * 0.58, 0);
    ctx.stroke();

    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Create a gently curved domed sprig saucer card (3x3 grid) so leaf clusters read plush from every angle!
function createCurvedLeafCardTemplate() {
  const geo = new THREE.PlaneGeometry(1.0, 1.0, 2, 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    // Gentle convex dome curvature avoids flat rigid plane silhouettes
    pos.setZ(i, -(x * x + y * y) * 0.48 + 0.14);
  }
  geo.computeVertexNormals();
  return geo;
}

// Recursive parametric L-System tree builder with layered alpha-cutout leafy sprig clusters!
function buildFractalTree({
  origin,
  seed,
  trunkLength,
  trunkRadius,
  maxDepth,
  spread,
  droop,
  barkMat,
  canopyMat,
  canopyDepthMat,
  puffRadius,
  puffsPerTip,
  isPine = false,
}) {
  const rng = mulberry32(seed);
  const treeGroup = new THREE.Group();
  treeGroup.position.copy(origin);

  const barkGeos = [];
  const leafTips = [];

  runParametricLSystem({
    rng,
    axiomLength: trunkLength,
    axiomRadius: trunkRadius,
    maxDepth,
    spread,
    droop,
    onSegment: ({ curve, rBot, rTop, depth }) => {
      const radSegs = depth === 0 ? 8 : depth === 1 ? 6 : 5;
      const tubular = depth === 0 ? 8 : 5;
      const geo = new THREE.BufferGeometry();
      const pos = [], norm = [], idx = [];
      const frames = curve.computeFrenetFrames(tubular, false);

      for (let i = 0; i <= tubular; i++) {
        const t = i / tubular;
        const center = curve.getPointAt(t);
        const r = rBot + (rTop - rBot) * t;
        const N = frames.normals[i];
        const B = frames.binormals[i];
        for (let j = 0; j <= radSegs; j++) {
          const a = (j / radSegs) * Math.PI * 2;
          const ca = Math.cos(a), sa = Math.sin(a);
          const nx = N.x * ca + B.x * sa;
          const ny = N.y * ca + B.y * sa;
          const nz = N.z * ca + B.z * sa;
          pos.push(center.x + nx * r, center.y + ny * r, center.z + nz * r);
          norm.push(nx, ny, nz);
        }
      }
      const stride = radSegs + 1;
      for (let i = 0; i < tubular; i++) {
        for (let j = 0; j < radSegs; j++) {
          const a = i * stride + j, b = a + stride, c = b + 1, e = a + 1;
          idx.push(a, b, e, b, c, e);
        }
      }
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
      geo.setIndex(idx);
      barkGeos.push(geo);
    },
    onTerminal: (tip) => leafTips.push(tip),
  });

  const mergedPos = [], mergedNorm = [], mergedIdx = [];
  let vertOffset = 0;
  for (const g of barkGeos) {
    for (const v of g.attributes.position.array) mergedPos.push(v);
    for (const v of g.attributes.normal.array) mergedNorm.push(v);
    for (const v of g.index.array) mergedIdx.push(v + vertOffset);
    vertOffset += g.attributes.position.count;
    g.dispose();
  }
  const barkGeo = new THREE.BufferGeometry();
  barkGeo.setAttribute('position', new THREE.Float32BufferAttribute(mergedPos, 3));
  barkGeo.setAttribute('normal', new THREE.Float32BufferAttribute(mergedNorm, 3));
  barkGeo.setIndex(mergedIdx);
  const barkMesh = new THREE.Mesh(barkGeo, barkMat);
  barkMesh.castShadow = true;
  barkMesh.receiveShadow = true;
  treeGroup.add(barkMesh);

  // Flared root buttress anchored deep below y=0 so even steep cliff slopes never show a flat floating trunk bottom!
  const rootGeo = new THREE.CylinderGeometry(trunkRadius * 0.92, trunkRadius * 1.48, 0.95, 8);
  rootGeo.translate(0, -0.18, 0);
  const rootMesh = new THREE.Mesh(rootGeo, barkMat);
  rootMesh.castShadow = true;
  rootMesh.receiveShadow = true;
  treeGroup.add(rootMesh);

  const canopyCenter = new THREE.Vector3();
  for (const tip of leafTips) canopyCenter.add(tip.pos);
  if (leafTips.length > 0) canopyCenter.divideScalar(leafTips.length);
  canopyCenter.y -= 0.45; // bias radial normals slightly upward for natural crown lighting

  // Build lush overlapping rosette of curved alpha-cutout botanical leaf-sprig cards (NO cotton candy balls!)
  const cardTemplate = createCurvedLeafCardTemplate();
  const cp = cardTemplate.attributes.position;
  const cuv = cardTemplate.attributes.uv;
  const cidx = cardTemplate.index;

  const leafPos = [], leafUv = [], leafNorm = [], leafCluster = [], leafMix = [], leafPhase = [], leafIdx = [];
  let vOff = 0;
  const _tmpV = new THREE.Vector3();
  const _mat = new THREE.Matrix4();
  const _quat = new THREE.Quaternion();
  const _euler = new THREE.Euler();
  const _scale = new THREE.Vector3();

  const cardsPerCluster = isPine ? 5 : 6;
  for (let ti = 0; ti < leafTips.length; ti++) {
    const tip = leafTips[ti];
    for (let j = 0; j < puffsPerTip; j++) {
      const r = puffRadius * (0.95 + rng() * 0.45);
      const off = new THREE.Vector3(
        (rng() - 0.5) * r * 1.15,
        (rng() - 0.25) * r * (isPine ? 0.55 : 0.72),
        (rng() - 0.5) * r * 1.15
      );
      const clusterPos = tip.pos.clone().add(off);
      const phase = rng();
      const baseDistMix = Math.min(1, Math.max(0, (clusterPos.y - canopyCenter.y) * 0.32 + 0.45));
      const radialOut = clusterPos.clone().sub(canopyCenter).normalize();

      for (let k = 0; k < cardsPerCluster; k++) {
        // Fan cards naturally in an intersecting hemispherical rosette + top crown cap
        let rx, ry, rz;
        if (k === cardsPerCluster - 1) {
          rx = -Math.PI * 0.5 + (rng() - 0.5) * 0.45;
          ry = rng() * Math.PI * 2;
          rz = 0;
        } else {
          const az = (k / (cardsPerCluster - 1)) * Math.PI * 2 + rng() * 0.55;
          rx = -0.35 - rng() * 0.65;
          ry = az;
          rz = (rng() - 0.5) * 0.5;
        }
        _euler.set(rx, ry, rz, 'YXZ');
        _quat.setFromEuler(_euler);
        const cardScale = r * (isPine ? 1.98 : 2.12) * (0.86 + rng() * 0.3);
        _scale.set(cardScale, cardScale * (isPine ? 0.82 : 0.96), cardScale);
        const jitterOff = new THREE.Vector3(
          (rng() - 0.5) * r * 0.42,
          (rng() - 0.5) * r * 0.32,
          (rng() - 0.5) * r * 0.42
        );
        const cardCenter = clusterPos.clone().add(jitterOff);
        _mat.compose(cardCenter, _quat, _scale);

        for (let vi = 0; vi < cp.count; vi++) {
          _tmpV.set(cp.getX(vi), cp.getY(vi), cp.getZ(vi)).applyMatrix4(_mat);
          leafPos.push(_tmpV.x, _tmpV.y, _tmpV.z);
          leafUv.push(cuv.getX(vi), cuv.getY(vi));
          leafCluster.push(cardCenter.x, cardCenter.y, cardCenter.z);
          // Radial canopy normal transfer + upward crown bias gives soft cohesive Ghibli/BotW shading!
          const cn = _tmpV.clone().sub(canopyCenter).normalize().multiplyScalar(0.72)
            .addScaledVector(radialOut, 0.2)
            .add(new THREE.Vector3(0, 0.36, 0)).normalize();
          leafNorm.push(cn.x, cn.y, cn.z);
          const dMix = Math.min(1, Math.max(0, baseDistMix + (_tmpV.y - clusterPos.y) * 0.25 + (k === cardsPerCluster - 1 ? 0.14 : 0)));
          leafMix.push(dMix);
          leafPhase.push(phase + k * 0.11);
        }
        for (let ii = 0; ii < cidx.count; ii++) leafIdx.push(cidx.getX(ii) + vOff);
        vOff += cp.count;
      }
    }
  }
  cardTemplate.dispose();

  const canopyGeo = new THREE.BufferGeometry();
  canopyGeo.setAttribute('position', new THREE.Float32BufferAttribute(leafPos, 3));
  canopyGeo.setAttribute('uv', new THREE.Float32BufferAttribute(leafUv, 2));
  canopyGeo.setAttribute('aCanopyNormal', new THREE.Float32BufferAttribute(leafNorm, 3));
  canopyGeo.setAttribute('aClusterPos', new THREE.Float32BufferAttribute(leafCluster, 3));
  canopyGeo.setAttribute('aColorMix', new THREE.Float32BufferAttribute(leafMix, 1));
  canopyGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(leafPhase, 1));
  canopyGeo.setIndex(leafIdx);

  // Clone canopy material per tree so EACH tree independently buds & ripens its own leaves!
  const treeCanopyMat = canopyMat.clone();
  treeCanopyMat.uniforms = THREE.UniformsUtils.clone(canopyMat.uniforms);
  // Keep shared global uniforms live by reference so time/wind/sun/seasons remain perfectly synced!
  for (const key of ['uMap', 'uTime', 'uWind', 'uSunDir', 'uSunColor', 'uSkyColor', 'uHorizonColor', 'uNightFactor', 'uSnowAccum', 'uDryness', 'uStorm']) {
    treeCanopyMat.uniforms[key] = canopyMat.uniforms[key];
  }
  const canopyMesh = new THREE.Mesh(canopyGeo, treeCanopyMat);
  canopyMesh.customDepthMaterial = canopyDepthMat;
  canopyMesh.castShadow = true;
  canopyMesh.receiveShadow = true;
  treeGroup.add(canopyMesh);

  treeGroup.userData.barkMesh = barkMesh;
  treeGroup.userData.rootMesh = rootMesh;
  treeGroup.userData.canopyMesh = canopyMesh;
  treeGroup.userData.canopyMat = treeCanopyMat;
  return treeGroup;
}

export function buildFloraSystem(sharedUniforms, shrineOffset, islandOffsets) {
  const rng = mulberry32(908172);
  const group = new THREE.Group();
  const trunkColliders = [];

  const barkMat = new THREE.MeshStandardMaterial({ color: 0x4b382a, roughness: 0.94, metalness: 0.0 });
  // Sturdy planted trunk; ONLY outer slender upper boughs bow gently downwind with windward gusts!
  barkMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWind = sharedUniforms.uWind;
    shader.uniforms.uStorm = sharedUniforms.uStorm;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uWind;\nuniform float uStorm;')
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        vec3 bwOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec3 bVertW = bwOrigin + transformed;
        float bSeed = fract(sin(dot(bwOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453);
        float bGustFront = 0.5 + 0.5 * sin(uTime * (0.50 + uStorm * 0.28) - bVertW.x * 0.26 - bVertW.z * 0.14 + bSeed * 0.8);
        float bGustPulse = 0.30 + 0.70 * bGustFront * bGustFront;
        float bStrength = 0.14 + uWind * 0.42 + uStorm * 0.68;
        // Solid lower trunk stays firmly grounded — only upper outer boughs yield to breeze!
        float bWindward = 0.36 + 0.64 * smoothstep(2.4, -2.0, transformed.x);
        float bOuter = clamp(length(transformed.xz) / 2.2, 0.0, 1.25);
        float bFlex = pow(smoothstep(1.8, 4.8, transformed.y), 1.6) * (0.25 + bOuter * 0.75) * bWindward;
        float bLean = bStrength * bGustPulse * (0.11 + uStorm * 0.26) * bFlex;
        float bBreath = sin(uTime * (0.68 * (0.7 + bSeed * 0.45) + uStorm * 0.24) - bVertW.x * 0.35 + bSeed * 8.0) * 0.024 * bStrength * bFlex;
        transformed.x += bLean + bBreath;
        transformed.y -= bLean * 0.18;
        transformed.z += sin(uTime * 0.56 + bVertW.z * 0.42 + bSeed * 6.0) * 0.016 * bStrength * bFlex;
        `
      );
  };
  barkMat.customProgramCacheKey = () => 'bark-wind-sway-v2';

  const broadLeafTex = createLeafClusterTexture(false);
  const needleLeafTex = createLeafClusterTexture(true);
  const broadDepthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: broadLeafTex,
    alphaTest: 0.44,
    side: THREE.DoubleSide,
  });
  const needleDepthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: needleLeafTex,
    alphaTest: 0.44,
    side: THREE.DoubleSide,
  });

  const greenCanopyMat = createFoliageMaterial(broadLeafTex, sharedUniforms, {
    baseColor: 0x3b7224, shadowColor: 0x163114, tipColor: 0x89bc38, sssColor: 0xd4ea64,
  });
  const pineCanopyMat = createFoliageMaterial(needleLeafTex, sharedUniforms, {
    baseColor: 0x265930, shadowColor: 0x0f271b, tipColor: 0x4f8e45, sssColor: 0x8ec96a,
  });
  const blossomCanopyMat = createFoliageMaterial(broadLeafTex, sharedUniforms, {
    baseColor: 0xd17464, shadowColor: 0x622f36, tipColor: 0xffc6ae, sssColor: 0xffb086,
  });
  const autumnCanopyMat = createFoliageMaterial(broadLeafTex, sharedUniforms, {
    baseColor: 0xbe5522, shadowColor: 0x542116, tipColor: 0xf4a83a, sssColor: 0xffce64,
  });
  const cypressCanopyMat = createFoliageMaterial(needleLeafTex, sharedUniforms, {
    baseColor: 0x245238, shadowColor: 0x102620, tipColor: 0x4c8756, sssColor: 0x80c272,
  });

  // Per-tree cloned bark materials so burning ONE tree chars ONLY that tree's stump!
  function cloneBarkForTree(baseMat) {
    const m = baseMat.clone();
    m.onBeforeCompile = baseMat.onBeforeCompile;
    m.customProgramCacheKey = baseMat.customProgramCacheKey;
    return m;
  }

  const groundableProps = [];
  function placeTree(origin, cfg, islandCenter = new THREE.Vector3(0, 0, 0)) {
    const canopyDepthMat = cfg.isPine ? needleDepthMat : broadDepthMat;
    const tBark = cloneBarkForTree(barkMat);
    const tree = buildFractalTree({ origin, barkMat: tBark, canopyDepthMat, ...cfg });
    tree.userData.barkMat = tBark;
    tree.userData.baseBarkColor = tBark.color.clone();
    group.add(tree);
    const col = {
      pos: new THREE.Vector3(origin.x, origin.y + 1.6, origin.z),
      radius: cfg.trunkRadius * 1.15,
      halfHeight: 1.8,
    };
    trunkColliders.push(col);
    groundableProps.push({
      obj: tree,
      collider: col,
      radius: cfg.trunkRadius * 1.15,
      embed: 0.24,
      islandCenter,
      kind: 'tree',
    });
  }

  // Main Island groves spaced generously across the 2x meadowlands (leaving wide grazing runs for horses & foxes!)
  const mainTrees = [
    { x: 10.5, z: -8.6, seed: 101, len: 2.9, r: 0.48, mat: greenCanopyMat, pr: 0.88, spread: 0.72, droop: 0.06 },
    { x: -2.2, z: -15.2, seed: 202, len: 2.3, r: 0.35, mat: blossomCanopyMat, pr: 0.74, spread: 0.78, droop: -0.04 },
    { x: 15.8, z: -4.8, seed: 209, len: 2.1, r: 0.32, mat: autumnCanopyMat, pr: 0.68, spread: 0.74, droop: 0.02 },
    { x: -16.8, z: 8.6, seed: 303, len: 2.3, r: 0.33, mat: pineCanopyMat, pr: 0.68, spread: 0.6, droop: 0.05, isPine: true },
    { x: -12.6, z: 14.5, seed: 404, len: 2.1, r: 0.3, mat: pineCanopyMat, pr: 0.65, spread: 0.62, droop: 0.04, isPine: true },
    { x: 13.8, z: 11.4, seed: 505, len: 2.25, r: 0.32, mat: greenCanopyMat, pr: 0.7, spread: 0.68, droop: 0.05 },
    { x: 5.8, z: -16.5, seed: 606, len: 2.15, r: 0.3, mat: cypressCanopyMat, pr: 0.56, spread: 0.45, droop: 0.04, isPine: true },
    { x: -19.2, z: -5.8, seed: 707, len: 2.1, r: 0.28, mat: pineCanopyMat, pr: 0.62, spread: 0.62, droop: 0.05, isPine: true },
    { x: -15.8, z: -13.2, seed: 717, len: 2.25, r: 0.31, mat: autumnCanopyMat, pr: 0.68, spread: 0.76, droop: 0.0 },
    { x: 17.5, z: 6.2, seed: 727, len: 2.0, r: 0.27, mat: blossomCanopyMat, pr: 0.64, spread: 0.78, droop: -0.02 },
    { x: 13.2, z: -15.8, seed: 737, len: 2.4, r: 0.32, mat: pineCanopyMat, pr: 0.66, spread: 0.58, droop: 0.04, isPine: true },
    { x: -9.8, z: -17.5, seed: 747, len: 2.1, r: 0.29, mat: greenCanopyMat, pr: 0.68, spread: 0.7, droop: 0.04 },
    { x: 9.8, z: 16.2, seed: 757, len: 2.05, r: 0.28, mat: autumnCanopyMat, pr: 0.65, spread: 0.72, droop: 0.02 },
    { x: -18.5, z: 12.8, seed: 767, len: 2.2, r: 0.3, mat: blossomCanopyMat, pr: 0.66, spread: 0.76, droop: -0.02 },
  ];
  for (const t of mainTrees) {
    const ty = groundedBaseY(t.x, t.z, t.r * 1.2, sampleMainTopHeight, 0.24, 8);
    placeTree(new THREE.Vector3(t.x, ty, t.z), {
      seed: t.seed,
      trunkLength: t.len,
      trunkRadius: t.r,
      maxDepth: 3,
      spread: t.spread,
      droop: t.droop,
      canopyMat: t.mat,
      puffRadius: t.pr,
      puffsPerTip: 3,
      isPine: Boolean(t.isPine),
    });
  }

  // East Shrine Crag trees grounded via exact island heightfield!
  const eastTrees = [
    { dx: 3.8, dz: -3.2, seed: 808, len: 2.1, r: 0.3, mat: blossomCanopyMat, pr: 0.68 },
    { dx: 4.1, dz: 3.0, seed: 818, len: 1.85, r: 0.26, mat: greenCanopyMat, pr: 0.58 },
  ];
  for (const et of eastTrees) {
    const ty = shrineOffset.y + groundedBaseY(et.dx, et.dz, et.r * 1.2, sampleEastTopHeight, 0.24, 8);
    placeTree(new THREE.Vector3(shrineOffset.x + et.dx, ty, shrineOffset.z + et.dz), {
      seed: et.seed, trunkLength: et.len, trunkRadius: et.r, maxDepth: 3, spread: 0.78, droop: -0.04, canopyMat: et.mat, puffRadius: et.pr, puffsPerTip: 3,
    }, shrineOffset);
  }

  // West Orchard Crag trees grounded via exact island heightfield!
  const westTrees = [
    { dx: -5.6, dz: 3.6, seed: 901, len: 2.25, r: 0.32, mat: autumnCanopyMat, pr: 0.72 },
    { dx: 4.4, dz: -4.8, seed: 902, len: 2.1, r: 0.29, mat: autumnCanopyMat, pr: 0.68 },
    { dx: -5.2, dz: -4.4, seed: 903, len: 2.6, r: 0.28, mat: cypressCanopyMat, pr: 0.54, isPine: true },
    { dx: 5.1, dz: 4.1, seed: 904, len: 1.95, r: 0.27, mat: greenCanopyMat, pr: 0.62 },
    { dx: -0.8, dz: 5.8, seed: 905, len: 1.85, r: 0.26, mat: blossomCanopyMat, pr: 0.6 },
  ];
  for (const wt of westTrees) {
    const ty = islandOffsets.west.y + groundedBaseY(wt.dx, wt.dz, wt.r * 1.2, sampleWestTopHeight, 0.24, 8);
    placeTree(new THREE.Vector3(islandOffsets.west.x + wt.dx, ty, islandOffsets.west.z + wt.dz), {
      seed: wt.seed, trunkLength: wt.len, trunkRadius: wt.r, maxDepth: 3, spread: wt.isPine ? 0.45 : 0.76, droop: 0.04, canopyMat: wt.mat, puffRadius: wt.pr, puffsPerTip: 3, isPine: Boolean(wt.isPine),
    }, islandOffsets.west);
  }

  // North Bell-Arch Outpost pines & autumn maple grounded via exact island heightfield!
  const nY1 = islandOffsets.north.y + groundedBaseY(-4.8, -1.2, 0.36, sampleNorthTopHeight, 0.24, 8);
  placeTree(new THREE.Vector3(islandOffsets.north.x - 4.8, nY1, islandOffsets.north.z - 1.2), {
    seed: 911, trunkLength: 2.4, trunkRadius: 0.3, maxDepth: 3, spread: 0.55, droop: 0.05, canopyMat: pineCanopyMat, puffRadius: 0.62, puffsPerTip: 3, isPine: true,
  }, islandOffsets.north);
  const nY2 = islandOffsets.north.y + groundedBaseY(4.9, 0.8, 0.34, sampleNorthTopHeight, 0.24, 8);
  placeTree(new THREE.Vector3(islandOffsets.north.x + 4.9, nY2, islandOffsets.north.z + 0.8), {
    seed: 912, trunkLength: 2.1, trunkRadius: 0.28, maxDepth: 3, spread: 0.74, droop: -0.02, canopyMat: autumnCanopyMat, puffRadius: 0.64, puffsPerTip: 3,
  }, islandOffsets.north);

  // South-East Torii Islet blossom tree grounded via exact island heightfield!
  const seY = islandOffsets.southEast.y + groundedBaseY(-2.6, -2.2, 0.3, sampleSouthEastTopHeight, 0.24, 8);
  placeTree(new THREE.Vector3(islandOffsets.southEast.x - 2.6, seY, islandOffsets.southEast.z - 2.2), {
    seed: 921, trunkLength: 1.9, trunkRadius: 0.24, maxDepth: 3, spread: 0.72, droop: 0.04, canopyMat: blossomCanopyMat, puffRadius: 0.58, puffsPerTip: 3,
  }, islandOffsets.southEast);

  // Sculpted woodland Amanita toadstool clusters (bulbous Lathe stalk + ruffled spotted bell cap + cream gills!)
  const mushCapTex = createMushroomCapTexture();
  const mushCapMat = new THREE.MeshStandardMaterial({ map: mushCapTex, roughness: 0.58, metalness: 0.02 });
  const mushGillMat = new THREE.MeshStandardMaterial({ color: 0xdecbb0, roughness: 0.92 });
  const mushStemMat = new THREE.MeshStandardMaterial({ color: 0xf0e4cd, roughness: 0.88 });
  const stalkProfile = [
    new THREE.Vector2(0.0, -0.02),
    new THREE.Vector2(0.052, 0.0),
    new THREE.Vector2(0.048, 0.04),
    new THREE.Vector2(0.028, 0.11),
    new THREE.Vector2(0.042, 0.14), // delicate veil collar skirt
    new THREE.Vector2(0.026, 0.16),
    new THREE.Vector2(0.032, 0.21),
    new THREE.Vector2(0.0, 0.22),
  ];
  // Order LatheGeometry profile bottom -> top so outward normals face up & exterior crimson cap renders crisply!
  const capProfile = [
    new THREE.Vector2(0.028, 0.002),
    new THREE.Vector2(0.112, -0.004), // soft rolled rim lip
    new THREE.Vector2(0.118, 0.015),
    new THREE.Vector2(0.098, 0.055),
    new THREE.Vector2(0.055, 0.088),
    new THREE.Vector2(0.0, 0.095),
  ];
  const stalkGeo = new THREE.LatheGeometry(stalkProfile, 10);
  const capGeo = new THREE.LatheGeometry(capProfile, 14);
  const gillGeo = new THREE.CylinderGeometry(0.105, 0.03, 0.012, 14);

  const mushSpots = [
    [5.8, -5.2], [6.4, -5.5], [-1.9, -9.0], [-10.5, 5.4], [8.2, 6.6], [2.8, -10.2], [9.8, -2.4], [3.6, 4.1],
  ];
  for (const [mx, mz] of mushSpots) {
    for (let k = 0; k < 3; k++) {
      const px = mx + (rng() - 0.5) * 0.65;
      const pz = mz + (rng() - 0.5) * 0.65;
      const rawY = sampleMainTopHeight(px, pz);
      if (rawY < WATER_LEVEL + 0.35) continue;
      const mSlope = Math.abs(sampleMainTopHeight(px + 0.3, pz) - sampleMainTopHeight(px - 0.3, pz))
                   + Math.abs(sampleMainTopHeight(px, pz + 0.3) - sampleMainTopHeight(px, pz - 0.3));
      if (mSlope > 0.36) continue;
      const py = rawY - 0.03;
      const sc = 0.72 + rng() * 0.78;
      const mg = new THREE.Group();
      mg.position.set(px, py, pz);
      mg.rotation.set((rng() - 0.5) * 0.24, rng() * Math.PI * 2, (rng() - 0.5) * 0.24);
      mg.scale.setScalar(sc);
      const stem = new THREE.Mesh(stalkGeo, mushStemMat);
      stem.castShadow = true;
      const cap = new THREE.Mesh(capGeo, mushCapMat);
      cap.position.y = 0.19;
      cap.castShadow = true;
      const gills = new THREE.Mesh(gillGeo, mushGillMat);
      gills.position.y = 0.188;
      mg.add(stem, gills, cap);
      group.add(mg);
    }
  }

  // Bridson Poisson-disk scattered meadow grass & wildflowers (keeps draw/instance budget lean across 2x land!)
  const grassSamples = poissonDisk2D(46.0, 46.0, 0.96, rng);
  const validGrass = [];
  const validFlowers = [];

  for (const pt of grassSamples) {
    const r = Math.hypot(pt.x, pt.y);
    const ang = Math.atan2(pt.y, pt.x);
    if (r > getMainIslandRadiusAt(ang) - 1.15) continue;
    if (Math.hypot(pt.x - PAVILION_POS.x, pt.y - PAVILION_POS.z) < 4.1) continue;
    if (samplePathMask(pt.x, pt.y) > 0.35) continue;
    // Keep North Bridge entrance abutment clear so grass & flowers never poke through the stone slab
    if (pt.x > 8.6 && pt.x < 12.8 && pt.y > -22.2 && pt.y < -17.4) continue;
    const h = sampleMainTopHeight(pt.x, pt.y);
    if (h < WATER_LEVEL + 0.12) continue;
    // Skip steep stream banks / cliff walls so grass blades never poke sideways out of dirt!
    const slope = Math.abs(sampleMainTopHeight(pt.x + 0.32, pt.y) - sampleMainTopHeight(pt.x - 0.32, pt.y))
                + Math.abs(sampleMainTopHeight(pt.x, pt.y + 0.32) - sampleMainTopHeight(pt.x, pt.y - 0.32));
    if (slope > 0.42) continue;

    validGrass.push({ x: pt.x, y: h, z: pt.y, s: 0.72 + rng() * 0.62, rot: rng() * Math.PI * 2 });
    if (rng() > 0.78) {
      validFlowers.push({ x: pt.x + (rng() - 0.5) * 0.28, y: h, z: pt.y + (rng() - 0.5) * 0.28, s: 0.85 + rng() * 0.65 });
    }
  }

  // Grass & wildflowers on all 4 2x satellite islands
  const extraIslands = [
    { off: shrineOffset, rMin: 3.2, rMax: 8.6, h: 2.05, w: 17.6 },
    { off: islandOffsets.west, rMin: 3.3, rMax: 10.6, h: 2.12, w: 22.0 },
    { off: islandOffsets.north, rMin: 2.8, rMax: 8.8, h: 1.94, w: 18.0 },
    { off: islandOffsets.southEast, rMin: 1.8, rMax: 6.6, h: 1.44, w: 13.6 },
  ];
  for (const ex of extraIslands) {
    const pts = poissonDisk2D(ex.w, ex.w, 1.15, rng);
    for (const pt of pts) {
      const r = Math.hypot(pt.x, pt.y);
      if (r < ex.rMin || r > ex.rMax) continue;
      validGrass.push({ x: ex.off.x + pt.x, y: ex.off.y + ex.h, z: ex.off.z + pt.y, s: 0.72 + rng() * 0.6, rot: rng() * Math.PI * 2 });
      if (rng() > 0.78) {
        validFlowers.push({ x: ex.off.x + pt.x, y: ex.off.y + ex.h, z: ex.off.z + pt.y, s: 0.82 + rng() * 0.62 });
      }
    }
  }

  const bladeGeo = createCurvedGrassBladeGeometry();
  const grassMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uWind: sharedUniforms.uWind,
      uSunDir: sharedUniforms.uSunDir,
      uSunColor: sharedUniforms.uSunColor,
      uNightFactor: sharedUniforms.uNightFactor,
      uSkyColor: sharedUniforms.uZenithColor,
      uDryness: sharedUniforms.uDryness,
      uSnowAccum: sharedUniforms.uSnowAccum,
      uStorm: sharedUniforms.uStorm,
      uScorch0: sharedUniforms.uScorch0,
      uScorch1: sharedUniforms.uScorch1,
      uScorch2: sharedUniforms.uScorch2,
      uScorch3: sharedUniforms.uScorch3,
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      uniform vec4 uScorch0;
      uniform vec4 uScorch1;
      uniform vec4 uScorch2;
      uniform vec4 uScorch3;
      attribute float aWindWeight;
      varying float vH;
      varying float vScorch;
      varying float vSheen;
      varying float vPatch;
      void main() {
        vH = aWindWeight;
        vec3 p = position;
        vec4 baseW = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float sc = 0.0;
        sc = max(sc, smoothstep(uScorch0.z, uScorch0.z * 0.25, length(baseW.xz - uScorch0.xy)) * uScorch0.w);
        sc = max(sc, smoothstep(uScorch1.z, uScorch1.z * 0.25, length(baseW.xz - uScorch1.xy)) * uScorch1.w);
        sc = max(sc, smoothstep(uScorch2.z, uScorch2.z * 0.25, length(baseW.xz - uScorch2.xy)) * uScorch2.w);
        sc = max(sc, smoothstep(uScorch3.z, uScorch3.z * 0.25, length(baseW.xz - uScorch3.xy)) * uScorch3.w);
        vScorch = sc;
        // Scorched grass blades wilt down to blackened stubs; regrow seamlessly as rain clears ash!
        p.y *= mix(1.0, 0.24, sc);
        // Traveling sunlit wind-sheen meadow wave (Ghost of Tsushima / BotW rolling hills!)
        float wave = sin(uTime * 1.45 - baseW.x * 0.24 - baseW.z * 0.16) * 0.5 + 0.5;
        vSheen = wave;
        vPatch = 0.5 + 0.5 * sin(baseW.x * 0.31 + baseW.z * 0.27);
        float gust = (wave * 0.22 - 0.04) + sin(uTime * 2.4 + baseW.x * 0.52 + baseW.z * 0.4) * 0.10;
        float bend = pow(aWindWeight, 1.9) * (0.35 + uWind * 0.9) * (1.0 - sc * 0.8);
        p.x += gust * bend;
        p.z += cos(uTime * 1.65 + baseW.x * 0.35) * 0.07 * bend;
        vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform float uNightFactor;
      uniform float uDryness;
      uniform float uSnowAccum;
      uniform float uStorm;
      varying float vH;
      varying float vScorch;
      varying float vSheen;
      varying float vPatch;
      void main() {
        vec3 root = vec3(0.036, 0.095, 0.025);
        vec3 mid  = mix(vec3(0.11, 0.29, 0.06), vec3(0.16, 0.33, 0.07), vPatch);
        vec3 tip  = mix(vec3(0.32, 0.48, 0.10), vec3(0.46, 0.54, 0.13), vSheen * 0.65 + vPatch * 0.35);
        vec3 col = mix(root, mid, smoothstep(0.0, 0.48, vH));
        col = mix(col, tip, smoothstep(0.42, 1.0, vH));
        // Summer dried golden hay blades
        if (uDryness > 0.01) {
          vec3 dryCol = mix(vec3(0.28, 0.19, 0.07), vec3(0.64, 0.52, 0.19), vH);
          col = mix(col, dryCol, uDryness * 0.72);
        }
        // Typhoon dusty cast
        if (uStorm > 0.01) {
          col = mix(col, vec3(0.28, 0.24, 0.18), uStorm * 0.32);
        }
        // Scorched blackened grass ash stubs!
        if (vScorch > 0.01) {
          col = mix(col, vec3(0.11, 0.10, 0.09), vScorch * 0.94);
        }
        // Winter frosted snow clinging up grass tips
        if (uSnowAccum > 0.01) {
          vec3 frost = vec3(0.84, 0.90, 0.96);
          col = mix(col, frost, uSnowAccum * (0.45 + vH * 0.5));
        }
        vec3 lit = mix(uSkyColor * 0.42, uSunColor * (0.94 + vSheen * 0.24), vH) * (1.0 - uNightFactor * 0.72);
        gl_FragColor = vec4(col * (0.42 + lit), 1.0);
      }
    `,
  });

  const bladesPerTuft = 9;
  const grassInst = new THREE.InstancedMesh(bladeGeo, grassMat, validGrass.length * bladesPerTuft);
  const dummy = new THREE.Object3D();
  let gi = 0;
  for (const g of validGrass) {
    for (let b = 0; b < bladesPerTuft; b++) {
      const ang = g.rot + (b / bladesPerTuft) * Math.PI * 2 + (rng() - 0.5) * 0.52;
      const rad = rng() * 0.22;
      dummy.position.set(g.x + Math.cos(ang) * rad, g.y - 0.08, g.z + Math.sin(ang) * rad);
      dummy.rotation.set(0.16 + (rng() - 0.5) * 0.38, ang, (rng() - 0.5) * 0.26);
      dummy.scale.set(g.s * (0.78 + rng() * 0.46), g.s * (0.58 + rng() * 0.80), g.s);
      dummy.updateMatrix();
      grassInst.setMatrixAt(gi++, dummy.matrix);
    }
  }
  grassInst.instanceMatrix.needsUpdate = true;
  group.add(grassInst);

  // Real sculpted wildflowers anchored cleanly into the soil (stem + basal leaves + 6 cupped petals + golden stamen bud!)
  const stemGeo = createFlowerStemGeometry();
  const petalGeo = createFlowerPetalGeometry();
  const centerGeo = new THREE.SphereGeometry(0.032, 7, 5);
  centerGeo.scale(1.0, 0.65, 1.0);
  centerGeo.translate(0, 0.295, 0);

  const fStemMat = new THREE.MeshStandardMaterial({ color: 0x3b6e24, roughness: 0.86 });
  const fPetalMat = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.0, side: THREE.DoubleSide });
  const fCenterMat = new THREE.MeshStandardMaterial({ color: 0xf4b938, roughness: 0.68 });

  const flowerStemInst = new THREE.InstancedMesh(stemGeo, fStemMat, validFlowers.length);
  const flowerPetalInst = new THREE.InstancedMesh(petalGeo, fPetalMat, validFlowers.length);
  const flowerCenterInst = new THREE.InstancedMesh(centerGeo, fCenterMat, validFlowers.length);
  const palette = [
    new THREE.Color(0xf7dc6f),
    new THREE.Color(0xe98c8f),
    new THREE.Color(0xb69ce8),
    new THREE.Color(0xfff5e0),
    new THREE.Color(0x88b8f0),
  ];
  const flowerMatrices = [];
  for (let i = 0; i < validFlowers.length; i++) {
    const f = validFlowers[i];
    dummy.position.set(f.x, f.y - 0.03, f.z);
    dummy.rotation.set((rng() - 0.5) * 0.2, rng() * Math.PI * 2, (rng() - 0.5) * 0.2);
    dummy.scale.setScalar(f.s);
    dummy.updateMatrix();
    flowerMatrices.push({ x: f.x, y: f.y - 0.03, z: f.z, rotX: dummy.rotation.x, rotY: dummy.rotation.y, rotZ: dummy.rotation.z, baseS: f.s, scaleNow: 1.0 });
    flowerStemInst.setMatrixAt(i, dummy.matrix);
    flowerPetalInst.setMatrixAt(i, dummy.matrix);
    flowerCenterInst.setMatrixAt(i, dummy.matrix);
    flowerPetalInst.setColorAt(i, palette[Math.floor(rng() * palette.length)]);
  }
  flowerStemInst.instanceMatrix.needsUpdate = true;
  flowerPetalInst.instanceMatrix.needsUpdate = true;
  flowerCenterInst.instanceMatrix.needsUpdate = true;
  if (flowerPetalInst.instanceColor) flowerPetalInst.instanceColor.needsUpdate = true;
  group.add(flowerStemInst, flowerPetalInst, flowerCenterInst);

  const flowerLifecycle = {
    meta: flowerMatrices,
    stemInst: flowerStemInst,
    petalInst: flowerPetalInst,
    centerInst: flowerCenterInst,
  };

  // Shoreline reeds along the stream edge
  const reedGeo = new THREE.CylinderGeometry(0.018, 0.028, 0.95, 4);
  reedGeo.translate(0, 0.47, 0);
  const reedMat = new THREE.MeshStandardMaterial({ color: 0x5c7c32, roughness: 0.85 });
  const reedPts = [];
  for (let z = -5.5; z <= 11.2; z += 0.9) {
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z);
    for (const side of [-1, 1]) {
      const rx = cx + side * (hw * 0.88 + rng() * 0.35);
      const ry = sampleMainTopHeight(rx, z);
      if (ry > WATER_LEVEL - 0.16 && ry < WATER_LEVEL + 0.32 && samplePathMask(rx, z) < 0.2) {
        reedPts.push({ x: rx, y: ry, z, s: 0.75 + rng() * 0.65 });
      }
    }
  }
  const reedInst = new THREE.InstancedMesh(reedGeo, reedMat, reedPts.length * 3);
  let ri = 0;
  for (const r of reedPts) {
    for (let k = 0; k < 3; k++) {
      dummy.position.set(r.x + (rng() - 0.5) * 0.25, r.y - 0.05, r.z + (rng() - 0.5) * 0.25);
      dummy.rotation.set((rng() - 0.5) * 0.26, rng() * Math.PI, (rng() - 0.5) * 0.26);
      dummy.scale.set(1, r.s * (0.75 + rng() * 0.5), 1);
      dummy.updateMatrix();
      reedInst.setMatrixAt(ri++, dummy.matrix);
    }
  }
  reedInst.instanceMatrix.needsUpdate = true;
  group.add(reedInst);

  // Hanging ivy vines with 3D folded teardrop leaves along the main island rim
  const vineMat = new THREE.MeshStandardMaterial({ color: 0x2b4d22, roughness: 0.92, side: THREE.DoubleSide });
  const vineLeafMat = new THREE.MeshStandardMaterial({ color: 0x457530, roughness: 0.82, side: THREE.DoubleSide });
  const leafTeardropGeo = createTeardropLeafGeometry();
  const vineGroup = new THREE.Group();
  for (let i = 0; i < 38; i++) {
    const ang = rng() * Math.PI * 2;
    const maxR = getMainIslandRadiusAt(ang);
    const vx = Math.cos(ang) * (maxR - 0.38 - rng() * 0.28);
    const vz = Math.sin(ang) * (maxR - 0.38 - rng() * 0.28);
    const vy = sampleMainTopHeight(vx, vz) - 0.05;
    const len = 2.2 + rng() * 5.6;
    const pts = [];
    for (let s = 0; s <= 6; s++) {
      const t = s / 6;
      pts.push(new THREE.Vector3(Math.sin(t * 4.5 + i) * 0.26 * t, -t * len, Math.cos(t * 3.6 + i) * 0.22 * t));
    }
    const vCurve = new THREE.CatmullRomCurve3(pts);
    const vGeo = new THREE.TubeGeometry(vCurve, 10, 0.028 + rng() * 0.018, 4, false);
    const vinePivot = new THREE.Group();
    vinePivot.position.set(vx, vy, vz);
    vinePivot.add(new THREE.Mesh(vGeo, vineMat));

    const leafCount = Math.floor(len * 2.8);
    for (let l = 1; l <= leafCount; l++) {
      const lt = l / (leafCount + 0.5);
      const lp = vCurve.getPointAt(lt);
      const leaf = new THREE.Mesh(leafTeardropGeo, vineLeafMat);
      leaf.position.set(lp.x, lp.y, lp.z);
      leaf.rotation.set(0.25 + rng() * 0.5, l * 2.2 + rng() * 0.6, (rng() - 0.5) * 0.5);
      leaf.scale.setScalar(0.85 + (1.0 - lt) * 0.65);
      vinePivot.add(leaf);
    }

    vinePivot.userData = { phase: rng() * Math.PI * 2, amp: 0.035 + rng() * 0.045 };
    vineGroup.add(vinePivot);
  }
  group.add(vineGroup);

  return { group, vineGroup, trunkColliders, groundableProps, flowerLifecycle };
}
