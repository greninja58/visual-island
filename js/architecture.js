import * as THREE from 'three';
import { mulberry32 } from './noise.js';
import { sampleMainTopHeight, getMainIslandRadiusAt, eastRadiusAt, westRadiusAt, sampleWestTopHeight, northRadiusAt, sampleNorthTopHeight, PAVILION_POS, streamCenterX } from './island.js';
import { createInteriorWindowMaterial, applySnowCapShader } from './shaders.js';
import { groundedBaseY, splitY, repeatArc, buildSpanArchConnector } from './grammar.js';

function makePlasterTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  const rng = mulberry32(4242);
  ctx.fillStyle = '#e7dcc8';
  ctx.fillRect(0, 0, size, size);
  // #8 Nothing Is Clean: rising ground damp/grime + subtle moss streak near the base
  const grad = ctx.createLinearGradient(0, size * 0.42, 0, size);
  grad.addColorStop(0, 'rgba(90, 74, 52, 0)');
  grad.addColorStop(0.75, 'rgba(84, 70, 48, 0.24)');
  grad.addColorStop(1, 'rgba(58, 52, 34, 0.52)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  // Subtle macro vertical rain stain bands so plaster walls never look uniformly clean
  for (let s = 0; s < 14; s++) {
    const sx = rng() * size;
    const sw = 8 + rng() * 18;
    const sg = ctx.createLinearGradient(sx, 0, sx, size * (0.45 + rng() * 0.5));
    sg.addColorStop(0, 'rgba(96, 84, 66, 0.14)');
    sg.addColorStop(1, 'rgba(96, 84, 66, 0)');
    ctx.fillStyle = sg;
    ctx.fillRect(sx, 0, sw, size);
  }
  for (let i = 0; i < 160; i++) {
    const x = rng() * size, y = rng() * size, r = 2 + rng() * 8;
    ctx.fillStyle = rng() > 0.45 ? 'rgba(205, 188, 162, 0.25)' : 'rgba(130, 114, 92, 0.22)';
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.72, rng() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makeStoneMasonryTexture(baseHex = '#8c8374', mortarHex = '#4f483e', repeatX = 2, repeatY = 2) {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  const rng = mulberry32(baseHex === '#8c8374' ? 7717 : 9931);
  ctx.fillStyle = mortarHex;
  ctx.fillRect(0, 0, size, size);
  const rows = 6;
  const rh = size / rows;
  const base = new THREE.Color(baseHex);
  for (let r = 0; r < rows; r++) {
    let x = (r % 2) * -32;
    while (x < size) {
      const bw = 42 + Math.floor(rng() * 34);
      const shade = 0.80 + rng() * 0.34;
      const warmShift = (rng() - 0.5) * 0.12;
      const col = base.clone().multiplyScalar(shade);
      col.r = Math.max(0, col.r + warmShift);
      col.b = Math.max(0, col.b - warmShift * 0.7);
      col.convertLinearToSRGB();
      const rr = Math.min(255, Math.floor(col.r * 255));
      const gg = Math.min(255, Math.floor(col.g * 255));
      const bb = Math.min(255, Math.floor(col.b * 255));
      ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
      ctx.beginPath();
      ctx.roundRect(x + 2, r * rh + 2, bw - 4, rh - 4, 5);
      ctx.fill();
      // #20 Subtle beveled top edge highlight & bottom crevice shadow on every stone course
      ctx.fillStyle = 'rgba(255, 246, 228, 0.22)';
      ctx.fillRect(x + 5, r * rh + 3, bw - 10, 3);
      ctx.fillStyle = 'rgba(26, 20, 14, 0.30)';
      ctx.fillRect(x + 5, (r + 1) * rh - 5, bw - 10, 3);
      if (rng() > 0.72) {
        ctx.fillStyle = 'rgba(72, 102, 54, 0.24)';
        ctx.beginPath();
        ctx.ellipse(x + bw * 0.5, (r + 1) * rh - 5, 8 + rng() * 8, 4, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      x += bw;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  return tex;
}

function makeShingleTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  const rng = mulberry32(6161);
  ctx.fillStyle = '#8e4532';
  ctx.fillRect(0, 0, size, size);
  const rows = 10, cols = 8, rh = size / rows, cw = size / cols;
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * cw * 0.5;
    for (let col = -1; col <= cols; col++) {
      const shade = 0.78 + rng() * 0.4;
      ctx.fillStyle = `rgb(${Math.min(255, Math.floor(156 * shade))},${Math.min(255, Math.floor(74 * shade))},${Math.min(255, Math.floor(52 * shade))})`;
      ctx.strokeStyle = 'rgba(42, 18, 12, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(col * cw + off + 1, r * rh + 1, cw - 2, rh - 1, [2, 2, 6, 6]);
      ctx.fill();
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  return tex;
}

function makeLantern(x, y, z, lanternMat, brassMat, parent) {
  const holder = new THREE.Group();
  holder.position.set(x, y, z);
  const ribMat = new THREE.MeshStandardMaterial({ color: 0x2c221b, roughness: 0.52, metalness: 0.72 });
  const tasselMat = new THREE.MeshStandardMaterial({ color: 0xb63a2a, roughness: 0.85 });

  // Forged hanging ring + chain
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.012, 5, 10), brassMat);
  ring.position.y = -0.02; holder.add(ring);
  const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.30, 6), ribMat);
  chain.position.y = -0.18; holder.add(chain);

  // Curved hexagonal pagoda roof cap with upturned eave rim
  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.036, 7, 5), brassMat);
  finial.position.y = -0.31; holder.add(finial);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.13, 6), ribMat);
  cap.position.y = -0.39; holder.add(cap);
  const eave = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.25, 0.022, 6), brassMat);
  eave.position.y = -0.445; holder.add(eave);

  // Warm shoji rice-paper hexagonal core wrapped with 6 dark-bronze vertical frame ribs
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.118, 0.098, 0.25, 6), lanternMat);
  shade.position.y = -0.57; holder.add(shade);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.27, 4), ribMat);
    rib.position.set(Math.cos(a) * 0.114, -0.57, Math.sin(a) * 0.114);
    rib.rotation.z = Math.cos(a) * -0.07;
    rib.rotation.x = Math.sin(a) * 0.07;
    holder.add(rib);
  }
  const midBand = new THREE.Mesh(new THREE.TorusGeometry(0.112, 0.011, 4, 6), brassMat);
  midBand.rotation.x = Math.PI * 0.5; midBand.position.y = -0.57; holder.add(midBand);

  // Tapered bottom brass tray + crimson silk tassel
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.065, 0.075, 6), ribMat);
  base.position.y = -0.71; holder.add(base);
  const tassel = new THREE.Mesh(new THREE.ConeGeometry(0.028, 0.14, 5), tasselMat);
  tassel.rotation.x = Math.PI;
  tassel.position.y = -0.82; holder.add(tassel);

  parent.add(holder);
  return holder;
}

// Sculpted carved-stone Japanese garden lantern (Tōrō) grounded into the earth along walkways & shrines!
function makeStoneToroLantern(x, z, y, stoneMat, darkStoneMat, lanternMat, parent) {
  const g = new THREE.Group();
  g.position.set(x, y - 0.08, z);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.40, 0.22, 6), darkStoneMat);
  base.position.y = 0.11; base.castShadow = true; base.receiveShadow = true; g.add(base);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 0.78, 6), stoneMat);
  post.position.y = 0.58; post.castShadow = true; post.receiveShadow = true; g.add(post);
  const platform = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.22, 0.12, 6), darkStoneMat);
  platform.position.y = 1.00; platform.castShadow = true; g.add(platform);
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.30, 6), lanternMat);
  core.position.y = 1.20; g.add(core);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.32, 0.055), darkStoneMat);
    pillar.position.set(Math.cos(a) * 0.17, 1.20, Math.sin(a) * 0.17);
    g.add(pillar);
  }
  const roof = new THREE.Mesh(new THREE.ConeGeometry(0.46, 0.26, 6), darkStoneMat);
  roof.position.y = 1.48; roof.castShadow = true; g.add(roof);
  const jewel = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), stoneMat);
  jewel.position.y = 1.64; g.add(jewel);
  parent.add(g);
  return g;
}

