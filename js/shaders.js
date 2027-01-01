import * as THREE from 'three';

const GLSL_NOISE = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float vnoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise2(p);
    p = rot * p * 2.03 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}

// Fast 3-octave FBM for dynamic clouds, waterfalls, snow caps, and soft atmospheric FX (~40% fewer ALU ops)
float fbm3o(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * vnoise2(p);
    p = rot * p * 2.04 + vec2(11.3, 6.7);
    a *= 0.48;
  }
  return v;
}

float turbulence2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * abs(vnoise2(p) * 2.0 - 1.0);
    p = rot * p * 2.08 + vec2(5.2, 11.4);
    a *= 0.5;
  }
  return v;
}

// Returns vec2(F1, F2 - F1) so F2-F1 yields crisp rock fracture cracks instead of spots
vec2 worleyCracks2(vec2 p) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = vec2(hash21(n + g), hash21(n + g + vec2(17.3, 41.7)));
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return vec2(sqrt(d1), sqrt(d2) - sqrt(d1));
}

float worley2(vec2 p) {
  return worleyCracks2(p).x;
}

vec4 heightBlendWeights(vec4 w, vec4 h, float depth) {
  vec4 v = w + h;
  float maxH = max(max(v.x, v.y), max(v.z, v.w)) - depth;
  vec4 b = max(v - vec4(maxH), vec4(0.0));
  return b / (b.x + b.y + b.z + b.w + 1e-5);
}
`;

export function createSkyMaterial(uniforms) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: uniforms.uSunDir,
      uTime: uniforms.uTime,
      uZenithColor: uniforms.uZenithColor,
      uHorizonColor: uniforms.uHorizonColor,
      uBottomColor: uniforms.uBottomColor,
      uSunColor: uniforms.uSunColor,
      uNightFactor: uniforms.uNightFactor,
      uWind: uniforms.uWind,
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uBottomColor;
      uniform vec3 uSunColor;
      uniform float uNightFactor;
      uniform float uWind;
      varying vec3 vWorldDir;
      ${GLSL_NOISE}

      void main() {
        vec3 d = normalize(vWorldDir);
        float up = d.y;

        // Sky dome gradient: soft Rayleigh/Mie warmth near horizon
        vec3 sky = up >= 0.0
          ? mix(uHorizonColor, uZenithColor, pow(clamp(up, 0.0, 1.0), 0.56))
          : mix(uHorizonColor, uBottomColor, pow(clamp(-up, 0.0, 1.0), 0.62));

        // Subtle horizon atmospheric glow belt
        float belt = exp(-abs(up) * 7.5);
        sky = mix(sky, uHorizonColor * 1.18, belt * 0.45);

        // Mie forward-scattered sun halo + crisp solar disc (fade completely below horizon / at night so NO second blue moon!)
        float sunAbove = smoothstep(-0.04, 0.08, uSunDir.y);
        float sunVis = sunAbove * smoothstep(0.88, 0.18, uNightFactor);
        float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
        float haloWide = pow(sunDot, 5.0) * 0.34;
        float haloTight = pow(sunDot, 42.0) * 0.95;
        float sunDisc = smoothstep(0.9985, 0.9996, sunDot) * 8.5;
        sky += uSunColor * (haloWide + haloTight + sunDisc) * sunVis;

        // Crisp twinkling night stars when dusk/night settles
        if (uNightFactor > 0.05 && up > -0.05) {
          vec2 suv = d.xz / (abs(d.y) + 0.25) * 95.0;
          vec2 sid = floor(suv);
          vec2 sf = fract(suv) - 0.5;
          float rnd = hash21(sid);
          if (rnd > 0.972) {
            float star = smoothstep(0.22, 0.02, length(sf));
            float twinkle = 0.68 + 0.32 * sin(uTime * (2.0 + rnd * 4.0) + rnd * 50.0);
            float vis = smoothstep(-0.02, 0.28, up) * uNightFactor;
            sky += vec3(0.85, 0.92, 1.0) * star * twinkle * vis * 1.9;
          }
          // Single clear moon opposite the sun (matches exact moonlight shadow vector in main.js!)
          vec3 moonDir = normalize(vec3(-uSunDir.x * 0.8, max(0.32, -uSunDir.y * 0.85 + 0.28), -uSunDir.z * 0.8));
          float md = max(dot(d, moonDir), 0.0);
          float moonDisc = smoothstep(0.9978, 0.9988, md);
          float moonHalo = pow(md, 16.0) * 0.28;
          sky += vec3(0.76, 0.87, 1.0) * (moonDisc * 2.8 + moonHalo) * smoothstep(0.30, 0.72, uNightFactor);
        }

        // High drifting wispy cirrus/cumulus cloud strata
        if (up > 0.02) {
          vec2 cuv = d.xz / (up + 0.19) * 1.15;
          float drift = uTime * 0.012 * (0.35 + uWind * 0.65);
          vec2 warp = vec2(fbm3o(cuv * 0.9 + drift), fbm3o(cuv * 0.9 - drift * 0.6 + 4.2)) * 0.6;
          float c1 = fbm3o(cuv * 1.25 + warp + vec2(drift, drift * 0.35));
          float c2 = fbm3o(cuv * 2.6 - vec2(drift * 1.3, 0.0) + 9.1);
          float cloudDensity = smoothstep(0.47, 0.78, c1 * 0.72 + c2 * 0.28);
          float horizonFade = smoothstep(0.02, 0.22, up);
          // Sunlit silver-gold rim facing sun
          vec2 sunStep = normalize(uSunDir.xz + vec2(1e-4)) * 0.14;
          float cLit = fbm3o((cuv + sunStep) * 1.25 + warp + vec2(drift, drift * 0.35));
          float shade = clamp(0.58 + (c1 - cLit) * 2.4, 0.28, 1.0);
          vec3 cloudShadow = mix(uZenithColor * 0.78, uHorizonColor * 0.86, 0.55);
          vec3 cloudBright = mix(uHorizonColor * 1.15, uSunColor * 1.45, 0.42 + 0.45 * pow(sunDot, 3.0));
          vec3 cloudCol = mix(cloudShadow, cloudBright, shade);
          sky = mix(sky, cloudCol, cloudDensity * horizonFade * (0.72 - uNightFactor * 0.32));
        }

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });
}

// Lightweight reusable snow-accumulation coating for roofs, stone bridges, pillars, and wooden decks
export function applySnowCapShader(material, sharedUniforms, cacheKey = 'snow-cap-v1') {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSnowAccum = sharedUniforms.uSnowAccum;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSnowN;\nvarying vec3 vSnowW;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvSnowN = normalize(mat3(modelMatrix) * objectNormal);\nvSnowW = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uSnowAccum;\nvarying vec3 vSnowN;\nvarying vec3 vSnowW;\n' + GLSL_NOISE)
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        #include <map_fragment>
        if (uSnowAccum > 0.01) {
          float sNoise = fbm3o(vSnowW.xz * 1.45) * 0.25;
          float sMask = smoothstep(0.45 - uSnowAccum * 0.22, 0.82 - uSnowAccum * 0.14, normalize(vSnowN).y + sNoise) * clamp(uSnowAccum * 1.25, 0.0, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.90, 0.96), sMask * 0.94);
        }
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        if (uSnowAccum > 0.01) {
          float sMaskR = smoothstep(0.45, 0.82, normalize(vSnowN).y) * uSnowAccum;
          roughnessFactor = mix(roughnessFactor, 0.62, sMaskR);
        }
        `
      );
  };
  material.customProgramCacheKey = () => cacheKey;
}

