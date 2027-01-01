// Studio-grade 3D Binaural Spatial Audio & Adaptive BGM Engine
//   - Master Bus with gentle DynamicsCompressor limiter + logarithmic gain curves
//   - Buses: Master <- { Music (adaptive ToD Lydian score + ducking), Ambience, SFX, Air Reverb Send }
//   - Equal-power crossfaded, DC-free seamless noise buffers (zero 4s loop seams or brown saturation)
//   - Budgeted HRTF PannerNodes for hero landmarks/calls + lightweight equalpower foley (zero underruns)
//   - Smooth holdAndTarget automation, deadbanded listener/emitter updates, soft anti-click attack ramps

function sliderToGain(val) {
  const x = Math.max(0, Math.min(1, val));
  return x <= 0.001 ? 0 : Math.pow(x, 2.2);
}

// Generate DC-free, peak-limited noise with an equal-power crossfaded seamless loop boundary
function createNoiseBuffer(ctx, durationSec = 5.0, kind = 'white') {
  const len = Math.floor(ctx.sampleRate * durationSec);
  const fade = Math.min(Math.floor(ctx.sampleRate * 0.45), Math.floor(len * 0.15));
  const totalLen = len + fade;
  const raw = new Float32Array(totalLen);

  if (kind === 'white') {
    for (let i = 0; i < totalLen; i++) raw[i] = Math.random() * 2 - 1;
  } else if (kind === 'pink') {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < totalLen; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
  } else {
    // High-pass-leaky brown noise so random walk never drifts or saturates
    let last = 0;
    for (let i = 0; i < totalLen; i++) {
      const w = Math.random() * 2 - 1;
      last = last * 0.985 + 0.032 * w;
      raw[i] = last;
    }
  }

  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const out = buf.getChannelData(0);
  // Copy body
  for (let i = 0; i < len; i++) out[i] = raw[i];
  // Equal-power crossfade tail [len..len+fade) seamlessly into head [0..fade)
  for (let i = 0; i < fade; i++) {
    const a = i / fade;
    const gHead = Math.sin(a * Math.PI * 0.5);
    const gTail = Math.cos(a * Math.PI * 0.5);
    out[i] = out[i] * gHead + raw[len + i] * gTail;
  }

  // Remove DC offset and safely cap peak to 0.72 headroom
  let sum = 0;
  for (let i = 0; i < len; i++) sum += out[i];
  const mean = sum / len;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const v = out[i] - mean;
    out[i] = v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }
  if (peak > 0.72) {
    const sc = 0.72 / peak;
    for (let i = 0; i < len; i++) out[i] *= sc;
  }
  return buf;
}

// Procedural open-sky canyon impulse response for natural spatial air depth (normalized energy)
function createSkyReverbIR(ctx, duration = 2.1, decay = 2.9) {
  const len = Math.floor(ctx.sampleRate * duration);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const out = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, decay) * Math.min(1, i / 120);
      const n = (Math.random() * 2 - 1) * env;
      lp = lp * 0.72 + n * 0.28;
      out[i] = lp * 0.36;
    }
  }
  return ir;
}