// Proper bracketed Japanese bridge lantern post: stone plinth seated flush on coping cap,
// tapered timber post with brass finial cap, cantilevered inward arm + knee brace suspending lantern cleanly!
function addBridgeLanternStandard(bg, basePt, right, side, timberMat, stoneMat, brassMat, lanternMat) {
  const std = new THREE.Group();
  const copingTopY = basePt.y + 0.56;
  std.position.set(basePt.x, copingTopY, basePt.z);

  const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.14, 0.28), stoneMat);
  plinth.position.y = 0.05;
  plinth.castShadow = true;
  std.add(plinth);

  const postH = 1.92;
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.082, postH, 8), timberMat);
  post.position.y = 0.10 + postH * 0.5;
  post.castShadow = true;
  std.add(post);

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.088, 0.06, 8), brassMat);
  collar.position.y = 0.10 + postH;
  std.add(collar);

  const finial = new THREE.Mesh(new THREE.ConeGeometry(0.092, 0.16, 8), brassMat);
  finial.position.y = 0.10 + postH + 0.11;
  std.add(finial);

  // Inward-projecting horizontal arm + diagonal knee brace so the lantern hangs in open air above the walkway!
  const inward = right.clone().multiplyScalar(-side);
  const armLen = 0.44;
  const armY = 0.10 + postH - 0.14;
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.075, armLen), timberMat);
  arm.position.set(inward.x * (armLen * 0.5), armY, inward.z * (armLen * 0.5));
  arm.rotation.y = Math.atan2(inward.x, inward.z);
  arm.castShadow = true;
  std.add(arm);

  const braceStart = new THREE.Vector3(0, armY - 0.28, 0);
  const braceEnd = new THREE.Vector3(inward.x * (armLen * 0.65), armY - 0.02, inward.z * (armLen * 0.65));
  const brace = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.LineCurve3(braceStart, braceEnd), 2, 0.024, 5, false),
    timberMat
  );
  std.add(brace);

  makeLantern(inward.x * (armLen - 0.04), armY - 0.03, inward.z * (armLen - 0.04), lanternMat, brassMat, std);
  bg.add(std);
}