// Enhance MeshStandardMaterial with triplanar limestone strata, height-blended moss/meadow/wet-rock splatting, and crevice AO.
export function applyIslandTerrainShader(material, sharedUniforms) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWaterLevel = { value: sharedUniforms.waterLevel };
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uDryness = sharedUniforms.uDryness;
    shader.uniforms.uRain = sharedUniforms.uRain;
    shader.uniforms.uSnowAccum = sharedUniforms.uSnowAccum;
    shader.uniforms.uStorm = sharedUniforms.uStorm;
    shader.uniforms.uScorch0 = sharedUniforms.uScorch0;
    shader.uniforms.uScorch1 = sharedUniforms.uScorch1;
    shader.uniforms.uScorch2 = sharedUniforms.uScorch2;
    shader.uniforms.uScorch3 = sharedUniforms.uScorch3;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute float aWetness;
        attribute float aPath;
        varying vec3 vObjPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying float vWetness;
        varying float vPath;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        vObjPos = position;
        vec4 wp_i = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = wp_i.xyz;
        vWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
        vWetness = aWetness;
        vPath = aPath;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform float uWaterLevel;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uDryness;
        uniform float uRain;
        uniform float uSnowAccum;
        uniform float uStorm;
        uniform vec4 uScorch0;
        uniform vec4 uScorch1;
        uniform vec4 uScorch2;
        uniform vec4 uScorch3;
        varying vec3 vObjPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying float vWetness;
        varying float vPath;
        ${GLSL_NOISE}
        `
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        #include <map_fragment>
        vec3 wp = vObjPos;
        vec3 wn = normalize(vWorldNorm);

        // Triplanar noise samples prevent vertical cliff UV stretching
        vec3 blendW = pow(abs(wn), vec3(4.0));
        blendW /= max(blendW.x + blendW.y + blendW.z, 1e-4);
        float nXY = fbm2(wp.xy * 0.42);
        float nYZ = fbm2(wp.yz * 0.42 + vec2(3.7, 9.2));
        float nXZ = fbm2(wp.xz * 0.55 + vec2(7.1, 2.4));
        float rockMacro = nXY * blendW.z + nYZ * blendW.x + nXZ * blendW.y;
        float fineDetail = fbm2(wp.xz * 2.1 + wp.yy * 1.4);

        // True rock fracture edges (F2 - F1) blended across triplanar axes (no polka dots!)
        float crackXY = worleyCracks2(wp.xy * 0.72 + rockMacro * 0.45).y;
        float crackYZ = worleyCracks2(wp.yz * 0.72 + rockMacro * 0.45 + vec2(5.1, 2.9)).y;
        float crackXZ = worleyCracks2(wp.xz * 0.85 + rockMacro * 0.35).y;
        float crackEdge = crackXY * blendW.z + crackYZ * blendW.x + crackXZ * blendW.y;

        // Vertical karst weathering streaks & limestone strata bands
        float vStreak = fbm2(vec2(atan(wp.z, wp.x) * 14.0, wp.y * 0.38));
        float strataWarp = wp.y * 0.88 + fbm2(wp.xz * 0.25) * 1.95;
        float band1 = sin(strataWarp * 4.2) * 0.5 + 0.5;
        float band2 = sin(strataWarp * 10.6 + rockMacro * 2.2) * 0.5 + 0.5;
        float strataMask = band1 * 0.62 + band2 * 0.38;

        // Material layer colors (linear RGB)
        vec3 grassLush = vec3(0.11, 0.245, 0.064);
        vec3 grassSun  = vec3(0.245, 0.315, 0.072);
        vec3 mossDeep  = vec3(0.058, 0.145, 0.044);
        vec3 pathStone = vec3(0.45, 0.39, 0.30);
        vec3 limestone = vec3(0.39, 0.33, 0.26);
        vec3 ochreBand = vec3(0.46, 0.30, 0.18);
        vec3 slateDark = vec3(0.10, 0.108, 0.125);

        // High-frequency textured meadow grass: directional blade micro-fibers + clover patches + soil dappling
        float grassBladeTex = fbm2(wp.xz * 9.5 + vec2(fbm2(wp.xz * 3.2), 0.0) * 0.8);
        float grassClover = smoothstep(0.55, 0.82, fbm2(wp.xz * 4.1 + vec2(11.3, 5.7)));
        float grassTuft = worleyCracks2(wp.xz * 5.2).x;
        vec3 grassCol = mix(grassLush, grassSun, smoothstep(0.28, 0.78, rockMacro + fineDetail * 0.25));
        grassCol = mix(grassCol, mossDeep, smoothstep(0.45, 0.84, fbm2(wp.xz * 1.15 + 12.0)) * 0.55);
        grassCol *= mix(0.74, 1.24, grassBladeTex);
        grassCol = mix(grassCol, vec3(0.08, 0.19, 0.045), grassClover * 0.38);
        grassCol *= mix(0.84, 1.08, smoothstep(0.05, 0.55, grassTuft));

        // SUMMER: golden sunlit hay + dried brown-ochre grass patches
        if (uDryness > 0.01) {
          float dryPatch = smoothstep(0.32, 0.72, fbm2(wp.xz * 0.24 + vec2(3.3, -7.1)));
          vec3 dryHay = vec3(0.46, 0.38, 0.14);
          vec3 parched = vec3(0.34, 0.24, 0.11);
          grassCol = mix(grassCol, mix(dryHay, parched, dryPatch), uDryness * (0.42 + dryPatch * 0.52));
        }

        // Scattered standing puddles ONLY on flat low pockets (NEVER turn sloped grass into mirror glass!)
        float puddleNoise = fbm3o(wp.xz * 0.38 + vec2(9.1, -3.4));
        float pLow = mix(0.68, 0.44, clamp(uRain * 0.75 + uStorm * 0.35, 0.0, 1.0));
        float flatGround = smoothstep(0.84, 0.96, wn.y) * smoothstep(1.9, 2.35, wp.y);
        float puddleMask = smoothstep(pLow, pLow + 0.09, puddleNoise) * flatGround * (1.0 - vPath * 0.72);
        // Damp turf/soil darkening in rain is soft & matte (distinct from reflective standing water!)
        float dampEnv = clamp(uRain * 0.52 + uStorm * 0.45, 0.0, 0.65);
        float localWet = clamp(max(vWetness, puddleMask * 0.88), 0.0, 1.0);

        // Cliff rock color combining strata + vertical streaks + underside slate transition
        float underDark = smoothstep(-0.2, -8.2, wp.y);
        vec3 cliffCol = mix(limestone, ochreBand, smoothstep(0.34, 0.82, strataMask) * 0.85);
        cliffCol *= mix(0.76, 1.14, vStreak);
        cliffCol = mix(cliffCol, slateDark, underDark * 0.74 + (1.0 - rockMacro) * 0.16);
        // Subtle crevice darkening along true fracture lines (F2 - F1)
        float crackAO = smoothstep(0.0, 0.085, crackEdge);
        cliffCol *= mix(0.56, 1.06, crackAO);

        // Height-blended splatting: forbid grass on underside tips & steep rock faces!
        float topOnly = smoothstep(0.15, 1.35, wp.y);
        float slopeUp = smoothstep(0.48, 0.80, wn.y + (rockMacro - 0.5) * 0.14) * topOnly;
        float wGrass = slopeUp * (1.0 - vPath) * (1.0 - smoothstep(0.55, 0.95, vWetness));
        float wPath = clamp(vPath * slopeUp * 1.25, 0.0, 1.0);
        float wRock = clamp(1.0 - slopeUp, 0.0, 1.0);
        float wWet = clamp(vWetness, 0.0, 1.0);

        float cobbleEdge = worleyCracks2(wp.xz * 2.15).y;
        float cobbleCellHash = hash21(floor(wp.xz * 2.15));
        float macroStain = fbm2(wp.xz * 0.28 + vec2(4.2, -6.1));
        vec4 hVals = vec4(
          fineDetail * 0.72,
          smoothstep(0.02, 0.25, cobbleEdge) * 0.82,
          strataMask * 0.65 + rockMacro * 0.35,
          (1.0 - fineDetail) * 0.55
        );
        vec4 bw = heightBlendWeights(vec4(wGrass, wPath, wRock, wWet), hVals, 0.22);

        // #17 Break the Repeat: per-stone tint + macro weathering blotches + mossy mortar seams
        vec3 cobbleTint = mix(vec3(0.86, 0.84, 0.80), vec3(1.12, 1.04, 0.94), cobbleCellHash);
        vec3 cobbleCol = pathStone * cobbleTint * mix(0.74, 1.18, smoothstep(0.18, 0.62, fineDetail));
        cobbleCol *= mix(0.76, 1.08, macroStain);
        float mortarAO = smoothstep(0.015, 0.095, cobbleEdge);
        cobbleCol = mix(mossDeep * 0.85, cobbleCol, mortarAO);
        cobbleCol *= mix(0.60, 1.0, mortarAO);

        vec3 wetBed = mix(vec3(0.08, 0.11, 0.10), vec3(0.18, 0.16, 0.11), fineDetail);

        vec3 albedo = grassCol * bw.x + cobbleCol * bw.y + cliffCol * bw.z + wetBed * bw.w;

        // #1 Wet the Ground (Cobblestone paths ONLY — stretched soft specular streaks in rain; grass stays matte!)
        if (wPath > 0.25 && dampEnv > 0.08 && wn.y > 0.75) {
          vec3 Vc = normalize(cameraPosition - vWorldPos);
          vec3 Lc = normalize(uSunDir);
          vec3 Hc = normalize(Lc + Vc);
          float streak = pow(max(dot(wn, Hc), 0.0), mix(18.0, 42.0, dampEnv)) * smoothstep(0.35, 0.75, macroStain);
          albedo += uSunColor * streak * dampEnv * wPath * 0.26;
        }

        // Subtle hanging moss creeping down the upper cliff rim
        float rimBand = smoothstep(0.85, 2.25, wp.y) * smoothstep(0.0, 0.45, wn.y + 0.36);
        float mossStreak = smoothstep(0.42, 0.78, fbm2(vec2(atan(wp.z, wp.x) * 10.0, wp.y * 0.45)));
        albedo = mix(albedo, mossDeep * 1.15, rimBand * mossStreak * (1.0 - slopeUp) * 0.8);

        // Porosity darkening: gentle matte darkening for damp rain turf, deeper for wet riverbed & standing puddles
        float porosity = clamp(max(localWet * 0.72, dampEnv * 0.48), 0.0, 0.82);
        albedo *= mix(1.0, 0.56, porosity);

        // Specular sky reflection + active raindrop splatter rings STRICTLY inside flat standing puddles
        // In active rain, falling drops shatter mirror reflections into soft dappled shimmer!
        if (puddleMask > 0.08 && wn.y > 0.82) {
          float rainSplatter = clamp(uRain * 0.9 + uStorm * 0.95, 0.0, 1.0);
          vec2 ripCell = wp.xz * 2.1;
          vec2 rid = floor(ripCell);
          vec2 rf = fract(ripCell) - 0.5;
          float rnd = hash21(rid);
          float rPhase = uTime * (0.75 + rainSplatter * 1.4) + rnd;
          float rEpoch = floor(rPhase);
          float cycle = fract(rPhase);
          vec2 dropOff = (vec2(hash21(rid + rEpoch * 1.73 + 4.1), hash21(rid + rEpoch * 2.31 + 9.7)) - 0.5) * 0.68;
          float rDist = length(rf - dropOff);
          float ringGate = step(mix(0.62, 0.12, rainSplatter), hash21(rid + rEpoch * 3.17));
          float ring = sin((rDist - cycle * 0.44) * 44.0) * exp(-abs(rDist - cycle * 0.44) * 16.0) * (1.0 - cycle) * ringGate;
          vec3 puddleN = normalize(vec3(ring * (0.28 + rainSplatter * 0.25), 1.0, ring * (0.28 + rainSplatter * 0.25)));
          vec3 Vw = normalize(cameraPosition - vWorldPos);
          // Raindrops break up grazing Fresnel glare so puddles never look like polished glass!
          float fWet = (0.04 + 0.52 * pow(1.0 - max(dot(puddleN, Vw), 0.0), 4.0)) * mix(1.0, 0.42, rainSplatter);
          vec3 skyRefl = mix(vec3(0.28, 0.33, 0.38), uSunColor * 0.44, clamp(dot(reflect(-Vw, puddleN), normalize(uSunDir)) * 0.5 + 0.5, 0.0, 1.0));
          albedo = mix(albedo, skyRefl * 0.72, fWet * puddleMask * 0.46);
          // Crisp subtle raindrop splatter ring highlights
          albedo += vec3(0.32, 0.40, 0.46) * max(0.0, ring) * puddleMask * rainSplatter * 0.28;
        }

        // Submerged animated Voronoi caustics strictly inside the carved stream bed (never on outer rim!)
        if (vWetness > 0.55 && vObjPos.y < uWaterLevel + 0.04) {
          vec2 cpos = vObjPos.xz * 1.45;
          float c1 = worleyCracks2(cpos + uTime * vec2(0.18, 0.11)).y;
          float c2 = worleyCracks2(cpos * 1.32 - uTime * vec2(0.15, -0.14)).y;
          float caustic = pow(clamp(1.0 - min(c1, c2) * 3.8, 0.0, 1.0), 2.5) * 1.85;
          float depthFade = smoothstep(uWaterLevel + 0.04, uWaterLevel - 0.22, vObjPos.y) * smoothstep(0.55, 0.9, vWetness);
          albedo += uSunColor * caustic * depthFade * 0.28;
        }

        // #14 Underside crevice darkening + base-of-slope hollow cavity AO
        float undersideAO = mix(0.54, 1.0, smoothstep(-10.0, 2.2, wp.y));
        float hollowAO = mix(0.84, 1.0, smoothstep(0.58, 0.94, wn.y + fineDetail * 0.12));
        vec3 finalAlbed = albedo * undersideAO * mix(1.0, hollowAO, slopeUp);

        // Localized biome SCORCH & ASH patches underneath burning/burned crates & stumps (heals in rain!)
        float sc = 0.0;
        sc = max(sc, smoothstep(uScorch0.z, uScorch0.z * 0.25, length(vObjPos.xz - uScorch0.xy)) * uScorch0.w);
        sc = max(sc, smoothstep(uScorch1.z, uScorch1.z * 0.25, length(vObjPos.xz - uScorch1.xy)) * uScorch1.w);
        sc = max(sc, smoothstep(uScorch2.z, uScorch2.z * 0.25, length(vObjPos.xz - uScorch2.xy)) * uScorch2.w);
        sc = max(sc, smoothstep(uScorch3.z, uScorch3.z * 0.25, length(vObjPos.xz - uScorch3.xy)) * uScorch3.w);
        if (sc > 0.01 && wn.y > 0.55) {
          float ashNoise = fbm3o(wp.xz * 2.2);
          vec3 charSoil = vec3(0.055, 0.045, 0.04);
          vec3 ashGrey  = vec3(0.24, 0.225, 0.21);
          finalAlbed = mix(finalAlbed, mix(charSoil, ashGrey, smoothstep(0.32, 0.78, ashNoise) * 0.72), sc * 0.92);
        }

        // TYPHOON: dusty grit haze clinging across exposed surfaces
        if (uStorm > 0.01) {
          finalAlbed = mix(finalAlbed, vec3(0.28, 0.24, 0.19), uStorm * 0.28);
        }

        // WINTER: gradual accumulating snow blanket across upward terrain, slopes & paths (icy pale blue puddles)
        if (uSnowAccum > 0.01) {
          float snowDrift = fbm2(wp.xz * 0.72) * 0.24;
          float snowSlope = smoothstep(0.42 - uSnowAccum * 0.2, 0.78 - uSnowAccum * 0.12, wn.y + snowDrift) * smoothstep(0.0, 1.5, wp.y);
          vec3 snowCol = mix(vec3(0.82, 0.89, 0.96), vec3(0.95, 0.97, 1.0), smoothstep(0.25, 0.75, rockMacro));
          vec3 iceCol = vec3(0.56, 0.74, 0.86);
          finalAlbed = mix(finalAlbed, mix(snowCol, iceCol, puddleMask * 0.65), snowSlope * clamp(uSnowAccum * 1.25, 0.0, 1.0));
        }

        diffuseColor.rgb = finalAlbed;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        // Physically grounded roughness: falling rain splatters puddles (raising roughness 0.26 -> 0.56!) so ZERO blinding white glare!
        float rainSplatterR = clamp(uRain * 0.9 + uStorm * 0.95, 0.0, 1.0);
        float dampRough = mix(0.88, 0.66, dampEnv);
        float puddleTargetR = mix(0.28, 0.56, rainSplatterR);
        float waterRough = mix(dampRough, puddleTargetR, clamp(max(puddleMask * 0.95, vWetness * 0.72), 0.0, 1.0));
        float dynRough = mix(waterRough, 0.52, vPath * dampEnv * 0.75);
        if (uSnowAccum > 0.01) {
          float snowR = smoothstep(0.42 - uSnowAccum * 0.2, 0.78 - uSnowAccum * 0.12, wn.y) * smoothstep(0.0, 1.5, wp.y) * uSnowAccum;
          dynRough = mix(dynRough, mix(0.74, 0.28, puddleMask), snowR);
        }
        roughnessFactor = dynRough;
        `
      );
  };
  material.customProgramCacheKey = () => 'island-terrain-v1';
}

