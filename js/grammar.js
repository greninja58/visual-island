import * as THREE from 'three';

// =========================================================
// Lightweight Geometry Grammar Module
//   1. CGA-lite architectural operators: groundedBaseY, splitY, repeatArc
//   2. Constraint-aware Span / Arch Connector Grammar: buildSpanArchConnector
//   3. Parametric L-System turtle evaluator: runParametricLSystem
// =========================================================

export const GOLDEN_ANGLE = 2.3999632; // 137.508 deg phyllotaxis

// Safe grounding: sink base strictly below the minimum terrain height around a circular footprint
export function groundedBaseY(cx, cz, footprintRadius, heightFn, embed = 0.14, samples = 8) {
  let minY = heightFn(cx, cz);
  for (let i = 0; i < samples; i++) {
    const a = (i / samples) * Math.PI * 2;
    const hy = heightFn(cx + Math.cos(a) * footprintRadius, cz + Math.sin(a) * footprintRadius);
    if (hy < minY) minY = hy;
  }
  return minY - embed;
}

// CGA-lite vertical split operator: partitions [baseY, baseY + sum(heights)] into named/indexed scopes
export function splitY(baseY, heights, ruleFn) {
  let y = baseY;
  heights.forEach((h, i) => {
    ruleFn(i, { y0: y, y1: y + h, yc: y + h * 0.5, h });
    y += h;
  });
  return y;
}

// CGA-lite radial/arc repeat operator for posts, braces, obelisks, windows, and sail arms
export function repeatArc({ radius, startAngle = 0, arcSpan = Math.PI * 2, count, closed = false }, ruleFn) {
  const denom = closed ? count : Math.max(1, count - 1);
  for (let i = 0; i < count; i++) {
    const t = i / denom;
    const angle = startAngle + t * arcSpan;
    ruleFn(i, {
      angle,
      t,
      x: Math.sin(angle) * radius,
      z: Math.cos(angle) * radius,
    });
  }
}

// Constraint-aware span connector grammar:
//   SpanConnector(A, B, rise, deckWidth) ->
//     Abutment(A) + Abutment(B) + DeckSegs(YXZ slope-aligned)
//     + Parapets + EnclosedSupportRibs(terminate inside piers) + Fixture(t=0.5)
export function buildSpanArchConnector({
  start,
  end,
  rise = 1.05,
  deckWidth = 1.56,
  deckThickness = 0.34,
  deckSegs = 26,
  ribCrownOffset = 0.1,
  ribEndDrop = 0.38,
  ribRadius = 0.22,
  pierHeight = 1.35,
  stoneMat,
  darkStoneMat,
  onMidpoint,
}) {
  const group = new THREE.Group();
  const horiz = end.clone().sub(start);
  const yaw = Math.atan2(horiz.x, horiz.z);
  const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));

  // Build deck Catmull-Rom curve
  const deckPts = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const p = start.clone().lerp(end, t);
    p.y += Math.sin(t * Math.PI) * rise;
    deckPts.push(p);
  }
  const deckCurve = new THREE.CatmullRomCurve3(deckPts);
  const segLen = deckCurve.getLength() / deckSegs;

  // Build single seamless watertight curved stone deck & parapet ribbons (zero z-fighting slab seams!)
  function addRibbonBox(width, height, yOffset, sideOffset, mat, uvScaleU = 1.0, uvScaleV = 0.5) {
    const segs = deckSegs;
    const pos = [], uvs = [], idx = [];
    const totalLen = deckCurve.getLength();
    // 4-corner cross-section closed cleanly around perimeter: TL, TR, BR, BL
    const hw = width * 0.5;
    const hh = height * 0.5;
    const ring = [
      [-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh],
    ];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const p = deckCurve.getPointAt(t);
      const tang = deckCurve.getTangentAt(t).normalize();
      const up = new THREE.Vector3().crossVectors(tang, right).normalize();
      if (up.y < 0) up.negate();
      for (let k = 0; k <= 4; k++) {
        const [rx, ry] = ring[k % 4];
        const vx = p.x + right.x * (rx + sideOffset) + up.x * (ry + yOffset);
        const vy = p.y + right.y * (rx + sideOffset) + up.y * (ry + yOffset);
        const vz = p.z + right.z * (rx + sideOffset) + up.z * (ry + yOffset);
        pos.push(vx, vy, vz);
        uvs.push((k / 4) * uvScaleU, t * totalLen * uvScaleV);
      }
    }
    const stride = 5;
    for (let i = 0; i < segs; i++) {
      for (let k = 0; k < 4; k++) {
        const a = i * stride + k;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  addRibbonBox(deckWidth, deckThickness, 0.0, 0.0, stoneMat, 1.4, 0.42);
  for (const side of [-1, 1]) {
    addRibbonBox(0.18, 0.36, 0.32, side * (deckWidth * 0.5 - 0.08), darkStoneMat, 0.8, 0.45);
    // Decorative stone coping cap along the parapet wall
    addRibbonBox(0.24, 0.08, 0.52, side * (deckWidth * 0.5 - 0.08), stoneMat, 0.9, 0.45);
  }

  // Structural constraint: clamp rib end drop strictly inside abutment pier height
  const safeEndDrop = Math.min(ribEndDrop, pierHeight * 0.65);
  const archPts = [];
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const p = start.clone().lerp(end, t);
    p.y += Math.sin(t * Math.PI) * (rise + ribCrownOffset) - safeEndDrop;
    archPts.push(p);
  }
  const archCurve = new THREE.CatmullRomCurve3(archPts);
  const ribOffset = deckWidth * 0.5 - 0.24;
  for (const side of [-ribOffset, ribOffset]) {
    const rib = new THREE.Mesh(new THREE.TubeGeometry(archCurve, 28, ribRadius, 8, false), darkStoneMat);
    rib.position.addScaledVector(right, side);
    rib.castShadow = true;
    rib.receiveShadow = true;
    group.add(rib);
  }

  // Grounded abutment piers enclosing both socket ends and rib terminations (top sits flush beneath deck!)
  for (const pt of [start, end]) {
    const pier = new THREE.Mesh(
      new THREE.BoxGeometry(deckWidth + 0.2, pierHeight, 1.15),
      darkStoneMat
    );
    pier.position.set(pt.x, pt.y - pierHeight * 0.5 - 0.04, pt.z);
    pier.rotation.y = yaw;
    pier.castShadow = true;
    pier.receiveShadow = true;
    group.add(pier);
  }

  if (onMidpoint) {
    onMidpoint({
      group,
      midPt: deckCurve.getPointAt(0.5),
      right,
      yaw,
      deckWidth,
    });
  }

  return { group, deckCurve, right, yaw };
}