export function buildArchitectureSystem(sharedUniforms, shrineOffset, islandOffsets) {
  const group = new THREE.Group();
  const deckBoxes = [];
  const solidCylinders = [];

  const stoneTex = makeStoneMasonryTexture('#948a7a', '#524b40', 3, 2);
  const darkStoneTex = makeStoneMasonryTexture('#665f54', '#38322b', 2, 2);
  const stoneMat = new THREE.MeshStandardMaterial({ map: stoneTex, color: 0xffffff, roughness: 0.88, metalness: 0.03 });
  const darkStoneMat = new THREE.MeshStandardMaterial({ map: darkStoneTex, color: 0xffffff, roughness: 0.9, metalness: 0.04 });
  const timberMat = new THREE.MeshStandardMaterial({ color: 0x4e3523, roughness: 0.86, metalness: 0.02 });
  const deckWoodMat = new THREE.MeshStandardMaterial({ color: 0x735238, roughness: 0.84, metalness: 0.02 });
  const plasterMat = new THREE.MeshStandardMaterial({ map: makePlasterTexture(), roughness: 0.88, metalness: 0.02 });
  const roofMat = new THREE.MeshStandardMaterial({ map: makeShingleTexture(), roughness: 0.78, metalness: 0.05 });
  applySnowCapShader(stoneMat, sharedUniforms, 'snow-stone-v1');
  applySnowCapShader(darkStoneMat, sharedUniforms, 'snow-dstone-v1');
  applySnowCapShader(deckWoodMat, sharedUniforms, 'snow-deck-v1');
  applySnowCapShader(roofMat, sharedUniforms, 'snow-roof-v1');
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xc29346, roughness: 0.38, metalness: 0.82 });
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0x9c825e, roughness: 0.95 });
  const sailMat = new THREE.MeshStandardMaterial({ color: 0xf4ead4, roughness: 0.86, metalness: 0.0, side: THREE.DoubleSide });
  const vermilionMat = new THREE.MeshStandardMaterial({ color: 0xb83c2a, roughness: 0.65, metalness: 0.04 });
  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xffd28a,
    emissive: 0xff9b38,
    emissiveIntensity: 1.45,
    roughness: 0.25,
    metalness: 0.05,
  });
  const crystalMat = new THREE.MeshPhysicalMaterial({
    color: 0x6ecad8,
    emissive: 0x267e91,
    emissiveIntensity: 0.85,
    roughness: 0.14,
    metalness: 0.1,
    clearcoat: 0.9,
    clearcoatRoughness: 0.08,
    transparent: true,
    opacity: 0.88,
  });
  const windowMat = createInteriorWindowMaterial(sharedUniforms);

  // =========================================================
  // 1. WINDMILL KEEPER'S PAVILION (wide courtyard at PAVILION_POS)
  // =========================================================
  const pavilion = new THREE.Group();
  const pavPadY = sampleMainTopHeight(PAVILION_POS.x, PAVILION_POS.z) - 0.1;
  const pavMinGroundY = groundedBaseY(PAVILION_POS.x, PAVILION_POS.z, 3.1, sampleMainTopHeight, 0.2);
  const plinthExtra = Math.max(0, pavPadY - pavMinGroundY);
  pavilion.position.set(PAVILION_POS.x, pavPadY, PAVILION_POS.z);
  pavilion.rotation.y = 0.56;

  splitY(0, [1.05, 4.1, 2.35], (stage, scope) => {
    if (stage === 0) {
      const h = scope.h + plinthExtra + 0.55;
      const plinth = new THREE.Mesh(new THREE.CylinderGeometry(2.75, 3.22 + plinthExtra * 0.16, h, 10), stoneMat);
      plinth.position.y = scope.y1 - h * 0.5;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      pavilion.add(plinth);
      solidCylinders.push({ pos: new THREE.Vector3(PAVILION_POS.x, pavPadY + scope.y1 - h * 0.5, PAVILION_POS.z), radius: 2.95, halfHeight: h * 0.5 });
    } else if (stage === 1) {
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 2.32, scope.h, 8), plasterMat);
      tower.position.y = scope.yc - 0.12;
      tower.castShadow = true;
      tower.receiveShadow = true;
      pavilion.add(tower);
      solidCylinders.push({ pos: new THREE.Vector3(PAVILION_POS.x, pavPadY + scope.yc, PAVILION_POS.z), radius: 2.15, halfHeight: scope.h * 0.5 });

      // Clean tapered octagonal timber collar hoops hugging the plaster tower seamlessly
      for (const frac of [0.06, 0.50, 0.94]) {
        const ry = scope.y0 + frac * scope.h - 0.08;
        const r = THREE.MathUtils.lerp(2.32, 1.75, frac) + 0.045;
        const band = new THREE.Mesh(new THREE.CylinderGeometry(r - 0.015, r + 0.015, 0.14, 8), timberMat);
        band.position.y = ry;
        pavilion.add(band);
      }
      // Corner timber posts tilted cleanly along the exact tower slope (zero corner poke-through!)
      const towerSlope = Math.atan2(2.32 - 1.75, scope.h);
      repeatArc({ radius: 2.02, startAngle: 0, count: 8, closed: true }, (_i, { angle, x, z }) => {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, scope.h, 0.14), timberMat);
        post.position.set(x, scope.yc - 0.12, z);
        post.rotation.order = 'YXZ';
        post.rotation.y = angle;
        post.rotation.x = -towerSlope;
        post.castShadow = true;
        pavilion.add(post);
      });
    } else {
      const roof = new THREE.Mesh(new THREE.ConeGeometry(2.75, scope.h, 8), roofMat);
      roof.position.y = scope.yc - 0.25;
      roof.rotation.y = Math.PI / 8;
      roof.castShadow = true;
      pavilion.add(roof);
      const finialPole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.06, 1.35, 8), brassMat);
      finialPole.position.y = scope.y1 + 0.18;
      pavilion.add(finialPole);
      const finialOrb = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), brassMat);
      finialOrb.position.y = scope.y1 - 0.05;
      pavilion.add(finialOrb);
    }
  });

  // Interior-mapped glowing windows
  for (const w of [
    { a: 0.0, y: 2.45, w: 0.78, h: 0.88 },
    { a: Math.PI * 0.5, y: 3.75, w: 0.7, h: 0.8 },
    { a: Math.PI, y: 2.6, w: 0.7, h: 0.8 },
    { a: -Math.PI * 0.5, y: 3.7, w: 0.7, h: 0.8 },
  ]) {
    const r = w.y > 3.2 ? 1.92 : 2.12;
    const wg = new THREE.Group();
    wg.position.set(Math.sin(w.a) * r, w.y, Math.cos(w.a) * r);
    wg.rotation.y = w.a;
    wg.add(new THREE.Mesh(new THREE.BoxGeometry(w.w + 0.18, w.h + 0.18, 0.16), timberMat));
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(w.w, w.h), windowMat);
    pane.position.z = 0.085;
    wg.add(pane);
    pavilion.add(wg);
  }

  // Porch & lantern
  const porch = new THREE.Group();
  porch.position.set(1.45, 1.05, 1.85);
  porch.rotation.y = 0.68;
  const doorFrame = new THREE.Mesh(new THREE.BoxGeometry(1.12, 1.75, 0.24), timberMat);
  doorFrame.position.y = 0.88;
  porch.add(doorFrame);
  const doorPanel = new THREE.Mesh(new THREE.BoxGeometry(0.86, 1.52, 0.18), deckWoodMat);
  doorPanel.position.set(0, 0.78, 0.08);
  porch.add(doorPanel);
  const awning = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.12, 0.98), roofMat);
  awning.position.set(0, 1.82, 0.38);
  awning.rotation.x = 0.26;
  porch.add(awning);
  makeLantern(0.66, 1.76, 0.68, lanternMat, brassMat, porch);
  pavilion.add(porch);

  // Cantilevered wooden deck wrap
  const deck = new THREE.Mesh(new THREE.CylinderGeometry(3.45, 3.35, 0.18, 12, 1, false, -0.5, 2.9), deckWoodMat);
  deck.position.y = 1.06;
  deck.receiveShadow = true;
  deck.castShadow = true;
  pavilion.add(deck);
  let prevRail = null;
  repeatArc({ radius: 3.3, startAngle: -0.45, arcSpan: 2.75, count: 8 }, (_i, { x: rx, z: rz }) => {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.065, 0.86, 6), timberMat);
    post.position.set(rx, 1.48, rz);
    pavilion.add(post);
    if (prevRail) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, Math.hypot(rx - prevRail.x, rz - prevRail.z)), timberMat);
      rail.position.set((prevRail.x + rx) * 0.5, 1.86, (prevRail.z + rz) * 0.5);
      rail.lookAt(rx, 1.86, rz);
      pavilion.add(rail);
    }
    prevRail = { x: rx, z: rz };
  });

  // Chimney grounded solidly down onto the stone plinth with corbeled crown & dark recessed flue!
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.68, 5.45, 0.68), darkStoneMat);
  chimney.position.set(-1.68, 3.75, -1.2);
  chimney.castShadow = true;
  pavilion.add(chimney);
  const chimneyCorbel = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.16, 0.84), stoneMat);
  chimneyCorbel.position.set(-1.68, 6.40, -1.2);
  pavilion.add(chimneyCorbel);
  const chimneyCap = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.14, 0.96), stoneMat);
  chimneyCap.position.set(-1.68, 6.54, -1.2);
  pavilion.add(chimneyCap);
  const chimneyFlue = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.08, 0.46), new THREE.MeshBasicMaterial({ color: 0x161210 }));
  chimneyFlue.position.set(-1.68, 6.60, -1.2);
  pavilion.add(chimneyFlue);

  // Rotating 4-blade Windmill Sails
  const windmillHub = new THREE.Group();
  windmillHub.position.set(0.0, 4.45, 2.18);
  const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.82, 10), timberMat);
  axle.rotation.x = Math.PI * 0.5;
  axle.position.z = -0.15;
  windmillHub.add(axle);
  const capNut = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), brassMat);
  capNut.position.z = 0.24;
  windmillHub.add(capNut);

  const windmillBlades = new THREE.Group();
  windmillBlades.position.z = 0.2;
  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group();
    arm.rotation.z = (i * Math.PI) / 2;
    const spar = new THREE.Mesh(new THREE.BoxGeometry(0.11, 4.25, 0.09), timberMat);
    spar.position.y = 2.12;
    spar.castShadow = true;
    arm.add(spar);
    const sail = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 3.25), sailMat);
    sail.position.set(0.52, 2.42, 0.03);
    sail.rotation.y = 0.22;
    sail.castShadow = true;
    arm.add(sail);
    for (let r = 0; r < 6; r++) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.045, 0.045), timberMat);
      rib.position.set(0.51, 0.92 + r * 0.6, 0.05);
      rib.rotation.y = 0.22;
      arm.add(rib);
    }
    windmillBlades.add(arm);
  }
  windmillHub.add(windmillBlades);
  pavilion.add(windmillHub);
  group.add(pavilion);

  const porchLight = new THREE.PointLight(0xffa952, 2.2, 14, 1.6);
  porchLight.position.set(PAVILION_POS.x + 1.8, pavPadY + 2.8, PAVILION_POS.z + 2.1);
  group.add(porchLight);

  const chimneyWorldPos = new THREE.Vector3(-1.68, 6.62, -1.2);
  chimneyWorldPos.applyAxisAngle(new THREE.Vector3(0, 1, 0), pavilion.rotation.y).add(pavilion.position);

  // =========================================================
  // 2. EAST STONE VIADUCT BRIDGE (Main East -> East Shrine Crag, dynamically anchored!)
  // =========================================================
  const bStartX = getMainIslandRadiusAt(0.05) - 1.1;
  const bEndX = shrineOffset.x - eastRadiusAt(Math.PI) + 1.1;
  const bridgeStart = new THREE.Vector3(bStartX, sampleMainTopHeight(bStartX, 1.2) - 0.05, 1.2);
  const bridgeEnd = new THREE.Vector3(bEndX, shrineOffset.y + 1.98, shrineOffset.z + 0.05);
  const { group: bridgeGroup, deckCurve: eastDeckCurve, yaw: eastYaw } = buildSpanArchConnector({
    start: bridgeStart,
    end: bridgeEnd,
    rise: 1.45,
    deckWidth: 2.2,
    deckThickness: 0.4,
    deckSegs: 28,
    ribCrownOffset: 0.14,
    ribEndDrop: 0.55,
    ribRadius: 0.28,
    pierHeight: 1.9,
    stoneMat,
    darkStoneMat,
    onMidpoint: ({ group: bg, midPt, right, deckWidth }) => {
      for (const side of [-1, 1]) {
        const baseP = midPt.clone().addScaledVector(right, side * (deckWidth * 0.5 - 0.08));
        addBridgeLanternStandard(bg, baseP, right, side, timberMat, darkStoneMat, brassMat, lanternMat);
      }
    },
  });
  group.add(bridgeGroup);
  const eastLen = eastDeckCurve.getLength();
  for (let i = 0; i < 16; i++) {
    const t = (i + 0.5) / 16;
    const p = eastDeckCurve.getPointAt(t);
    const tg = eastDeckCurve.getTangentAt(t);
    const slope = Math.atan2(tg.y, Math.hypot(tg.x, tg.z));
    deckBoxes.push({
      pos: p,
      half: new THREE.Vector3(1.12, 0.16, eastLen / 32 + 0.14),
      rotation: new THREE.Euler(-slope, eastYaw, 0, 'YXZ'),
    });
  }

  // =========================================================
  // 3. EAST SOLSTICE SHRINE RING (wide walkable sanctuary courtyard)
  // =========================================================
  const shrine = new THREE.Group();
  shrine.position.set(shrineOffset.x, shrineOffset.y + 2.02, shrineOffset.z);
  const dais = new THREE.Mesh(new THREE.CylinderGeometry(2.85, 3.25, 0.42, 12), stoneMat);
  dais.position.y = 0.14;
  dais.receiveShadow = true;
  dais.castShadow = true;
  shrine.add(dais);
  deckBoxes.push({
    pos: new THREE.Vector3(shrineOffset.x, shrineOffset.y + 2.15, shrineOffset.z),
    half: new THREE.Vector3(2.4, 0.22, 2.4),
  });
  repeatArc({ radius: 2.35, startAngle: 0.35, count: 5, closed: true }, (i, { angle, x, z }) => {
    const h = i % 2 === 0 ? 2.55 : 1.9;
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.42, h, 0.32), i % 2 === 0 ? stoneMat : darkStoneMat);
    pillar.position.set(z, h * 0.5 + 0.2, x);
    pillar.rotation.y = angle;
    pillar.rotation.z = (i - 2) * 0.03;
    pillar.castShadow = true;
    shrine.add(pillar);
    solidCylinders.push({ pos: new THREE.Vector3(shrineOffset.x + z, shrineOffset.y + 2.02 + h * 0.5, shrineOffset.z + x), radius: 0.26, halfHeight: h * 0.5 });
  });
  const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.52, 1.45, 6), darkStoneMat);
  pedestal.position.y = 0.98;
  pedestal.castShadow = true;
  shrine.add(pedestal);
  solidCylinders.push({ pos: new THREE.Vector3(shrineOffset.x, shrineOffset.y + 2.95, shrineOffset.z), radius: 0.46, halfHeight: 0.72 });
  const beaconCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.36, 0), crystalMat);
  beaconCrystal.scale.set(0.75, 1.45, 0.75);
  beaconCrystal.position.y = 2.42;
  shrine.add(beaconCrystal);
  // Subtle rotating forged-brass sanctuary halo ring encircling the floating beacon crystal
  const beaconHalo = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.025, 6, 28), brassMat);
  beaconHalo.position.y = 2.42;
  beaconHalo.rotation.x = Math.PI * 0.42;
  shrine.add(beaconHalo);
  const beaconLight = new THREE.PointLight(0x7be8ff, 3.8, 16, 1.6);
  beaconLight.position.set(shrineOffset.x, shrineOffset.y + 4.4, shrineOffset.z);
  group.add(beaconLight);
  group.add(shrine);

  // =========================================================
  // 4. WOODEN MOORING JETTY & SKY-SKIFF (dynamically anchored to SW cliff rim!)
  // =========================================================
  const jetty = new THREE.Group();
  const jAng = Math.atan2(10.6, -10.8);
  const jRad = getMainIslandRadiusAt(jAng) - 1.2;
  const jx = Math.cos(jAng) * jRad;
  const jz = Math.sin(jAng) * jRad;
  const jy = sampleMainTopHeight(jx, jz);
  const jPos = new THREE.Vector3(jx, jy - 0.04, jz);
  jetty.position.copy(jPos);
  jetty.rotation.y = -0.68;
  for (let i = 0; i < 10; i++) {
    const plank = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.1, 0.36), deckWoodMat);
    plank.position.set(0, 0.12, i * 0.44);
    plank.castShadow = true;
    plank.receiveShadow = true;
    jetty.add(plank);
  }
  for (const side of [-0.76, 0.76]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 4.4), timberMat);
    beam.position.set(side, 0.02, 1.98);
    jetty.add(beam);
    const bollard = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.11, 0.85, 7), timberMat);
    bollard.position.set(side, 0.48, 3.95);
    jetty.add(bollard);
  }
  const jettyPole = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.95, 0.1), timberMat);
  jettyPole.position.set(0.78, 1.05, 3.95);
  jetty.add(jettyPole);
  const armBar = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.08, 0.08), timberMat);
  armBar.position.set(0.46, 1.95, 3.95);
  jetty.add(armBar);
  makeLantern(0.16, 1.92, 3.95, lanternMat, brassMat, jetty);
  group.add(jetty);
  deckBoxes.push({
    pos: new THREE.Vector3(jPos.x - Math.sin(0.68) * 2.0, jPos.y + 0.12, jPos.z + Math.cos(0.68) * 2.0),
    half: new THREE.Vector3(0.92, 0.1, 2.3),
    rotation: new THREE.Euler(0, -0.68, 0),
  });

  // Lofted hollow clinker-planked wooden Sky-Skiff with flared ribs, sheerline, bowsprit, rudder & rigging
  const skySkiff = new THREE.Group();
  skySkiff.position.set(jx - 4.7, jy + 0.55, jz + 3.8);
  skySkiff.rotation.y = 0.72;

  const hullWoodMat = new THREE.MeshStandardMaterial({ color: 0x6f4b2f, roughness: 0.8, metalness: 0.04, side: THREE.DoubleSide });
  const gunwaleMat = new THREE.MeshStandardMaterial({ color: 0x472d1b, roughness: 0.76, metalness: 0.05 });

  // Build smooth double-ended curved boat hull shell via parametric cross-section loft
  const stations = 18;
  const profilePts = 11; // across width: -1 (port gunwale) -> 0 (keel) -> +1 (starboard gunwale)
  const hPos = [];
  const hIdx = [];
  const boatLen = 5.4;
  for (let i = 0; i <= stations; i++) {
    const u = i / stations;               // 0 stern -> 1 bow
    const s = (u - 0.5) * 2.0;            // [-1, 1]
    const z = s * boatLen * 0.5;
    const beam = Math.pow(Math.max(0, 1.0 - s * s), 0.62) * 1.12;
    const sheerLift = Math.pow(Math.abs(s), 2.1) * 0.56; // graceful sweeping curved bow & stern!
    const keelLift = Math.pow(Math.abs(s), 2.4) * 0.42;
    const depth = 0.68 - Math.pow(Math.abs(s), 2.0) * 0.34;
    for (let j = 0; j <= profilePts; j++) {
      const v = (j / profilePts) * 2.0 - 1.0; // [-1, 1]
      const absV = Math.abs(v);
      const x = v * beam * (0.38 + 0.62 * Math.sin(absV * Math.PI * 0.5));
      const y = -depth * Math.cos(absV * Math.PI * 0.5) + sheerLift * absV + keelLift * (1.0 - absV);
      hPos.push(x, y, z);
    }
  }
  const pStride = profilePts + 1;
  for (let i = 0; i < stations; i++) {
    for (let j = 0; j < profilePts; j++) {
      const a = i * pStride + j;
      const b = a + pStride;
      hIdx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const loftHullGeo = new THREE.BufferGeometry();
  loftHullGeo.setAttribute('position', new THREE.Float32BufferAttribute(hPos, 3));
  loftHullGeo.setIndex(hIdx);
  loftHullGeo.computeVertexNormals();
  const hullMesh = new THREE.Mesh(loftHullGeo, hullWoodMat);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  skySkiff.add(hullMesh);

  // Port & Starboard curved dark-oak gunwale rails sweeping up into bow & stern stems
  for (const side of [-1, 1]) {
    const railPts = [];
    for (let i = 0; i <= stations; i++) {
      const s = (i / stations - 0.5) * 2.0;
      const z = s * boatLen * 0.5;
      const beam = Math.pow(Math.max(0, 1.0 - s * s), 0.62) * 1.12;
      const sheerLift = Math.pow(Math.abs(s), 2.1) * 0.56;
      railPts.push(new THREE.Vector3(side * beam, sheerLift + 0.02, z));
    }
    const gRail = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPts), 22, 0.055, 6, false), gunwaleMat);
    gRail.castShadow = true;
    skySkiff.add(gRail);
  }

  // Keel timber spine tucked cleanly flush beneath curved hull belly + bowsprit + steering rudder
  const keelSpine = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, boatLen * 0.56), gunwaleMat);
  keelSpine.position.set(0, -0.62, 0);
  skySkiff.add(keelSpine);
  const bowsprit = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.068, 1.75, 7), timberMat);
  bowsprit.rotation.x = Math.PI * 0.4;
  bowsprit.position.set(0, 0.72, 3.1);
  bowsprit.castShadow = true;
  skySkiff.add(bowsprit);
  const rudder = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.78, 0.48), gunwaleMat);
  rudder.position.set(0, -0.18, -2.75);
  rudder.rotation.x = 0.14;
  skySkiff.add(rudder);

  // Slatted plank floorboards + 3 carved cross-bench thwarts
  for (let i = -2; i <= 2; i++) {
    const sl = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.045, 3.3 - Math.abs(i) * 0.35), deckWoodMat);
    sl.position.set(i * 0.2, -0.44, 0);
    skySkiff.add(sl);
  }
  for (const bz of [-1.25, -0.1, 1.05]) {
    const s = bz / (boatLen * 0.5);
    const w = Math.pow(Math.max(0, 1.0 - s * s), 0.62) * 1.98;
    const thwart = new THREE.Mesh(new THREE.BoxGeometry(w, 0.075, 0.34), deckWoodMat);
    thwart.position.set(0, -0.02 + Math.pow(Math.abs(s), 2.1) * 0.25, bz);
    thwart.castShadow = true;
    skySkiff.add(thwart);
  }

  // Striped cream-and-terracotta billowing canvas sail with horizontal bamboo battens
  const sailCanvas = document.createElement('canvas');
  sailCanvas.width = 128; sailCanvas.height = 128;
  const sCtx = sailCanvas.getContext('2d');
  sCtx.fillStyle = '#f3e7ce';
  sCtx.fillRect(0, 0, 128, 128);
  sCtx.fillStyle = '#b4533c';
  sCtx.fillRect(0, 18, 128, 16);
  sCtx.fillRect(0, 94, 128, 16);
  const skiffSailTex = new THREE.CanvasTexture(sailCanvas);
  skiffSailTex.colorSpace = THREE.SRGBColorSpace;
  const skiffSailMat = new THREE.MeshStandardMaterial({ map: skiffSailTex, roughness: 0.88, side: THREE.DoubleSide });

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.08, 3.65, 8), timberMat);
  mast.position.set(0, 1.65, 0.15);
  mast.castShadow = true;
  skySkiff.add(mast);
  for (const yy of [1.15, 3.05]) {
    const yard = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 2.35, 6), timberMat);
    yard.rotation.z = Math.PI * 0.5;
    yard.position.set(0, yy, 0.28);
    skySkiff.add(yard);
  }
  const skiffSail = new THREE.Mesh(new THREE.PlaneGeometry(2.15, 1.85, 6, 6), skiffSailMat);
  const sp = skiffSail.geometry.attributes.position;
  for (let i = 0; i < sp.count; i++) {
    sp.setZ(i, (1 - Math.pow(sp.getX(i) / 1.08, 2) * 0.35) * (1 - Math.pow(sp.getY(i) / 0.92, 2) * 0.55) * 0.48);
  }
  skiffSail.geometry.computeVertexNormals();
  skiffSail.position.set(0, 2.1, 0.32);
  skiffSail.castShadow = true;
  skySkiff.add(skiffSail);

  // Shroud & forestay rigging lines anchoring mast to gunwales and bowsprit
  const rigTop = new THREE.Vector3(0, 3.25, 0.15);
  for (const endPt of [
    new THREE.Vector3(-1.05, 0.05, -0.45),
    new THREE.Vector3(1.05, 0.05, -0.45),
    new THREE.Vector3(0, 0.98, 3.85),
    new THREE.Vector3(0, 0.58, -2.55),
  ]) {
    skySkiff.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(rigTop, endPt), 2, 0.014, 4, false), ropeMat));
  }

  makeLantern(0, 1.28, -2.52, lanternMat, brassMat, skySkiff);
  // Subtle brass cradle holding the aquamarine levitation crystal below the keel
  const liftOrb = new THREE.Mesh(new THREE.OctahedronGeometry(0.26, 0), crystalMat);
  liftOrb.position.set(0, -1.02, 0);
  skySkiff.add(liftOrb);
  const keelRing = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.032, 6, 16), brassMat);
  keelRing.rotation.x = Math.PI * 0.5;
  keelRing.position.set(0, -1.02, 0);
  skySkiff.add(keelRing);
  group.add(skySkiff);

  // Sagging hemp mooring line tying the jetty bollard cleanly to the sky-skiff bow cleat
  const bollardLocal = new THREE.Vector3(-0.76, 0.72, 3.95).applyAxisAngle(new THREE.Vector3(0, 1, 0), jetty.rotation.y).add(jetty.position);
  const skiffCleat = new THREE.Vector3(0.0, 0.52, 2.35).applyAxisAngle(new THREE.Vector3(0, 1, 0), skySkiff.rotation.y).add(skySkiff.position);
  const moorMid = bollardLocal.clone().lerp(skiffCleat, 0.5);
  moorMid.y -= 0.75;
  const moorRope = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3([bollardLocal, moorMid, skiffCleat]), 16, 0.026, 5, false),
    ropeMat
  );
  group.add(moorRope);

  // =========================================================
  // 5. WEST ORCHARD TEA GAZEBO & SUSPENDED ROPE SKYBRIDGE (with full deck colliders!)
  // =========================================================
  const westOff = islandOffsets.west;
  const gazebo = new THREE.Group();
  gazebo.position.set(westOff.x - 0.5, westOff.y + 2.15, westOff.z - 0.3);
  splitY(0, [0.4, 2.85, 1.65], (stage, scope) => {
    if (stage === 0) {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(2.75, 3.05, scope.h + 0.45, 8), stoneMat);
      base.position.y = scope.y1 - (scope.h + 0.45) * 0.5;
      base.receiveShadow = true;
      base.castShadow = true;
      gazebo.add(base);
      deckBoxes.push({ pos: new THREE.Vector3(gazebo.position.x, gazebo.position.y + 0.22, gazebo.position.z), half: new THREE.Vector3(2.4, 0.2, 2.4) });
    } else if (stage === 1) {
      repeatArc({ radius: 2.25, count: 6, closed: true }, (_i, { x, z }) => {
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, scope.h, 8), timberMat);
        col.position.set(x, scope.yc, z);
        col.castShadow = true;
        gazebo.add(col);
        solidCylinders.push({ pos: new THREE.Vector3(gazebo.position.x + x, gazebo.position.y + scope.yc, gazebo.position.z + z), radius: 0.16, halfHeight: scope.h * 0.5 });
      });
      const table = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.65, 0.62, 8), stoneMat);
      table.position.y = scope.y0 + 0.31;
      table.castShadow = true;
      gazebo.add(table);
      const teapot = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), brassMat);
      teapot.position.y = scope.y0 + 0.72;
      gazebo.add(teapot);
      makeLantern(0, scope.y1 - 0.1, 0, lanternMat, brassMat, gazebo);
    } else {
      const r1 = new THREE.Mesh(new THREE.ConeGeometry(3.35, 1.15, 6), roofMat);
      r1.position.y = scope.y0 + 0.45;
      r1.castShadow = true;
      gazebo.add(r1);
      const r2 = new THREE.Mesh(new THREE.ConeGeometry(2.05, 1.1, 6), roofMat);
      r2.position.y = scope.y0 + 1.18;
      r2.castShadow = true;
      gazebo.add(r2);
      const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.06, 0.65, 6), brassMat);
      spire.position.y = scope.y1 + 0.25;
      gazebo.add(spire);
    }
  });
  group.add(gazebo);

  const gazeboLight = new THREE.PointLight(0xffb86c, 2.4, 14, 1.6);
  gazeboLight.position.set(westOff.x - 0.5, westOff.y + 4.4, westOff.z - 0.3);
  group.add(gazeboLight);

  // Suspended rope-and-plank skybridge anchored FLUSH at BOTH true cliff edges (zero buried planks!)
  const ropeGroup = new THREE.Group();
  const mainEdgeAngle = Math.atan2(2.1, -22.0);
  const mainEdgeR = getMainIslandRadiusAt(mainEdgeAngle);
  const rStartX = Math.cos(mainEdgeAngle) * (mainEdgeR - 0.85);
  const rStartZ = Math.sin(mainEdgeAngle) * (mainEdgeR - 0.85);
  const rStart = new THREE.Vector3(rStartX, sampleMainTopHeight(rStartX, rStartZ) + 0.36, rStartZ);
  const westEdgeAngle = Math.atan2(rStartZ - westOff.z, rStartX - westOff.x);
  const westEdgeR = westRadiusAt(westEdgeAngle);
  const rEndLocalX = Math.cos(westEdgeAngle) * (westEdgeR - 0.85);
  const rEndLocalZ = Math.sin(westEdgeAngle) * (westEdgeR - 0.85);
  const rEnd = new THREE.Vector3(
    westOff.x + rEndLocalX,
    westOff.y + sampleWestTopHeight(rEndLocalX, rEndLocalZ) + 0.36,
    westOff.z + rEndLocalZ
  );
  const rHoriz = rEnd.clone().sub(rStart);
  const rYaw = Math.atan2(rHoriz.x, rHoriz.z);
  const rRight = new THREE.Vector3(Math.cos(rYaw), 0, -Math.sin(rYaw));
  for (const pt of [rStart, rEnd]) {
    for (const s of [-0.92, 0.92]) {
      const pPos = pt.clone().addScaledVector(rRight, s);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 2.05, 6), timberMat);
      post.position.set(pPos.x, pPos.y + 0.45, pPos.z);
      post.castShadow = true;
      ropeGroup.add(post);
    }
  }
  const plankCount = 15;
  const sagDepth = 0.34;
  const ropeCurveL = [], ropeCurveR = [];
  for (let i = 0; i <= plankCount; i++) {
    const t = i / plankCount;
    const p = rStart.clone().lerp(rEnd, t);
    p.y -= Math.sin(t * Math.PI) * sagDepth;
    const plank = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.1, 0.36), deckWoodMat);
    plank.position.copy(p);
    plank.rotation.y = rYaw;
    plank.castShadow = true;
    plank.receiveShadow = true;
    ropeGroup.add(plank);
    ropeCurveL.push(p.clone().addScaledVector(rRight, -0.88).add(new THREE.Vector3(0, 0.98, 0)));
    ropeCurveR.push(p.clone().addScaledVector(rRight, 0.88).add(new THREE.Vector3(0, 0.98, 0)));
    if (i % 3 === 0) {
      for (const s of [-0.88, 0.88]) {
        const tie = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.98, 4), ropeMat);
        tie.position.copy(p).addScaledVector(rRight, s).add(new THREE.Vector3(0, 0.49, 0));
        ropeGroup.add(tie);
      }
    }
  }
  for (const pts of [ropeCurveL, ropeCurveR]) {
    ropeGroup.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 22, 0.045, 5, false), ropeMat));
  }
  group.add(ropeGroup);
  // Collidable deck segments matching the gentle catenary curve!
  const ropeLen = rStart.distanceTo(rEnd);
  for (let i = 0; i < 6; i++) {
    const t = (i + 0.5) / 6;
    const p = rStart.clone().lerp(rEnd, t);
    p.y -= Math.sin(t * Math.PI) * sagDepth;
    deckBoxes.push({
      pos: p,
      half: new THREE.Vector3(0.92, 0.12, ropeLen / 12 + 0.16),
      rotation: new THREE.Euler(0, rYaw, 0),
    });
  }

  // =========================================================
  // 6. NORTH BELL-ARCH OUTPOST (with swinging wind-bell + solid columns)
  // =========================================================
  const northOff = islandOffsets.north;
  const bellArch = new THREE.Group();
  bellArch.position.set(northOff.x, northOff.y + 1.92, northOff.z - 0.25);
  const bPlinth = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.65, 2.0), stoneMat);
  bPlinth.position.y = 0.12;
  bPlinth.receiveShadow = true;
  bellArch.add(bPlinth);
  for (const s of [-1.42, 1.42]) {
    const col = new THREE.Mesh(new THREE.BoxGeometry(0.78, 3.85, 0.78), darkStoneMat);
    col.position.set(s, 2.05, 0);
    col.castShadow = true;
    bellArch.add(col);
    solidCylinders.push({ pos: new THREE.Vector3(bellArch.position.x + s, bellArch.position.y + 2.05, bellArch.position.z), radius: 0.45, halfHeight: 1.9 });
  }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(4.15, 0.56, 1.15), stoneMat);
  lintel.position.y = 4.05;
  bellArch.add(lintel);
  // Handcrafted gabled shingle roof with dark timber fascia, ridge beam & brass end caps!
  for (const side of [-1, 1]) {
    const slope = new THREE.Mesh(new THREE.BoxGeometry(5.15, 0.16, 1.38), roofMat);
    slope.position.set(0, 4.72, side * 0.52);
    slope.rotation.x = side * 0.42;
    slope.castShadow = true;
    slope.receiveShadow = true;
    bellArch.add(slope);
    const eaveTrim = new THREE.Mesh(new THREE.BoxGeometry(5.22, 0.1, 0.12), timberMat);
    eaveTrim.position.set(0, 4.46, side * 1.14);
    bellArch.add(eaveTrim);
  }
  const ridgeBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 5.36, 8), darkStoneMat);
  ridgeBeam.rotation.z = Math.PI * 0.5;
  ridgeBeam.position.set(0, 5.02, 0);
  ridgeBeam.castShadow = true;
  bellArch.add(ridgeBeam);
  for (const s of [-2.68, 2.68]) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 6), brassMat);
    cap.position.set(s, 5.02, 0);
    bellArch.add(cap);
  }

  const bellPivot = new THREE.Group();
  bellPivot.position.set(0, 3.78, 0);
  const bellChain = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.88, 6), brassMat);
  bellChain.position.y = -0.44;
  bellPivot.add(bellChain);
  const bellBody = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.46, 0.75, 10), brassMat);
  bellBody.position.y = -1.18;
  bellPivot.add(bellBody);
  const bellRim = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.045, 6, 12), brassMat);
  bellRim.rotation.x = Math.PI * 0.5;
  bellRim.position.y = -1.52;
  bellPivot.add(bellRim);
  bellArch.add(bellPivot);
  group.add(bellArch);

  // =========================================================
  // 6b. NORTH BELL-ARCH SKYBRIDGE (connects Main Island North Rim -> Bell-Arch Outpost!)
  // =========================================================
  // Anchor North Skybridge cleanly on the open east meadow (far from the springhead & waterfall!)
  // Gentle rise (~0.95m) gives a picturesque, comfortably walkable ~15 deg arch across the gap!
  const nMainAng = Math.atan2(-19.5, 11.8);
  const nMainR = getMainIslandRadiusAt(nMainAng) - 1.25;
  const nStartX = Math.cos(nMainAng) * nMainR;
  const nStartZ = Math.sin(nMainAng) * nMainR;
  const nStart = new THREE.Vector3(nStartX, sampleMainTopHeight(nStartX, nStartZ) - 0.02, nStartZ);

  const nEndAng = Math.atan2(nStartZ - northOff.z, (nStartX + 1.6) - northOff.x);
  const nEndR = northRadiusAt(nEndAng) - 1.5;
  const nEndLX = Math.cos(nEndAng) * nEndR;
  const nEndLZ = Math.sin(nEndAng) * nEndR;
  const nEnd = new THREE.Vector3(
    northOff.x + nEndLX,
    northOff.y + sampleNorthTopHeight(nEndLX, nEndLZ) + 0.02,
    northOff.z + nEndLZ
  );

  const { group: northBridgeGroup, deckCurve: northDeckCurve, yaw: northYaw } = buildSpanArchConnector({
    start: nStart,
    end: nEnd,
    rise: 0.95,
    deckWidth: 2.2,
    deckThickness: 0.34,
    deckSegs: 28,
    ribCrownOffset: 0.12,
    ribEndDrop: 0.52,
    ribRadius: 0.24,
    pierHeight: 2.0,
    stoneMat,
    darkStoneMat,
    onMidpoint: ({ group: bg, midPt, right, deckWidth }) => {
      for (const side of [-1, 1]) {
        const bp = midPt.clone().addScaledVector(right, side * (deckWidth * 0.5 - 0.08));
        addBridgeLanternStandard(bg, bp, right, side, timberMat, darkStoneMat, brassMat, lanternMat);
      }
    },
  });
  group.add(northBridgeGroup);
  const northLen = northDeckCurve.getLength();
  for (let i = 0; i < 16; i++) {
    const t = (i + 0.5) / 16;
    const p = northDeckCurve.getPointAt(t);
    const tg = northDeckCurve.getTangentAt(t);
    const slope = Math.atan2(tg.y, Math.hypot(tg.x, tg.z));
    deckBoxes.push({
      pos: p,
      half: new THREE.Vector3(1.12, 0.16, northLen / 32 + 0.14),
      rotation: new THREE.Euler(-slope, northYaw, 0, 'YXZ'),
    });
  }

  // Sculpted stone garden lanterns (Tōrō) framing walkways, bridges, campfire & shrines!
  const toroSpots = [
    [bStartX - 1.2, 2.8, sampleMainTopHeight(bStartX - 1.2, 2.8)],
    [nStartX + 1.8, nStartZ + 1.2, sampleMainTopHeight(nStartX + 1.8, nStartZ + 1.2)],
    [9.8, 9.2, sampleMainTopHeight(9.8, 9.2)],
    [shrineOffset.x - 3.6, shrineOffset.z + 2.6, shrineOffset.y + 2.05],
    [northOff.x - 2.9, northOff.z + 1.8, northOff.y + 1.96],
  ];
  for (const [tx, tz, ty] of toroSpots) {
    makeStoneToroLantern(tx, tz, ty, stoneMat, darkStoneMat, lanternMat, group);
  }

  // =========================================================
  // 7. SOUTH-EAST VERMILION TORII SKY-GATE
  // =========================================================
  const seOff = islandOffsets.southEast;
  const torii = new THREE.Group();
  torii.position.set(seOff.x, seOff.y + 1.42, seOff.z);
  torii.rotation.y = -0.58;
  for (const s of [-1.25, 1.25]) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, 3.55, 8), vermilionMat);
    col.position.set(s, 1.72, 0);
    col.castShadow = true;
    torii.add(col);
    const shoe = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.25, 0.34, 8), darkStoneMat);
    shoe.position.set(s, 0.15, 0);
    torii.add(shoe);
  }
  const nuki = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.2, 0.18), vermilionMat);
  nuki.position.y = 2.75;
  torii.add(nuki);
  const kasagi = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.26, 0.34), vermilionMat);
  kasagi.position.y = 3.45;
  torii.add(kasagi);
  const capStrip = new THREE.Mesh(new THREE.BoxGeometry(4.24, 0.1, 0.42), darkStoneMat);
  capStrip.position.y = 3.62;
  torii.add(capStrip);
  makeLantern(0, 2.68, 0, lanternMat, brassMat, torii);
  group.add(torii);

  // =========================================================
  // 8. LOWER STREAM TIMBER FOOTBRIDGE (with walkable deck collider!)
  // =========================================================
  const footBridge = new THREE.Group();
  const fz = 13.8;
  const fx = streamCenterX(fz);
  footBridge.position.set(fx, 1.92, fz);
  footBridge.rotation.y = -0.15;
  for (let i = -5; i <= 5; i++) {
    const t = i / 5;
    const pl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.09, 1.55), deckWoodMat);
    pl.position.set(i * 0.36, Math.cos(t * Math.PI * 0.5) * 0.26, 0);
    pl.rotation.z = -t * 0.16;
    pl.castShadow = true;
    pl.receiveShadow = true;
    footBridge.add(pl);
  }
  for (const s of [-0.72, 0.72]) {
    const railPts = [];
    for (let i = -5; i <= 5; i++) {
      const t = i / 5;
      railPts.push(new THREE.Vector3(i * 0.36, Math.cos(t * Math.PI * 0.5) * 0.26 + 0.68, s));
    }
    footBridge.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPts), 14, 0.04, 5, false), timberMat));
    for (const px of [-1.65, 0, 1.65]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.78, 6), timberMat);
      post.position.set(px, 0.42, s);
      footBridge.add(post);
    }
  }
  group.add(footBridge);
  deckBoxes.push({
    pos: new THREE.Vector3(fx, 2.08, fz),
    half: new THREE.Vector3(2.1, 0.14, 0.85),
    rotation: new THREE.Euler(0, -0.15, 0),
  });

  // =========================================================
  // 9. CAMPFIRE CLEARING & SPLIT-LOG BENCH
  // =========================================================
  const cfX = 8.2, cfZ = 7.8;
  const cfY = sampleMainTopHeight(cfX, cfZ);
  const campfireGroup = new THREE.Group();
  campfireGroup.position.set(cfX, cfY + 0.02, cfZ);
  repeatArc({ radius: 0.52, count: 10, closed: true }, (i, { x, z }) => {
    const stone = new THREE.Mesh(new THREE.DodecahedronGeometry(0.13 + (i % 2) * 0.03, 0), darkStoneMat);
    stone.position.set(x, 0.07, z);
    stone.scale.set(1.2, 0.72, 1.0);
    campfireGroup.add(stone);
  });
  const charTipMat = new THREE.MeshStandardMaterial({ color: 0x1e1612, roughness: 0.96 });
  for (let i = 0; i < 3; i++) {
    const log = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.068, 0.64, 6), timberMat);
    log.position.y = 0.12;
    log.rotation.z = 1.15;
    log.rotation.y = (i / 3) * Math.PI * 2;
    log.castShadow = true;
    campfireGroup.add(log);
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.052, 0.18, 6), charTipMat);
    tip.position.set(Math.cos((i / 3) * Math.PI * 2) * 0.18, 0.16, -Math.sin((i / 3) * Math.PI * 2) * 0.18);
    tip.rotation.z = 1.15;
    tip.rotation.y = (i / 3) * Math.PI * 2;
    campfireGroup.add(tip);
  }
  // Grounded rustic split-log camp bench with two sturdy stump legs buried into the earth!
  const benchGroup = new THREE.Group();
  benchGroup.position.set(1.25, 0.0, 0.38);
  benchGroup.rotation.y = -1.2;
  const benchSeat = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.12, 0.42), deckWoodMat);
  benchSeat.position.y = 0.36;
  benchSeat.castShadow = true;
  benchSeat.receiveShadow = true;
  benchGroup.add(benchSeat);
  for (const lx of [-0.54, 0.54]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.42, 7), timberMat);
    leg.position.set(lx, 0.16, 0);
    leg.castShadow = true;
    leg.receiveShadow = true;
    benchGroup.add(leg);
  }
  campfireGroup.add(benchGroup);
  group.add(campfireGroup);
  const campfireLight = new THREE.PointLight(0xff8433, 2.8, 12, 1.6);
  campfireLight.position.set(cfX, cfY + 0.75, cfZ);
  group.add(campfireLight);
  const campfireWorldPos = new THREE.Vector3(cfX, cfY + 0.25, cfZ);

  // =========================================================
  // 10. Stepping stone slab pavers following the 2x main promenade
  // =========================================================
  const pathPts = [
    [-6.2, -2.5], [-3.8, 0.2], [-1.0, 1.7], [1.8, 2.8], [4.6, 3.0],
    [7.4, 2.9], [10.4, 2.4], [13.4, 2.0], [16.4, 1.6], [19.2, 1.3],
    [-9.4, -1.9], [-12.2, -0.6], [-15.2, 0.7], [-18.2, 1.8], [-20.8, 2.1],
  ];
  for (let i = 0; i < pathPts.length; i++) {
    const [px, pz] = pathPts[i];
    const py = sampleMainTopHeight(px, pz);
    if (py < 1.82) continue;
    const slab = new THREE.Mesh(new THREE.CylinderGeometry(0.45 + (i % 2) * 0.08, 0.5, 0.1, 7), stoneMat);
    slab.scale.set(1.2, 1, 0.85);
    slab.position.set(px, py + 0.02, pz);
    slab.rotation.y = i * 0.7;
    slab.receiveShadow = true;
    group.add(slab);
  }

  // #14 Darken the Corners: subtle radial contact AO shadow decals anchoring landmarks so nothing looks floaty!
  const aoCanvas = document.createElement('canvas');
  aoCanvas.width = 128; aoCanvas.height = 128;
  const aoCtx = aoCanvas.getContext('2d');
  const aoG = aoCtx.createRadialGradient(64, 64, 10, 64, 64, 62);
  aoG.addColorStop(0.0, 'rgba(14, 11, 8, 0.56)');
  aoG.addColorStop(0.55, 'rgba(16, 13, 10, 0.30)');
  aoG.addColorStop(1.0, 'rgba(16, 13, 10, 0.0)');
  aoCtx.fillStyle = aoG;
  aoCtx.fillRect(0, 0, 128, 128);
  const aoTex = new THREE.CanvasTexture(aoCanvas);
  const aoGeo = new THREE.PlaneGeometry(1, 1);
  aoGeo.rotateX(-Math.PI * 0.5);
  const aoMat = new THREE.MeshBasicMaterial({
    map: aoTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  function addContactAO(x, y, z, r) {
    const disc = new THREE.Mesh(aoGeo, aoMat);
    disc.position.set(x, y + 0.035, z);
    disc.scale.set(r * 2, 1, r * 2);
    group.add(disc);
  }
  addContactAO(PAVILION_POS.x, sampleMainTopHeight(PAVILION_POS.x, PAVILION_POS.z), PAVILION_POS.z, 3.85);
  if (shrineOffset) addContactAO(shrineOffset.x, shrineOffset.y, shrineOffset.z, 4.4);
  if (islandOffsets?.west) {
    addContactAO(islandOffsets.west.x, islandOffsets.west.y + sampleWestTopHeight(0, 0), islandOffsets.west.z, 3.4);
  }
  if (islandOffsets?.north) {
    addContactAO(islandOffsets.north.x, islandOffsets.north.y + sampleNorthTopHeight(0, 0), islandOffsets.north.z, 3.1);
  }

  return {
    group,
    windmillBlades,
    beaconCrystal,
    beaconHalo,
    porchLight,
    beaconLight,
    gazeboLight,
    campfireLight,
    bellPivot,
    skySkiff,
    skySkiffBaseY: jy + 0.55,
    skySkiffPos: skySkiff.position.clone(),
    chimneyWorldPos,
    campfireWorldPos,
    lanternMat,
    crystalMat,
    deckBoxes,
    solidCylinders,
    walkableBridges: [
      { name: 'eastBridge', curve: eastDeckCurve, fromIsland: 'main', toIsland: 'east', halfWidth: 0.92, surfaceOffset: 0.17 },
      {
        name: 'westBridge',
        curve: new THREE.CatmullRomCurve3(
          Array.from({ length: 17 }, (_, i) => {
            const t = i / 16;
            const p = rStart.clone().lerp(rEnd, t);
            p.y -= Math.sin(t * Math.PI) * sagDepth;
            return p;
          })
        ),
        fromIsland: 'main',
        toIsland: 'west',
        halfWidth: 0.78,
        surfaceOffset: 0.06,
      },
      { name: 'northBridge', curve: northDeckCurve, fromIsland: 'main', toIsland: 'north', halfWidth: 0.92, surfaceOffset: 0.17 },
      {
        name: 'footBridge',
        curve: new THREE.CatmullRomCurve3(
          Array.from({ length: 13 }, (_, i) => {
            const u = i / 12;
            const t = u * 2 - 1; // -1 .. 1
            const lx = t * 1.95;
            const ly = Math.cos(t * Math.PI * 0.5) * 0.26;
            return new THREE.Vector3(
              fx + Math.cos(-0.15) * lx,
              1.92 + ly,
              fz - Math.sin(-0.15) * lx
            );
          })
        ),
        fromIsland: 'main',
        toIsland: 'main',
        halfWidth: 0.68,
        surfaceOffset: 0.08,
      },
    ],
  };
}