export function createWaterMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uSunDir: sharedUniforms.uSunDir,
      uSunColor: sharedUniforms.uSunColor,
      uSkyColor: sharedUniforms.uZenithColor,
      uHorizonColor: sharedUniforms.uHorizonColor,
      uNightFactor: sharedUniforms.uNightFactor,
      uWind: sharedUniforms.uWind,
      uRain: sharedUniforms.uRain,
      uStorm: sharedUniforms.uStorm,
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      uniform float uRain;
      uniform float uStorm;
      attribute float aFoam;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying float vFoam;
      varying float vWave;
      void main() {
        vUv = uv;
        vFoam = aFoam;
        vec3 p = position;
        float speed = 0.85 + uWind * 0.65 + uStorm * 1.1;
        // Non-uniform multi-directional wind waves (irrational angles + phase warp so ZERO grid uniformity!)
        float amp = 1.0 + uWind * 0.55 + uStorm * 1.45 + uRain * 0.35;
        float warp = sin(p.x * 0.67 + p.z * 0.93) * 1.45 + cos(p.z * 0.51 - p.x * 0.82) * 1.1;
        float w1 = sin(p.x * 1.93 + p.z * 0.74 + warp - uTime * 2.9 * speed) * 0.020 * amp;
        float w2 = sin(p.z * 3.17 - p.x * 1.41 - warp * 0.6 - uTime * 2.4 * speed + 1.9) * 0.014 * amp;
        float w3 = sin(p.x * 4.82 - p.z * 2.96 + warp * 0.4 - uTime * 4.4 * speed + 3.7) * 0.008 * amp;
        float w4 = sin(p.x * 2.61 + p.z * 4.38 - uTime * 3.6 * speed + 5.1) * 0.006 * amp;
        p.y += (w1 + w2 + w3 + w4);
        vWave = w1 + w2 + w3 + w4;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uHorizonColor;
      uniform float uNightFactor;
      uniform float uWind;
      uniform float uRain;
      uniform float uStorm;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying float vFoam;
      varying float vWave;
      ${GLSL_NOISE}

      // Vlachos dual-phase flow advection on procedural turbulence + Voronoi ripples
      float flowCaustic(vec2 p, vec2 dir, float t, float strength) {
        float noiseOff = hash21(floor(p * 3.0)) * 0.35;
        float ph0 = fract(t + noiseOff);
        float ph1 = fract(t + 0.5 + noiseOff);
        vec2 uv0 = p - dir * (ph0 - 0.5) * strength + floor(t + noiseOff) * vec2(0.17, 0.23);
        vec2 uv1 = p - dir * (ph1 - 0.5) * strength + floor(t + 0.5 + noiseOff) * vec2(0.17, 0.23);
        float w = abs(2.0 * ph0 - 1.0);
        float c0 = pow(min(worley2(uv0 * 1.6), worley2(uv0 * 2.3 + 4.2)), 2.2);
        float c1 = pow(min(worley2(uv1 * 1.6), worley2(uv1 * 2.3 + 4.2)), 2.2);
        return mix(c0, c1, w);
      }

      void main() {
        vec2 wp = vWorldPos.xz;
        float flowSpeed = 0.28 + uWind * 0.20 + uStorm * 0.35;
        vec2 flowDir = normalize(vec2(0.12 + uStorm * 0.65, 1.0)); // pushes downwind (+X) in storms!

        // Perturbed normal from dual-phase flow + wind-driven capillary ripples
        float eps = 0.08;
        float t = uTime * flowSpeed;
        float chopBoost = 1.45 + uWind * 0.55 + uStorm * 2.4;
        float hC = flowCaustic(wp * 0.72, flowDir, t, 1.25) * 0.4 + fbm3o(wp * 1.7 - flowDir * uTime * (0.75 + uStorm * 1.8)) * 0.6;
        float hR = flowCaustic((wp + vec2(eps, 0.0)) * 0.72, flowDir, t, 1.25) * 0.4 + fbm3o((wp + vec2(eps, 0.0)) * 1.7 - flowDir * uTime * (0.75 + uStorm * 1.8)) * 0.6;
        float hU = flowCaustic((wp + vec2(0.0, eps)) * 0.72, flowDir, t, 1.25) * 0.4 + fbm3o((wp + vec2(0.0, eps)) * 1.7 - flowDir * uTime * (0.75 + uStorm * 1.8)) * 0.6;
        vec3 N = normalize(vec3((hC - hR) * chopBoost, 1.0, (hC - hU) * chopBoost));

        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(L + V);

        // Beer-Lambert shallow emerald-turquoise to deep alpine teal tint
        vec3 shallowCol = vec3(0.12, 0.46, 0.44);
        vec3 deepCol    = vec3(0.025, 0.16, 0.24);
        float centerDepth = clamp(1.0 - vFoam * 0.85, 0.0, 1.0);
        vec3 baseCol = mix(shallowCol, deepCol, centerDepth * 0.78);

        // Schlick Fresnel sky reflection
        float ndotv = max(dot(N, V), 0.0);
        float fresnel = 0.04 + 0.96 * pow(1.0 - ndotv, 4.2);
        vec3 R = reflect(-V, N);
        vec3 reflCol = mix(uHorizonColor, uSkyColor, smoothstep(0.0, 0.72, R.y));

        // Crisp sun specular sparkle + gentle caustics lift + rain-amplified concentric splash/fish ripples
        float spec = pow(max(dot(N, H), 0.0), 190.0) * 4.2;
        float causticGlow = flowCaustic(wp * 0.95, flowDir, t * 1.2, 1.0) * 0.24;
        float rainDensity = clamp(uRain + uStorm * 0.85, 0.0, 1.0);
        vec2 ripG = wp * mix(0.62, 1.45, rainDensity);
        vec2 rCell = floor(ripG);
        vec2 rFrac = fract(ripG) - 0.5;
        float rRnd = hash21(rCell + 3.1);
        float rPhase = uTime * (0.55 + rainDensity * 1.35) + rRnd;
        float rEpoch = floor(rPhase);
        float rCyc = fract(rPhase);
        vec2 rOff = (vec2(hash21(rCell + rEpoch * 1.91 + 5.7), hash21(rCell + rEpoch * 2.63 + 11.3)) - 0.5) * 0.64;
        float rD = length(rFrac - rOff);
        float ringGate = step(mix(0.58, 0.14, rainDensity), hash21(rCell + rEpoch * 2.97 + 1.3));
        float splashRing = smoothstep(0.055, 0.0, abs(rD - rCyc * 0.44)) * (1.0 - rCyc) * ringGate;

        vec3 col = mix(baseCol + causticGlow * vec3(0.28, 0.65, 0.62) * (1.0 - uNightFactor * 0.6), reflCol, fresnel * 0.76);
        col += uSunColor * spec * (1.0 - uNightFactor * 0.82);
        col += vec3(0.75, 0.92, 0.96) * splashRing * (0.24 + rainDensity * 0.36);

        // Turbulence foam along shoreline, waterfall lip, AND wispy wind-streaked storm whitecaps (no polka dots!)
        float foamNoise = turbulence2(wp * 2.1 - flowDir * uTime * (1.25 + uStorm * 1.6));
        float crestNoise = fbm3o(wp * vec2(1.8, 4.8) - flowDir * uTime * (1.9 + uStorm * 2.2));
        float whiteCap = smoothstep(0.024, 0.068, vWave) * smoothstep(0.46, 0.80, crestNoise) * clamp(uStorm * 1.1 + max(0.0, uWind - 1.3) * 0.4, 0.0, 1.0);
        float foamMask = smoothstep(0.32, 0.84, vFoam + foamNoise * 0.34 - 0.12) + whiteCap * 0.58;
        foamMask = clamp(foamMask, 0.0, 0.92);
        vec3 foamCol = mix(uHorizonColor * 0.9, vec3(0.95, 0.97, 1.0), 0.65);
        col = mix(col, foamCol, foamMask * 0.78);

        float alpha = clamp(mix(0.52, 0.90, fresnel) + foamMask * 0.3, 0.0, 0.95);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export function createWaterfallMaterial(sharedUniforms, opts = {}) {
  const isOuter = Boolean(opts.isOuter);
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: !isOuter,
    side: THREE.FrontSide,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uSunDir: sharedUniforms.uSunDir,
      uSunColor: sharedUniforms.uSunColor,
      uSkyColor: sharedUniforms.uZenithColor,
      uHorizonColor: sharedUniforms.uHorizonColor,
      uNightFactor: sharedUniforms.uNightFactor,
      uWind: sharedUniforms.uWind,
      uStorm: sharedUniforms.uStorm,
      uIsOuter: { value: isOuter ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      uniform float uStorm;
      uniform float uIsOuter;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      varying float vBillow;
      void main() {
        vUv = uv;
        vec3 p = position;
        float fall = 1.0 - uv.y;
        float theta = uv.x * 6.2831853;
        // Organic 3D billowing water flutes & rolling surges moving downward along the closed tube
        float surge1 = sin(uv.y * 16.0 + uTime * (7.2 + uStorm * 3.5) + sin(theta * 3.0) * 1.4);
        float surge2 = cos(uv.y * 26.0 + uTime * (10.4 + uStorm * 4.2) + theta * 5.0);
        float flute = 0.08 * (0.6 + 0.4 * uIsOuter) * (surge1 * 0.65 + surge2 * 0.35);
        float lipGrow = smoothstep(0.0, 0.22, fall);
        p += normal * flute * (0.35 + 0.85 * lipGrow);
        vBillow = surge1 * 0.5 + 0.5;
        // REAL ballistic directional wind swerve along +X (tight outer spray sheath hugging the core!)
        float windBend = (max(0.0, uWind - 0.6) * 0.95 + uStorm * 3.85) * pow(fall, 1.45);
        float gustWhip = sin(uTime * (2.6 + uStorm * 3.6) - fall * 6.2) * (0.12 + uStorm * 0.52) * fall;
        float spraySpread = uIsOuter * uStorm * pow(fall, 1.4) * 0.18;
        p.x += windBend + gustWhip + spraySpread;
        p.z += cos(uTime * (2.1 + uStorm * 2.5) - fall * 5.0) * (0.08 + uStorm * 0.28) * fall;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vWorldNorm = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uHorizonColor;
      uniform float uNightFactor;
      uniform float uIsOuter;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      varying float vBillow;
      ${GLSL_NOISE}

      void main() {
        float flow = uTime * (1.55 + uIsOuter * 0.45);
        // Seamless wrapped angular UV so the closed 3D water column has ZERO seam line!
        float ang = vUv.x * 6.2831853;
        vec2 uvA = vec2(sin(ang) * 2.2 + cos(ang) * 1.4 + 3.0, vUv.y * 2.8 + flow);
        vec2 uvB = vec2(cos(ang) * 3.8 - sin(ang) * 2.1 + 7.0, vUv.y * 4.4 + flow * 1.65);

        float streaks = fbm3o(uvA) * 0.58 + turbulence2(uvB) * 0.52;
        float foamEdge = smoothstep(0.80, 1.0, vUv.y); // thick churning crest foam at lip
        float fadeBottom = smoothstep(0.0, 0.30, vUv.y); // dissolves cleanly into cloud mist

        vec3 N = normalize(vWorldNorm);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(L + V);

        float ndotv = abs(dot(N, V));
        // Strong volumetric Fresnel sheen on rounded side cheeks + crisp sun specular sparkle
        float fresnel = 0.08 + 0.92 * pow(1.0 - ndotv, 2.8);
        float backlit = pow(clamp(dot(V, -L), 0.0, 1.0), 2.8) * 0.65;
        float spec = pow(max(dot(N, H), 0.0), 64.0) * 1.15;

        // Deep emerald-cobalt thick interior core vs bright aerated frothy spray sheath
        vec3 deepWater = vec3(0.04, 0.27, 0.39);
        vec3 aquaWater = vec3(0.16, 0.56, 0.67);
        vec3 coreCol = mix(deepWater, aquaWater, clamp(streaks * 0.72 + vBillow * 0.32, 0.0, 1.0));
        vec3 foamWhite = mix(uHorizonColor * 0.85, vec3(0.95, 0.98, 1.0), 0.80);

        float foamMask = clamp(smoothstep(uIsOuter > 0.5 ? 0.36 : 0.56, 0.86, streaks + vBillow * 0.14) + foamEdge * 0.85, 0.0, 1.0);
        vec3 col = mix(coreCol, foamWhite, foamMask);

        // Directional diffuse shading so the 3D cylinder shows unmistakable light side & shadow side!
        float diff = 0.42 + 0.58 * clamp(dot(N, L) * 0.65 + 0.35, 0.0, 1.0);
        col *= mix(diff, 1.0, foamMask * 0.55);

        col = mix(col, mix(uHorizonColor, uSkyColor, 0.45), fresnel * 0.28 * (1.0 - foamMask * 0.6));
        col += uSunColor * (backlit * 0.55 + spec * 0.75) * (1.0 - uNightFactor * 0.72);
        // Subtle bioluminescent teal shimmer at night
        col += vec3(0.14, 0.52, 0.62) * uNightFactor * 0.24 * smoothstep(0.4, 0.9, streaks);

        float alpha = uIsOuter > 0.5
          ? fadeBottom * clamp(foamMask * 0.62 + streaks * 0.22 - 0.12, 0.0, 0.68)
          : fadeBottom * clamp(0.76 + streaks * 0.20 + foamEdge * 0.12, 0.0, 0.96);

        if (alpha < 0.03) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

// Volumetric 3D Ghibli/painterly sphere-cluster canopy shader with radial normal transfer + backlit SSS
export function createCanopyPuffMaterial(sharedUniforms, options = {}) {
  const dayColor = new THREE.Color(options.dayColor ?? 0x4f8c2f);
  const shadowColor = new THREE.Color(options.shadowColor ?? 0x1e3f1c);
  const tipColor = new THREE.Color(options.tipColor ?? 0x99c944);
  const sssColor = new THREE.Color(options.sssColor ?? 0xd8eb68);

  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: sharedUniforms.uTime,
      uWind: sharedUniforms.uWind,
      uSunDir: sharedUniforms.uSunDir,
      uSunColor: sharedUniforms.uSunColor,
      uSkyColor: sharedUniforms.uZenithColor,
      uHorizonColor: sharedUniforms.uHorizonColor,
      uNightFactor: sharedUniforms.uNightFactor,
      uSnowAccum: sharedUniforms.uSnowAccum,
      uDryness: sharedUniforms.uDryness,
      uDayColor: { value: dayColor },
      uShadowColor: { value: shadowColor },
      uTipColor: { value: tipColor },
      uSSSColor: { value: sssColor },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      attribute vec3 aClusterCenter;
      attribute float aColorMix;
      attribute float aPhase;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying float vMix;
      void main() {
        vMix = aColorMix;
        vLocalPos = position;
        vec3 p = position;

        // Organic wind breath & gentle sway per puff cluster
        float w = 0.25 + uWind * 0.85;
        p.x += sin(uTime * 1.4 + aPhase * 6.2831 + position.y * 0.6) * 0.085 * w;
        p.z += cos(uTime * 1.1 + aPhase * 5.0 + position.x * 0.6) * 0.065 * w;

        // Normal Transfer: point vertex normal radially out from its sphere-cluster center (+ slight upward lift)
        vec3 clusterN = normalize(normalize(position - aClusterCenter) * 0.78 + vec3(0.0, 0.28, 0.0));
        vNormalW = normalize(mat3(modelMatrix) * clusterN);

        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uHorizonColor;
      uniform float uNightFactor;
      uniform float uSnowAccum;
      uniform float uDryness;
      uniform vec3 uDayColor;
      uniform vec3 uShadowColor;
      uniform vec3 uTipColor;
      uniform vec3 uSSSColor;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying float vMix;
      ${GLSL_NOISE}

      void main() {
        vec3 N = normalize(vNormalW);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        // Micro leaf-cluster surface texture so puffs read as dense leafy masses, not smooth plastic balls
        float leafTex = fbm2(vLocalPos.xz * 3.4 + vLocalPos.yy * 2.6);
        float leafSpeck = vnoise2(vLocalPos.xz * 9.5 + vLocalPos.yy * 7.2);
        vec3 Ntex = normalize(N + vec3(leafSpeck - 0.5, (leafTex - 0.5) * 0.5, leafSpeck - 0.5) * 0.26);

        float NdotL = dot(Ntex, L);
        // Softly banded Ghibli-inspired sunlit ramp + sky hemisphere fill
        float lit = smoothstep(-0.28, 0.35, NdotL);
        float crownHighlight = smoothstep(0.35, 0.88, vMix * 0.65 + leafTex * 0.45);

        vec3 baseAlbedo = mix(uDayColor, uTipColor, crownHighlight);
        baseAlbedo *= mix(0.84, 1.14, leafTex);
        // Subtle sunlit golden warmth in Summer
        baseAlbedo = mix(baseAlbedo, baseAlbedo * vec3(1.16, 1.04, 0.72), uDryness * 0.45);
        // Winter snow settling smoothly across upper canopy surfaces
        if (uSnowAccum > 0.01) {
          float sCap = smoothstep(0.28 - uSnowAccum * 0.25, 0.72, N.y + (leafTex - 0.5) * 0.35) * clamp(uSnowAccum * 1.25, 0.0, 1.0);
          baseAlbedo = mix(baseAlbedo, vec3(0.86, 0.92, 0.98), sCap * 0.92);
        }

        vec3 shadowTint = mix(uShadowColor, uSkyColor * 0.35, 0.22);
        vec3 direct = mix(shadowTint, baseAlbedo * uSunColor * 1.12, lit) * (1.0 - uNightFactor * 0.78);
        vec3 nightAmb = baseAlbedo * (uSkyColor * 0.38 + vec3(0.05, 0.08, 0.12)) * uNightFactor;

        // Warm backlit subsurface scattering through outer canopy rim
        vec3 H = normalize(L + N * 0.35);
        float trans = pow(clamp(dot(V, -H), 0.0, 1.0), 3.0);
        float rim = pow(1.0 - max(dot(N, V), 0.0), 2.4);
        vec3 sss = uSunColor * uSSSColor * (trans * 0.62 + rim * 0.22 * lit) * (1.0 - uNightFactor * 0.85);

        gl_FragColor = vec4(direct + nightAmb + sss, 1.0);
      }
    `,
  });
}

// Procedural alpha-masked botanical leaf-sprig cluster shader with radial canopy normal transfer,
// wind rustle, backlit SSS, Summer warmth, and Winter snow accumulation!
export function createFoliageMaterial(leafTexture, sharedUniforms, options = {}) {
  const baseColor = new THREE.Color(options.baseColor ?? 0x4b7e34);
  const shadowColor = new THREE.Color(options.shadowColor ?? 0x1d3b1b);
  const tipColor = new THREE.Color(options.tipColor ?? 0x97bd44);
  const sssColor = new THREE.Color(options.sssColor ?? 0xd8e06a);

  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    alphaTest: 0.44,
    uniforms: {
      uMap: { value: leafTexture },
      uTime: sharedUniforms.uTime,
      uWind: sharedUniforms.uWind,
      uSunDir: sharedUniforms.uSunDir,
      uSunColor: sharedUniforms.uSunColor,
      uSkyColor: sharedUniforms.uZenithColor,
      uHorizonColor: sharedUniforms.uHorizonColor,
      uNightFactor: sharedUniforms.uNightFactor,
      uSnowAccum: sharedUniforms.uSnowAccum,
      uDryness: sharedUniforms.uDryness,
      uStorm: sharedUniforms.uStorm,
      uGrow: { value: 1.0 },
      uBaseColor: { value: baseColor },
      uShadowColor: { value: shadowColor },
      uTipColor: { value: tipColor },
      uSSSColor: { value: sssColor },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      uniform float uStorm;
      uniform float uGrow;
      attribute vec3 aCanopyNormal;
      attribute vec3 aClusterPos;
      attribute float aColorMix;
      attribute float aPhase;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vMix;
      varying float vBudT;
      void main() {
        vUv = uv;
        vMix = aColorMix;
        vec3 p = position;

        // True botanical budding & unfurling: each branch cluster pops open staggered (inner/lower first, crown tips last!)
        float budStart = clamp(aPhase * 0.42 + aColorMix * 0.22, 0.0, 0.62);
        float budT = smoothstep(budStart, budStart + 0.34, uGrow);
        vBudT = budT;
        p = mix(aClusterPos, p, budT);

        // Aerodynamic breezy wind (+X direction):
        //   - Gust ripples across each individual crown from windward (-X) to leeward (+X)!
        //   - Windward outer branches catch the gust first & flutter more; sheltered leeward core stays calm.
        //   - Asymmetric downwind lean (never symmetric rubbery broomstick shaking!).
        vec3 treeW = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec3 vertW = treeW + p;
        float seedA = fract(sin(dot(treeW.xz + aPhase * 17.3, vec2(12.9898, 78.233))) * 43758.5453);
        float seedB = fract(sin(dot(treeW.zx + aPhase * 31.7, vec2(39.346, 11.135))) * 24634.6345);
        float fMul = 0.65 + seedA * 0.55;
        float fMul2 = 0.8 + seedB * 0.75;

        // Slow traveling breeze front evaluated per vertex so wind visibly sweeps THROUGH a single canopy!
        float gustFront = 0.5 + 0.5 * sin(uTime * (0.50 + uStorm * 0.28) - vertW.x * 0.26 - vertW.z * 0.14 + seedB * 0.8);
        float gustPulse = 0.30 + 0.70 * gustFront * gustFront; // long calm pauses + stately sweeping swells
        float windStrength = 0.14 + uWind * 0.42 + uStorm * 0.68;

        // Windward exposure (-X faces incoming breeze!) + outer tip flexibility (center stays anchored!)
        float windward = 0.36 + 0.64 * smoothstep(2.4, -2.0, p.x);
        float outerTip = clamp(length(p.xz) / 2.2, 0.15, 1.3);
        float hFlex = pow(smoothstep(1.2, 4.8, p.y), 1.35);
        float branchFactor = hFlex * (0.45 + outerTip * 0.65) * windward;
        float edgeDist = length(uv - vec2(0.5)) * 2.0;

        // Asymmetric downwind lean (+X) with heavy, unhurried breathing (zero ultrasonic buzz!)
        float leanX = windStrength * gustPulse * (0.14 + uStorm * 0.30) * branchFactor;
        float breath = sin(uTime * (0.68 * fMul + uStorm * 0.24) + aPhase * 13.0 - vertW.x * 0.35) * 0.036 * windStrength * branchFactor * (0.55 + gustFront * 0.65);
        float crossDrift = sin(uTime * (0.56 * fMul) + aPhase * 9.7 + vertW.z * 0.42) * 0.024 * windStrength * branchFactor;
        // Soft natural leaf rustle capped to a comfortable non-jittery tempo even in Typhoon
        float flutterAmp = windStrength * (0.32 + gustFront * 0.68) * windward * edgeDist;
        float flutter = sin(uTime * (2.15 * fMul2 + uStorm * 0.85) + aPhase * 27.0 + uv.x * 6.0 + uv.y * 4.5) * 0.020 * flutterAmp;

        p.x += leanX + breath + flutter;
        p.z += crossDrift + cos(uTime * (1.8 * fMul2 + uStorm * 0.6) + aPhase * 19.0) * 0.011 * flutterAmp;
        p.y -= leanX * 0.18; // natural subtle arc droop as boughs bow downwind
        p.y += sin(uTime * (1.75 * fMul2 + uStorm * 0.55) + aPhase * 15.0 + uv.x * 4.0) * 0.011 * flutterAmp;

        #ifdef USE_INSTANCING
          vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
          vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * aCanopyNormal);
        #else
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vNormalW = normalize(mat3(modelMatrix) * aCanopyNormal);
        #endif
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uHorizonColor;
      uniform float uNightFactor;
      uniform float uSnowAccum;
      uniform float uDryness;
      uniform float uStorm;
      uniform vec3 uBaseColor;
      uniform vec3 uShadowColor;
      uniform vec3 uTipColor;
      uniform vec3 uSSSColor;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vMix;
      varying float vBudT;

      void main() {
        if (vBudT < 0.04) discard;
        vec4 tex = texture2D(uMap, vUv);
        if (tex.a < 0.44) discard;

        vec3 N = normalize(vNormalW);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        // Per-leaf botanical brightness painted into texture R/G channels + rich canopy radial AO (vMix)
        float leafVal = clamp(tex.r * 0.62 + tex.g * 0.38, 0.0, 1.0);
        float shadeMix = clamp(vMix * 0.82 + leafVal * 0.62 - 0.36, 0.0, 1.0);
        vec3 albedo = mix(uShadowColor, mix(uBaseColor, uTipColor, smoothstep(0.28, 0.86, shadeMix)), smoothstep(0.06, 0.62, shadeMix));
        // Darken woody inner twig stems gently for realistic depth inside each cluster
        albedo = mix(vec3(0.14, 0.09, 0.06), albedo, smoothstep(0.18, 0.42, tex.b));

        // Tender bright spring-shoot chartreuse unfurling into mature foliage color as buds ripen!
        vec3 youngShoot = vec3(0.46, 0.78, 0.16);
        albedo = mix(youngShoot, albedo, smoothstep(0.18, 0.92, vBudT));

        // Summer warm sunlit tint
        albedo = mix(albedo, albedo * vec3(1.15, 1.03, 0.72), uDryness * 0.44);
        // Typhoon dusty muted tone
        albedo = mix(albedo, albedo * vec3(0.84, 0.82, 0.76), uStorm * 0.3);

        // Winter snow frosting upper facing leaf sprigs while preserving rich foliage color underneath!
        if (uSnowAccum > 0.01) {
          float sCap = smoothstep(0.32 - uSnowAccum * 0.14, 0.82, N.y + (leafVal - 0.48) * 0.68) * clamp(uSnowAccum * 1.15, 0.0, 1.0);
          albedo = mix(albedo, vec3(0.89, 0.94, 0.99), sCap * 0.78);
        }

        // Wrap diffuse + sky hemisphere bounce + crisp backlit leaf translucency
        float wrap = clamp((dot(N, L) + 0.38) / 1.38, 0.0, 1.0);
        vec3 hemi = mix(uShadowColor * 0.72, mix(uHorizonColor, uSkyColor, 0.55) * 0.54, N.y * 0.5 + 0.5);
        vec3 direct = uSunColor * wrap * 1.06 * (1.0 - uNightFactor * 0.78);
        vec3 nightAmb = albedo * (uSkyColor * 0.35 + vec3(0.04, 0.07, 0.11)) * uNightFactor;

        vec3 H = normalize(L + N * 0.32);
        float trans = pow(clamp(dot(V, -H), 0.0, 1.0), 3.0);
        vec3 sss = uSunColor * uSSSColor * (trans * 0.52 + wrap * 0.1) * leafVal * (1.0 - uNightFactor * 0.86) * (1.0 - uSnowAccum * 0.75);

        vec3 col = albedo * (hemi + direct) + nightAmb + sss;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// Van Dongen interior-mapping window shader: renders a sunlit/hearth-lit 3D room inside a flat window quad.
export function createInteriorWindowMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: sharedUniforms.uTime,
      uNightFactor: sharedUniforms.uNightFactor,
      uHorizonColor: sharedUniforms.uHorizonColor,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec3 vTangentW;
      varying vec3 vBitangentW;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vec3 up = abs(vNormalW.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
        vTangentW = normalize(cross(up, vNormalW));
        vBitangentW = cross(vNormalW, vTangentW);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightFactor;
      uniform vec3 uHorizonColor;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec3 vTangentW;
      varying vec3 vBitangentW;

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 vTS = vec3(dot(V, vTangentW), dot(V, vBitangentW), dot(V, vNormalW));

        // Virtual room ray-box intersection
        vec2 fuv = vUv * 2.0 - 1.0;
        vec3 ro = vec3(fuv, 1.0);
        vec3 rd = normalize(vec3(-vTS.xy, -max(abs(vTS.z), 0.14) * 1.15));
        vec3 invRd = 1.0 / (rd + sign(rd) * 1e-4);
        vec3 tMax = (sign(rd) - ro) * invRd;
        float tHit = min(min(tMax.x, tMax.y), (-1.0 - ro.z) * invRd.z);
        vec3 hit = ro + rd * tHit;

        // Warm hearth flicker intensifies at dusk/night
        float flicker = 0.9 + 0.1 * sin(uTime * 6.3) * sin(uTime * 11.7 + 1.2);
        float wallShade = (hit.y > 0.96) ? 1.35 : ((hit.y < -0.96) ? 0.5 : 0.88);
        float cornerAO = clamp(1.0 - 0.38 * dot(hit.xy, hit.xy), 0.28, 1.0);
        vec3 roomWarm = vec3(1.45, 0.78, 0.28) * flicker * mix(0.32, 2.35, uNightFactor);
        vec3 room = roomWarm * wallShade * cornerAO;

        // Exterior glass Fresnel reflection + subtle mullion crossbars
        float fresnel = 0.06 + 0.94 * pow(1.0 - max(dot(vNormalW, V), 0.0), 4.0);
        vec3 col = mix(room, uHorizonColor * 0.78, fresnel * (1.0 - uNightFactor * 0.55));
        float mullion = step(0.92, abs(fuv.x)) + step(0.92, abs(fuv.y)) + step(abs(fuv.x), 0.065) + step(abs(fuv.y), 0.065);
        col = mix(col, vec3(0.08, 0.05, 0.03), clamp(mullion, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// Volumetric sunlit god-ray shaft shader (additive soft cones)
export function createSunbeamMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uSunColor: sharedUniforms.uSunColor,
      uNightFactor: sharedUniforms.uNightFactor,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunColor;
      uniform float uNightFactor;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      ${GLSL_NOISE}

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        float edge = pow(abs(dot(normalize(vNormalW), V)), 2.1);
        float along = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.18, vUv.y);
        float wisp = 0.62 + 0.38 * fbm2(vec2(vUv.x * 5.0 + uTime * 0.055, vUv.y * 2.5));
        float alpha = edge * along * wisp * 0.145 * (1.0 - uNightFactor * 0.88);
        gl_FragColor = vec4(uSunColor * alpha, 1.0);
      }
    `,
  });
}

// Layered volumetric-looking cloud deck far below the floating island
export function createCloudSeaMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uWind: sharedUniforms.uWind,
      uSunDir: sharedUniforms.uSunDir,
      uSunColor: sharedUniforms.uSunColor,
      uHorizonColor: sharedUniforms.uHorizonColor,
      uBottomColor: sharedUniforms.uBottomColor,
      uNightFactor: sharedUniforms.uNightFactor,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uBottomColor;
      uniform float uNightFactor;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      ${GLSL_NOISE}

      void main() {
        vec2 c = vWorldPos.xz * 0.022;
        float drift = uTime * 0.022 * (0.4 + uWind * 0.6);
        vec2 warp = vec2(fbm3o(c * 1.4 + drift), fbm3o(c * 1.4 - drift * 0.7 + 3.1)) * 0.55;
        float n1 = fbm3o(c * 1.6 + warp + vec2(drift, drift * 0.35));
        float n2 = fbm3o(c * 3.8 - vec2(drift * 0.8, 0.0) + 7.4);
        float d = smoothstep(0.36, 0.78, n1 * 0.74 + n2 * 0.26);

        float dist = length(vWorldPos.xz);
        float radialFade = smoothstep(145.0, 28.0, dist);
        float centerHole = smoothstep(2.0, 24.0, dist);

        // Directional self-shadow approximation from sun offset
        vec2 sOff = normalize(uSunDir.xz + vec2(1e-4)) * 0.12;
        float lit = fbm3o((c + sOff) * 1.6 + warp + vec2(drift, drift * 0.35));
        float shade = clamp(0.55 + (n1 - lit) * 2.8, 0.2, 1.0);

        vec3 shadowCol = mix(uBottomColor, uHorizonColor * 0.72, 0.45);
        vec3 brightCol = mix(uHorizonColor * 1.12, uSunColor * 1.25, 0.38);
        vec3 col = mix(shadowCol, brightCol, shade);

        float alpha = d * radialFade * mix(0.65, 1.0, centerHole) * (0.88 - uNightFactor * 0.22);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

// Domain-warped volumetric flame shader for campfire & burning objects (rich orange/amber/crimson — zero white blowout!)
export function createCampfireFlameMaterial(sharedUniforms, opts = {}) {
  const intensityMul = opts.intensity ?? 1.0;
  const speedMul = opts.speed ?? 1.0;
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uWind: sharedUniforms.uWind,
      uIntensity: { value: intensityMul },
      uSpeed: { value: speedMul },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      uniform float uSpeed;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 p = position;
        float h = clamp(uv.y, 0.0, 1.0);
        // Natural wind-leaning swaying flame tips
        float lean = (0.14 + uWind * 0.24) * pow(h, 1.5);
        p.x += lean + sin(uTime * 6.8 * uSpeed + h * 5.2) * 0.08 * h * (0.65 + uWind * 0.45);
        p.z += cos(uTime * 5.4 * uSpeed + h * 4.4) * 0.06 * h;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIntensity;
      uniform float uSpeed;
      varying vec2 vUv;
      ${GLSL_NOISE}

      void main() {
        vec2 uv = vUv;
        float x = (uv.x - 0.5) * 2.0; // [-1, 1]
        float y = uv.y;               // [0 bottom, 1 top]
        float t = uTime * uSpeed;

        // Domain-warped upward turbulence folds carve real licking fire tongues
        float warpX = (fbm3o(vec2(uv.x * 3.2, y * 2.6 - t * 2.4)) - 0.5) * (0.48 + y * 0.55);
        float tx = x + warpX;
        float width = mix(0.86, 0.14, pow(y, 0.72));
        float radial = 1.0 - smoothstep(width * 0.12, width, abs(tx));

        float n1 = turbulence2(vec2(uv.x * 3.8 + warpX * 0.6, y * 2.8 - t * 3.4));
        float n2 = fbm3o(vec2(uv.x * 6.6 + 2.7, y * 4.2 - t * 4.8));
        float fuel = (1.0 - pow(y, 0.85)) * 1.15 + (n1 * 0.62 + n2 * 0.38 - 0.46) * 1.08;
        float density = radial * smoothstep(0.18, 0.68, fuel);

        // Soft bottom seat & wispy pinched tips
        density *= smoothstep(0.0, 0.12, y) * smoothstep(1.0, 0.66, y);
        if (density < 0.04) discard;

        // True blackbody flame palette: restrained warm yellow heart -> deep amber -> fiery orange -> crimson edge
        float heat = clamp(density * (1.12 - y * 0.58) * (0.85 + 0.15 * n2), 0.0, 1.0);
        vec3 crimson = vec3(0.42, 0.04, 0.01);
        vec3 orange  = vec3(1.38, 0.28, 0.03);
        vec3 amber   = vec3(1.85, 0.78, 0.12);
        vec3 yellow  = vec3(2.25, 1.55, 0.48);

        vec3 col = mix(crimson, orange, smoothstep(0.08, 0.38, heat));
        col = mix(col, amber, smoothstep(0.35, 0.68, heat));
        col = mix(col, yellow, smoothstep(0.68, 0.96, heat));

        float alpha = clamp(density * 1.12 * uIntensity, 0.0, 0.96);
        gl_FragColor = vec4(col * uIntensity, alpha);
      }
    `,
  });
}

// Cracked dark charred coal & glowing pulsing ember bed shader for campfire base (replaces flat orange pancake!)
export function createEmberBedMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: sharedUniforms.uTime,
      uWind: sharedUniforms.uWind,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vPos;
      void main() {
        vUv = uv;
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      varying vec2 vUv;
      varying vec3 vPos;
      ${GLSL_NOISE}

      void main() {
        vec2 p = vPos.xz * 7.8;
        float dist = length(vPos.xz) / 0.36;
        float cracks = worleyCracks2(p + fbm3o(p * 0.6) * 0.4).y;
        float pulse = 0.65 + 0.35 * sin(uTime * (2.6 + uWind * 0.9) + fbm3o(p * 0.8) * 5.0);
        float glow = smoothstep(0.18, 0.015, cracks) * smoothstep(1.05, 0.25, dist) * pulse;
        float rimAsh = smoothstep(0.55, 1.0, dist);
        vec3 charcoal = vec3(0.032, 0.024, 0.020);
        vec3 ash = vec3(0.11, 0.095, 0.082);
        vec3 ember = mix(vec3(0.95, 0.16, 0.02), vec3(2.2, 0.78, 0.10), glow);
        vec3 base = mix(charcoal, ash, rimAsh * 0.65 + fbm3o(p * 1.4) * 0.22);
        gl_FragColor = vec4(mix(base, ember, clamp(glow * 1.55, 0.0, 1.0)), 1.0);
      }
    `,
  });
}

// Shader-driven expanding, gently fading smoke puffs (zero bead-chain uniform circles!)
export function createSmokeParticleMaterial({ colorDark = 0x2a2725, colorLight = 0x7b756e, baseOpacity = 0.42 } = {}) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uColorDark: { value: new THREE.Color(colorDark) },
      uColorLight: { value: new THREE.Color(colorLight) },
      uBaseOpacity: { value: baseOpacity },
    },
    vertexShader: /* glsl */ `
      attribute float aLife;
      attribute float aSize;
      attribute float aRot;
      varying float vLife;
      varying float vRot;
      void main() {
        vLife = aLife;
        vRot = aRot;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        float grow = mix(0.6, 2.5, 1.0 - aLife);
        gl_PointSize = aSize * grow * (280.0 / max(1.5, -mvPos.z));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColorDark;
      uniform vec3 uColorLight;
      uniform float uBaseOpacity;
      varying float vLife;
      varying float vRot;
      ${GLSL_NOISE}
      void main() {
        if (vLife <= 0.001) discard;
        vec2 c = gl_PointCoord - 0.5;
        float ca = cos(vRot), sa = sin(vRot);
        vec2 ruv = vec2(c.x * ca - c.y * sa, c.x * sa + c.y * ca);
        float d = length(c) * 2.0;
        if (d > 1.0) discard;
        float puff = fbm3o(ruv * 3.4 + vRot * 0.7);
        float alphaShape = smoothstep(1.0, 0.25, d + (puff - 0.48) * 0.45);
        float fade = smoothstep(0.0, 0.25, vLife) * smoothstep(1.0, 0.78, vLife);
        vec3 col = mix(uColorLight, uColorDark, smoothstep(0.25, 0.85, vLife));
        col *= 0.82 + 0.34 * smoothstep(-0.35, 0.35, -c.y);
        gl_FragColor = vec4(col, alphaShape * fade * uBaseOpacity);
      }
    `,
  });
}