export function createSpatialAudioEngine({ onStateChange } = {}) {
  let ctx = null;
  let initialized = false;
  let enabled = false;

  // Bus nodes (Master <- Limiter <- { Music(duck+HPF), Ambience(duck+HPF), SFX(HPF), SkyReverb })
  let masterGain, limiter, musicBus, musicDuck, ambienceBus, ambienceDuck, sfxBus, reverbSend, reverbNode;

  // Spatial anchor panners
  let mainFallsPanner, northFallsPanner, tarnPanner, campfirePanner, windmillPanner, shrinePanner, cricketPanner;
  let windGainL, windGainR, windFilterL, windFilterR;
  let leafRustleGainL, leafRustleGainR, leafRustleFilter;
  let rainLowGain, rainGainL, rainGainR, rainHighGain, stormGain, winterWhistleGain, howlGain, howlFilter;
  let fireMidGain, mainFallsMistGain, shrineLfoGain;
  let padFilter, bassOsc, delaySend;

  // Timers & cooldowns
  let birdChirpTimer = 1.8;
  let owlTimer = 7.0;
  let splashPlopTimer = 2.6;
  let dripTimer = 0.65;
  let crackleTimer = 0.45;
  let cricketTimer = 0.9;
  let thunderTimer = 4.6;
  let chordTimer = 9.5;
  let chordIdx = 0;
  let bellCooldown = 0;
  let prevBellAbs = 0;
  let prevSailHalfSin = 0;
  let bgmTimer = 0.7;
  let bgmStep = 0;
  let padOscs = [];
  let padGain = null;
  let noiseWhite, noisePink, noiseBrown;

  // Voice budgets & anti-spam cooldowns so the audio thread never underruns
  const MAX_TRANSIENT_HRTF = 5;
  const MAX_IMPACT_VOICES = 6;
  let activeTransientHrtf = 0;
  let activeImpactVoices = 0;
  const impactLastMs = { crate: 0, barrel: 0, boulder: 0, orb: 0 };

  // AudioParam smoothing caches (prevents 60Hz AudioParam queue bloat & zipper clicks)
  const lastPosMap = new WeakMap();
  const lastParamMap = new WeakMap();
  const lastListener = { x: NaN, y: NaN, z: NaN, fx: NaN, fy: NaN, fz: NaN, ux: NaN, uy: NaN, uz: NaN };

  const volumes = { master: 0.85, music: 0.62, ambience: 0.74, sfx: 0.88 };

  function notifyState() {
    if (!onStateChange) return;
    if (!enabled) onStateChange('Muted');
    else if (!ctx || ctx.state !== 'running') onStateChange('Tap for Sound');
    else onStateChange('HRTF Active');
  }

  function holdAndTarget(param, target, t, timeConst) {
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(t);
    } else {
      param.cancelScheduledValues(t);
      param.setValueAtTime(param.value, t);
    }
    param.setTargetAtTime(target, t, timeConst);
  }

  function setParamSmooth(param, target, t, timeConst, eps = 0.0015) {
    const prev = lastParamMap.get(param);
    if (prev !== undefined && Math.abs(prev - target) < eps) return;
    lastParamMap.set(param, target);
    param.setTargetAtTime(target, t, timeConst);
  }

  function fadeMasterIn(dur = 0.16) {
    if (!ctx || !masterGain) return;
    const t = ctx.currentTime;
    const target = sliderToGain(volumes.master);
    holdAndTarget(masterGain.gain, target, t, dur);
  }

  function cleanupAfter(lastNode, panner, isHrtf = false, extraDisconnects = []) {
    let cleaned = false;
    const done = () => {
      if (cleaned) return;
      cleaned = true;
      if (isHrtf && activeTransientHrtf > 0) activeTransientHrtf--;
      try { panner.disconnect(); } catch {}
      for (let i = 0; i < extraDisconnects.length; i++) {
        try { extraDisconnects[i].disconnect(); } catch {}
      }
    };
    lastNode.onended = done;
  }

  // Harmonic palettes & 4-bar Ghibli-inspired chord progressions (Hz)
  const SCALES = {
    day:   [261.63, 293.66, 329.63, 349.23, 392.00, 440.00, 523.25, 587.33, 659.25], // Warm sunlit F/C airy upper range
    dusk:  [220.00, 261.63, 293.66, 329.63, 392.00, 440.00, 523.25, 587.33],         // Dm7/F amber twilight
    night: [196.00, 246.94, 261.63, 293.66, 329.63, 392.00, 493.88, 587.33, 659.25], // Cmaj9 starry calm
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

  function makePanner(refDist = 6, rolloff = 1.0, maxDist = 110, preferHrtf = true) {
    const p = ctx.createPanner();
    const useHrtf = preferHrtf && activeTransientHrtf < MAX_TRANSIENT_HRTF;
    p.panningModel = useHrtf ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = refDist;
    p.maxDistance = maxDist;
    p.rolloffFactor = rolloff;
    p.coneInnerAngle = 360;
    p.coneOuterAngle = 360;
    p.__isHrtf = useHrtf;
    return p;
  }

  function makeAnchorPanner(refDist, rolloff, maxDist, model = 'HRTF') {
    const p = ctx.createPanner();
    p.panningModel = model;
    p.distanceModel = 'inverse';
    p.refDistance = refDist;
    p.maxDistance = maxDist;
    p.rolloffFactor = rolloff;
    p.coneInnerAngle = 360;
    p.coneOuterAngle = 360;
    return p;
  }

  function setNodePos(node, pos, immediate = false) {
    if (!node || !pos) return;
    const prev = lastPosMap.get(node);
    if (!immediate && prev) {
      const dx = Math.abs(prev.x - pos.x);
      const dy = Math.abs(prev.y - pos.y);
      const dz = Math.abs(prev.z - pos.z);
      if (dx + dy + dz < 0.08) return;
      prev.x = pos.x; prev.y = pos.y; prev.z = pos.z;
    } else {
      lastPosMap.set(node, { x: pos.x, y: pos.y, z: pos.z });
    }
    if (node.positionX) {
      const t = ctx.currentTime;
      if (immediate) {
        node.positionX.setValueAtTime(pos.x, t);
        node.positionY.setValueAtTime(pos.y, t);
        node.positionZ.setValueAtTime(pos.z, t);
      } else {
        node.positionX.setTargetAtTime(pos.x, t, 0.075);
        node.positionY.setTargetAtTime(pos.y, t, 0.075);
        node.positionZ.setTargetAtTime(pos.z, t, 0.075);
      }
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
    src.start(0, Math.random() * buffer.duration * 0.85);
    return { src, flt, g };
  }

  function init() {
    if (initialized) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    ctx = new AudioCtx();

    // Gentle transparent safety limiter (no harsh pumping when weather + collisions stack)
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 12;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.24;

    // Start muted at 0.0001 and smoothly fade in on user gesture (zero startup click/pop)
    masterGain = ctx.createGain();
    masterGain.gain.value = 0.0001;
    limiter.connect(masterGain);
    masterGain.connect(ctx.destination);

    ctx.onstatechange = () => {
      if (ctx.state === 'running' && enabled) fadeMasterIn(0.16);
      notifyState();
    };

    // High-pass sub cleanup keeps headphone mixes crisp and balanced (not muddy)
    const musicHpf = ctx.createBiquadFilter();
    musicHpf.type = 'highpass'; musicHpf.frequency.value = 135;
    musicDuck = ctx.createGain();
    musicDuck.gain.value = 1.0;
    musicBus = ctx.createGain();
    musicBus.gain.value = sliderToGain(volumes.music) * 0.56;
    musicBus.connect(musicHpf);
    musicHpf.connect(musicDuck);
    musicDuck.connect(limiter);

    const ambHpf = ctx.createBiquadFilter();
    ambHpf.type = 'highpass'; ambHpf.frequency.value = 72;
    // Gentle low-mid shelf trim keeps wind/waterfall from hogging 75% of mix energy
    const ambMudTrim = ctx.createBiquadFilter();
    ambMudTrim.type = 'peaking';
    ambMudTrim.frequency.value = 240;
    ambMudTrim.Q.value = 0.85;
    ambMudTrim.gain.value = -6.5;
    ambienceDuck = ctx.createGain();
    ambienceDuck.gain.value = 1.0;
    ambienceBus = ctx.createGain();
    ambienceBus.gain.value = sliderToGain(volumes.ambience);
    ambienceBus.connect(ambHpf);
    ambHpf.connect(ambMudTrim);
    ambMudTrim.connect(ambienceDuck);
    ambienceDuck.connect(limiter);

    const sfxHpf = ctx.createBiquadFilter();
    sfxHpf.type = 'highpass'; sfxHpf.frequency.value = 52;
    sfxBus = ctx.createGain();
    sfxBus.gain.value = sliderToGain(volumes.sfx);
    sfxBus.connect(sfxHpf);
    sfxHpf.connect(limiter);

    // Subtle open-air convolution reverb send for natural canyon depth
    reverbNode = ctx.createConvolver();
    reverbNode.buffer = createSkyReverbIR(ctx, 2.1, 2.9);
    reverbSend = ctx.createGain();
    reverbSend.gain.value = 0.22;
    reverbSend.connect(reverbNode);
    reverbNode.connect(limiter);

    // Seamless crossfaded, DC-free noise buffers
    noiseWhite = createNoiseBuffer(ctx, 5.0, 'white');
    noisePink = createNoiseBuffer(ctx, 5.0, 'pink');
    noiseBrown = createNoiseBuffer(ctx, 5.0, 'brown');

    // === 1. Spatial Landmark Emitters (4 HRTF hero anchors + 3 lightweight equalpower anchors) ===
    // Main Waterfall roar (balanced warmth + airy rush + low-passed mist spray)
    mainFallsPanner = makeAnchorPanner(7.5, 0.85, 130, 'HRTF');
    mainFallsPanner.connect(ambienceBus);
    mainFallsPanner.connect(reverbSend);
    startLoopNoise(noiseBrown, 'lowpass', 300, 0.65, 0.24, mainFallsPanner);
    startLoopNoise(noisePink, 'bandpass', 680, 0.65, 0.20, mainFallsPanner);
    startLoopNoise(noisePink, 'bandpass', 1420, 0.55, 0.16, mainFallsPanner);
    mainFallsMistGain = startLoopNoise(noisePink, 'bandpass', 3100, 0.7, 0.045, mainFallsPanner).g;

    // Secondary North Cascade trickle
    northFallsPanner = makeAnchorPanner(5.0, 1.15, 95, 'equalpower');
    northFallsPanner.connect(ambienceBus);
    northFallsPanner.connect(reverbSend);
    startLoopNoise(noisePink, 'bandpass', 1520, 0.75, 0.13, northFallsPanner);

    // Winding Tarn stream babble
    tarnPanner = makeAnchorPanner(4.5, 1.15, 70, 'equalpower');
    tarnPanner.connect(ambienceBus);
    startLoopNoise(noisePink, 'bandpass', 980, 1.05, 0.12, tarnPanner);

    // Campfire warm 3-layer bed (low hearth + gentle flame flutter + soft wood pops)
    campfirePanner = makeAnchorPanner(3.4, 1.35, 55, 'HRTF');
    campfirePanner.connect(ambienceBus);
    startLoopNoise(noiseBrown, 'lowpass', 220, 0.75, 0.14, campfirePanner);
    fireMidGain = startLoopNoise(noisePink, 'bandpass', 680, 1.25, 0.032, campfirePanner).g;

    // Windmill gentle sail-whoosh anchor
    windmillPanner = makeAnchorPanner(6.5, 1.0, 85, 'HRTF');
    windmillPanner.connect(ambienceBus);
    windmillPanner.connect(reverbSend);

    // East Shrine soft breathing harmonic glow (warmly low-passed so it never rings sharply)
    shrinePanner = makeAnchorPanner(4.2, 1.25, 65, 'HRTF');
    shrinePanner.connect(ambienceBus);
    shrinePanner.connect(reverbSend);
    const shrineLp = ctx.createBiquadFilter();
    shrineLp.type = 'lowpass'; shrineLp.frequency.value = 920;
    shrineLfoGain = ctx.createGain();
    shrineLfoGain.gain.value = 0.0055;
    shrineLp.connect(shrineLfoGain);
    shrineLfoGain.connect(shrinePanner);
    for (const freq of [293.66, 440.0]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      osc.connect(shrineLp);
      osc.start();
    }

    // Night crickets anchor
    cricketPanner = makeAnchorPanner(8.0, 0.9, 95, 'equalpower');
    cricketPanner.connect(ambienceBus);

    // === 2. Stereo High-Altitude Sky Wind Bed ===
    const windPannerL = ctx.createStereoPanner(); windPannerL.pan.value = -0.68;
    const windPannerR = ctx.createStereoPanner(); windPannerR.pan.value = 0.68;
    const wL = startLoopNoise(noisePink, 'bandpass', 420, 0.85, 0.065, windPannerL);
    const wR = startLoopNoise(noisePink, 'bandpass', 490, 0.85, 0.065, windPannerR);
    windGainL = wL.g; windFilterL = wL.flt;
    windGainR = wR.g; windFilterR = wR.flt;
    windPannerL.connect(ambienceBus);
    windPannerR.connect(ambienceBus);

    // === 2a. Wide Stereo Foliage Leaf-Rustle Bed ===
    const lrPanL = ctx.createStereoPanner(); lrPanL.pan.value = -0.82;
    const lrPanR = ctx.createStereoPanner(); lrPanR.pan.value = 0.82;
    const lrL = startLoopNoise(noisePink, 'bandpass', 2250, 0.85, 0.02, lrPanL);
    const lrR = startLoopNoise(noisePink, 'bandpass', 2580, 0.85, 0.02, lrPanR);
    leafRustleGainL = lrL.g; leafRustleGainR = lrR.g; leafRustleFilter = lrL.flt;
    lrPanL.connect(ambienceBus);
    lrPanR.connect(ambienceBus);

    // === 2b. Silky 3-Layer Stereo Rainfall, Winter Frost Whistle & Typhoon Gale ===
    rainLowGain = startLoopNoise(noiseBrown, 'lowpass', 380, 0.6, 0.0, ambienceBus).g;
    const rainPannerL = ctx.createStereoPanner(); rainPannerL.pan.value = -0.62;
    const rainPannerR = ctx.createStereoPanner(); rainPannerR.pan.value = 0.62;
    rainGainL = startLoopNoise(noisePink, 'bandpass', 1650, 0.45, 0.0, rainPannerL).g;
    rainGainR = startLoopNoise(noisePink, 'bandpass', 1980, 0.45, 0.0, rainPannerR).g;
    rainPannerL.connect(ambienceBus);
    rainPannerR.connect(ambienceBus);
    // Warm band-limited rain air shimmer (no harsh white fizz above 8 kHz)
    rainHighGain = startLoopNoise(noisePink, 'bandpass', 4200, 0.75, 0.0, ambienceBus).g;

    stormGain = startLoopNoise(noiseBrown, 'lowpass', 165, 0.65, 0.0, ambienceBus).g;
    const howlObj = startLoopNoise(noisePink, 'bandpass', 440, 2.8, 0.0, ambienceBus);
    howlFilter = howlObj.flt; howlGain = howlObj.g;
    winterWhistleGain = startLoopNoise(noisePink, 'bandpass', 940, 2.5, 0.0, ambienceBus).g;

    // === 3. Adaptive Warm Ambient BGM Pad + Bowed Bass Drone + Sky Shimmer Delay ===
    padGain = ctx.createGain();
    padGain.gain.value = 0.14;
    padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 920;
    padFilter.connect(padGain);
    padGain.connect(musicBus);
    padGain.connect(reverbSend);

    const delayNode = ctx.createDelay(1.0);
    delayNode.delayTime.value = 0.42;
    const delayFb = ctx.createGain(); delayFb.gain.value = 0.24;
    const delayTone = ctx.createBiquadFilter(); delayTone.type = 'lowpass'; delayTone.frequency.value = 1850;
    delaySend = ctx.createGain(); delaySend.gain.value = 0.30;
    delaySend.connect(delayNode);
    delayNode.connect(delayTone);
    delayTone.connect(delayFb);
    delayFb.connect(delayNode);
    delayTone.connect(musicBus);
    delayTone.connect(reverbSend);

    bassOsc = ctx.createOscillator();
    bassOsc.type = 'triangle';
    bassOsc.frequency.value = PADS.day[0] * 0.5;
    const bassG = ctx.createGain(); bassG.gain.value = 0.15;
    bassOsc.connect(bassG);
    bassG.connect(padFilter);
    bassOsc.start();

    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.value = PADS.day[i];
      osc.detune.value = (i - 1.5) * 4.8;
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
      enabled = true;
      if (ctx) {
        if (ctx.state === 'suspended') {
          ctx.resume().then(() => { if (enabled) fadeMasterIn(0.16); notifyState(); }).catch(() => notifyState());
        } else if (ctx.state === 'running') {
          fadeMasterIn(0.12);
        }
      }
      notifyState();
    } else {
      enabled = false;
      if (ctx && masterGain && ctx.state === 'running') {
        const t = ctx.currentTime;
        holdAndTarget(masterGain.gain, 0.0001, t, 0.045);
        setTimeout(() => { if (!enabled && ctx.state === 'running') ctx.suspend(); }, 200);
      }
      notifyState();
    }
  }

  function setBusVolume(bus, val01) {
    volumes[bus] = Math.max(0, Math.min(1, val01));
    if (!initialized || !ctx) return;
    const t = ctx.currentTime;
    const g = sliderToGain(volumes[bus]);
    if (bus === 'master') holdAndTarget(masterGain.gain, g, t, 0.05);
    else if (bus === 'music') holdAndTarget(musicBus.gain, g * 0.56, t, 0.05);
    else if (bus === 'ambience') holdAndTarget(ambienceBus.gain, g, t, 0.05);
    else if (bus === 'sfx') holdAndTarget(sfxBus.gain, g, t, 0.05);
  }

  function duckMusic(dipGain = 0.68, holdSec = 0.45, ambDip = 1.0) {
    if (!enabled || !ctx || !musicDuck) return;
    const t = ctx.currentTime;
    holdAndTarget(musicDuck.gain, dipGain, t, 0.035);
    musicDuck.gain.setTargetAtTime(1.0, t + holdSec, 0.52);
    if (ambienceDuck && ambDip < 0.99) {
      holdAndTarget(ambienceDuck.gain, ambDip, t, 0.04);
      ambienceDuck.gain.setTargetAtTime(1.0, t + holdSec, 0.58);
    }
  }

  // Delicate plucked harp/kalimba or crystalline winter celesta note feeding sky delay + reverb
  function playHarpNote(freq, dur = 2.6, amp = 0.22, crystalline = false) {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc.type = crystalline ? 'sine' : 'triangle';
    osc2.type = 'sine';
    osc.frequency.value = freq;
    osc2.frequency.value = freq * (crystalline ? 3.0 : 2.0);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(amp, t + (crystalline ? 0.012 : 0.026));
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    const g2 = ctx.createGain();
    g2.gain.value = crystalline ? 0.2 : 0.24;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = crystalline ? 3600 : 2400;
    osc.connect(tone);
    osc2.connect(g2);
    g2.connect(tone);
    tone.connect(env);
    env.connect(musicBus);
    env.connect(reverbSend);
    if (delaySend) env.connect(delaySend);

    osc.start(t);
    osc2.start(t);
    osc.stop(t + dur + 0.08);
    osc2.stop(t + dur + 0.08);
    cleanupAfter(osc, env, false, [tone, g2]);
  }

  // Soft hollow two-note owl hoot echoing through the pines at night
  function playOwlHoot(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(8.0, 0.85, 130, true);
    if (pan.__isHrtf) activeTransientHrtf++;
    setNodePos(pan, worldPos, true);
    pan.connect(ambienceBus); pan.connect(reverbSend);
    let lastOsc = null;
    for (const [off, dur, f] of [[0.0, 0.36, 392], [0.46, 0.62, 349.2]]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f * 1.03, t + off);
      osc.frequency.exponentialRampToValueAtTime(f * 0.96, t + off + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.linearRampToValueAtTime(0.048, t + off + 0.09);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + dur);
      osc.connect(g); g.connect(pan);
      osc.start(t + off); osc.stop(t + off + dur + 0.06);
      lastOsc = osc;
    }
    if (lastOsc) cleanupAfter(lastOsc, pan, pan.__isHrtf);
  }

  // Soft spatialized bird chirp / parrot call (band-limited so highs stay airy, never piercing)
  function playBirdChirp(worldPos, isParrot = false) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(5.5, 0.9, 100, true);
    if (pan.__isHrtf) activeTransientHrtf++;
    setNodePos(pan, worldPos, true);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 3400;
    lp.connect(pan);
    pan.connect(sfxBus);
    pan.connect(reverbSend);

    const notes = isParrot ? 2 : 1 + Math.floor(Math.random() * 2);
    let lastOsc = null;
    for (let n = 0; n < notes; n++) {
      const start = t + n * (0.12 + Math.random() * 0.05);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const baseF = isParrot ? 1150 + Math.random() * 480 : 1950 + Math.random() * 760;
      osc.frequency.setValueAtTime(baseF, start);
      osc.frequency.exponentialRampToValueAtTime(baseF * (isParrot ? 0.72 : 1.32), start + 0.095);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.055 + Math.random() * 0.025, start + 0.016);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.145);

      osc.connect(g);
      g.connect(lp);
      osc.start(start);
      osc.stop(start + 0.17);
      lastOsc = osc;
    }
    if (lastOsc) cleanupAfter(lastOsc, pan, pan.__isHrtf, [lp]);
  }

  // Lightweight delicate raindrop water plink for Monsoon (zero static hiss, zero HRTF spike!)
  function playRainDrip(worldPos, scale = 1.0) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(4.0, 1.2, 55, false);
    setNodePos(pan, worldPos, true);
    pan.connect(ambienceBus);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f0 = 540 + Math.random() * 380;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.65, t + 0.055);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.024 * scale, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.068);
    osc.connect(g); g.connect(pan);
    osc.start(t); osc.stop(t + 0.085);
    cleanupAfter(osc, pan, false);
  }

  // Spatialized water splash / fish plop in the tarn
  function playWaterPlop(worldPos, scale = 1.0) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(3.5, 1.2, 60, false);
    setNodePos(pan, worldPos, true);
    pan.connect(sfxBus);
    pan.connect(reverbSend);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f0 = 340 + Math.random() * 170;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * 2.1, t + 0.095);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.068 * scale, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    osc.connect(g); g.connect(pan);
    osc.start(t); osc.stop(t + 0.15);

    // Gentle filtered spray (pink noise, soft attack)
    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = 1550 + Math.random() * 550;
    flt.Q.value = 1.5;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(0.036 * scale, t + 0.014);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    ns.connect(flt); flt.connect(ng); ng.connect(pan);
    ns.start(t, Math.random() * 3.0, 0.19);
    cleanupAfter(ns, pan, false, [flt]);
  }

  // Warm organic campfire wood pop (replaces harsh 2ms highpass white-noise static clicks!)
  function playFireCrackle() {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = 1150 + Math.random() * 950;
    flt.Q.value = 1.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.024 + Math.random() * 0.022, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.038 + Math.random() * 0.026);
    ns.connect(flt); flt.connect(g); g.connect(campfirePanner);
    ns.start(t, Math.random() * 3.6, 0.08);

    // Occasional soft resonant ember knock
    if (Math.random() < 0.35) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      const f0 = 190 + Math.random() * 110;
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(f0 * 0.45, t + 0.028);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.0001, t);
      og.gain.linearRampToValueAtTime(0.018, t + 0.005);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
      osc.connect(og); og.connect(campfirePanner);
      osc.start(t); osc.stop(t + 0.042);
    }
  }

  // Spatialized brass wind-bell toll (inharmonic metallic partials)
  function playWindBell(worldPos, strength = 0.7) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(5.0, 0.95, 110, true);
    if (pan.__isHrtf) activeTransientHrtf++;
    setNodePos(pan, worldPos, true);
    pan.connect(sfxBus);
    pan.connect(reverbSend);

    const fund = 523.25;
    const partials = [
      { ratio: 1.0, amp: 0.095, dur: 2.8 },
      { ratio: 2.0, amp: 0.045, dur: 1.8 },
      { ratio: 2.76, amp: 0.026, dur: 1.3 },
      { ratio: 4.07, amp: 0.012, dur: 0.8 },
    ];
    let longest = null;
    for (const p of partials) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = fund * p.ratio;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(p.amp * strength, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + p.dur);
      osc.connect(g); g.connect(pan);
      osc.start(t); osc.stop(t + p.dur + 0.06);
      if (!longest) longest = osc;
    }
    if (longest) cleanupAfter(longest, pan, pan.__isHrtf);
  }

  // Physics collision SFX with per-kind cooldown, voice cap & click-free attack ramps!
  function playImpact(kind, worldPos, intensity = 0.5) {
    if (!enabled || !ctx) return;
    const nowMs = performance.now();
    const k = impactLastMs[kind] !== undefined ? kind : 'crate';
    if (nowMs - impactLastMs[k] < 48 || activeImpactVoices >= MAX_IMPACT_VOICES) return;
    impactLastMs[k] = nowMs;
    activeImpactVoices++;

    const vel = Math.max(0.12, Math.min(1.0, intensity));
    const t = ctx.currentTime;
    const pan = makePanner(4.0, 1.15, 75, true);
    if (pan.__isHrtf) activeTransientHrtf++;
    setNodePos(pan, worldPos, true);
    pan.connect(sfxBus);
    pan.connect(reverbSend);

    const pitchVar = 0.92 + Math.random() * 0.16;
    let lastNode = null;
    const releaseVoice = () => { if (activeImpactVoices > 0) activeImpactVoices--; };

    if (k === 'orb') {
      for (const ratio of [1.0, 2.42]) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = 1120 * ratio * pitchVar;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime((ratio === 1 ? 0.14 : 0.06) * vel, t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0001, t + (ratio === 1 ? 0.65 : 0.28));
        osc.connect(g); g.connect(pan);
        osc.start(t); osc.stop(t + 0.7);
        if (ratio === 1.0) lastNode = osc;
      }
    } else if (k === 'boulder') {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(118 * pitchVar, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.14);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.24 * vel, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      osc.connect(g); g.connect(pan);
      osc.start(t); osc.stop(t + 0.21);

      const ns = ctx.createBufferSource();
      ns.buffer = noiseBrown;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.14 * vel, t + 0.006);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      ns.connect(ng); ng.connect(pan);
      ns.start(t, Math.random() * 2.5, 0.15);
      lastNode = osc;
    } else if (k === 'barrel') {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(175 * pitchVar, t);
      osc.frequency.exponentialRampToValueAtTime(78, t + 0.13);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.22 * vel, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
      osc.connect(g); g.connect(pan);
      osc.start(t); osc.stop(t + 0.2);
      lastNode = osc;
    } else {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(215 * pitchVar, t);
      osc.frequency.exponentialRampToValueAtTime(92, t + 0.085);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.18 * vel, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
      osc.connect(g); g.connect(pan);
      osc.start(t); osc.stop(t + 0.13);

      const ns = ctx.createBufferSource();
      ns.buffer = noisePink;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass'; flt.frequency.value = 820 * pitchVar;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.11 * vel, t + 0.005);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.075);
      ns.connect(flt); flt.connect(ng); ng.connect(pan);
      ns.start(t, Math.random() * 2.5, 0.09);
      lastNode = osc;
    }

    if (vel > 0.78) duckMusic(0.78, 0.28);
    if (lastNode) {
      lastNode.onended = () => {
        releaseVoice();
        if (pan.__isHrtf && activeTransientHrtf > 0) activeTransientHrtf--;
        try { pan.disconnect(); } catch {}
      };
    } else {
      releaseVoice();
    }
  }

  function playIgnite(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(4.5, 1.0, 90, true);
    if (pan.__isHrtf) activeTransientHrtf++;
    setNodePos(pan, worldPos, true);
    pan.connect(sfxBus); pan.connect(reverbSend);
    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass'; flt.Q.value = 1.2;
    flt.frequency.setValueAtTime(220, t);
    flt.frequency.exponentialRampToValueAtTime(1050, t + 0.14);
    flt.frequency.exponentialRampToValueAtTime(320, t + 0.52);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.24, t + 0.045);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.56);
    ns.connect(flt); flt.connect(g); g.connect(pan);
    ns.start(t, Math.random() * 2.5, 0.6);
    cleanupAfter(ns, pan, pan.__isHrtf, [flt]);
  }

  function playSizzle(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(4.0, 1.1, 80, false);
    setNodePos(pan, worldPos, true);
    pan.connect(sfxBus); pan.connect(reverbSend);
    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass'; flt.frequency.value = 3200; flt.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.11, t + 0.035);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    ns.connect(flt); flt.connect(g); g.connect(pan);
    ns.start(t, Math.random() * 2.5, 0.66);
    cleanupAfter(ns, pan, false, [flt]);
  }

  // 3-Layer tactile surface-aware footstep foley with soft anti-click attack ramps
  function playFootstep(surface = 'grass', strength = 0.7) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pv = 0.90 + Math.random() * 0.22;
    const heel = ctx.createOscillator();
    heel.type = 'sine';
    heel.frequency.setValueAtTime((surface === 'wood' ? 145 : surface === 'stone' ? 165 : 95) * pv, t);
    heel.frequency.exponentialRampToValueAtTime(38, t + 0.055);
    const hg = ctx.createGain();
    hg.gain.setValueAtTime(0.0001, t);
    hg.gain.linearRampToValueAtTime((surface === 'snow' ? 0.04 : surface === 'wood' ? 0.095 : 0.065) * strength, t + 0.005);
    hg.gain.exponentialRampToValueAtTime(0.0001, t + 0.068);
    heel.connect(hg); hg.connect(sfxBus);
    heel.start(t); heel.stop(t + 0.08);

    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = (surface === 'stone' ? 1480 : surface === 'wood' ? 540 : surface === 'snow' ? 2250 : surface === 'water' ? 1150 : 780) * pv;
    flt.Q.value = surface === 'snow' ? 1.8 : surface === 'grass' ? 0.9 : 2.1;
    const g = ctx.createGain();
    const dur = surface === 'snow' ? 0.125 : surface === 'water' ? 0.145 : surface === 'grass' ? 0.095 : 0.062;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime((surface === 'snow' ? 0.085 : surface === 'water' ? 0.095 : 0.068) * strength, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    ns.connect(flt); flt.connect(g); g.connect(sfxBus);
    ns.start(t, Math.random() * 2.5, dur + 0.03);

    if (surface === 'water' || surface === 'snow') {
      const sp = ctx.createBufferSource();
      sp.buffer = noisePink;
      const sf = ctx.createBiquadFilter();
      sf.type = 'bandpass'; sf.frequency.value = surface === 'water' ? 3000 : 3800; sf.Q.value = 0.8;
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.0001, t + 0.005);
      sg.gain.linearRampToValueAtTime(0.038 * strength, t + 0.018);
      sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      sp.connect(sf); sf.connect(sg); sg.connect(sfxBus);
      sp.start(t + 0.005, Math.random() * 2.5, 0.13);
    }
  }

  function playDigFoley(worldPos, surface = 'dirt') {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pv = 0.88 + Math.random() * 0.24;
    const pan = makePanner(3.6, 1.25, 48, false);
    setNodePos(pan, worldPos, true);
    pan.connect(sfxBus);
    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime((surface === 'snow' ? 1850 : surface === 'mud' ? 640 : 980) * pv, t);
    flt.frequency.exponentialRampToValueAtTime((surface === 'snow' ? 880 : 420) * pv, t + 0.11);
    flt.Q.value = surface === 'snow' ? 1.5 : 1.1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.088, t + 0.014);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.125);
    ns.connect(flt); flt.connect(g); g.connect(pan);
    ns.start(t, Math.random() * 3.0, 0.15);
    cleanupAfter(ns, pan, false, [flt]);
  }

  function playAnimalStep(worldPos, species = 'fox', surface = 'grass') {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pv = 0.90 + Math.random() * 0.20;
    const isHorse = species === 'horse';
    const pan = makePanner(3.2, 1.35, 38, false);
    setNodePos(pan, worldPos, true);
    pan.connect(sfxBus);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    const f0 = (isHorse ? (surface === 'wood' ? 235 : 185) : 130) * pv;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.44, t + (isHorse ? 0.068 : 0.042));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(isHorse ? 0.075 : 0.032, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (isHorse ? 0.078 : 0.05));
    osc.connect(g); g.connect(pan);
    osc.start(t); osc.stop(t + 0.09);
    cleanupAfter(osc, pan, false);
  }

  function playUIClick() {
    if (!enabled || !ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(600 + Math.random() * 70, t);
    osc.frequency.exponentialRampToValueAtTime(340, t + 0.032);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.038, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.044);
    osc.connect(g); g.connect(sfxBus);
    osc.start(t); osc.stop(t + 0.052);
  }

  function playWindGust() {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const ns = ctx.createBufferSource();
    ns.buffer = noisePink;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.Q.value = 1.25;
    flt.frequency.setValueAtTime(240, t);
    flt.frequency.exponentialRampToValueAtTime(860, t + 0.5);
    flt.frequency.exponentialRampToValueAtTime(260, t + 1.65);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.22, t + 0.38);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.72);
    ns.connect(flt); flt.connect(g); g.connect(sfxBus);
    ns.start(t, Math.random() * 2.5, 1.8);
    duckMusic(0.7, 0.72);
  }

  // 3-layer thunder: clean crack + mid roll + dry sub-bass canyon boom (zero muddy reverb smear!)
  function playThunder(strength = 0.75) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = ctx.createStereoPanner();
    pan.pan.value = (Math.random() - 0.5) * 0.9;
    pan.connect(ambienceBus);

    const crack = ctx.createBufferSource();
    crack.buffer = noisePink;
    const cf = ctx.createBiquadFilter();
    cf.type = 'bandpass'; cf.frequency.value = 1220; cf.Q.value = 0.9;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.0001, t);
    cg.gain.linearRampToValueAtTime(0.16 * strength, t + 0.02);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    crack.connect(cf); cf.connect(cg); cg.connect(pan); cg.connect(reverbSend);
    crack.start(t, Math.random() * 2.0, 0.28);

    const body = ctx.createBufferSource();
    body.buffer = noisePink;
    const bf = ctx.createBiquadFilter();
    bf.type = 'bandpass';
    bf.frequency.setValueAtTime(320, t);
    bf.frequency.exponentialRampToValueAtTime(105, t + 2.3);
    bf.Q.value = 0.65;
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, t + 0.04);
    bg.gain.linearRampToValueAtTime(0.22 * strength, t + 0.26);
    bg.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
    body.connect(bf); bf.connect(bg); bg.connect(pan);
    body.start(t + 0.04, Math.random() * 2.0, 2.7);

    // Sub boom kept dry (never fed into convolution reverb)
    const ns = ctx.createBufferSource();
    ns.buffer = noiseBrown;
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(110, t);
    flt.frequency.exponentialRampToValueAtTime(42, t + 3.0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.32 * strength, t + 0.18);
    g.gain.exponentialRampToValueAtTime(0.12 * strength, t + 1.1);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.4);
    ns.connect(flt); flt.connect(g); g.connect(pan);
    ns.start(t, Math.random() * 1.4, 3.6);
    cleanupAfter(ns, pan, false, [flt, cf, bf]);
    duckMusic(0.58, 1.35, 0.8);
  }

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

    // 1. Deadbanded smooth listener sync (stops AudioParam queue flooding & HRTF zippering)
    const L = ctx.listener;
    if (L.positionX) {
      const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
      if (isNaN(lastListener.x) || Math.abs(cx - lastListener.x) + Math.abs(cy - lastListener.y) + Math.abs(cz - lastListener.z) > 0.06) {
        lastListener.x = cx; lastListener.y = cy; lastListener.z = cz;
        L.positionX.setTargetAtTime(cx, t, 0.045);
        L.positionY.setTargetAtTime(cy, t, 0.045);
        L.positionZ.setTargetAtTime(cz, t, 0.045);
      }
      if (isNaN(lastListener.fx) || Math.abs(forwardVec.x - lastListener.fx) + Math.abs(forwardVec.y - lastListener.fy) + Math.abs(forwardVec.z - lastListener.fz) > 0.015) {
        lastListener.fx = forwardVec.x; lastListener.fy = forwardVec.y; lastListener.fz = forwardVec.z;
        L.forwardX.setTargetAtTime(forwardVec.x, t, 0.045);
        L.forwardY.setTargetAtTime(forwardVec.y, t, 0.045);
        L.forwardZ.setTargetAtTime(forwardVec.z, t, 0.045);
      }
      if (isNaN(lastListener.ux) || Math.abs(upVec.x - lastListener.ux) + Math.abs(upVec.y - lastListener.uy) + Math.abs(upVec.z - lastListener.uz) > 0.02) {
        lastListener.ux = upVec.x; lastListener.uy = upVec.y; lastListener.uz = upVec.z;
        L.upX.setTargetAtTime(upVec.x, t, 0.045);
        L.upY.setTargetAtTime(upVec.y, t, 0.045);
        L.upZ.setTargetAtTime(upVec.z, t, 0.045);
      }
    }

    // 2. Deadbanded spatial emitters locked to hovering island coordinates
    if (positions) {
      setNodePos(mainFallsPanner, positions.mainFalls);
      setNodePos(northFallsPanner, positions.northFalls);
      setNodePos(tarnPanner, positions.tarn);
      setNodePos(campfirePanner, positions.campfire);
      setNodePos(windmillPanner, positions.windmill);
      setNodePos(shrinePanner, positions.shrine);
      setNodePos(cricketPanner, positions.campfire);
    }

    // 3. Modulate stereo wind, foliage rustle, silky rainfall, frost whistle & storm gale smoothly
    const wMod = 0.25 + wind * 0.58 + stormAmt * 0.85 + snowAmt * 0.18 + Math.sin(elapsed * 0.35) * 0.12;
    setParamSmooth(windGainL.gain, 0.055 * wMod, t, 0.24, 0.002);
    setParamSmooth(windGainR.gain, 0.055 * (wMod + Math.cos(elapsed * 0.27) * 0.07), t, 0.24, 0.002);
    setParamSmooth(windFilterL.frequency, 320 + wind * 240 + stormAmt * 180 + Math.sin(elapsed * 0.42) * 70, t, 0.28, 6);
    setParamSmooth(windFilterR.frequency, 370 + wind * 260 + stormAmt * 210 + Math.cos(elapsed * 0.39) * 70, t, 0.28, 6);

    if (leafRustleGainL && leafRustleGainR) {
      const gustEnv = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * 0.52), 2.0);
      const lAmp = (0.015 + wind * 0.028 + stormAmt * 0.044) * gustEnv * (1 - snowAmt * 0.55);
      setParamSmooth(leafRustleGainL.gain, lAmp, t, 0.28, 0.0015);
      setParamSmooth(leafRustleGainR.gain, lAmp * (0.9 + 0.14 * Math.sin(elapsed * 0.37)), t, 0.28, 0.0015);
      setParamSmooth(leafRustleFilter.frequency, 2100 + wind * 400 + stormAmt * 500, t, 0.32, 12);
    }

    const rMix = Math.min(1, rainAmt + stormAmt * 0.68);
    if (rainLowGain) setParamSmooth(rainLowGain.gain, rMix * 0.13, t, 0.3, 0.002);
    if (rainGainL && rainGainR) {
      const rGain = rMix * 0.18;
      setParamSmooth(rainGainL.gain, rGain, t, 0.3, 0.002);
      setParamSmooth(rainGainR.gain, rGain * (0.95 + 0.08 * Math.sin(elapsed * 0.65)), t, 0.3, 0.002);
    }
    if (rainHighGain) setParamSmooth(rainHighGain.gain, rMix * 0.068, t, 0.32, 0.002);
    if (stormGain) setParamSmooth(stormGain.gain, stormAmt * 0.24, t, 0.32, 0.003);
    if (howlGain && howlFilter) {
      setParamSmooth(howlGain.gain, stormAmt * 0.052, t, 0.38, 0.002);
      setParamSmooth(howlFilter.frequency, 360 + Math.sin(elapsed * 0.48) * 140 + wind * 70, t, 0.35, 6);
    }
    if (winterWhistleGain) {
      setParamSmooth(winterWhistleGain.gain, snowAmt * (0.022 + Math.sin(elapsed * 0.32) * 0.01), t, 0.48, 0.0015);
    }
    if (fireMidGain) setParamSmooth(fireMidGain.gain, 0.028 + Math.sin(elapsed * 6.8) * 0.008, t, 0.12, 0.0015);
    if (mainFallsMistGain) setParamSmooth(mainFallsMistGain.gain, Math.max(0.018, 0.044 * (1.0 - snowAmt * 0.45)), t, 0.5, 0.002);
    if (shrineLfoGain) setParamSmooth(shrineLfoGain.gain, 0.0045 + Math.sin(elapsed * 0.85) * 0.0018, t, 0.35, 0.0004);

    // Lightweight Monsoon puddle drips (capped gentle rate, zero hiss!)
    dripTimer -= dt;
    if (rMix > 0.32 && dripTimer <= 0 && positions?.tarn) {
      playRainDrip(
        { x: positions.tarn.x + (Math.random() - 0.5) * 14, y: positions.tarn.y + 0.2, z: positions.tarn.z + (Math.random() - 0.5) * 14 },
        0.55 + Math.random() * 0.45
      );
      dripTimer = (0.36 + Math.random() * 0.52) / Math.max(0.4, rMix);
    }
    thunderTimer -= dt;
    if (stormAmt > 0.45 && thunderTimer <= 0) {
      playThunder(0.5 + Math.random() * 0.35);
      thunderTimer = 6.2 + Math.random() * 7.0;
    }

    // 4. Windmill sail whoosh synced to exact blade zero-crossing
    if (typeof sailAngle === 'number') {
      const sVal = Math.sin(sailAngle * 2.0);
      if ((prevSailHalfSin < 0 && sVal >= 0) || (prevSailHalfSin > 0 && sVal <= 0)) {
        const ns = ctx.createBufferSource();
        ns.buffer = noisePink;
        const flt = ctx.createBiquadFilter();
        flt.type = 'bandpass'; flt.frequency.value = 340 + wind * 95; flt.Q.value = 1.0;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.042 * Math.min(1.4, 0.45 + wind * 0.48), t + 0.09);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        ns.connect(flt); flt.connect(g); g.connect(windmillPanner);
        ns.start(t, Math.random() * 2.5, 0.34);
      }
      prevSailHalfSin = sVal;
    }

    // 5. Outpost brass wind-bell synced to exact swing apex crossing
    bellCooldown -= dt;
    if (typeof bellAngle === 'number' && positions?.bell) {
      const curAbs = Math.abs(bellAngle);
      if (prevBellAbs >= 0.072 && curAbs < prevBellAbs && bellCooldown <= 0) {
        playWindBell(positions.bell, 0.34 + Math.min(0.55, wind * 0.25));
        bellCooldown = 3.0 + Math.random() * 3.0;
      }
      prevBellAbs = curAbs;
    }

    // 6. Spatial bird chirps (daytime) vs gentle warm night crickets (never piercing!)
    birdChirpTimer -= dt;
    if (birdChirpTimer <= 0 && nightFactor < 0.72 && birdPositions.length > 0) {
      const bp = birdPositions[Math.floor(Math.random() * birdPositions.length)];
      if (bp) playBirdChirp(bp, bp.isParrot);
      birdChirpTimer = 1.9 + Math.random() * 3.1;
    }

    cricketTimer -= dt;
    if (cricketTimer <= 0 && nightFactor > 0.38) {
      const flt = ctx.createBiquadFilter();
      flt.type = 'lowpass'; flt.frequency.value = 3100;
      flt.connect(cricketPanner);
      for (let p = 0; p < 2; p++) {
        const st = t + p * 0.068;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = 2950 + Math.random() * 320;
        const g = ctx.createGain();
        const amp = 0.0052 * nightFactor;
        g.gain.setValueAtTime(0.0001, st);
        g.gain.linearRampToValueAtTime(amp, st + 0.014);
        g.gain.exponentialRampToValueAtTime(0.0001, st + 0.048);
        osc.connect(g); g.connect(flt);
        osc.start(st); osc.stop(st + 0.058);
      }
      cricketTimer = 0.58 + Math.random() * 0.85;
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
        0.5 + Math.random() * 0.4
      );
      splashPlopTimer = 2.2 + Math.random() * 3.4;
    }

    // 8. Soft campfire pops
    crackleTimer -= dt;
    if (crackleTimer <= 0 && positions?.campfire) {
      playFireCrackle();
      crackleTimer = 0.28 + Math.random() * 0.62;
    }

    // 8b. Distant warm owl hoot at night
    owlTimer -= dt;
    if (nightFactor > 0.55 && owlTimer <= 0 && stormAmt < 0.35 && positions?.shrine) {
      playOwlHoot({
        x: positions.shrine.x + (Math.random() - 0.5) * 18,
        y: positions.shrine.y + 4.5,
        z: positions.shrine.z - 12,
      });
      owlTimer = 12.0 + Math.random() * 14.0;
    }

    // 9. Adaptive 4-bar Ghibli-inspired chord progressions + melodic felt harp/celesta
    const mood = nightFactor > 0.6 ? 'night' : nightFactor > 0.2 ? 'dusk' : 'day';
    const prog = CHORD_PROGS[mood];
    chordTimer -= dt;
    if (chordTimer <= 0) {
      chordIdx = (chordIdx + 1) % prog.length;
      chordTimer = mood === 'night' ? 11.5 : 9.2;
      const chord = prog[chordIdx];
      for (let i = 0; i < padOscs.length; i++) padOscs[i].frequency.setTargetAtTime(chord[i], t, 1.8);
      if (bassOsc) bassOsc.frequency.setTargetAtTime(chord[0] * 0.5, t, 1.6);
    }
    if (padFilter) {
      const targetCut = Math.max(520, 960 - rainAmt * 220 - stormAmt * 260 - nightFactor * 120);
      setParamSmooth(padFilter.frequency, targetCut, t, 0.85, 8);
    }
    bgmTimer -= dt;
    if (bgmTimer <= 0) {
      const scale = SCALES[mood];
      const pattern = [0, 2, 4, 5, 7, 5, 4, 2, 1, 3, 5, 6, 8, 6, 4, 2];
      const noteIdx = pattern[bgmStep % pattern.length];
      bgmStep++;
      const isWinter = snowAmt > 0.35;
      if (Math.random() > 0.16) {
        const freq = scale[noteIdx % scale.length];
        playHarpNote(freq, mood === 'night' ? 3.5 : 2.5, mood === 'night' ? 0.17 : 0.23, isWinter);
      }
      if (bgmStep % 6 === 0) {
        playHarpNote(prog[chordIdx][2], 3.8, 0.11, isWinter);
      }
      bgmTimer = mood === 'night' ? 1.45 + Math.random() * 0.65 : 0.9 + Math.random() * 0.42;
    }
  }

  function playFoxYip(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(5.0, 1.0, 80, true);
    if (pan.__isHrtf) activeTransientHrtf++;
    setNodePos(pan, worldPos, true);
    pan.connect(sfxBus); pan.connect(reverbSend);
    let last = null;
    for (let k = 0; k < 2; k++) {
      const start = t + k * 0.16;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(720 + k * 90, start);
      osc.frequency.exponentialRampToValueAtTime(1120 + k * 120, start + 0.055);
      osc.frequency.exponentialRampToValueAtTime(580, start + 0.11);
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass'; flt.frequency.value = 1100; flt.Q.value = 2.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.068, start + 0.016);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.125);
      osc.connect(flt); flt.connect(g); g.connect(pan);
      osc.start(start); osc.stop(start + 0.15);
      last = osc;
    }
    if (last) cleanupAfter(last, pan, pan.__isHrtf);
  }

  function playDuckQuack(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(4.0, 1.05, 70, false);
    setNodePos(pan, worldPos, true);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1850;
    lp.connect(pan);
    pan.connect(sfxBus); pan.connect(reverbSend);
    let last = null;
    for (let k = 0; k < 2; k++) {
      const start = t + k * 0.21;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(340 - k * 25, start);
      osc.frequency.linearRampToValueAtTime(260 - k * 20, start + 0.12);
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass'; flt.frequency.setValueAtTime(1250, start); flt.frequency.linearRampToValueAtTime(900, start + 0.12); flt.Q.value = 2.8;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.044, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
      osc.connect(flt); flt.connect(g); g.connect(lp);
      osc.start(start); osc.stop(start + 0.17);
      last = osc;
    }
    if (last) cleanupAfter(last, pan, false, [lp]);
  }

  function playHorseWhinny(worldPos) {
    if (!enabled || !ctx) return;
    const t = ctx.currentTime;
    const pan = makePanner(6.0, 0.9, 95, true);
    if (pan.__isHrtf) activeTransientHrtf++;
    setNodePos(pan, worldPos, true);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 2100;
    lp.connect(pan);
    pan.connect(sfxBus); pan.connect(reverbSend);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(620, t);
    osc.frequency.linearRampToValueAtTime(840, t + 0.18);
    osc.frequency.exponentialRampToValueAtTime(420, t + 0.85);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 13.5;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 34.0;
    lfo.connect(lfoG); lfoG.connect(osc.frequency);
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass'; flt.frequency.value = 1220; flt.Q.value = 2.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.052, t + 0.09);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.88);
    osc.connect(flt); flt.connect(g); g.connect(lp);
    lfo.start(t); osc.start(t);
    lfo.stop(t + 0.92); osc.stop(t + 0.92);
    cleanupAfter(osc, pan, pan.__isHrtf, [lp, flt]);
  }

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
    g.gain.linearRampToValueAtTime(0.11, t + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.95);
    osc.connect(g); osc2.connect(g);
    g.connect(sfxBus);
    if (reverbSend) g.connect(reverbSend);
    osc.start(t); osc2.start(t);
    osc.stop(t + 1.02); osc2.stop(t + 1.02);
  }

  return {
    init,
    setEnabled,
    resumeIfNeeded: () => {
      if (enabled && ctx && ctx.state === 'suspended') {
        ctx.resume().then(() => { if (enabled) fadeMasterIn(0.16); notifyState(); }).catch(() => notifyState());
      }
    },
    isEnabled: () => enabled,
    isRunning: () => Boolean(ctx && ctx.state === 'running'),
    setBusVolume,
    playImpact,
    playFootstep,
    playDigFoley,
    playAnimalStep,
    playUIClick,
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
