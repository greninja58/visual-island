// Studio-grade 3D HRTF Binaural Spatial Audio & Adaptive BGM Engine
//   - Master Bus with DynamicsCompressor limiter + logarithmic dB gain curves
//   - Buses: Master <- { Music (adaptive ToD Lydian score + ducking), Ambience, SFX, Air Reverb Send }
//   - True HRTF PannerNodes synced every frame to Three.js camera listener & world emitter positions
//   - Zero external audio file dependencies — crisp Web Audio procedural synthesis

function sliderToGain(val) {
  const x = Math.max(0, Math.min(1, val));
  return x <= 0.001 ? 0 : Math.pow(x, 2.2);
}

function createNoiseBuffer(ctx, durationSec = 4.0, kind = 'white') {
  const len = Math.floor(ctx.sampleRate * durationSec);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  if (kind === 'white') {
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  } else if (kind === 'pink') {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
  } else {
    // Brown noise (warm low-end rumble for waterfalls & deep wind)
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      data[i] = (last + 0.02 * w) / 1.02;
      last = data[i];
      data[i] *= 3.2;
    }
  }
  return buf;
}

// Procedural open-sky canyon impulse response for natural spatial air depth
function createSkyReverbIR(ctx, duration = 2.4, decay = 2.6) {
  const len = Math.floor(ctx.sampleRate * duration);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const out = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, decay);
      // Soft high-frequency air damping over reverb tail
      const n = (Math.random() * 2 - 1) * env;
      lp = lp * 0.65 + n * 0.35;
      out[i] = lp * 0.5;
    }
  }
  return ir;
}