// TRUE 3D Seamless Volumetric Fire Shell Shader (NO 2D plane stickers, NO hard edges, 360° & overhead readable!)
// Pair with closed organic tapered dome/teardrop geometry in 3 nested layers: 0=outer crimson mantle, 1=amber blaze, 2=hot golden core.
export function createVolumetricFireShellMaterial(sharedUniforms, { layer = 0, speed = 1.0 } = {}) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uWind: sharedUniforms.uWind,
      uLayer: { value: layer },
      uSpeed: { value: speed },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      uniform float uLayer;
      uniform float uSpeed;
      varying vec3 vObjPos;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vH;
      varying float vDisp;
      ${GLSL_NOISE}
      void main() {
        vec3 p = position;
        float h = clamp((p.y + 0.85) / 1.95, 0.0, 1.0); // [0 base .. 1 flame tip]
        vH = h;
        float t = uTime * uSpeed * (1.1 + uLayer * 0.25);

        // Organic 3D spiraling vertex displacement breaks up the smooth shell silhouette from EVERY angle!
        float swirlA = atan(p.z, p.x);
        vec2 nUv = vec2(swirlA * 1.45 + h * 1.8, h * 2.6 - t * 1.65 + uLayer * 3.1);
        float w1 = sin(p.x * 4.2 + p.z * 3.8 + h * 5.0 - t * 4.4);
        float w2 = cos(p.z * 5.1 - p.x * 3.2 + h * 6.5 - t * 5.6);
        float puff = (w1 * 0.55 + w2 * 0.45) * 0.16 * (0.35 + h * 0.95);
        float nCurl = (vnoise2(nUv * 2.0) - 0.5) * 0.28 * smoothstep(0.05, 0.85, h);
        p += normal * (puff + nCurl);
        vDisp = puff + nCurl;

        // Wind leans flames smoothly downwind (+X) and whips curling upper tips
        float lean = (0.12 + uWind * 0.28) * pow(h, 1.65);
        p.x += lean + sin(t * 3.4 - h * 4.5 + p.z * 2.0) * 0.11 * h * (0.65 + uWind * 0.4);
        p.z += cos(t * 2.9 - h * 3.8 + p.x * 2.0) * 0.08 * h;

        vObjPos = p;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uLayer;
      uniform float uSpeed;
      varying vec3 vObjPos;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vH;
      varying float vDisp;
      ${GLSL_NOISE}

      void main() {
        vec3 N = normalize(vNormalW);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = abs(dot(N, V));

        // Strong Fresnel rim feathering dissolves the 3D shell boundary so ZERO hard edge ever appears!
        float fresnelSoft = pow(ndotv, mix(1.35, 2.25, uLayer * 0.3));

        // Seamless wrapped 3D angular+vertical upward-flowing turbulence (ZERO UV seams!)
        float t = uTime * uSpeed * (1.25 + uLayer * 0.3);
        vec3 q = vObjPos;
        vec2 c1 = vec2(q.x * 2.6 + q.z * 1.9, q.y * 2.4 - t * 2.6 + uLayer * 4.7);
        vec2 c2 = vec2(q.z * 3.9 - q.x * 2.4, q.y * 3.8 - t * 3.9 + uLayer * 1.9);
        float warp = (fbm3o(c1) - 0.5) * 0.55;
        float nA = turbulence2(c1 + vec2(warp, warp * 0.35));
        float nB = fbm3o(c2 - vec2(warp * 0.5, 0.0));
        float billow = nA * 0.62 + nB * 0.38;

        // Carve licking flame gaps aggressively near the top & outer rim
        float thresh = mix(0.24, 0.48, pow(vH, 1.15)) + uLayer * 0.04;
        float flameMask = smoothstep(thresh, thresh + 0.34, billow + (1.0 - vH) * 0.42 + vDisp * 0.55);
        flameMask *= smoothstep(0.0, 0.16, vH) * smoothstep(1.02, 0.58, vH);

        float alpha = flameMask * fresnelSoft * mix(0.84, 0.96, uLayer * 0.5);
        if (alpha < 0.04) discard;

        // True layered blackbody combustion gradient (no neon orange wash, no flat white blowout!)
        float heat = clamp(
          (0.32 + uLayer * 0.34) * (1.12 - vH * 0.58) + billow * 0.35 - (1.0 - ndotv) * 0.28,
          0.0, 1.0
        );
        vec3 soot    = vec3(0.18, 0.03, 0.01);
        vec3 crimson = vec3(0.72, 0.08, 0.01);
        vec3 orange  = vec3(1.48, 0.36, 0.04);
        vec3 amber   = vec3(1.98, 0.92, 0.18);
        vec3 whiteY  = vec3(2.45, 1.82, 0.68);

        vec3 col = mix(soot, crimson, smoothstep(0.05, 0.26, heat));
        col = mix(col, orange, smoothstep(0.22, 0.50, heat));
        col = mix(col, amber, smoothstep(0.46, 0.74, heat));
        col = mix(col, whiteY, smoothstep(0.72, 0.98, heat));

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

// Procedural bottom-to-top wood charring + pulsing glowing molten ember cracks (makes wood look genuinely eaten by fire!)
export function applyBurnCharShader(material, sharedUniforms, burnUniform) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uBurn = burnUniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBurnLocal;\nvarying vec3 vBurnN;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvBurnLocal = position;\nvBurnN = objectNormal;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uBurn;\nvarying vec3 vBurnLocal;\nvarying vec3 vBurnN;\n' + GLSL_NOISE)
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        #include <map_fragment>
        if (uBurn > 0.01) {
          float nW = fbm3o(vBurnLocal.xz * 4.8 + vBurnLocal.yy * 3.2);
          float hNorm = clamp((vBurnLocal.y + 0.42) / 0.85, 0.0, 1.0);
          float front = uBurn * 1.38 + (nW - 0.5) * 0.42;
          float charred = smoothstep(front + 0.08, front - 0.08, hNorm);
          // Matte blistered black charcoal eating upward across planks
          vec3 charCol = mix(vec3(0.04, 0.032, 0.028), vec3(0.11, 0.085, 0.07), nW);
          diffuseColor.rgb = mix(diffuseColor.rgb, charCol, charred * 0.94);
        }
        `
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `
        #include <emissivemap_fragment>
        if (uBurn > 0.01) {
          float nW2 = fbm3o(vBurnLocal.xz * 4.8 + vBurnLocal.yy * 3.2);
          float hNorm2 = clamp((vBurnLocal.y + 0.42) / 0.85, 0.0, 1.0);
          float front2 = uBurn * 1.38 + (nW2 - 0.5) * 0.42;
          // Active burning razor rim eating up the wood + pulsing glowing charcoal fissure cracks underneath!
          float edgeGlow = exp(-pow((hNorm2 - front2) * 7.5, 2.0)) * smoothstep(0.02, 0.16, uBurn);
          float cracks = worleyCracks2(vBurnLocal.xy * 7.5 + vBurnLocal.zz * 6.5).y;
          float fissure = smoothstep(0.16, 0.015, cracks) * smoothstep(front2 + 0.04, front2 - 0.12, hNorm2);
          float flicker = 0.68 + 0.32 * sin(uTime * 8.5 + nW2 * 10.0);
          float intensity = (edgeGlow * 1.55 + fissure * 1.25) * flicker * smoothstep(0.0, 0.15, uBurn);
          totalEmissiveRadiance += mix(vec3(1.15, 0.16, 0.02), vec3(2.4, 0.85, 0.12), edgeGlow) * intensity;
        }
        `
      );
  };
  material.customProgramCacheKey = () => 'burn-char-wood-v1';
}

// Shader-driven glowing ember sparks cooling from bright white-yellow -> fiery orange -> deep crimson
export function createSparkParticleMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aLife;
      attribute float aSize;
      varying float vLife;
      void main() {
        vLife = aLife;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (220.0 / max(1.5, -mvPos.z)) * (0.4 + 0.8 * aLife);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vLife;
      void main() {
        if (vLife <= 0.001) discard;
        vec2 c = gl_PointCoord - 0.5;
        c.y *= 0.65; // slightly elongated rising spark streak
        float d = length(c) * 2.0;
        if (d > 1.0) discard;
        float core = pow(1.0 - d, 2.2);
        vec3 col = mix(vec3(1.2, 0.14, 0.02), vec3(2.8, 1.55, 0.35), smoothstep(0.15, 0.85, vLife));
        gl_FragColor = vec4(col * core * smoothstep(0.0, 0.2, vLife), core);
      }
    `,
  });
}

