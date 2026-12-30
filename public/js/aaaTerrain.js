import * as THREE from '../vendor/three.module.js';
import { projectPointToTrack } from '../shared/tracks.js';

/**
 * Pure-JS Hydraulic Erosion + Geometry Clipmaps + GLSL Texture Splatting.
 *  - Hydraulic Erosion: droplet particle simulation carving gullies & sediment fans
 *  - Geometry Clipmaps: 4 concentric nested LOD grid rings centered on the track
 *  - Texture Splatting: multi-layer height + slope + erosion-flow + sediment GLSL shader
 */

// Memoized caches so switching tracks reuses eroded heightfields & splat texture instantly!
const erodedFieldCache = new Map();
let cachedSplatDetailTex = null;

function hash2(x, y) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vNoise(x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function ridgedFbm(x, y, octaves = 5) {
  let sum = 0;
  let amp = 0.56;
  let freq = 1.0;
  let prev = 1.0;
  for (let i = 0; i < octaves; i++) {
    let n = 1.0 - Math.abs(vNoise(x * freq, y * freq) * 2.0 - 1.0);
    n = n * n;
    sum += n * amp * prev;
    prev = Math.max(0.28, n);
    freq *= 2.04;
    amp *= 0.48;
  }
  return sum;
}

function seedRand(seed) {
  let s = (seed >>> 0) || 48271;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Generates a ridged-FBM terrain heightfield then runs droplet-based Hydraulic Erosion
 * to carve realistic dendritic gullies, ridges, and alluvial sediment fans.
 */
export function generateErodedHeightfield(size = 128, seed = 101, opts = {}) {
  const droplets = opts.droplets ?? 5200;
  const cacheKey = `${size}|${seed}|${droplets}`;
  if (erodedFieldCache.has(cacheKey)) return erodedFieldCache.get(cacheKey);
  const maxSteps = opts.maxSteps ?? 28;
  const inertia = opts.inertia ?? 0.25;
  const capacityFactor = opts.capacity ?? 4.5;
  const erodeSpeed = opts.erodeSpeed ?? 0.28;
  const depositSpeed = opts.depositSpeed ?? 0.26;
  const evaporateSpeed = opts.evaporateSpeed ?? 0.03;
  const gravity = opts.gravity ?? 4.2;

  const height = new Float32Array(size * size);
  const erosionMask = new Float32Array(size * size);
  const depositMask = new Float32Array(size * size);

  const sx = (seed % 17) * 2.3;
  const sy = (seed % 29) * 1.9;
  for (let y = 0; y < size; y++) {
    const fy = y / (size - 1);
    for (let x = 0; x < size; x++) {
      const fx = x / (size - 1);
      // Seamless-ish radial massif rising outward with central basin for the track
      const dx = (fx - 0.5) * 2.0;
      const dy = (fy - 0.5) * 2.0;
      const rad = Math.hypot(dx, dy);
      const ridge = ridgedFbm(fx * 5.2 + sx, fy * 5.2 + sy, 5);
      const foothill = vNoise(fx * 2.8 + sy, fy * 2.8 + sx) * 0.28;
      const basin = Math.max(0, Math.min(1, (rad - 0.26) / 0.52));
      height[y * size + x] = (ridge * 0.82 + foothill) * (0.28 + 0.72 * basin * basin);
    }
  }

  const rand = seedRand(seed * 7919 + 13);

  const heightAndGrad = (px, py) => {
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const fx = px - x0;
    const fy = py - y0;
    const i = y0 * size + x0;
    const h00 = height[i];
    const h10 = height[i + 1];
    const h01 = height[i + size];
    const h11 = height[i + size + 1];
    const gx = (h10 - h00) * (1 - fy) + (h11 - h01) * fy;
    const gy = (h01 - h00) * (1 - fx) + (h11 - h10) * fx;
    const h = h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy;
    return { h, gx, gy };
  };

  for (let d = 0; d < droplets; d++) {
    let px = 1 + rand() * (size - 3);
    let py = 1 + rand() * (size - 3);
    let dirX = 0;
    let dirY = 0;
    let speed = 1.0;
    let water = 1.0;
    let sediment = 0.0;

    for (let step = 0; step < maxSteps; step++) {
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      if (ix < 1 || iy < 1 || ix >= size - 2 || iy >= size - 2) break;
      const fx = px - ix;
      const fy = py - iy;
      const cell = iy * size + ix;

      const { h, gx, gy } = heightAndGrad(px, py);
      dirX = dirX * inertia - gx * (1 - inertia);
      dirY = dirY * inertia - gy * (1 - inertia);
      const len = Math.hypot(dirX, dirY);
      if (len < 1e-4) {
        const a = rand() * Math.PI * 2;
        dirX = Math.cos(a);
        dirY = Math.sin(a);
      } else {
        dirX /= len;
        dirY /= len;
      }

      const nx = px + dirX;
      const ny = py + dirY;
      if (nx < 1 || ny < 1 || nx >= size - 2 || ny >= size - 2) break;

      const { h: newH } = heightAndGrad(nx, ny);
      const dh = newH - h;
      const cap = Math.max(-dh * speed * water * capacityFactor, 0.008);

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      if (sediment > cap || dh > 0) {
        const amount = dh > 0 ? Math.min(dh, sediment) : (sediment - cap) * depositSpeed;
        sediment -= amount;
        height[cell] += amount * w00;
        height[cell + 1] += amount * w10;
        height[cell + size] += amount * w01;
        height[cell + size + 1] += amount * w11;
        depositMask[cell] += amount * 6.5;
      } else {
        const amount = Math.min((cap - sediment) * erodeSpeed, -dh * 0.96, 0.035);
        sediment += amount;
        height[cell] -= amount * w00;
        height[cell + 1] -= amount * w10;
        height[cell + size] -= amount * w01;
        height[cell + size + 1] -= amount * w11;
        erosionMask[cell] += amount * 12.0;
      }

      speed = Math.sqrt(Math.max(0.05, speed * speed + Math.max(0, -dh) * gravity));
      water *= 1 - evaporateSpeed;
      px = nx;
      py = ny;
      if (water < 0.05) break;
    }
  }

  // Clamp masks to 0..1 cleanly for GPU splatting
  for (let i = 0; i < size * size; i++) {
    erosionMask[i] = Math.min(1, erosionMask[i]);
    depositMask[i] = Math.min(1, depositMask[i]);
  }

  const result = { size, height, erosionMask, depositMask };
  erodedFieldCache.set(cacheKey, result);
  return result;
}

function sampleField(arr, size, u, v) {
  const cu = Math.max(0, Math.min(0.9999, u));
  const cv = Math.max(0, Math.min(0.9999, v));
  const px = cu * (size - 1);
  const py = cv * (size - 1);
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const fx = px - x0;
  const fy = py - y0;
  const i = y0 * size + x0;
  const a = arr[i];
  const b = arr[i + 1];
  const c = arr[i + size];
  const d = arr[i + size + 1];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/**
 * Generates a tileable 256x256 procedural RGBA splat-detail texture packed as:
 * R = grass blade grain, G = rock strata crack grain, B = gravel/scree pebbles, A = wet sediment noise.
 */
function createSplatDetailTexture() {
  if (cachedSplatDetailTex) return cachedSplatDetailTex;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    const vy = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      const vx = (x / size) * Math.PI * 2;
      // Seamless toroidal domain noise
      const grass = 0.5 + 0.25 * Math.sin(vx * 7 + Math.cos(vy * 5) * 1.4) + 0.25 * hash2(x * 0.7, y * 0.7);
      const rock = 0.5 + 0.34 * Math.sin(vy * 6 + Math.sin(vx * 3) * 1.8) + 0.16 * Math.sin(vx * 9 - vy * 4);
      const scree = hash2(Math.floor(x * 0.5), Math.floor(y * 0.5)) * 0.6 + 0.4 * vNoise(x * 0.12, y * 0.12);
      const sed = 0.5 + 0.3 * Math.cos(vx * 4 + vy * 3) + 0.2 * Math.sin(vx * 8 - vy * 6);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(Math.max(0, Math.min(1, grass)) * 255);
      img.data[idx + 1] = Math.round(Math.max(0, Math.min(1, rock)) * 255);
      img.data[idx + 2] = Math.round(Math.max(0, Math.min(1, scree)) * 255);
      img.data[idx + 3] = Math.round(Math.max(0, Math.min(1, sed)) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.userData.shared = true;
  cachedSplatDetailTex = tex;
  return tex;
}

/**
 * Builds 4 nested concentric Geometry Clipmap rings displaced by a Hydraulically Eroded Heightfield
 * and shaded with multi-layer GLSL Texture Splatting + Rayleigh aerial haze!
 * Carefully carves down the track corridor so terrain NEVER intersects asphalt, gravel, or walls.
 */
export function buildGeometryClipmaps(track, th = {}, sunDir = new THREE.Vector3(-0.34, 0.22, -0.91).normalize()) {
  const g = new THREE.Group();
  g.name = `clipmaps_${track.id}`;

  const cx = (track.minX + track.maxX) * 0.5;
  const cz = (track.minZ + track.maxZ) * 0.5;
  const spanX = track.maxX - track.minX;
  const spanZ = track.maxZ - track.minZ;
  const trackRadius = Math.max(spanX, spanZ) * 0.5;

  const isCoastal = th.showOcean !== false;
  const isDesert = track.id === 'red_rock_ring' || track.id === 'oasis_dunes';
  const isAlpine = track.id === 'alpine_switch' || track.id === 'emerald_valley';
  const isSakura = track.id === 'sakura_bay';

  // Run real Hydraulic Erosion on a 128x128 terrain heightfield seeded uniquely per track!
  let seed = 17;
  for (let i = 0; i < track.id.length; i++) seed = (seed * 31 + track.id.charCodeAt(i)) >>> 0;
  const field = generateErodedHeightfield(128, seed, { droplets: 4800, maxSteps: 28 });

  const grassCol = new THREE.Color(isDesert ? '#c58f58' : isSakura ? '#4e5f53' : th.isNight ? '#222c28' : (th.foliage || '#4d6c3d'));
  const rockCol = new THREE.Color(isDesert ? '#9b5c3b' : isSakura ? '#4a3f4e' : th.isNight ? '#1b2232' : (th.cliff || '#6d6b66'));
  const screeCol = new THREE.Color(isDesert ? '#cfa06e' : isSakura ? '#7a6870' : th.isNight ? '#2b3242' : (th.gravel || '#a9977b'));
  const sedCol = new THREE.Color(isDesert ? '#7a4526' : isSakura ? '#3a3c42' : th.isNight ? '#131b26' : '#4a4335');
  const peakCol = new THREE.Color(isAlpine ? '#dce5ed' : isDesert ? '#ddb68a' : isSakura ? '#d1b0be' : (th.horizon || '#c8bda8'));
  const hazeCol = new THREE.Color(th.fog || th.horizon || '#cfd9e3');
  const sunCol = new THREE.Color(th.sunColor || '#fff0cc');

  const splatTex = createSplatDetailTexture();
  const worldSpan = trackRadius * 2 + 1750;
  const maxTerrainH = isAlpine ? 245 : isDesert ? 185 : isSakura ? 198 : th.isNight ? 150 : 206;

  const evalHeightAndMasks = (wx, wz) => {
    const dx = wx - cx;
    const dz = wz - cz;
    const dist = Math.hypot(dx, dz);
    const u = (dx / worldSpan) + 0.5;
    const v = (dz / worldSpan) + 0.5;
    const hRaw = sampleField(field.height, field.size, u, v);
    const ero = sampleField(field.erosionMask, field.size, u, v);
    const dep = sampleField(field.depositMask, field.size, u, v);

    // Keep track corridor & immediate paddock completely flat beneath y = -0.35!
    let clearMask = 0;
    if (dist > trackRadius - 60) {
      const roughOut = Math.max(0, Math.min(1, (dist - (trackRadius + 28)) / 145));
      clearMask = roughOut * roughOut * (3 - 2 * roughOut);
    }
    // Check inner rings close to spline precisely so ZERO ridge pokes onto asphalt!
    if (dist < trackRadius + 150) {
      const proj = projectPointToTrack(track, wx, wz);
      const corridor = Math.max(0, Math.min(1, (proj.absLateral - (track.wallWidth + 32)) / 92));
      clearMask = Math.min(clearMask, corridor * corridor * (3 - 2 * corridor));
    }

    // Coastal bay drop-off on ocean side (-X / -Z) so planar mirror ocean opens wide
    let bayFactor = 1.0;
    if (isCoastal) {
      const dirX = dx / (dist || 1);
      const dirZ = dz / (dist || 1);
      if (dirX < -0.18 && dirZ < 0.25) {
        bayFactor = 0.24;
      }
    }

    // Carve natural skyline valley pass straight along sun direction so crepuscular rays shine through!
    const sdLen = Math.hypot(sunDir.x, sunDir.z) || 1;
    const sunAlign = Math.max(0, (dx * (sunDir.x / sdLen) + dz * (sunDir.z / sdLen)) / (dist || 1));
    const sunValley = 1.0 - Math.pow(sunAlign, 6.0) * 0.58;

    const elev = clearMask * (hRaw * maxTerrainH * bayFactor * sunValley) - (1 - clearMask) * 0.85;
    return { y: elev, ero: ero * clearMask, dep: dep * clearMask };
  };

  // Shared GLSL Texture Splatting ShaderMaterial across all 4 clipmap LOD rings
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSplatDetail: { value: splatTex },
      uGrass: { value: grassCol },
      uRock: { value: rockCol },
      uScree: { value: screeCol },
      uSediment: { value: sedCol },
      uPeak: { value: peakCol },
      uHaze: { value: hazeCol },
      uSunColor: { value: sunCol },
      uSunDir: { value: sunDir.clone().normalize() },
      uMaxH: { value: maxTerrainH },
      uIsNight: { value: th.isNight ? 1.0 : 0.0 },
    },
    vertexShader: `
      attribute vec2 aMasks; // x = hydraulic erosion gully mask, y = alluvial sediment deposit mask
      varying vec3 vNormalW;
      varying vec3 vPosW;
      varying vec2 vMasks;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vPosW = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vMasks = aMasks;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uSplatDetail;
      uniform vec3 uGrass;
      uniform vec3 uRock;
      uniform vec3 uScree;
      uniform vec3 uSediment;
      uniform vec3 uPeak;
      uniform vec3 uHaze;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      uniform float uMaxH;
      uniform float uIsNight;
      varying vec3 vNormalW;
      varying vec3 vPosW;
      varying vec2 vMasks;
      void main() {
        vec3 N = normalize(vNormalW);
        // Triplanar-style detail splat lookup across world XZ & cliff sides!
        vec4 detTop = texture2D(uSplatDetail, vPosW.xz * 0.018);
        vec4 detSide = texture2D(uSplatDetail, vec2((vPosW.x + vPosW.z) * 0.014, vPosW.y * 0.032));
        float hNorm = clamp((vPosW.y + 1.0) / max(1.0, uMaxH), 0.0, 1.0);
        float slope = clamp(1.0 - max(N.y, 0.0), 0.0, 1.0);

        // 5-Layer Texture Splatting weights: grass flats, rock cliffs, scree talus, eroded wet sediment, alpine peaks!
        float rockW = smoothstep(0.18, 0.44, slope + (detSide.g - 0.5) * 0.16);
        float screeW = smoothstep(0.08, 0.28, slope) * (1.0 - rockW) * smoothstep(0.32, 0.72, detTop.b);
        float gullyW = clamp(vMasks.x * 1.45, 0.0, 0.92);
        float depositW = clamp(vMasks.y * 1.15, 0.0, 0.80) * (1.0 - rockW);
        float peakW = smoothstep(0.54, 0.86, hNorm) * (1.0 - smoothstep(0.32, 0.68, slope) * 0.58);

        // Geological horizontal strata + hydraulic gully darkening AO
        float strata = 0.78 + 0.22 * sin(vPosW.y * 0.42 + detSide.g * 3.8);
        vec3 cGrass = uGrass * (0.76 + 0.36 * detTop.r);
        vec3 cScree = uScree * (0.78 + 0.34 * detTop.b);
        vec3 cRock = uRock * strata * (0.72 + 0.42 * detSide.g);
        vec3 cSed = uSediment * (0.74 + 0.36 * detTop.a);
        vec3 cPeak = uPeak * (0.86 + 0.16 * detTop.r);

        vec3 col = mix(cGrass, cScree, screeW);
        col = mix(col, cRock, rockW);
        col = mix(col, cSed, max(gullyW * 0.75, depositW * 0.62));
        col = mix(col, cPeak, peakW * 0.88);

        // Soft crevice AO inside carved hydraulic gullies!
        float gullyAO = mix(1.0, 0.62, gullyW);
        vec3 Np = normalize(N + vec3((detSide.g - 0.5) * 0.18, 0.0, (detTop.b - 0.5) * 0.16));
        float diff = max(dot(Np, uSunDir), 0.0);
        float hemi = N.y * 0.5 + 0.5;
        float ambScale = mix(0.56, 0.38, uIsNight);
        vec3 lit = (uSunColor * diff * mix(1.05, 0.55, uIsNight) + mix(vec3(0.20, 0.26, 0.34), uHaze * 0.90, hemi) * ambScale) * gullyAO;
        col *= lit;

        // Rayleigh-tinted aerial perspective haze pulls distant clipmap rings smoothly into sky
        // while keeping hydraulic gullies & texture-splatted rock cliffs crisp!
        float dist = length(cameraPosition - vPosW);
        float fogAmt = smoothstep(220.0, 1320.0, dist);
        col = mix(col, uHaze, clamp(fogAmt * 0.54, 0.0, 0.72));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  // Build 4 concentric hollow square Geometry Clipmap LOD rings (high density inner -> wide outer horizon)
  const rings = [
    { inner: trackRadius + 32, outer: trackRadius + 240, res: 56 },  // Ring 0: dense foothills
    { inner: trackRadius + 225, outer: trackRadius + 490, res: 48 }, // Ring 1: mid ridges
    { inner: trackRadius + 470, outer: trackRadius + 820, res: 40 }, // Ring 2: outer mountains
    { inner: trackRadius + 795, outer: trackRadius + 1180, res: 32 },// Ring 3: distant horizon massif
  ];

  rings.forEach((ring, ri) => {
    const r0 = ring.inner;
    const r1 = ring.outer;
    const segs = ring.res;
    const pos = [];
    const masks = [];
    const idx = [];

    // Sample annular polar-grid clipmap ring seamlessly around track center
    for (let ia = 0; ia <= segs; ia++) {
      const a = (ia / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const radSteps = 10;
      for (let ir = 0; ir <= radSteps; ir++) {
        const t = ir / radSteps;
        const r = r0 + (r1 - r0) * t;
        const wx = cx + ca * r;
        const wz = cz + sa * r;
        const s = evalHeightAndMasks(wx, wz);
        // Subtle skirt drop at inner seam of outer rings prevents T-junction cracks!
        const skirt = ir === 0 && ri > 0 ? -1.4 : (ir === 0 && ri === 0 ? -2.2 : 0);
        pos.push(wx, s.y + skirt, wz);
        masks.push(s.ero, s.dep);
      }
    }

    const row = 11;
    for (let ia = 0; ia < segs; ia++) {
      for (let ir = 0; ir < 10; ir++) {
        const a0 = ia * row + ir;
        const a1 = a0 + 1;
        const b0 = (ia + 1) * row + ir;
        const b1 = b0 + 1;
        idx.push(a0, b0, a1, a1, b0, b1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aMasks', new THREE.Float32BufferAttribute(masks, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `clipmap_ring_${ri}`;
    g.add(mesh);
  });

  return g;
}
