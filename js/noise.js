// Deterministic seeded PRNG, value/gradient noise, fBm, ridged, and Bridson Poisson-disk sampling.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iy, seed = 0) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash3(ix, iy, iz, seed = 0) {
  let h =
    Math.imul(ix, 374761393) +
    Math.imul(iy, 668265263) +
    Math.imul(iz, 2147483647) +
    Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;

export function valueNoise2(x, y, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
}

export function valueNoise3(x, y, z, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const fz = fade(z - iz);
  const n000 = hash3(ix, iy, iz, seed);
  const n100 = hash3(ix + 1, iy, iz, seed);
  const n010 = hash3(ix, iy + 1, iz, seed);
  const n110 = hash3(ix + 1, iy + 1, iz, seed);
  const n001 = hash3(ix, iy, iz + 1, seed);
  const n101 = hash3(ix + 1, iy, iz + 1, seed);
  const n011 = hash3(ix, iy + 1, iz + 1, seed);
  const n111 = hash3(ix + 1, iy + 1, iz + 1, seed);
  const nx00 = lerp(n000, n100, fx);
  const nx10 = lerp(n010, n110, fx);
  const nx01 = lerp(n001, n101, fx);
  const nx11 = lerp(n011, n111, fx);
  return lerp(lerp(nx00, nx10, fy), lerp(nx01, nx11, fy), fz);
}

export function fbm2(x, y, octaves = 5, seed = 17) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2(x * freq, y * freq, seed + i * 31) * amp;
    norm += amp;
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum / norm;
}

export function fbm3(x, y, z, octaves = 4, seed = 29) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise3(x * freq, y * freq, z * freq, seed + i * 37) * amp;
    norm += amp;
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum / norm;
}

export function ridged2(x, y, octaves = 4, seed = 53) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1.0 - Math.abs(valueNoise2(x * freq, y * freq, seed + i * 41) * 2 - 1);
    sum += n * n * amp;
    norm += amp;
    freq *= 2.1;
    amp *= 0.5;
  }
  return sum / norm;
}

export function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function clamp(x, min, max) {
  return Math.max(min, Math.min(max, x));
}

// Bridson's O(N) 2D Poisson-disk sampling inside [-width/2, width/2] x [-height/2, height/2]
export function poissonDisk2D(width, height, radius, rng = Math.random, k = 28) {
  const cellSize = radius / Math.SQRT2;
  const cols = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  const grid = new Int32Array(cols * rows).fill(-1);
  const points = [];
  const active = [];

  const insert = (x, y) => {
    const idx = points.length;
    points.push({ x, y });
    active.push(idx);
    const gx = Math.floor((x + width * 0.5) / cellSize);
    const gy = Math.floor((y + height * 0.5) / cellSize);
    if (gx >= 0 && gx < cols && gy >= 0 && gy < rows) {
      grid[gy * cols + gx] = idx;
    }
  };

  insert((rng() - 0.5) * width * 0.4, (rng() - 0.5) * height * 0.4);

  const r2 = radius * radius;
  while (active.length > 0) {
    const ai = Math.floor(rng() * active.length);
    const p = points[active[ai]];
    let found = false;

    for (let i = 0; i < k; i++) {
      const angle = rng() * Math.PI * 2;
      const dist = radius * (1 + rng());
      const nx = p.x + Math.cos(angle) * dist;
      const ny = p.y + Math.sin(angle) * dist;
      if (nx < -width * 0.5 || nx > width * 0.5 || ny < -height * 0.5 || ny > height * 0.5) {
        continue;
      }
      const gx = Math.floor((nx + width * 0.5) / cellSize);
      const gy = Math.floor((ny + height * 0.5) / cellSize);
      let ok = true;
      for (let oy = -2; oy <= 2 && ok; oy++) {
        for (let ox = -2; ox <= 2 && ok; ox++) {
          const cx = gx + ox;
          const cy = gy + oy;
          if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) continue;
          const ni = grid[cy * cols + cx];
          if (ni !== -1) {
            const np = points[ni];
            const dx = nx - np.x;
            const dy = ny - np.y;
            if (dx * dx + dy * dy < r2) ok = false;
          }
        }
      }
      if (ok) {
        insert(nx, ny);
        found = true;
        break;
      }
    }
    if (!found) {
      active.splice(ai, 1);
    }
  }
  return points;
}