// Lightweight combined post-process Lens Pass:
//   - #15 Blur the Background: subtle distance-weighted peripheral softness during close-up Animal POV
//   - #19 Blur the Speed: velocity-gated radial edge motion blur (ZERO blur when still or turning slowly!)
//   - #13 Weather Lens Droplets: soft edge-biased sliding rain beads during Monsoon/Typhoon (zero extra pass!)
export const CinematicLensShader = {
  uniforms: {
    tDiffuse: { value: null },
    uFocusAmt: { value: 0.0 },
    uSpeedBlur: { value: 0.0 },
    uRainLens: { value: 0.0 },
    uTime: { value: 0.0 },
    uTexel: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uFocusAmt;
    uniform float uSpeedBlur;
    uniform float uRainLens;
    uniform float uTime;
    uniform vec2 uTexel;
    varying vec2 vUv;

    float lensHash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec2 toEdge = vUv - vec2(0.5);
      float dist = length(toEdge * vec2(1.12, 1.0));

      // Fast path when all effects are inactive (essentially zero GPU cost!)
      if (uFocusAmt < 0.004 && uSpeedBlur < 0.004 && uRainLens < 0.01) {
        gl_FragColor = texture2D(tDiffuse, vUv);
        return;
      }

      // #13 Subtle edge-weighted sliding rain beads on camera lens (keeps center clear!)
      vec2 uv = vUv;
      float dropSpec = 0.0;
      if (uRainLens >= 0.01) {
        float edgeGate = smoothstep(0.18, 0.72, dist) * uRainLens;
        if (edgeGate > 0.02) {
          vec2 grid = uv * vec2(11.0, 6.5);
          vec2 cell = floor(grid);
          vec2 f = fract(grid) - 0.5;
          float h = lensHash(cell);
          float show = step(0.68 - 0.16 * uRainLens, h);
          float slide = fract(uTime * (0.14 + h * 0.16) + h * 6.0);
          vec2 center = vec2((lensHash(cell + 7.1) - 0.5) * 0.55, 0.55 - slide * 1.1);
          vec2 d = (f - center) * vec2(1.0, 0.72);
          float r = 0.075 + lensHash(cell + 3.4) * 0.045;
          float ld = length(d);
          float bead = smoothstep(r, r * 0.25, ld) * show * edgeGate;
          vec2 refr = (d / max(r, 0.001)) * bead * 0.018;
          uv = clamp(uv + refr, 0.001, 0.999);
          dropSpec = smoothstep(0.032, 0.0, length(d - vec2(-r * 0.26, r * 0.28))) * show * edgeGate * 0.22;
        }
      }

      vec3 col = texture2D(tDiffuse, uv).rgb;
      float wSum = 1.0;

      // #15 Subtle close-up peripheral bokeh softening (leaves center subject razor sharp!)
      float dofMask = smoothstep(0.32, 0.78, dist) * uFocusAmt;
      if (dofMask > 0.01) {
        vec2 r = uTexel * (2.6 * dofMask);
        col += texture2D(tDiffuse, clamp(uv + vec2( r.x,  r.y), 0.001, 0.999)).rgb * 0.65;
        col += texture2D(tDiffuse, clamp(uv + vec2(-r.x,  r.y), 0.001, 0.999)).rgb * 0.65;
        col += texture2D(tDiffuse, clamp(uv + vec2( r.x, -r.y), 0.001, 0.999)).rgb * 0.65;
        col += texture2D(tDiffuse, clamp(uv + vec2(-r.x, -r.y), 0.001, 0.999)).rgb * 0.65;
        wSum += 2.6;
      }

      // #19 Velocity-gated radial edge blur (keeps center sightline crisp!)
      float spdMask = smoothstep(0.24, 0.85, dist) * uSpeedBlur;
      if (spdMask > 0.005) {
        vec2 dir = normalize(toEdge + vec2(1e-5)) * (spdMask * 0.011);
        col += texture2D(tDiffuse, clamp(uv - dir * 1.0, 0.001, 0.999)).rgb * 0.55;
        col += texture2D(tDiffuse, clamp(uv - dir * 2.0, 0.001, 0.999)).rgb * 0.35;
        col += texture2D(tDiffuse, clamp(uv - dir * 3.0, 0.001, 0.999)).rgb * 0.20;
        wSum += 1.1;
      }

      gl_FragColor = vec4((col / wSum) + vec3(dropSpec), 1.0);
    }
  `,
};
