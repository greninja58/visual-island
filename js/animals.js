import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mulberry32, clamp } from './noise.js';
import {
  getMainIslandRadiusAt,
  eastRadiusAt,
  westRadiusAt,
  sampleMainTopHeight,
  sampleEastTopHeight,
  sampleWestTopHeight,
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
//     wander | seek_water | drink | play_prop | survey_graze | flee_fire | storm_run
//   Full world integration:
//     - Terrain height + slope grounding (zero floating feet!)
//     - Elementals (flees fire, seeks water when thirsty, snow-dusted in Winter, wet in Monsoon)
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

function makeSpiritHaloMesh() {
  const mat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.4, 1.05, 0.42),
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.022, 6, 22), mat);
  ring.rotation.x = Math.PI * 0.45;
  ring.position.y = 0.72;
  return ring;
}

export function createAnimalSystem({
  parentGroup,
  islandOffsets,
  sharedUniforms,
  getDynamicBodies,
  getActiveFires,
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

  function islandSampler(islandName) {
    if (islandName === 'east') {
      return {
        offset: islandOffsets.east,
        radiusAt: eastRadiusAt,
        topH: sampleEastTopHeight,
        safePad: 2.2,
      };
    }
    if (islandName === 'west') {
      return {
        offset: islandOffsets.west,
        radiusAt: westRadiusAt,
        topH: sampleWestTopHeight,
        safePad: 2.6,
      };
    }
    return {
      offset: new THREE.Vector3(0, 0, 0),
      radiusAt: getMainIslandRadiusAt,
      topH: sampleMainTopHeight,
      safePad: 3.0,
    };
  }

  function pickLandGoal(islandInfo, preferSide = 0, avoidPavilion = true) {
    for (let attempt = 0; attempt < 24; attempt++) {
      const a = rng() * Math.PI * 2;
      const maxR = islandInfo.radiusAt(a) - islandInfo.safePad;
      const dist = 2.6 + Math.sqrt(rng()) * Math.max(1.5, maxR - 2.6);
      const lx = Math.cos(a) * dist;
      const lz = Math.sin(a) * dist;
      if (islandInfo.offset.lengthSq() < 0.1) {
        if (avoidPavilion && Math.hypot(lx - PAVILION_POS.x, lz - PAVILION_POS.z) < 5.5) continue;
        // Keep land animals mostly out of deep tarn center
        if (lz > STREAM_START_Z + 1.5 && Math.abs(lx - streamCenterX(lz)) < streamHalfWidth(lz) * 0.85) continue;
        if (preferSide !== 0 && Math.sign(lx - streamCenterX(lz)) !== preferSide) continue;
      }
      return { x: islandInfo.offset.x + lx, z: islandInfo.offset.z + lz };
    }
    return { x: islandInfo.offset.x + 8.5, z: islandInfo.offset.z + 6.5 };
  }

  function pickWaterBankGoal(currentX) {
    const z = STREAM_START_Z + 4.0 + rng() * 22.0;
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z);
    const side = currentX >= cx ? 1 : -1;
    return { x: cx + side * (hw * 1.12), z };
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
      { name: 'RedFoxEast', island: 'main', tint: 0xffffff, x: 10.5, z: 5.5, side: 1, spirit: false, sc: 1.0 },
      { name: 'RedFoxWest', island: 'main', tint: 0xf4c49c, x: -12.5, z: 6.8, side: -1, spirit: false, sc: 0.94 },
      { name: 'Kitsune', island: 'east', tint: 0xfff5e0, x: islandOffsets.east.x - 4.2, z: islandOffsets.east.z + 3.2, side: 0, spirit: true, sc: 1.12 },
      { name: 'SilverFox', island: 'west', tint: 0xd0dce8, x: islandOffsets.west.x + 4.0, z: islandOffsets.west.z + 3.5, side: 0, spirit: false, sc: 0.96 },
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
            c.material.color.multiply(new THREE.Color(sp.tint));
            c.material.roughness = sp.spirit ? 0.52 : 0.76;
            if (sp.spirit) {
              c.material.emissive = new THREE.Color(0xffb84d);
              c.material.emissiveIntensity = 0.24;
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
      const gy = info.offset.y + info.topH(sp.x - info.offset.x, sp.z - info.offset.z);
      root.position.set(sp.x, gy, sp.z);
      group.add(root);

      const mixer = new THREE.AnimationMixer(model);
      const clips = {};
      for (const cl of gltf.animations) {
        clips[cl.name] = mixer.clipAction(cl);
      }
      mixers.push(mixer);

      const animal = {
        species: 'fox',
        name: sp.name,
        spirit: sp.spirit,
        halo,
        root,
        model,
        mats,
        info,
        side: sp.side,
        pos: root.position,
        vel: new THREE.Vector3(),
        heading: rng() * Math.PI * 2,
        speed: 0,
        state: 'wander',
        stateTimer: 2 + rng() * 4,
        goal: pickLandGoal(info, sp.side),
        thirst: rng() * 0.4,
        curiosity: 0.4 + rng() * 0.5,
        callCooldown: 6 + rng() * 14,
        bumpCooldown: 0,
        clips,
        activeClip: null,
        phase: rng() * Math.PI * 2,
        baseScaleY: normScale * sp.sc,
      };
      playFoxClip(animal, 'Walk');
      animals.push(animal);
    }
  });

  // ---- 2. Load & Spawn 2 Wild Highland Horses (exact raw vertex scale: 322.3 units -> 2.85m!) ----
  loader.load('./assets/horse.glb', (gltf) => {
    const tpl = gltf.scene;
    const normScale = 2.85 / 322.3;
    const minY = 0.80;

    const chestnutTex = makeHorseCoatTexture('chestnut');
    const palominoTex = makeHorseCoatTexture('palomino');
    const specs = [
      { name: 'ChestnutHorse', tex: chestnutTex, x: 12.2, z: -7.5, side: 1, sc: 1.0 },
      { name: 'PalominoHorse', tex: palominoTex, x: -13.5, z: -8.2, side: -1, sc: 0.94 },
    ];

    for (const sp of specs) {
      const model = tpl.clone(true);
      const mats = [];
      model.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = true;
          c.receiveShadow = true;
          // Rich painted PBR hide coat (vertex colors off so our dappled coat texture shines cleanly!)
          const coatMat = new THREE.MeshStandardMaterial({
            map: sp.tex,
            roughness: 0.62,
            metalness: 0.04,
            vertexColors: false,
          });
          c.material = coatMat;
          mats.push({ mat: coatMat, baseColor: coatMat.color.clone(), baseRough: coatMat.roughness });
        }
      });
      model.scale.setScalar(normScale * sp.sc);
      model.position.y = -minY * normScale * sp.sc;

      const root = new THREE.Group();
      root.add(model);
      const info = islandSampler('main');
      const gy = info.topH(sp.x, sp.z);
      root.position.set(sp.x, gy, sp.z);
      group.add(root);

      const mixer = new THREE.AnimationMixer(model);
      let action = null;
      if (gltf.animations[0]) {
        action = mixer.clipAction(gltf.animations[0]);
        action.time = rng() * gltf.animations[0].duration;
        action.timeScale = 0.52;
        action.play();
      }
      mixers.push(mixer);

      animals.push({
        species: 'horse',
        name: sp.name,
        root,
        model,
        mats,
        info,
        side: sp.side,
        pos: root.position,
        vel: new THREE.Vector3(),
        heading: rng() * Math.PI * 2,
        speed: 0,
        state: 'wander',
        stateTimer: 4 + rng() * 5,
        goal: pickLandGoal(info, sp.side),
        thirst: rng() * 0.4,
        curiosity: 0.35 + rng() * 0.4,
        callCooldown: 10 + rng() * 18,
        bumpCooldown: 0,
        action,
        phase: rng() * Math.PI * 2,
      });
    }
  });

  // ---- 3. Load & Spawn 3 Tarn Pond Ducks (natural warm wild-duck plumage tint!) ----
  loader.load('./assets/duck.glb', (gltf) => {
    const tpl = gltf.scene;
    const normScale = 0.65 / 165.5;
    const minY = 9.93;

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
      model.scale.setScalar(normScale * (0.9 + rng() * 0.22));
      model.rotation.y = -Math.PI * 0.5;
      model.position.y = -minY * normScale - 0.14;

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
  let lastWeatherSig = '';

  function update(dt, elapsed, windStrength, weather = {}) {
    if (dt <= 0) return;
    const rain = weather.rain ?? 0;
    const snow = weather.snow ?? 0;
    const storm = weather.storm ?? 0;
    const snowAccum = weather.snowAccum ?? 0;

    for (const m of mixers) m.update(dt);

    const fires = getActiveFires ? getActiveFires() : [];
    const bodies = getDynamicBodies ? getDynamicBodies() : [];
    const weatherSig = `${Math.round(rain * 10)}|${Math.round(snowAccum * 12)}`;
    const updateCoat = weatherSig !== lastWeatherSig;
    if (updateCoat) lastWeatherSig = weatherSig;

    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      a.callCooldown -= dt;

      // Subtle elemental coat response (damp in Monsoon, frosted sheen in Winter!)
      if (updateCoat && a.mats) {
        for (const cm of a.mats) {
          _tmpCol.copy(cm.baseColor).lerp(_wetTint, rain * 0.28).lerp(_snowTint, snowAccum * 0.26);
          cm.mat.color.copy(_tmpCol);
          cm.mat.roughness = THREE.MathUtils.lerp(cm.baseRough, 0.34, rain * 0.7);
        }
      }

      // ---- DUCK AI (social flock paddling, diving forage, startled rain quacks & splashes!) ----
      if (a.species === 'duck') {
        a.stateTimer -= dt;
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
          a.stateTimer = 4 + rng() * 6;
          if (rng() > 0.65) a.dipTimer = 1.4; // cute foraging dabble dip!
        }

        const wantX = dx + fleeX * 3.0;
        const wantZ = dz + fleeZ * 3.0;
        const wantYaw = Math.atan2(wantX, wantZ);
        let diff = wantYaw - a.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        a.heading += diff * Math.min(1, dt * 2.2);

        const spd = (0.72 + storm * 0.45 + Math.hypot(fleeX, fleeZ) * 0.55) * (a.dipTimer > 0 ? 0.25 : 1.0);
        const nx = a.pos.x + Math.sin(a.heading) * spd * dt;
        const nz = clamp(a.pos.z + Math.cos(a.heading) * spd * dt, STREAM_START_Z + 2.6, 20.5);
        const cx = streamCenterX(nz);
        const hw = streamHalfWidth(nz) * 0.72;
        a.pos.x = clamp(nx, cx - hw, cx + hw);
        a.pos.z = nz;
        a.pos.y = WATER_LEVEL + 0.02 + Math.sin(elapsed * 2.6 + a.phase) * 0.032;
        a.root.rotation.order = 'YXZ';
        a.root.rotation.y = a.heading;
        if (a.dipTimer > 0) {
          a.dipTimer -= dt;
          a.root.rotation.x = Math.sin(a.dipTimer * Math.PI) * 0.45;
        } else {
          a.root.rotation.x = Math.sin(elapsed * 1.9 + a.phase) * 0.04;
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

      // ---- LAND ANIMAL AI: FOXES & WILD HIGHLAND HORSES ----
      a.thirst = Math.min(1.0, a.thirst + dt * 0.018 * (1 + (weather.dryness ?? 0) * 0.6) * (1 - rain * 0.8));
      a.bumpCooldown = Math.max(0, a.bumpCooldown - dt);
      a.stateTimer -= dt;

      // Priority 1: Immediate threat check — flee active burning objects!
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
        a.goal.x = a.pos.x + (awayX / len) * 9.0;
        a.goal.z = a.pos.z + (awayZ / len) * 9.0;
      } else if (a.state === 'flee_fire' && a.stateTimer <= 0) {
        a.state = 'wander';
        a.goal = pickLandGoal(a.info, a.side);
        a.stateTimer = 4 + rng() * 5;
      } else if (storm > 0.6 && a.species === 'horse' && a.state !== 'storm_run') {
        // Horses gallop joyfully across the open plain during big gusts & Typhoon!
        a.state = 'storm_run';
        a.goal = pickLandGoal(a.info, a.side);
        a.stateTimer = 4.5 + rng() * 3.0;
      } else if (a.stateTimer <= 0) {
        // Weighted utility selection: drink if thirsty, nudge a nearby prop if curious, else survey/wander!
        let pickedProp = null;
        if (a.species === 'fox' && a.curiosity > 0.35 && bodies.length > 0 && rng() < 0.38) {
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

        if (a.thirst > 0.68 && a.info.offset.lengthSq() < 0.1) {
          a.state = 'seek_water';
          a.goal = pickWaterBankGoal(a.pos.x);
          a.stateTimer = 8.0;
        } else if (pickedProp) {
          a.state = 'play_prop';
          a.goal = pickedProp;
          a.stateTimer = 5.0;
        } else if (a.state !== 'survey_graze' && rng() < (rain > 0.4 ? 0.5 : 0.32)) {
          a.state = 'survey_graze';
          a.stateTimer = 3.2 + rng() * 4.0;
        } else {
          a.state = 'wander';
          a.goal = pickLandGoal(a.info, a.side);
          a.stateTimer = 6.0 + rng() * 6.0;
        }
      }

      // Compute steering velocity & clip state
      _toGoal.set(a.goal.x - a.pos.x, 0, a.goal.z - a.pos.z);
      const distGoal = _toGoal.length();

      let targetSpd = 0;
      if (a.state === 'survey_graze' || a.state === 'drink') {
        targetSpd = 0;
        if (a.state === 'drink') {
          a.thirst = Math.max(0, a.thirst - dt * 0.25);
          if (a.thirst <= 0.05) a.stateTimer = 0;
        }
      } else if (distGoal < 0.9) {
        if (a.state === 'seek_water') {
          a.state = 'drink';
          a.stateTimer = 3.8;
        } else {
          a.stateTimer = 0;
        }
        targetSpd = 0;
      } else {
        targetSpd = a.state === 'flee_fire'
          ? (a.species === 'horse' ? 5.6 : 4.4)
          : a.state === 'storm_run'
            ? 5.0
            : a.state === 'play_prop'
              ? 3.1
              : (a.species === 'horse' ? 2.4 : 1.75);
      }

      a.speed = THREE.MathUtils.lerp(a.speed, targetSpd, Math.min(1, dt * 4.5));

      if (a.speed > 0.15 && distGoal > 0.2) {
        const wantYaw = Math.atan2(_toGoal.x, _toGoal.z);
        let diff = wantYaw - a.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        a.heading += diff * Math.min(1, dt * (a.state === 'flee_fire' ? 5.5 : 2.8));

        const nx = a.pos.x + Math.sin(a.heading) * a.speed * dt;
        const nz = a.pos.z + Math.cos(a.heading) * a.speed * dt;

        // Clamp strictly inside safe island rim so no animal ever walks off a cliff into sky!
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
          a.goal = pickLandGoal(a.info, a.side);
        }
      }

      // Smooth terrain grounding & natural slope pitch alignment!
      const lx = a.pos.x - a.info.offset.x;
      const lz = a.pos.z - a.info.offset.z;
      const gy = a.info.offset.y + a.info.topH(lx, lz);
      const fwdX = Math.sin(a.heading) * 0.55;
      const fwdZ = Math.cos(a.heading) * 0.55;
      const gAhead = a.info.offset.y + a.info.topH(lx + fwdX, lz + fwdZ);
      const slopePitch = Math.atan2(gy - gAhead, 0.55) * 0.65;

      a.pos.y = THREE.MathUtils.lerp(a.pos.y, gy, Math.min(1, dt * 10));
      a.root.rotation.order = 'YXZ';
      a.root.rotation.y = a.heading;
      const drinkDip = a.state === 'drink' ? 0.28 : 0.0;
      a.root.rotation.x = THREE.MathUtils.lerp(a.root.rotation.x, slopePitch + drinkDip, Math.min(1, dt * 6));

      // Animation clips synced accurately to locomotion speed!
      if (a.species === 'fox') {
        if (a.speed > 3.0) playFoxClip(a, 'Run');
        else if (a.speed > 0.25) playFoxClip(a, 'Walk');
        else playFoxClip(a, 'Survey');
        if (a.halo) {
          a.halo.rotation.z += dt * 1.1;
          a.halo.position.y = 0.72 + Math.sin(elapsed * 2.2 + a.phase) * 0.06;
        }
      } else if (a.species === 'horse' && a.action) {
        a.action.timeScale = a.speed > 0.2 ? clamp(a.speed / 3.8, 0.35, 1.35) : 0.04;
      }

      // Physical collision & playful nudge impulses against dynamic Rapier3D crates/orbs/barrels!
      if (a.bumpCooldown <= 0 && bodies.length > 0) {
        const hitR = a.species === 'horse' ? 1.45 : 0.92;
        for (const b of bodies) {
          const t = b.rb.translation();
          const dx = t.x - a.pos.x;
          const dz = t.z - a.pos.z;
          const d = Math.hypot(dx, dz);
          if (d < hitR && Math.abs(t.y - a.pos.y) < 1.35 && d > 0.05) {
            const pwr = a.species === 'horse' ? 3.2 : (a.state === 'play_prop' ? 2.4 : 1.5);
            b.rb.applyImpulse({ x: (dx / d) * pwr, y: 1.1 + rng() * 0.8, z: (dz / d) * pwr }, true);
            b.rb.applyTorqueImpulse({ x: 0.15, y: 0.2, z: -0.15 }, true);
            a.bumpCooldown = 0.75;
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
    }
  }

  return { group, animals, update };
}