// Parametric L-System turtle evaluator for deterministic organic trees.
// Axiom: B(len, r, depth=0)
//   R1 (d < maxDepth): emit curved tapered segment + push k phyllotaxis child states (Murray's Law radius)
//   R2 (d == maxDepth): emit curved tapered segment + terminal canopy node
export function runParametricLSystem({
  rng,
  axiomLength,
  axiomRadius,
  maxDepth,
  spread,
  droop,
  onSegment,
  onTerminal,
}) {
  const stack = [
    {
      start: new THREE.Vector3(0, -0.18, 0),
      dir: new THREE.Vector3((rng() - 0.5) * 0.2, 1, (rng() - 0.5) * 0.2).normalize(),
      length: axiomLength,
      radius: axiomRadius,
      depth: 0,
    },
  ];

  while (stack.length > 0) {
    const node = stack.pop();
    const { start, dir, length, radius, depth } = node;
    const segs = depth <= 1 ? 5 : 3;
    const pts = [start.clone()];
    let cur = start.clone();
    let d = dir.clone().normalize();
    const stepLen = length / segs;

    for (let s = 1; s <= segs; s++) {
      const trop = depth === 0 ? 0.14 : depth <= 2 ? droop : 0.12;
      d.y += trop * 0.35;
      d.x += (rng() - 0.5) * 0.2;
      d.z += (rng() - 0.5) * 0.2;
      d.normalize();
      cur = cur.clone().addScaledVector(d, stepLen);
      pts.push(cur.clone());
    }

    const rTop = radius * (depth === maxDepth ? 0.42 : 0.72);
    const curve = new THREE.CatmullRomCurve3(pts);
    onSegment({ curve, rBot: radius, rTop, depth });

    if (depth >= maxDepth) {
      onTerminal({ pos: cur.clone(), depth });
      continue;
    }

    if (depth >= maxDepth - 1) {
      onTerminal({ pos: curve.getPointAt(0.75), depth });
      onTerminal({ pos: cur.clone(), depth });
    }

    // Production Rule R1: Murray's Law radius conservation + 137.5° golden-angle phyllotaxis
    const children = depth === 0 ? 3 : 2 + (rng() > 0.5 ? 1 : 0);
    const childRadius = radius * Math.pow(children, -1 / 2.2) * (0.94 + rng() * 0.14);
    const baseAz = rng() * Math.PI * 2;

    for (let c = 0; c < children; c++) {
      const az = baseAz + c * GOLDEN_ANGLE + (rng() - 0.5) * 0.45;
      const tilt = spread * (0.68 + rng() * 0.52);
      const axis = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
      const childDir = d.clone().applyAxisAngle(axis, tilt).normalize();
      childDir.y = Math.max(childDir.y, depth === 0 ? 0.45 : 0.12);
      childDir.normalize();

      const spawnT = depth === 0 ? 0.72 + c * 0.11 : 0.86 + rng() * 0.14;
      stack.push({
        start: curve.getPointAt(Math.min(1, spawnT)),
        dir: childDir,
        length: length * (0.66 + rng() * 0.16),
        radius: childRadius,
        depth: depth + 1,
      });
    }
  }
}