export function createSpatialAudioEngine() {
  let ctx = null;
  let initialized = false;
  let enabled = false;

  // Bus nodes
  let masterGain, limiter, musicBus, musicDuck, ambienceBus, sfxBus, reverbSend, reverbNode;

  // Spatial anchor panners
  let mainFallsPanner, northFallsPanner, tarnPanner, campfirePanner, windmillPanner, shrinePanner, cricketPanner;
  let windGainL, windGainR, windFilterL, windFilterR;
  let leafRustleGainL, leafRustleGainR, leafRustleFilter;
  let rainGainL, rainGainR, stormGain;
  let padFilter, bassOsc, delaySend;
  let birdChirpTimer = 1.6;
  let owlTimer = 6.5;
  let splashPlopTimer = 2.2;
  let crackleTimer = 0.2;
  let cricketTimer = 0.6;
  let thunderTimer = 4.2;
  let chordTimer = 9.5;
  let chordIdx = 0;
  let bellCooldown = 0;
  let sailPrevAngle = 0;
  let bgmTimer = 0.8;
  let bgmStep = 0;
  let padOscs = [];
  let padGain = null;
  let noiseWhite, noisePink, noiseBrown;

  const volumes = { master: 0.78, music: 0.52, ambience: 0.82, sfx: 0.9 };

  // Harmonic palettes & 4-bar Ghibli-inspired chord progressions (Hz)
  const SCALES = {
    day:   [174.61, 196.00, 220.00, 261.63, 293.66, 349.23, 392.00, 440.00, 523.25, 659.25], // F maj pentatonic + lydian
    dusk:  [146.83, 174.61, 196.00, 220.00, 261.63, 293.66, 329.63, 392.00, 440.00, 523.25], // Dm7/F amber
    night: [130.81, 164.81, 196.00, 246.94, 293.66, 329.63, 392.00, 493.88, 587.33, 659.25], // Cmaj9 starry calm
  };
  const CHORD_PROGS = {
    day: [
      [174.61, 220.00, 261.63, 329.63], // Fmaj7
      [196.00, 220.00, 293.66, 349.23], // G6/F warm Lydian
      [164.81, 196.00, 246.94, 293.66], // Em7
      [146.83, 220.00, 261.63, 329.63], // Dm9
    ],
    dusk: [
      [146.83, 174.61, 220.00, 261.63], // Dm7
      [116.54, 174.61, 220.00, 293.66], // Bbmaj7
      [130.81, 164.81, 196.00, 261.63], // C6
      [110.00, 164.81, 196.00, 246.94], // Am9
    ],
    night: [
      [130.81, 196.00, 246.94, 329.63], // Cmaj9
      [110.00, 164.81, 196.00, 246.94], // Am9
      [174.61, 220.00, 261.63, 329.63], // Fmaj7
      [196.00, 246.94, 293.66, 329.63], // G13sus
    ],
  };
  const PADS = { day: CHORD_PROGS.day[0], dusk: CHORD_PROGS.dusk[0], night: CHORD_PROGS.night[0] };

  function makeHRTFPanner(refDist = 6, rolloff = 1.0, maxDist = 110) {
    const p = ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = refDist;
    p.maxDistance = maxDist;
    p.rolloffFactor = rolloff;
    p.coneInnerAngle = 360;
    p.coneOuterAngle = 360;
    return p;
  }

  function setNodePos(node, pos) {
    if (!node || !pos) return;
    if (node.positionX) {
      const t = ctx.currentTime;
      node.positionX.setTargetAtTime(pos.x, t, 0.04);
      node.positionY.setTargetAtTime(pos.y, t, 0.04);
      node.positionZ.setTargetAtTime(pos.z, t, 0.04);
    } else if (node.setPosition) {
      node.setPosition(pos.x, pos.y, pos.z);
    }
  }

  function startLoopNoise(buffer, filterType, freq, q, gainVal, targetNode) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const flt = ctx.createBiquadFilter();
    flt.type = filterType;
    flt.frequency.value = freq;
    flt.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gainVal;
    src.connect(flt);
    flt.connect(g);
    g.connect(targetNode);
    src.start(Math.random() * buffer.duration);
    return { src, flt, g };
  }

  function init() {
    if (initialized) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    ctx = new AudioCtx();

    // Master Limiter prevents clipping when many collisions + waterfall + BGM sum together
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 12;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.14;

    masterGain = ctx.createGain();
    masterGain.gain.value = sliderToGain(volumes.master);
    limiter.connect(masterGain);
    masterGain.connect(ctx.destination);

    // Group buses
    musicDuck = ctx.createGain();
    musicDuck.gain.value = 1.0;
    musicBus = ctx.createGain();
    musicBus.gain.value = sliderToGain(volumes.music) * 0.42;
    musicBus.connect(musicDuck);
    musicDuck.connect(limiter);

    ambienceBus = ctx.createGain();
    ambienceBus.gain.value = sliderToGain(volumes.ambience);
    ambienceBus.connect(limiter);

    sfxBus = ctx.createGain();
    sfxBus.gain.value = sliderToGain(volumes.sfx);
    sfxBus.connect(limiter);

    // Subtle open-air convolution reverb send for distance realism in headphones
    reverbNode = ctx.createConvolver();
    reverbNode.buffer = createSkyReverbIR(ctx, 2.3, 2.8);
    reverbSend = ctx.createGain();
    reverbSend.gain.value = 0.24;
    reverbSend.connect(reverbNode);
    reverbNode.connect(limiter);

    noiseWhite = createNoiseBuffer(ctx, 4.0, 'white');
    noisePink = createNoiseBuffer(ctx, 4.0, 'pink');
    noiseBrown = createNoiseBuffer(ctx, 4.0, 'brown');

    // === 1. Spatial HRTF Ambience Emitters ===
    // Main Waterfall roar (3 layered bands: deep body + mid rushing weight + foamy mist hiss)
    mainFallsPanner = makeHRTFPanner(7.5, 0.85, 130);
    mainFallsPanner.connect(ambienceBus);
    mainFallsPanner.connect(reverbSend);
    startLoopNoise(noiseBrown, 'lowpass', 360, 0.7, 0.46, mainFallsPanner);
    startLoopNoise(noisePink, 'bandpass', 620, 0.65, 0.24, mainFallsPanner);
    startLoopNoise(noisePink, 'bandpass', 1250, 0.55, 0.20, mainFallsPanner);

    // Secondary North Cascade trickle
    northFallsPanner = makeHRTFPanner(5.0, 1.15, 95);
    northFallsPanner.connect(ambienceBus);
    northFallsPanner.connect(reverbSend);
    startLoopNoise(noisePink, 'bandpass', 1480, 0.75, 0.16, northFallsPanner);

    // Winding Tarn stream babble
    tarnPanner = makeHRTFPanner(4.5, 1.15, 70);
    tarnPanner.connect(ambienceBus);
    startLoopNoise(noisePink, 'bandpass', 920, 1.1, 0.14, tarnPanner);

    // Campfire warm low crackle bed
    campfirePanner = makeHRTFPanner(3.2, 1.35, 55);
    campfirePanner.connect(ambienceBus);
    startLoopNoise(noiseBrown, 'lowpass', 240, 0.8, 0.22, campfirePanner);

    // Windmill gentle sail-creak & air anchor
    windmillPanner = makeHRTFPanner(6.5, 1.0, 85);
    windmillPanner.connect(ambienceBus);
    windmillPanner.connect(reverbSend);

    // East Shrine crystalline hum
    shrinePanner = makeHRTFPanner(4.2, 1.25, 65);
    shrinePanner.connect(ambienceBus);
    shrinePanner.connect(reverbSend);
    for (const freq of [392.0, 587.33]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = 0.012;
      osc.connect(g);
      g.connect(shrinePanner);
      osc.start();
    }

    // Night crickets anchor
    cricketPanner = makeHRTFPanner(8.0, 0.9, 95);
    cricketPanner.connect(ambienceBus);

    // === 2. Stereo High-Altitude Sky Wind Bed ===
    const windPannerL = ctx.createStereoPanner();
    windPannerL.pan.value = -0.68;
    const windPannerR = ctx.createStereoPanner();
    windPannerR.pan.value = 0.68;
    const wL = startLoopNoise(noisePink, 'bandpass', 380, 0.9, 0.09, windPannerL);
    const wR = startLoopNoise(noisePink, 'bandpass', 430, 0.9, 0.09, windPannerR);
    windGainL = wL.g; windFilterL = wL.flt;
    windGainR = wR.g; windFilterR = wR.flt;
    windPannerL.connect(ambienceBus);
    windPannerR.connect(ambienceBus);

    // === 2a. Wide Stereo Foliage Leaf-Rustle Bed (wind through real leaves!) ===
    const lrPanL = ctx.createStereoPanner(); lrPanL.pan.value = -0.82;
    const lrPanR = ctx.createStereoPanner(); lrPanR.pan.value = 0.82;
    const lrL = startLoopNoise(noisePink, 'bandpass', 2400, 0.9, 0.02, lrPanL);
    const lrR = startLoopNoise(noisePink, 'bandpass', 2750, 0.9, 0.02, lrPanR);
    leafRustleGainL = lrL.g; leafRustleGainR = lrR.g; leafRustleFilter = lrL.flt;
    lrPanL.connect(ambienceBus);
    lrPanR.connect(ambienceBus);

    // === 2b. Stereo Rainfall & Typhoon Gale Layers ===
    const rainPannerL = ctx.createStereoPanner();
    rainPannerL.pan.value = -0.58;
    const rainPannerR = ctx.createStereoPanner();
    rainPannerR.pan.value = 0.58;
    rainGainL = startLoopNoise(noisePink, 'bandpass', 1850, 0.45, 0.0, rainPannerL).g;
    rainGainR = startLoopNoise(noisePink, 'bandpass', 2150, 0.45, 0.0, rainPannerR).g;
    rainPannerL.connect(ambienceBus);
    rainPannerR.connect(ambienceBus);

    stormGain = startLoopNoise(noiseBrown, 'lowpass', 240, 0.65, 0.0, ambienceBus).g;

    // === 3. Adaptive Warm Ambient BGM Pad + Bowed Bass Drone + Sky Shimmer Delay ===
    padGain = ctx.createGain();
    padGain.gain.value = 0.16;
    padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 720;
    padFilter.connect(padGain);
    padGain.connect(musicBus);
    padGain.connect(reverbSend);

    // Warm low-passed shimmer delay sends gentle trailing echoes across the sky
    const delayNode = ctx.createDelay(1.0);
    delayNode.delayTime.value = 0.42;
    const delayFb = ctx.createGain(); delayFb.gain.value = 0.26;
    const delayTone = ctx.createBiquadFilter(); delayTone.type = 'lowpass'; delayTone.frequency.value = 1550;
    delaySend = ctx.createGain(); delaySend.gain.value = 0.28;
    delaySend.connect(delayNode);
    delayNode.connect(delayTone);
    delayTone.connect(delayFb);
    delayFb.connect(delayNode);
    delayTone.connect(musicBus);
    delayTone.connect(reverbSend);

    // Soft bowed cello/viola root bass drone an octave beneath the chord
    bassOsc = ctx.createOscillator();
    bassOsc.type = 'triangle';
    bassOsc.frequency.value = PADS.day[0] * 0.5;
    const bassG = ctx.createGain(); bassG.gain.value = 0.22;
    bassOsc.connect(bassG);
    bassG.connect(padFilter);
    bassOsc.start();

    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.value = PADS.day[i];
      osc.detune.value = (i - 1.5) * 5.2; // lush gentle stereo chorus warmth
      const og = ctx.createGain();
      og.gain.value = 0.18;
      osc.connect(og);
      og.connect(padFilter);
      osc.start();
      padOscs.push(osc);
    }

    initialized = true;
    enabled = true;
  }

  function setEnabled(on) {
    if (on) {
      if (!initialized) init();
      if (ctx && ctx.state === 'suspended') ctx.resume();
      enabled = true;
    } else {
      enabled = false;
      if (ctx && ctx.state === 'running') ctx.suspend();
    }
  }

  function setBusVolume(bus, val01) {
    volumes[bus] = Math.max(0, Math.min(1, val01));
    if (!initialized || !ctx) return;
    const t = ctx.currentTime;
    const g = sliderToGain(volumes[bus]);
    if (bus === 'master') masterGain.gain.setTargetAtTime(g, t, 0.04);
    else if (bus === 'music') musicBus.gain.setTargetAtTime(g * 0.42, t, 0.04);
    else if (bus === 'ambience') ambienceBus.gain.setTargetAtTime(g, t, 0.04);
    else if (bus === 'sfx') sfxBus.gain.setTargetAtTime(g, t, 0.04);
  }

  function duckMusic(dipGain = 0.62, holdSec = 0.45) {
    if (!enabled || !ctx || !musicDuck) return;
    const t = ctx.currentTime;
    musicDuck.gain.cancelScheduledValues(t);
    musicDuck.gain.setTargetAtTime(dipGain, t, 0.02);
    musicDuck.gain.setTargetAtTime(1.0, t + holdSec, 0.42);
  }

  // Play a delicate plucked harp/kalimba or crystalline winter celesta note feeding sky delay + reverb
  function playHarpNote(freq, dur = 2.6, amp = 0.16, crystalline = false) {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc.type = crystalline ? 'sine' : 'triangle';
    osc2.type = 'sine';
    osc.frequency.value = freq;
    osc2.frequency.value = freq * (crystalline ? 3.0 : 2.0);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(amp, t + (crystalline ? 0.008 : 0.022));
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    const g2 = ctx.createGain();
    g2.gain.value = crystalline ? 0.22 : 0.26;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = crystalline ? 4200 : 2100;
    osc.connect(tone);
    osc2.connect(g2);
    g2.connect(tone);
    tone.connect(env);
    env.connect(musicBus);
    env.connect(reverbSend);
    if (delaySend) env.connect(delaySend);

    osc.start(t);
    osc2.start(t);
    osc.stop(t + dur + 0.06);
    osc2.stop(t + dur + 0.06);
  }

  // Soft hollow two-note owl hoot echoing through the pines at night
  function playOwlHoot(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(8.0, 0.85, 130);
    setNodePos(pan, worldPos);
    pan.connect(ambienceBus); pan.connect(reverbSend);
    for (const [off, dur, f] of [[0.0, 0.36, 392], [0.46, 0.62, 349.2]]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f * 1.03, t + off);
      osc.frequency.exponentialRampToValueAtTime(f * 0.96, t + off + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.linearRampToValueAtTime(0.055, t + off + 0.09);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + dur);
      osc.connect(g); g.connect(pan);
      osc.start(t + off); osc.stop(t + off + dur + 0.05);
    }
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 1600);
  }

  // Spatialized bird chirp / parrot call emitted right from a real 3D soaring bird!
  function playBirdChirp(worldPos, isParrot = false) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(5.5, 0.9, 100);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus);
    pan.connect(reverbSend);

    const notes = isParrot ? 2 : 1 + Math.floor(Math.random() * 2);
    for (let n = 0; n < notes; n++) {
      const start = t + n * (0.11 + Math.random() * 0.05);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const baseF = isParrot ? 1200 + Math.random() * 550 : 2100 + Math.random() * 950;
      osc.frequency.setValueAtTime(baseF, start);
      osc.frequency.exponentialRampToValueAtTime(baseF * (isParrot ? 0.68 : 1.38), start + 0.09);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.075 + Math.random() * 0.04, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);

      osc.connect(g);
      g.connect(pan);
      osc.start(start);
      osc.stop(start + 0.16);
    }
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 600);
  }

  // Spatialized water splash / fish plop in the tarn
  function playWaterPlop(worldPos, scale = 1.0) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(3.5, 1.2, 60);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus);
    pan.connect(reverbSend);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f0 = 360 + Math.random() * 190;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * 2.2, t + 0.09);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.08 * scale, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    osc.connect(g);
    g.connect(pan);
    osc.start(t);
    osc.stop(t + 0.14);

    // Subtle crisp spray hiss
    const ns = ctx.createBufferSource();
    ns.buffer = noiseWhite;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = 1800 + Math.random() * 700;
    flt.Q.value = 1.4;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(0.05 * scale, t + 0.01);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    ns.connect(flt); flt.connect(ng); ng.connect(pan);
    ns.start(t, Math.random() * 2.0, 0.2);
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 450);
  }

  // Spatialized campfire wood crackle pop
  function playFireCrackle(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const ns = ctx.createBufferSource();
    ns.buffer = noiseWhite;
    const flt = ctx.createBiquadFilter();
    flt.type = 'highpass';
    flt.frequency.value = 2400 + Math.random() * 2400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.065 + Math.random() * 0.07, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.025 + Math.random() * 0.02);
    ns.connect(flt); flt.connect(g); g.connect(campfirePanner);
    ns.start(t, Math.random() * 3.0, 0.06);
  }

  // Spatialized brass wind-bell toll (inharmonic metallic partials)
  function playWindBell(worldPos, strength = 0.7) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(5.0, 0.95, 110);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus);
    pan.connect(reverbSend);

    const fund = 523.25; // C5 soft brass chime
    const partials = [
      { ratio: 1.0, amp: 0.11, dur: 2.8 },
      { ratio: 2.0, amp: 0.055, dur: 1.8 },
      { ratio: 2.76, amp: 0.032, dur: 1.3 },
      { ratio: 4.07, amp: 0.018, dur: 0.8 },
    ];
    for (const p of partials) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = fund * p.ratio;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(p.amp * strength, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + p.dur);
      osc.connect(g);
      g.connect(pan);
      osc.start(t);
      osc.stop(t + p.dur + 0.05);
    }
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 3100);
  }

  // Real physics collision SFX spatialized at exact 3D contact point!
  function playImpact(kind, worldPos, intensity = 0.5) {
    if (!enabled || !ctx) return;
    const vel = Math.max(0.12, Math.min(1.0, intensity));
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(4.0, 1.15, 75);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus);
    pan.connect(reverbSend);

    const pitchVar = 0.92 + Math.random() * 0.16;

    if (kind === 'orb') {
      // Crisp crystalline glass chime ping
      for (const ratio of [1.0, 2.42]) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = 1180 * ratio * pitchVar;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime((ratio === 1 ? 0.18 : 0.08) * vel, t + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t + (ratio === 1 ? 0.65 : 0.28));
        osc.connect(g); g.connect(pan);
        osc.start(t); osc.stop(t + 0.7);
      }
    } else if (kind === 'boulder') {
      // Heavy low stone thud + crisp gravel burst
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(118 * pitchVar, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.14);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.32 * vel, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      osc.connect(g); g.connect(pan);
      osc.start(t); osc.stop(t + 0.2);

      const ns = ctx.createBufferSource();
      ns.buffer = noiseBrown;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.2 * vel, t);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      ns.connect(ng); ng.connect(pan);
      ns.start(t, Math.random() * 2.0, 0.14);
    } else if (kind === 'barrel') {
      // Resonant hollow oak barrel clunk
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(175 * pitchVar, t);
      osc.frequency.exponentialRampToValueAtTime(78, t + 0.13);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.28 * vel, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(g); g.connect(pan);
      osc.start(t); osc.stop(t + 0.18);
    } else {
      // Wooden crate knock / hollow thud
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(215 * pitchVar, t);
      osc.frequency.exponentialRampToValueAtTime(92, t + 0.08);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.24 * vel, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
      osc.connect(g); g.connect(pan);
      osc.start(t); osc.stop(t + 0.12);

      const ns = ctx.createBufferSource();
      ns.buffer = noisePink;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass'; flt.frequency.value = 820 * pitchVar;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.16 * vel, t);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
      ns.connect(flt); flt.connect(ng); ng.connect(pan);
      ns.start(t, Math.random() * 2.0, 0.08);
    }

    if (vel > 0.72) duckMusic(0.75, 0.25);
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 850);
  }

  // Spatialized ignition whoosh & fire-meets-water sizzle SFX
  function playIgnite(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(4.5, 1.0, 90);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus); pan.connect(reverbSend);
    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass'; flt.Q.value = 1.2;
    flt.frequency.setValueAtTime(220, t);
    flt.frequency.exponentialRampToValueAtTime(1150, t + 0.14);
    flt.frequency.exponentialRampToValueAtTime(340, t + 0.52);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.56);
    ns.connect(flt); flt.connect(g); g.connect(pan);
    ns.start(t, Math.random(), 0.6);
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 800);
  }

  function playSizzle(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(4.0, 1.1, 80);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus); pan.connect(reverbSend);
    const ns = ctx.createBufferSource();
    ns.buffer = noiseWhite;
    const flt = ctx.createBiquadFilter();
    flt.type = 'highpass'; flt.frequency.value = 2800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.18, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.65);
    ns.connect(flt); flt.connect(g); g.connect(pan);
    ns.start(t, Math.random(), 0.7);
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 850);
  }

  // Soft surface-aware footstep SFX in Walk Mode
  function playFootstep(surface = 'grass', strength = 0.7) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pv = 0.9 + Math.random() * 0.22;
    const ns = ctx.createBufferSource();
    ns.buffer = surface === 'grass' ? noisePink : noiseWhite;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = surface === 'stone' ? 1400 * pv : surface === 'wood' ? 520 * pv : 760 * pv;
    flt.Q.value = surface === 'grass' ? 0.9 : 2.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.08 * strength, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (surface === 'grass' ? 0.095 : 0.065));
    ns.connect(flt); flt.connect(g); g.connect(sfxBus);
    ns.start(t, Math.random() * 2.0, 0.12);
  }

  // Sweeping stereo Wind Gust SFX
  function playWindGust() {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.Q.value = 1.4;
    flt.frequency.setValueAtTime(220, t);
    flt.frequency.exponentialRampToValueAtTime(980, t + 0.45);
    flt.frequency.exponentialRampToValueAtTime(260, t + 1.55);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.65);
    ns.connect(flt); flt.connect(g); g.connect(sfxBus);
    ns.start(t, Math.random(), 1.75);
    duckMusic(0.6, 0.7);
  }

  // Distant rolling thunder rumble triggered by Typhoon lightning or ambience timer
  function playThunder(strength = 0.75) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const ns = ctx.createBufferSource();
    ns.buffer = noiseBrown;
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(160, t);
    flt.frequency.exponentialRampToValueAtTime(52, t + 2.8);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.45 * strength, t + 0.14);
    g.gain.exponentialRampToValueAtTime(0.18 * strength, t + 0.9);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.4);
    const pan = ctx.createStereoPanner();
    pan.pan.value = (Math.random() - 0.5) * 1.1;
    ns.connect(flt); flt.connect(g); g.connect(pan);
    pan.connect(ambienceBus);
    pan.connect(reverbSend);
    ns.start(t, Math.random() * 1.2, 3.6);
    duckMusic(0.55, 1.3);
  }

  // Per-frame listener orientation + spatial emitters + adaptive BGM scheduler
  function update({
    dt,
    elapsed,
    camera,
    forwardVec,
    upVec,
    wind,
    nightFactor,
    sailAngle,
    bellAngle,
    positions,
    birdPositions = [],
    weather = {},
  }) {
    if (!enabled || !ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const rainAmt = weather.rain ?? 0;
    const snowAmt = weather.snow ?? 0;
    const stormAmt = weather.storm ?? 0;

    // 1. Sync HRTF binaural listener to exact Three.js camera head pose!
    const L = ctx.listener;
    if (L.positionX) {
      L.positionX.setTargetAtTime(camera.position.x, t, 0.025);
      L.positionY.setTargetAtTime(camera.position.y, t, 0.025);
      L.positionZ.setTargetAtTime(camera.position.z, t, 0.025);
      L.forwardX.setTargetAtTime(forwardVec.x, t, 0.025);
      L.forwardY.setTargetAtTime(forwardVec.y, t, 0.025);
      L.forwardZ.setTargetAtTime(forwardVec.z, t, 0.025);
      L.upX.setTargetAtTime(upVec.x, t, 0.025);
      L.upY.setTargetAtTime(upVec.y, t, 0.025);
      L.upZ.setTargetAtTime(upVec.z, t, 0.025);
    }

    // 2. Keep all stationary spatial emitters locked to hovering island coordinates
    if (positions) {
      setNodePos(mainFallsPanner, positions.mainFalls);
      setNodePos(northFallsPanner, positions.northFalls);
      setNodePos(tarnPanner, positions.tarn);
      setNodePos(campfirePanner, positions.campfire);
      setNodePos(windmillPanner, positions.windmill);
      setNodePos(shrinePanner, positions.shrine);
      setNodePos(cricketPanner, positions.campfire);
    }

    // 3. Modulate stereo sky wind, wide leaf-rustle bed, rain patter & typhoon gale dynamically
    const wMod = 0.25 + wind * 0.65 + stormAmt * 0.95 + snowAmt * 0.2 + Math.sin(elapsed * 0.35) * 0.14;
    windGainL.gain.setTargetAtTime(0.065 * wMod, t, 0.2);
    windGainR.gain.setTargetAtTime(0.065 * (wMod + Math.cos(elapsed * 0.27) * 0.08), t, 0.2);
    windFilterL.frequency.setTargetAtTime(280 + wind * 240 + stormAmt * 180 + Math.sin(elapsed * 0.42) * 80, t, 0.25);
    windFilterR.frequency.setTargetAtTime(320 + wind * 260 + stormAmt * 210 + Math.cos(elapsed * 0.39) * 80, t, 0.25);
    if (leafRustleGainL && leafRustleGainR) {
      const gustEnv = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * 0.52), 2.0);
      const lAmp = (0.018 + wind * 0.032 + stormAmt * 0.055) * gustEnv * (1 - snowAmt * 0.55);
      leafRustleGainL.gain.setTargetAtTime(lAmp, t, 0.25);
      leafRustleGainR.gain.setTargetAtTime(lAmp * (0.9 + 0.16 * Math.sin(elapsed * 0.37)), t, 0.25);
      leafRustleFilter.frequency.setTargetAtTime(2100 + wind * 420 + stormAmt * 550, t, 0.3);
    }

    const rGain = Math.min(1, rainAmt + stormAmt * 0.72) * 0.26;
    if (rainGainL && rainGainR) {
      rainGainL.gain.setTargetAtTime(rGain, t, 0.28);
      rainGainR.gain.setTargetAtTime(rGain * (0.94 + 0.1 * Math.sin(elapsed * 0.7)), t, 0.28);
    }
    if (stormGain) {
      stormGain.gain.setTargetAtTime(stormAmt * 0.42, t, 0.3);
    }
    thunderTimer -= dt;
    if (stormAmt > 0.45 && thunderTimer <= 0) {
      playThunder(0.55 + Math.random() * 0.4);
      thunderTimer = 5.5 + Math.random() * 6.5;
    }

    // 4. Windmill rhythmic sail whoosh every quarter turn
    if (typeof sailAngle === 'number' && Math.abs(sailAngle - sailPrevAngle) >= Math.PI * 0.5) {
      sailPrevAngle = sailAngle;
      const ns = ctx.createBufferSource();
      ns.buffer = noisePink;
      const flt = ctx.createBiquadFilter();
      flt.type = 'lowpass'; flt.frequency.value = 420;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.045 * Math.min(1.5, 0.5 + wind * 0.5), t + 0.08);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
      ns.connect(flt); flt.connect(g); g.connect(windmillPanner);
      ns.start(t, Math.random() * 2.0, 0.3);
    }

    // 5. Outpost brass wind-bell gently rings near swing peak
    bellCooldown -= dt;
    if (typeof bellAngle === 'number' && Math.abs(bellAngle) > 0.085 && bellCooldown <= 0 && positions?.bell) {
      playWindBell(positions.bell, 0.35 + Math.min(0.65, wind * 0.3));
      bellCooldown = 3.8 + Math.random() * 4.5;
    }

    // 6. Spatial bird chirps (daytime) vs soft cricket chirps (nighttime)
    birdChirpTimer -= dt;
    if (birdChirpTimer <= 0 && nightFactor < 0.72 && birdPositions.length > 0) {
      const idx = Math.floor(Math.random() * birdPositions.length);
      const bp = birdPositions[idx];
      if (bp) playBirdChirp(bp, bp.isParrot);
      birdChirpTimer = 1.6 + Math.random() * 2.8;
    }

    cricketTimer -= dt;
    if (cricketTimer <= 0 && nightFactor > 0.35) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 3900 + Math.random() * 450;
      const g = ctx.createGain();
      const amp = 0.014 * nightFactor;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(amp, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
      osc.connect(g); g.connect(cricketPanner);
      osc.start(t); osc.stop(t + 0.065);
      cricketTimer = 0.14 + Math.random() * 0.32;
    }

    // 7. Tarn droplet / fish splash plops
    splashPlopTimer -= dt;
    if (splashPlopTimer <= 0 && positions?.tarn) {
      playWaterPlop(
        {
          x: positions.tarn.x + (Math.random() - 0.5) * 3.5,
          y: positions.tarn.y,
          z: positions.tarn.z + (Math.random() - 0.5) * 5.0,
        },
        0.55 + Math.random() * 0.45
      );
      splashPlopTimer = 1.8 + Math.random() * 3.2;
    }

    // 8. Campfire crackling pops
    crackleTimer -= dt;
    if (crackleTimer <= 0 && positions?.campfire) {
      playFireCrackle(positions.campfire);
      crackleTimer = 0.12 + Math.random() * 0.48;
    }

    // 8b. Distant warm owl hoot at night out among the pines
    owlTimer -= dt;
    if (nightFactor > 0.55 && owlTimer <= 0 && stormAmt < 0.35 && positions?.shrine) {
      playOwlHoot({
        x: positions.shrine.x + (Math.random() - 0.5) * 18,
        y: positions.shrine.y + 4.5,
        z: positions.shrine.z - 12,
      });
      owlTimer = 11.0 + Math.random() * 14.0;
    }

    // 9. Adaptive 4-bar Ghibli-inspired chord progressions + bowed bass drone + felt piano/celesta
    const mood = nightFactor > 0.6 ? 'night' : nightFactor > 0.2 ? 'dusk' : 'day';
    const prog = CHORD_PROGS[mood];
    chordTimer -= dt;
    if (chordTimer <= 0) {
      chordIdx = (chordIdx + 1) % prog.length;
      chordTimer = mood === 'night' ? 11.5 : 9.2;
    }
    const chord = prog[chordIdx];
    for (let i = 0; i < padOscs.length; i++) {
      padOscs[i].frequency.setTargetAtTime(chord[i], t, 1.8);
    }
    if (bassOsc) bassOsc.frequency.setTargetAtTime(chord[0] * 0.5, t, 1.6);
    if (padFilter) {
      // Nest warm pad gently beneath heavy rain/thunder; open softly in clear sunlight!
      const targetCut = Math.max(400, 800 - rainAmt * 260 - stormAmt * 320 - nightFactor * 140);
      padFilter.frequency.setTargetAtTime(targetCut, t, 0.8);
    }
    bgmTimer -= dt;
    if (bgmTimer <= 0) {
      const scale = SCALES[mood];
      const pattern = [0, 2, 4, 5, 7, 5, 4, 2, 1, 3, 5, 6, 8, 6, 4, 2];
      const noteIdx = pattern[bgmStep % pattern.length];
      bgmStep++;
      const isWinter = snowAmt > 0.35;
      if (Math.random() > 0.2) {
        const freq = scale[noteIdx] * (isWinter && bgmStep % 3 === 0 ? 2.0 : 1.0);
        playHarpNote(freq, mood === 'night' ? 3.6 : 2.6, mood === 'night' ? 0.12 : 0.16, isWinter);
      }
      // Gentle occasional harmonic fifth shimmer for lush cinematic fullness
      if (bgmStep % 6 === 0) {
        playHarpNote(chord[2], 3.8, 0.08, isWinter);
      }
      bgmTimer = mood === 'night' ? 1.4 + Math.random() * 0.65 : 0.88 + Math.random() * 0.42;
    }
  }

  // Spatial 3D HRTF Fox playful double-yip
  function playFoxYip(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(5.0, 1.0, 80);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus); pan.connect(reverbSend);
    for (let k = 0; k < 2; k++) {
      const start = t + k * 0.16;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(720 + k * 90, start);
      osc.frequency.exponentialRampToValueAtTime(1180 + k * 140, start + 0.055);
      osc.frequency.exponentialRampToValueAtTime(580, start + 0.11);
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass'; flt.frequency.value = 1150; flt.Q.value = 2.6;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.085, start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.12);
      osc.connect(flt); flt.connect(g); g.connect(pan);
      osc.start(start); osc.stop(start + 0.14);
    }
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 600);
  }

  // Spatial 3D HRTF Duck nasal double-quack
  function playDuckQuack(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(4.0, 1.05, 70);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus); pan.connect(reverbSend);
    for (let k = 0; k < 2; k++) {
      const start = t + k * 0.21;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(340 - k * 25, start);
      osc.frequency.linearRampToValueAtTime(260 - k * 20, start + 0.12);
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass'; flt.frequency.setValueAtTime(1350, start); flt.frequency.linearRampToValueAtTime(920, start + 0.12); flt.Q.value = 3.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.055, start + 0.018);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
      osc.connect(flt); flt.connect(g); g.connect(pan);
      osc.start(start); osc.stop(start + 0.16);
    }
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 700);
  }

  // Spatial 3D HRTF Highland Horse gentle vibrato whinny
  function playHorseWhinny(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makeHRTFPanner(6.0, 0.9, 95);
    setNodePos(pan, worldPos);
    pan.connect(sfxBus); pan.connect(reverbSend);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(640, t);
    osc.frequency.linearRampToValueAtTime(860, t + 0.18);
    osc.frequency.exponentialRampToValueAtTime(420, t + 0.85);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 14.0;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 38.0;
    lfo.connect(lfoG); lfoG.connect(osc.frequency);
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass'; flt.frequency.value = 1280; flt.Q.value = 2.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.065, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.88);
    osc.connect(flt); flt.connect(g); g.connect(pan);
    lfo.start(t); osc.start(t);
    lfo.stop(t + 0.9); osc.stop(t + 0.9);
    setTimeout(() => { try { pan.disconnect(); } catch {} }, 1200);
  }

  // Ascending crystalline chime synced to @gognaa #3 Elemental Chain combo steps
  function playChainChime(step = 2) {
    if (!enabled || !ctx) return;
    const scale = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];
    const freq = scale[Math.min(scale.length - 1, Math.max(0, step - 1))];
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc2.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 1.5, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.14, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.95);
    osc.connect(g); osc2.connect(g);
    g.connect(sfxBus);
    if (reverbSend) g.connect(reverbSend);
    osc.start(t); osc2.start(t);
    osc.stop(t + 1.0); osc2.stop(t + 1.0);
  }

  return {
    init,
    setEnabled,
    resumeIfNeeded: () => {
      if (enabled && ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    },
    isEnabled: () => enabled,
    setBusVolume,
    playImpact,
    playFootstep,
    playWindGust,
    playWaterPlop,
    playThunder,
    playIgnite,
    playSizzle,
    playFoxYip,
    playDuckQuack,
    playHorseWhinny,
    playChainChime,
    update,
  };
}
