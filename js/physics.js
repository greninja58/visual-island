import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Full Rapier3D WASM physics engine in island-local space:
//   - Static trimesh colliders for all 5 islands + walkable stepping stones
//   - Static box colliders for all bridges, rope skybridge, footbridge, jetty, shrine dais, gazebo floor
//   - Static cylinder colliders for windmill tower, tree trunks, columns, pillars
//   - Static ball colliders for scattered boulders
//   - Camera raycast anti-clipping solver (constrainCamera)
//   - Walkable first-person exploration controller (Walk Mode with gravity & jumping!)
//   - Dynamic props (crates, barrels, glowing orbs, boulders) + click-to-toss + wind gust + low-G float

export async function createPhysicsWorld({
  parentGroup,
  colliderMeshes,
  deckBoxes = [],
  solidCylinders = [],
  obstacleColliders = [],
  islandOffsets,
  sampleMainTopHeight,
  onStatus,
  onImpact,
  onRemoveBody,
}) {
  let RAPIER;
  try {
    const mod = await import('@dimforge/rapier3d-compat');
    RAPIER = mod.default ?? mod;
    await RAPIER.init();
  } catch (err) {
    console.warn('Rapier3D failed to load from CDN; continuing without rigid-body physics.', err);
    if (onStatus) onStatus('Offline');
    return null;
  }

  const world = new RAPIER.World({ x: 0.0, y: -14.5, z: 0.0 });
  const staticHandles = new Set();
  const terrainHandles = new Set();
  const handleKind = new Map();
  const staticColliders = [];

  function addStaticCollider(colDesc, rbDesc = RAPIER.RigidBodyDesc.fixed(), isTerrain = false, kind = 'static') {
    const rb = world.createRigidBody(rbDesc);
    const col = world.createCollider(colDesc, rb);
    staticHandles.add(col.handle);
    if (isTerrain) terrainHandles.add(col.handle);
    handleKind.set(col.handle, kind);
    staticColliders.push(col);
    return { rb, col };
  }

  // 1. Static trimesh colliders for all sculpted island meshes + stepping stones
  for (const mesh of colliderMeshes) {
    if (!mesh || !mesh.geometry) continue;
    const posAttr = mesh.geometry.attributes.position;
    if (!posAttr) continue;
    const verts = new Float32Array(posAttr.array.length);
    for (let i = 0; i < posAttr.count; i++) {
      verts[i * 3] = posAttr.getX(i) + mesh.position.x;
      verts[i * 3 + 1] = posAttr.getY(i) + mesh.position.y;
      verts[i * 3 + 2] = posAttr.getZ(i) + mesh.position.z;
    }
    const indices = mesh.geometry.index
      ? new Uint32Array(mesh.geometry.index.array)
      : Uint32Array.from({ length: posAttr.count }, (_, i) => i);
    addStaticCollider(RAPIER.ColliderDesc.trimesh(verts, indices).setFriction(0.75).setRestitution(0.18), RAPIER.RigidBodyDesc.fixed(), true, 'terrain');
  }

  // 2. Static oriented box colliders for all bridges, rope skybridge, jetty, footbridge, gazebo, dais
  for (const box of deckBoxes) {
    const q = new THREE.Quaternion().setFromEuler(box.rotation ?? new THREE.Euler(0, 0, 0));
    addStaticCollider(
      RAPIER.ColliderDesc.cuboid(box.half.x, box.half.y, box.half.z).setFriction(0.78).setRestitution(0.15),
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(box.pos.x, box.pos.y, box.pos.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
      false,
      'deck'
    );
  }

  // 3. Static cylinders for Windmill tower, tree trunks, shrine pillars, gazebo columns, bell-arch piers
  for (const cyl of solidCylinders) {
    addStaticCollider(
      RAPIER.ColliderDesc.cylinder(cyl.halfHeight, cyl.radius).setFriction(0.6).setRestitution(0.2),
      RAPIER.RigidBodyDesc.fixed().setTranslation(cyl.pos.x, cyl.pos.y, cyl.pos.z),
      false,
      'cylinder'
    );
  }

  // 4. Static spheres for scattered boulders
  for (const b of obstacleColliders) {
    addStaticCollider(
      RAPIER.ColliderDesc.ball(b.radius).setFriction(0.72).setRestitution(0.22),
      RAPIER.RigidBodyDesc.fixed().setTranslation(b.pos.x, b.pos.y, b.pos.z),
      false,
      'boulder'
    );
  }

  // Shared PBR materials for dynamic interactive props
  const woodCrateMat = new THREE.MeshStandardMaterial({ color: 0x8d6139, roughness: 0.82, metalness: 0.04 });
  const barrelMat = new THREE.MeshStandardMaterial({ color: 0x6b4528, roughness: 0.78, metalness: 0.08 });
  const brassBandMat = new THREE.MeshStandardMaterial({ color: 0xc29346, roughness: 0.35, metalness: 0.82 });
  const rockPropMat = new THREE.MeshStandardMaterial({ color: 0x6b6358, roughness: 0.88, metalness: 0.04 });
  // Handcrafted glass-encased mineral orbs (realistic Fresnel glass shell + soft faceted core + brass bands, zero flat neon!)
  const orbCoreColors = [
    { albedo: 0x4ca6b8, emissive: 0x2c7d91 }, // soft seafoam aquamarine
    { albedo: 0xd99b43, emissive: 0xb0681f }, // warm honey amber
    { albedo: 0xc27082, emissive: 0x8a3d52 }, // muted rose quartz
  ];
  const orbGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0xeef6fa,
    roughness: 0.07,
    metalness: 0.0,
    transparent: true,
    opacity: 0.34,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    ior: 1.48,
    envMapIntensity: 1.35,
  });
  const orbCoreMats = orbCoreColors.map(
    (c) =>
      new THREE.MeshStandardMaterial({
        color: c.albedo,
        emissive: c.emissive,
        emissiveIntensity: 0.68,
        roughness: 0.32,
        metalness: 0.18,
      })
  );

  const propGroup = new THREE.Group();
  parentGroup.add(propGroup);

  const bodies = [];
  const meshToBody = new Map();
  let orbIdx = 0;

  function registerBody(mesh, rb, spawnPos, kind) {
    propGroup.add(mesh);
    const entry = {
      mesh,
      rb,
      spawnPos: spawnPos.clone(),
      kind,
      prevVel: new THREE.Vector3(0, 0, 0),
      lastImpactTime: 0,
    };
    bodies.push(entry);
    meshToBody.set(mesh, entry);
    mesh.traverse((child) => {
      if (child.isMesh) meshToBody.set(child, entry);
    });
    if (onStatus) onStatus(`${bodies.length} bodies · ${staticHandles.size} colliders`);
    return entry;
  }

  // Procedural wood-plank crate texture (distinct planks, grain streaks, edge bevel AO)
  function makeCratePlankTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#996b42';
    ctx.fillRect(0, 0, size, size);
    const planks = 4;
    const ph = size / planks;
    for (let p = 0; p < planks; p++) {
      const shade = 0.86 + ((p * 37) % 10) * 0.025;
      ctx.fillStyle = `rgb(${Math.floor(158 * shade)},${Math.floor(110 * shade)},${Math.floor(68 * shade)})`;
      ctx.fillRect(0, p * ph + 2, size, ph - 4);
      // Wood grain streaks
      ctx.fillStyle = 'rgba(72, 44, 22, 0.16)';
      for (let g = 0; g < 8; g++) {
        ctx.fillRect(0, p * ph + 5 + g * (ph / 9), size, 1.5);
      }
      // Plank seam groove
      ctx.fillStyle = '#3b2414';
      ctx.fillRect(0, p * ph, size, 3);
      // #20 Subtle top chamfer highlight on each plank
      ctx.fillStyle = 'rgba(255, 224, 184, 0.14)';
      ctx.fillRect(0, p * ph + 3, size, 2);
    }
    // #8 Nothing Is Clean: subtle bottom damp grime & weathering gradient
    const gBot = ctx.createLinearGradient(0, size * 0.58, 0, size);
    gBot.addColorStop(0, 'rgba(34, 24, 14, 0)');
    gBot.addColorStop(1, 'rgba(26, 18, 10, 0.36)');
    ctx.fillStyle = gBot;
    ctx.fillRect(0, size * 0.58, size, size * 0.42);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  const cratePlankMat = new THREE.MeshStandardMaterial({
    map: makeCratePlankTexture(),
    roughness: 0.84,
    metalness: 0.03,
  });
  const crateFrameMat = new THREE.MeshStandardMaterial({ color: 0x614025, roughness: 0.82, metalness: 0.05 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x363432, roughness: 0.45, metalness: 0.78 });

  function makeCrateMesh(s) {
    const g = new THREE.Group();
    // #20 Round Every Edge: 2.5–3.5% beveled chamfers so every crate edge catches rim highlights!
    const core = new THREE.Mesh(new RoundedBoxGeometry(s * 0.9, s * 0.9, s * 0.9, 2, s * 0.025), cratePlankMat);
    core.castShadow = true;
    core.receiveShadow = true;
    g.add(core);

    const t = s * 0.095;
    const h = s * 0.5 - t * 0.5;
    // 12 beveled outer structural timber frame rails along every box edge
    const railH = new RoundedBoxGeometry(s, t, t, 2, t * 0.22);
    const railV = new RoundedBoxGeometry(t, s, t, 2, t * 0.22);
    const railD = new RoundedBoxGeometry(t, t, s, 2, t * 0.22);
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const m = new THREE.Mesh(railH, crateFrameMat);
        m.position.set(0, sy * h, sz * h);
        m.castShadow = true;
        g.add(m);
      }
    }
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const m = new THREE.Mesh(railV, crateFrameMat);
        m.position.set(sx * h, 0, sz * h);
        m.castShadow = true;
        g.add(m);
      }
    }
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const m = new THREE.Mesh(railD, crateFrameMat);
        m.position.set(sx * h, sy * h, 0);
        m.castShadow = true;
        g.add(m);
      }
    }
    // Diagonal Z-braces across all 4 vertical side faces (beveled edges!)
    const braceLen = s * 1.12;
    const braceGeo = new RoundedBoxGeometry(braceLen, t * 0.72, t * 0.55, 1, t * 0.14);
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const brace = new THREE.Mesh(braceGeo, crateFrameMat);
      brace.position.set(Math.sin(a) * (h - 0.005), 0, Math.cos(a) * (h - 0.005));
      brace.rotation.y = a;
      brace.rotation.z = Math.PI * 0.25;
      g.add(brace);
    }
    // Forged dark-iron chamfered corner rivet brackets on all 8 corners
    const rivetGeo = new RoundedBoxGeometry(t * 1.12, t * 1.12, t * 1.12, 2, t * 0.24);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const cap = new THREE.Mesh(rivetGeo, ironMat);
          cap.position.set(sx * h, sy * h, sz * h);
          g.add(cap);
        }
      }
    }
    return g;
  }

  function makeBarrelMesh(r, h) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.92, r * 0.88, h, 12), barrelMat);
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);
    // Recessed circular top & bottom plank lids so barrels look solid and crafted up close!
    const lidMat = new THREE.MeshStandardMaterial({ color: 0x5c3c22, roughness: 0.88, metalness: 0.04 });
    const lidTop = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.84, r * 0.84, 0.04, 12), lidMat);
    lidTop.position.y = h * 0.49;
    g.add(lidTop);
    const rimTop = new THREE.Mesh(new THREE.TorusGeometry(r * 0.89, 0.025, 5, 14), barrelMat);
    rimTop.rotation.x = Math.PI * 0.5;
    rimTop.position.y = h * 0.49;
    g.add(rimTop);
    for (const yy of [-h * 0.28, h * 0.28]) {
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(r * 0.92, 0.022, 5, 14), brassBandMat);
      hoop.rotation.x = Math.PI * 0.5;
      hoop.position.y = yy;
      g.add(hoop);
    }
    return g;
  }

  function spawnCrate(x, y, z, size = 0.62) {
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinearDamping(0.18).setAngularDamping(0.24));
    world.createCollider(RAPIER.ColliderDesc.cuboid(size * 0.5, size * 0.5, size * 0.5).setDensity(1.1).setFriction(0.65).setRestitution(0.22), rb);
    return registerBody(makeCrateMesh(size), rb, new THREE.Vector3(x, y, z), 'crate');
  }

  function spawnBarrel(x, y, z, radius = 0.32, height = 0.72) {
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinearDamping(0.16).setAngularDamping(0.22));
    world.createCollider(RAPIER.ColliderDesc.cylinder(height * 0.5, radius).setDensity(1.25).setFriction(0.58).setRestitution(0.26), rb);
    return registerBody(makeBarrelMesh(radius, height), rb, new THREE.Vector3(x, y, z), 'barrel');
  }

  const RELIC_TYPES = ['tide', 'ember', 'bloom']; // 3 unique Elemental Solstice Relics (capped, never spammed!)
  const relicBodies = new Map();

  function makeOrbMesh(radius, typeIdx = 0) {
    const g = new THREE.Group();
    const coreMat = orbCoreMats[typeIdx % orbCoreMats.length];
    const relicType = RELIC_TYPES[typeIdx % RELIC_TYPES.length];
    g.userData.relicType = relicType;
    // Inner faceted mineral crystal core with gentle elemental aura
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(radius * 0.58, 0), coreMat);
    core.castShadow = false;
    g.add(core);
    // Outer glossy clear glass sphere shell catching real sun & sky reflections
    const shell = new THREE.Mesh(new THREE.SphereGeometry(radius, 18, 14), orbGlassMat);
    shell.castShadow = true;
    shell.receiveShadow = true;
    g.add(shell);
    // Forged-brass double gyroscope cage marking it as a crafted Solstice Relic
    const band = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.99, radius * 0.045, 6, 20), brassBandMat);
    band.rotation.x = Math.PI * 0.5;
    g.add(band);
    const band2 = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.01, radius * 0.032, 6, 20), brassBandMat);
    band2.rotation.y = Math.PI * 0.25;
    g.add(band2);
    for (const s of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.18, radius * 0.24, radius * 0.08, 8), brassBandMat);
      cap.position.y = s * radius * 0.96;
      g.add(cap);
    }
    return g;
  }

  function spawnOrb(x, y, z, radius = 0.36, forcedIdx = null) {
    const idx = forcedIdx !== null ? forcedIdx : (orbIdx++ % RELIC_TYPES.length);
    const relicType = RELIC_TYPES[idx];
    // Recall existing relic instead of spawning endless pointless orb copies!
    const existing = relicBodies.get(relicType);
    if (existing) {
      existing.rb.setTranslation({ x, y, z }, true);
      existing.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      existing.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      return existing;
    }
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinearDamping(0.14).setAngularDamping(0.14));
    world.createCollider(RAPIER.ColliderDesc.ball(radius).setDensity(0.95).setFriction(0.38).setRestitution(0.72), rb);
    const entry = registerBody(makeOrbMesh(radius, idx), rb, new THREE.Vector3(x, y, z), 'orb');
    entry.relicType = relicType;
    relicBodies.set(relicType, entry);
    return entry;
  }

  function spawnBoulder(x, y, z, radius = 0.4) {
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinearDamping(0.15).setAngularDamping(0.2));
    world.createCollider(RAPIER.ColliderDesc.ball(radius).setDensity(2.4).setFriction(0.68).setRestitution(0.3), rb);
    const mesh = new THREE.Mesh(new THREE.DodecahedronGeometry(radius, 1), rockPropMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return registerBody(mesh, rb, new THREE.Vector3(x, y, z), 'boulder');
  }

  // Curated interactive props + EXACTLY 3 meaningful Elemental Solstice Relics (Tide, Ember, Bloom!)
  const initialDrops = [
    () => spawnCrate(6.8, sampleMainTopHeight(6.8, 6.4) + 2.4, 6.4, 0.68),
    () => spawnCrate(6.95, sampleMainTopHeight(6.8, 6.4) + 3.4, 6.45, 0.56),
    () => spawnBarrel(5.8, sampleMainTopHeight(5.8, 6.6) + 2.4, 6.6, 0.32, 0.72),
    // Relic 0: TIDE (aquamarine) — douses nearby fires & waters stumps!
    () => spawnOrb(8.4, sampleMainTopHeight(8.4, 4.6) + 3.1, 4.6, 0.38, 0),
    // Relic 1: EMBER (amber) — warms nearby wood & dries damp timber!
    () => spawnOrb(islandOffsets.east.x - 2.4, islandOffsets.east.y + 4.4, islandOffsets.east.z + 2.8, 0.38, 1),
    // Relic 2: BLOOM (rose quartz) — cleans scorch ash & bursts spring petals!
    () => spawnOrb(islandOffsets.west.x + 3.6, islandOffsets.west.y + 4.4, islandOffsets.west.z + 2.4, 0.38, 2),
    () => spawnBoulder(10.6, sampleMainTopHeight(10.6, 8.8) + 0.85, 8.8, 0.40),
    () => spawnCrate(-13.6, sampleMainTopHeight(-13.6, 10.6) + 2.5, 10.6, 0.6),
    () => spawnCrate(islandOffsets.west.x + 4.4, islandOffsets.west.y + 4.4, islandOffsets.west.z + 3.6, 0.64),
    () => spawnBarrel(islandOffsets.west.x + 5.2, islandOffsets.west.y + 4.5, islandOffsets.west.z + 2.8, 0.32, 0.7),
    () => spawnBoulder(islandOffsets.north.x + 2.6, islandOffsets.north.y + 2.5, islandOffsets.north.z + 2.8, 0.44),
  ];
  for (const fn of initialDrops) fn();

  // Dynamic body cap — notify elemental engine BEFORE freeing Rapier3D WASM body!
  const MAX_BODIES = 48;
  function trimOldest() {
    while (bodies.length > MAX_BODIES) {
      const oldest = bodies.shift();
      if (onRemoveBody) onRemoveBody(oldest);
      propGroup.remove(oldest.mesh);
      meshToBody.delete(oldest.mesh);
      oldest.mesh.traverse((c) => { if (c.isMesh) meshToBody.delete(c); });
      world.removeRigidBody(oldest.rb);
    }
  }

  let lowG = false;
  let lastFrictionMode = 'normal';

  // Season-driven physics coupling:
  //   - Monsoon: slick wet terrain (friction 0.42)
  //   - Winter: frozen icy slopes (friction 0.14)
  //   - Typhoon: continuous aerodynamic wind drag impulses (light orbs & crates get carried away, heavy boulders resist!)
  function applyWeatherPhysics(dt, weather = {}, elapsed = 0) {
    if (dt <= 0) return;
    const rain = weather.rain ?? 0;
    const snow = weather.snow ?? 0;
    const storm = weather.storm ?? 0;

    const targetMode = snow > 0.45 ? 'ice' : rain > 0.4 ? 'wet' : 'normal';
    if (targetMode !== lastFrictionMode) {
      lastFrictionMode = targetMode;
      const mu = targetMode === 'ice' ? 0.14 : targetMode === 'wet' ? 0.42 : 0.75;
      for (const c of staticColliders) {
        c.setFriction(mu);
      }
    }

    if (storm > 0.08) {
      const gustPulse = 0.65 + 0.55 * Math.sin(elapsed * 1.4) + 0.35 * Math.sin(elapsed * 3.1);
      for (const entry of bodies) {
        // Light orbs & hollow crates sail across the island; heavy boulders barely budge!
        const drag = entry.kind === 'orb' ? 1.85 : entry.kind === 'crate' ? 1.35 : entry.kind === 'barrel' ? 1.1 : 0.25;
        const fx = storm * gustPulse * drag * dt * 2.4;
        const fy = storm * Math.max(0, Math.sin(elapsed * 2.7 + entry.rb.handle)) * drag * dt * 0.65;
        const fz = storm * Math.sin(elapsed * 1.9 + entry.rb.handle * 0.7) * drag * dt * 0.85;
        entry.rb.applyImpulse({ x: fx, y: fy, z: fz }, true);
        if (entry.kind !== 'boulder') {
          entry.rb.applyTorqueImpulse({ x: 0.0, y: 0.015 * storm, z: -0.025 * storm * drag }, true);
        }
      }
    }
  }

  // Walkable ground-raycast player character spawned on the dry sunny cobblestone promenade
  const spawnX = 5.4, spawnZ = 4.2;
  const spawnGroundY = sampleMainTopHeight(spawnX, spawnZ);
  const player = {
    pos: new THREE.Vector3(spawnX, spawnGroundY + 1.68, spawnZ),
    velY: 0,
    eyeHeight: 1.65,
    onGround: true,
    spawn: new THREE.Vector3(spawnX, spawnGroundY + 2.0, spawnZ),
  };

  function stepPlayer(dt, forwardVec, rightVec, input) {
    const moveSpeed = input.sprint ? 12.5 : 6.8;
    const move = new THREE.Vector3();
    if (input.fwd) move.add(forwardVec);
    if (input.back) move.sub(forwardVec);
    if (input.right) move.add(rightVec);
    if (input.left) move.sub(rightVec);
    move.y = 0;
    if (move.lengthSq() > 1e-4) move.normalize().multiplyScalar(moveSpeed * dt);

    // 3-ray whisker wall collision + smooth tangent wall sliding
    // Ignore walkable slopes (hit.normal.y >= 0.55) so arched bridges & hills are always climbable!
    const len = move.length();
    if (len > 1e-5) {
      const dir = move.clone().divideScalar(len);
      const bodyRadius = 0.55;
      const chestY = player.pos.y - 0.52;
      const kneeY = player.pos.y - 0.90;
      const testAngles = [0, 0.52, -0.52];
      let blockedHit = null;
      for (const ang of testAngles) {
        const d = dir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), ang);
        for (const ty of [chestY, kneeY]) {
          const ray = new RAPIER.Ray({ x: player.pos.x, y: ty, z: player.pos.z }, { x: d.x, y: 0, z: d.z });
          const hit = world.castRayAndGetNormal(ray, len + bodyRadius, true, undefined, undefined, undefined, undefined, (c) => staticHandles.has(c.handle));
          if (hit && hit.normal.y < 0.55 && (!blockedHit || hit.timeOfImpact < blockedHit.timeOfImpact)) {
            blockedHit = hit;
          }
        }
      }
      if (!blockedHit) {
        player.pos.x += move.x;
        player.pos.z += move.z;
      } else {
        // Slide smoothly along wall tangent instead of clipping or freezing
        const n = new THREE.Vector3(blockedHit.normal.x, 0, blockedHit.normal.z);
        if (n.lengthSq() > 1e-4) {
          n.normalize();
          const dot = move.dot(n);
          if (dot < 0) move.addScaledVector(n, -dot);
          const slideLen = move.length();
          if (slideLen > 1e-5) {
            const sd = move.clone().divideScalar(slideLen);
            const sRay = new RAPIER.Ray({ x: player.pos.x, y: chestY, z: player.pos.z }, { x: sd.x, y: 0, z: sd.z });
            const sHit = world.castRayAndGetNormal(sRay, slideLen + bodyRadius * 0.85, true, undefined, undefined, undefined, undefined, (c) => staticHandles.has(c.handle));
            if (!sHit || sHit.normal.y >= 0.55) {
              player.pos.x += move.x;
              player.pos.z += move.z;
            }
          }
        }
      }
    }

    // Vertical gravity + jump with Hang Time apex boost (#8) + Landing Recovery squash hook (#9)
    const baseG = lowG ? -5.0 : -22.0;
    const apexHang = !player.onGround && Math.abs(player.velY) < 1.65;
    const g = baseG * (apexHang ? 0.65 : (player.velY < 0 && !player.onGround ? 1.12 : 1.0));
    if (input.jump && player.onGround) {
      player.velY = lowG ? 6.5 : 8.2;
      player.onGround = false;
    }
    player.velY += g * dt;
    player.pos.y += player.velY * dt;

    const downRay = new RAPIER.Ray({ x: player.pos.x, y: player.pos.y + 0.75, z: player.pos.z }, { x: 0, y: -1, z: 0 });
    const gHit = world.castRay(downRay, player.eyeHeight + 2.6, true, undefined, undefined, undefined, undefined, (c) => staticHandles.has(c.handle));
    if (gHit) {
      const groundY = player.pos.y + 0.75 - gHit.timeOfImpact;
      const desiredEyeY = groundY + player.eyeHeight;
      if (player.pos.y <= desiredEyeY + 0.55 && player.velY <= 0.1) {
        if (!player.onGround && player.velY < -2.2) {
          player.landingDip = Math.min(0.28, -player.velY * 0.024);
        }
        player.pos.y = THREE.MathUtils.lerp(player.pos.y, desiredEyeY, Math.min(1, dt * 24));
        if (Math.abs(player.pos.y - desiredEyeY) < 0.04) player.pos.y = desiredEyeY;
        player.velY = 0;
        player.onGround = true;
      } else if (player.onGround && Math.abs(player.pos.y - desiredEyeY) < 0.95) {
        // Glue smoothly going down arched bridges & slopes without bouncing
        player.pos.y = THREE.MathUtils.lerp(player.pos.y, desiredEyeY, Math.min(1, dt * 18));
      }
    } else {
      player.onGround = false;
    }
    if ((player.landingDip ?? 0) > 0.001) {
      player.landingDip *= Math.exp(-dt * 12);
    }

    if (player.pos.y < -28) {
      player.pos.copy(player.spawn);
      player.velY = 0;
    }

    return player.pos;
  }

  // Smooth spring-arm anti-clipping solver in island-local space (zero allocations + fast early-out!)
  let smoothArmDist = null;
  const _scDir = new THREE.Vector3();
  const _scUp = new THREE.Vector3();
  const _scRight = new THREE.Vector3();
  const _scCamUp = new THREE.Vector3();
  const _scOff = new THREE.Vector3();
  const _scCand = new THREE.Vector3();
  const _scOrigin = new THREE.Vector3();
  // Real Camera-Eye Anti-Clipping (checks ONLY a tiny bubble right around the camera itself — NEVER a 50m laser
  // from an underground OrbitControls target that teleports the camera into the pond or strobes past pillars!).
  const _scOut = new THREE.Vector3();
  const _hitN = new THREE.Vector3();
  const _hitPos = new THREE.Vector3();
  const _eyeCand = new THREE.Vector3();
  const springDebug = {
    active: false, desiredDist: 0, maxSafe: 0, smoothArmDist: 0,
    hitToi: null, hitDot: null, liftY: 0, hitPos: null, hitKind: null,
  };
  function constrainCameraLocal(_originLocal, desiredLocal, _dt = 0.016, minClearance = 0.65) {
    _scOut.copy(desiredLocal);
    springDebug.active = true;
    springDebug.desiredDist = desiredLocal.distanceTo(_originLocal);
    springDebug.maxSafe = springDebug.desiredDist;
    springDebug.smoothArmDist = springDebug.desiredDist;
    springDebug.hitToi = null;
    springDebug.hitDot = null;
    springDebug.hitPos = null;
    springDebug.hitKind = null;
    springDebug.liftY = 0;

    // 1. Watertight all-5-island solid volume guard:
    //    Prevents camera from EVER entering top hills, cliff overhangs, OR hollow underside rock cones!
    const _topRay = new RAPIER.Ray({ x: _scOut.x, y: 34.0, z: _scOut.z }, { x: 0, y: -1, z: 0 });
    const topHit = world.castRayAndGetNormal(_topRay, 72.0, true, undefined, undefined, undefined, undefined, (c) => terrainHandles.has(c.handle));
    if (topHit && topHit.normal.y > 0.25) {
      const hitHandle = topHit.collider.handle;
      const topY = 34.0 - topHit.timeOfImpact;
      if (_scOut.y < topY + minClearance) {
        // Check underside rock face of the EXACT same island mesh so orbiting cleanly below the tip stays untouched!
        const _botRay = new RAPIER.Ray({ x: _scOut.x, y: -42.0, z: _scOut.z }, { x: 0, y: 1, z: 0 });
        const botHit = world.castRayAndGetNormal(_botRay, 76.0, true, undefined, undefined, undefined, undefined, (c) => c.handle === hitHandle);
        const botY = (botHit && botHit.normal.y < -0.05) ? (-42.0 + botHit.timeOfImpact) : (topY - 2.2);
        const insideShell = _scOut.y > (botY - minClearance) && topY > botY;

        if (insideShell) {
          const upDist = (topY + minClearance) - _scOut.y;
          const dnDist = _scOut.y - (botY - minClearance - 0.25);

          // Within 1.65m of top turf (or thin shard/stepping stone), smoothly lift over grass!
          if (upDist <= 1.65 + minClearance || (topY - botY) < 3.5) {
            if (upDist <= dnDist + 0.5) {
              _scOut.y += upDist;
              springDebug.liftY = upDist;
              springDebug.hitKind = 'terrain_floor';
            } else {
              _scOut.y -= dnDist;
              springDebug.hitKind = 'island_bottom';
            }
          } else {
            // Deep inside an island's hollow underside shell: push out along nearest escape face
            // (radial outward past the EXACT same island's sculpted rock wall vs vertical exit!)
            let cx = 0, cz = 0, bestD2 = _scOut.x * _scOut.x + _scOut.z * _scOut.z;
            if (islandOffsets) {
              for (const key of ['east', 'west', 'north', 'southEast']) {
                const off = islandOffsets[key];
                if (!off) continue;
                const d2 = (_scOut.x - off.x) ** 2 + (_scOut.z - off.z) ** 2;
                if (d2 < bestD2) { bestD2 = d2; cx = off.x; cz = off.z; }
              }
            }
            const rx = _scOut.x - cx;
            const rz = _scOut.z - cz;
            const curR = Math.hypot(rx, rz);
            const dirX = curR > 1e-4 ? rx / curR : 0;
            const dirZ = curR > 1e-4 ? rz / curR : 1;
            const probeR = curR + 36.0;
            const _radRay = new RAPIER.Ray(
              { x: cx + dirX * probeR, y: _scOut.y, z: cz + dirZ * probeR },
              { x: -dirX, y: 0, z: -dirZ }
            );
            const radHit = world.castRayAndGetNormal(_radRay, probeR + 2.0, true, undefined, undefined, undefined, undefined, (c) => c.handle === hitHandle);
            const outerR = radHit ? Math.max(curR, probeR - radHit.timeOfImpact) : (curR + 2.0);
            const outDist = (outerR + minClearance + 0.55) - curR;

            if (outDist <= upDist && outDist <= dnDist) {
              _scOut.x = cx + dirX * (outerR + minClearance + 0.55);
              _scOut.z = cz + dirZ * (outerR + minClearance + 0.55);
              springDebug.hitKind = 'island_wall';
            } else if (upDist <= dnDist) {
              _scOut.y += upDist;
              springDebug.liftY = upDist;
              springDebug.hitKind = 'terrain_floor';
            } else {
              _scOut.y -= dnDist;
              springDebug.hitKind = 'island_bottom';
            }
          }
          springDebug.hitToi = topHit.timeOfImpact;
          springDebug.hitDot = topHit.normal.y;
        }
      }
    }

    // 2. Push camera gently OUT if its eye sits directly inside any solid boulder/pillar/deck collider
    for (const b of obstacleColliders) {
      const dx = _scOut.x - b.pos.x;
      const dy = _scOut.y - b.pos.y;
      const dz = _scOut.z - b.pos.z;
      const d = Math.hypot(dx, dy, dz);
      const minR = b.radius + 0.48;
      if (d < minR) {
        if (d > 1e-4) {
          const push = (minR - d) / d;
          _scOut.x += dx * push;
          _scOut.y += dy * push;
          _scOut.z += dz * push;
        } else {
          _scOut.y += minR;
        }
        springDebug.hitKind = 'boulder_bubble';
        springDebug.hitToi = d;
      }
    }

    for (const cyl of solidCylinders) {
      if (Math.abs(_scOut.y - cyl.pos.y) > cyl.halfHeight + 0.45) continue;
      const dx = _scOut.x - cyl.pos.x;
      const dz = _scOut.z - cyl.pos.z;
      const d = Math.hypot(dx, dz);
      const minR = cyl.radius + 0.5;
      if (d < minR) {
        if (d > 1e-4) {
          const push = (minR - d) / d;
          _scOut.x += dx * push;
          _scOut.z += dz * push;
        } else {
          _scOut.x += minR;
        }
        springDebug.hitKind = 'cylinder_bubble';
        springDebug.hitToi = d;
      }
    }

    // Avoid unused scratch warnings
    void _hitN; void _hitPos; void _eyeCand;
    return _scOut;
  }

  function resetCameraSpring() {
    // No-op: local bubble anti-clipping is stateless and can never teleport!
  }

  // Sliding collision check for WASD free-fly camera in island-local space
  function resolveFreeFlyMoveLocal(curLocal, moveLocal, clearance = 0.95) {
    const dist = moveLocal.length();
    if (dist < 1e-5) return moveLocal;
    const dir = moveLocal.clone().divideScalar(dist);
    const ray = new RAPIER.Ray({ x: curLocal.x, y: curLocal.y, z: curLocal.z }, { x: dir.x, y: dir.y, z: dir.z });
    const hit = world.castRayAndGetNormal(ray, dist + clearance, true, undefined, undefined, undefined, undefined, (c) => staticHandles.has(c.handle));
    if (!hit) return moveLocal;
    // Slide along surface normal instead of clipping straight through rock/walls
    const n = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
    const slide = moveLocal.clone();
    const into = slide.dot(n);
    if (into < 0) slide.addScaledVector(n, -into);
    return slide;
  }

  // Fixed-timestep physics accumulator + state interpolation (#2 Fixed Timestep)
  let accum = 0;
  const FIXED_DT = 1 / 60;
  const _impW = new THREE.Vector3();
  function ensureInterpState(entry) {
    if (!entry.prevPos) {
      const t = entry.rb.translation();
      const r = entry.rb.rotation();
      entry.prevPos = new THREE.Vector3(t.x, t.y, t.z);
      entry.currPos = new THREE.Vector3(t.x, t.y, t.z);
      entry.prevQuat = new THREE.Quaternion(r.x, r.y, r.z, r.w);
      entry.currQuat = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    }
  }
  function step(dt) {
    if (dt <= 0) return;
    accum = Math.min(accum + dt, FIXED_DT * 2.5);
    const nowMs = performance.now();
    while (accum >= FIXED_DT) {
      for (const entry of bodies) {
        ensureInterpState(entry);
        entry.prevPos.copy(entry.currPos);
        entry.prevQuat.copy(entry.currQuat);
      }
      world.timestep = FIXED_DT;
      world.step();
      accum -= FIXED_DT;

      for (const entry of bodies) {
        const t = entry.rb.translation();
        const r = entry.rb.rotation();
        if (t.y < -36) {
          const sx = entry.spawnPos.x, sy = entry.spawnPos.y + 2.5, sz = entry.spawnPos.z;
          entry.rb.setTranslation({ x: sx, y: sy, z: sz }, true);
          entry.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
          entry.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
          entry.prevVel.set(0, 0, 0);
          entry.prevPos.set(sx, sy, sz);
          entry.currPos.set(sx, sy, sz);
          entry.prevQuat.set(0, 0, 0, 1);
          entry.currQuat.set(0, 0, 0, 1);
          continue;
        }
        // Detect real physics collision impulses via velocity delta (triggers 3D HRTF SFX & distance shake!)
        if (onImpact) {
          const v = entry.rb.linvel();
          const dvx = v.x - entry.prevVel.x;
          const dvy = v.y - entry.prevVel.y;
          const dvz = v.z - entry.prevVel.z;
          const dv = Math.hypot(dvx, dvy, dvz);
          if (dv > 1.8 && nowMs - entry.lastImpactTime > 95) {
            entry.lastImpactTime = nowMs;
            _impW.set(t.x, t.y, t.z);
            parentGroup.localToWorld(_impW);
            onImpact(entry.kind, _impW, Math.min(1, (dv - 1.2) / 10.0));
          }
          entry.prevVel.set(v.x, v.y, v.z);
        }
        entry.currPos.set(t.x, t.y, t.z);
        entry.currQuat.set(r.x, r.y, r.z, r.w);
      }
    }
    // Interpolate rendered meshes between previous and current fixed physics states (buttery smooth at 60–144 Hz!)
    const alpha = Math.max(0, Math.min(1, accum / FIXED_DT));
    for (const entry of bodies) {
      ensureInterpState(entry);
      entry.mesh.position.lerpVectors(entry.prevPos, entry.currPos, alpha);
      entry.mesh.quaternion.slerpQuaternions(entry.prevQuat, entry.currQuat, alpha);
    }
  }

  function applyWindGust() {
    for (const entry of bodies) {
      const mag = entry.kind === 'orb' ? 2.2 : 3.8;
      entry.rb.applyImpulse(
        { x: (Math.random() - 0.32) * mag, y: 1.8 + Math.random() * 2.5, z: (Math.random() - 0.5) * mag },
        true
      );
      entry.rb.applyTorqueImpulse({ x: (Math.random() - 0.5) * 0.4, y: (Math.random() - 0.5) * 0.4, z: (Math.random() - 0.5) * 0.4 }, true);
    }
  }

  function resetProps() {
    for (const entry of bodies) {
      const sx = entry.spawnPos.x, sy = entry.spawnPos.y + 1.2, sz = entry.spawnPos.z;
      entry.rb.setTranslation({ x: sx, y: sy, z: sz }, true);
      entry.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      entry.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (entry.prevPos) {
        entry.prevPos.set(sx, sy, sz);
        entry.currPos.set(sx, sy, sz);
        entry.prevQuat.set(0, 0, 0, 1);
        entry.currQuat.set(0, 0, 0, 1);
      }
    }
  }

  function setLowGravity(enabled) {
    lowG = enabled;
    world.gravity = { x: 0, y: enabled ? -1.8 : -14.5, z: 0 };
    if (enabled) {
      for (const entry of bodies) {
        entry.rb.applyImpulse({ x: (Math.random() - 0.5) * 0.4, y: 1.2 + Math.random() * 1.1, z: (Math.random() - 0.5) * 0.4 }, true);
      }
    }
  }

  function dropRandom(kind = 'crate') {
    const pick = Math.random();
    let x, y, z;
    if (pick < 0.58) {
      x = -3.0 + Math.random() * 9.0;
      z = 1.5 + Math.random() * 7.0;
      y = sampleMainTopHeight(x, z) + 6.5;
    } else if (pick < 0.8) {
      x = islandOffsets.west.x + (Math.random() - 0.5) * 5.2;
      z = islandOffsets.west.z + (Math.random() - 0.5) * 5.2;
      y = islandOffsets.west.y + 6.8;
    } else {
      x = islandOffsets.east.x + (Math.random() - 0.5) * 4.5;
      z = islandOffsets.east.z + (Math.random() - 0.5) * 4.5;
      y = islandOffsets.east.y + 6.8;
    }
    if (kind === 'orb') {
      // Cycle & recall one of the 3 unique Elemental Relics onto the main clearing (zero orb spam!)
      const rx = 5.5 + (Math.random() - 0.5) * 4.0;
      const rz = 5.0 + (Math.random() - 0.5) * 3.5;
      spawnOrb(rx, sampleMainTopHeight(rx, rz) + 4.5, rz, 0.38);
      return;
    }
    else if (kind === 'barrel') spawnBarrel(x, y, z);
    else spawnCrate(x, y, z, 0.56 + Math.random() * 0.14);
    trimOldest();
    if (onStatus) onStatus(`${bodies.length} bodies · ${staticHandles.size} colliders`);
  }

  function tryImpulseAtRaycast(raycaster) {
    const hits = raycaster.intersectObjects(propGroup.children, true);
    if (hits.length === 0) return false;
    const entry = meshToBody.get(hits[0].object);
    if (!entry) return false;
    const dir = raycaster.ray.direction.clone().normalize();
    const power = entry.kind === 'boulder' ? 8.2 : entry.kind === 'orb' ? 2.6 : 4.5;
    entry.rb.applyImpulse({ x: dir.x * power, y: Math.max(2.6, dir.y * power + 3.2), z: dir.z * power }, true);
    entry.rb.applyTorqueImpulse({ x: 0.4, y: 0.25, z: -0.35 }, true);
    return true;
  }

  function enforceRulesOfNature(props = []) {
    // Ensure Rapier3D broad-phase / raycast BVH is freshly built before auditing!
    world.step();
    let snapped = 0;
    let pulled = 0;
    let floating = 0;
    const offsets = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const item of props) {
      const { obj, radius = 0.35, embed = 0.24, islandCenter, collider } = item;
      const sampleMinHit = (px, pz) => {
        let minY = Infinity;
        let allHit = true;
        for (const [ox, oz] of offsets) {
          const ray = new RAPIER.Ray(
            { x: px + ox * radius, y: obj.position.y + 8.0, z: pz + oz * radius },
            { x: 0, y: -1, z: 0 }
          );
          const hit = world.castRay(ray, 20.0, true, undefined, undefined, undefined, undefined, (c) => terrainHandles.has(c.handle));
          if (!hit) { allHit = false; continue; }
          const hy = obj.position.y + 8.0 - hit.timeOfImpact;
          if (hy < minY) minY = hy;
        }
        return { allHit, minY };
      };

      let res = sampleMinHit(obj.position.x, obj.position.z);
      // If any footprint edge hangs over empty sky, pull gently inward toward island center until firmly grounded!
      if (!res.allHit && islandCenter) {
        for (let step = 0; step < 12 && !res.allHit; step++) {
          const dx = islandCenter.x - obj.position.x;
          const dz = islandCenter.z - obj.position.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.5) break;
          obj.position.x += (dx / dist) * 0.45;
          obj.position.z += (dz / dist) * 0.45;
          res = sampleMinHit(obj.position.x, obj.position.z);
          pulled++;
        }
      }
      if (res.minY < Infinity) {
        const targetY = res.minY - embed;
        if (Math.abs(obj.position.y - targetY) > 0.04) {
          obj.position.y = targetY;
          snapped++;
        }
        if (collider) collider.pos.set(obj.position.x, obj.position.y + 1.6, obj.position.z);
      } else {
        floating++;
      }
    }
    if (snapped > 0 || pulled > 0) {
      console.info(`[NatureEngine] Grounded ${props.length} props (snapped=${snapped}, pulledIn=${pulled}, floating=${floating})`);
    }
    return { total: props.length, snapped, pulled, floating };
  }

  // @gognaa #20 Systems That Collide: Active fires & campfire emit buoyant thermal updrafts!
  // Only lift lightweight glass relics & jumping players (never launch heavy crates/barrels beside the hearth!).
  function applyThermalUpdrafts(fires, campfirePos, dt, walkActive = false) {
    if (dt <= 0) return;
    const sources = [];
    if (campfirePos) sources.push({ x: campfirePos.x, y: campfirePos.y, z: campfirePos.z, rad: 1.45, lift: 6.2, playerOnly: false });
    if (fires) {
      for (let i = 0; i < fires.length; i++) {
        const f = fires[i];
        sources.push({ x: f.x, y: f.y, z: f.z, rad: f.kind === 'tree' ? 2.6 : 1.5, lift: f.kind === 'tree' ? 9.5 : 6.8, playerOnly: false });
      }
    }
    if (sources.length === 0) return;
    for (const entry of bodies) {
      // Only float lightweight Solstice Relics gently inside thermal plumes (keep crates, barrels & boulders grounded!)
      if (entry.kind !== 'orb') continue;
      const t = entry.rb.translation();
      for (let s = 0; s < sources.length; s++) {
        const src = sources[s];
        const dx = t.x - src.x, dz = t.z - src.z;
        const dy = t.y - src.y;
        if (dy > 0.15 && dy < 4.5 && dx * dx + dz * dz < src.rad * src.rad) {
          const up = src.lift * dt * (1.0 - dy / 4.8);
          entry.rb.applyImpulse({ x: 0, y: up * 0.28, z: 0 }, true);
        }
      }
    }
    // Walk Mode player jumping over a fire/campfire rides the warm updraft higher!
    if (walkActive && !player.onGround) {
      for (let s = 0; s < sources.length; s++) {
        const src = sources[s];
        const dx = player.pos.x - src.x, dz = player.pos.z - src.z;
        const dy = player.pos.y - src.y;
        if (dy > -0.2 && dy < 5.5 && dx * dx + dz * dz < (src.rad + 0.4) * (src.rad + 0.4)) {
          player.velY = Math.max(player.velY, 5.4);
        }
      }
    }
  }

  return {
    world,
    bodies,
    player,
    step,
    stepPlayer,
    enforceRulesOfNature,
    applyWeatherPhysics,
    applyThermalUpdrafts,
    constrainCameraLocal,
    springDebug,
    resetCameraSpring,
    resolveFreeFlyMoveLocal,
    applyWindGust,
    resetProps,
    setLowGravity,
    dropRandom,
    tryImpulseAtRaycast,
    staticCount: () => staticHandles.size,
  };
}
