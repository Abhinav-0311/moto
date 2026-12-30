import * as THREE from '../vendor/three.module.js';

/**
 * Pure-code procedural texture & geometry factory (zero external assets!):
 *  1. Cliff crack albedo + displacement/bump heightmap
 *  2. Bark grain texture for fractal trees
 *  3. Wood grain texture for grandstands & pit trim
 *  4. Mossy rock / ground blend texture
 *  5. Alpha-masked leaf-cluster & fern-frond cutout textures
 *  6. Flow-map RG vector texture for animated water ripples & shoreline foam
 *  7. Soft radial glow sprite for bloom halos on lamps, tail lights & lanterns
 */

// Memoized cache for procedural textures so track switches reuse shared GPU textures!
const procTexCache = new Map();
function markShared(tex) {
  if (tex) tex.userData.shared = true;
  return tex;
}

function hash2(x, y) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x, y) {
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

function fbm(x, y, octaves = 4) {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    val += valueNoise(x * freq, y * freq) * amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return val;
}

export function createCliffTextures(baseColorHex = '#c99c6e') {
  const size = 256;
  const colC = document.createElement('canvas');
  const dispC = document.createElement('canvas');
  colC.width = dispC.width = size;
  colC.height = dispC.height = size;
  const cCtx = colC.getContext('2d');
  const dCtx = dispC.getContext('2d');

  const cImg = cCtx.createImageData(size, size);
  const dImg = dCtx.createImageData(size, size);
  const base = new THREE.Color(baseColorHex);
  const rB = Math.round(base.r * 255);
  const gB = Math.round(base.g * 255);
  const bB = Math.round(base.b * 255);

  for (let y = 0; y < size; y++) {
    const strata = Math.sin((y / size) * Math.PI * 12) * 0.14;
    for (let x = 0; x < size; x++) {
      const n = fbm(x * 0.045, y * 0.06, 4);
      // Carved vertical/diagonal rock cracks
      const crackRaw = Math.abs(fbm(x * 0.09 + 7.1, y * 0.035 + 2.3, 3) - 0.5);
      const crack = crackRaw < 0.042 ? (1 - crackRaw / 0.042) : 0;
      const h = Math.max(0, Math.min(1, n + strata - crack * 0.55));

      // Subtle moss tucked in upper cracks
      const moss = crack > 0.25 && y < size * 0.45 ? 0.35 : 0;
      const idx = (y * size + x) * 4;
      const shade = 0.58 + h * 0.68 - crack * 0.32;

      cImg.data[idx] = Math.min(255, Math.max(0, rB * shade * (1 - moss) + 74 * moss));
      cImg.data[idx + 1] = Math.min(255, Math.max(0, gB * shade * (1 - moss) + 98 * moss));
      cImg.data[idx + 2] = Math.min(255, Math.max(0, bB * shade * (1 - moss) + 52 * moss));
      cImg.data[idx + 3] = 255;

      const hv = Math.round(h * 255);
      dImg.data[idx] = hv;
      dImg.data[idx + 1] = hv;
      dImg.data[idx + 2] = hv;
      dImg.data[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  dCtx.putImageData(dImg, 0, 0);

  const map = new THREE.CanvasTexture(colC);
  const displacementMap = new THREE.CanvasTexture(dispC);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  displacementMap.wrapS = displacementMap.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 1.5);
  displacementMap.repeat.set(3, 1.5);
  return { map, displacementMap };
}

export function createBarkTexture() {
  if (procTexCache.has('bark')) return procTexCache.get('bark');
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(128, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 128; x++) {
      // Vertically furrowed pine bark with moss tint near base
      const ridge = fbm(x * 0.22, y * 0.035, 3);
      const moss = y > 205 ? (y - 205) / 51 * 0.35 : 0;
      const idx = (y * 128 + x) * 4;
      img.data[idx] = Math.round((62 + ridge * 58) * (1 - moss) + 60 * moss);
      img.data[idx + 1] = Math.round((46 + ridge * 42) * (1 - moss) + 92 * moss);
      img.data[idx + 2] = Math.round((34 + ridge * 28) * (1 - moss) + 46 * moss);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = markShared(new THREE.CanvasTexture(c));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  procTexCache.set('bark', tex);
  return tex;
}

export function createWoodGrainTexture(tint = '#9c6e46') {
  const key = `wood|${tint}`;
  if (procTexCache.has(key)) return procTexCache.get(key);
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(256, 128);
  const base = new THREE.Color(tint);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 256; x++) {
      const n = fbm(x * 0.025, y * 0.12, 3);
      const ring = 0.5 + 0.5 * Math.sin(y * 0.55 + n * 8.0);
      const plankSeam = (y % 32 === 0) ? 0.45 : 1.0;
      const s = (0.72 + ring * 0.34) * plankSeam;
      const idx = (y * 256 + x) * 4;
      img.data[idx] = Math.min(255, Math.round(base.r * 255 * s));
      img.data[idx + 1] = Math.min(255, Math.round(base.g * 255 * s));
      img.data[idx + 2] = Math.min(255, Math.round(base.b * 255 * s));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = markShared(new THREE.CanvasTexture(c));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  procTexCache.set(`wood|${tint}`, tex);
  return tex;
}

export function createLeafCardTexture(foliageHex = '#4c6533') {
  const key = `leaf|${foliageHex}`;
  if (procTexCache.has(key)) return procTexCache.get(key);
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);

  const base = new THREE.Color(foliageHex);
  const lit = base.clone().multiplyScalar(1.32);
  const dark = base.clone().multiplyScalar(0.68);

  // Draw overlapping organic leaf sprigs radiating from center
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2 + (i % 3) * 0.19;
    const r = 14 + ((i * 19) % 34);
    const lx = 64 + Math.cos(a) * r;
    const ly = 64 + Math.sin(a) * r;
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(a + 0.35);
    ctx.beginPath();
    ctx.ellipse(0, 0, 16 + (i % 5) * 2, 7.5 + (i % 3), 0, 0, Math.PI * 2);
    const col = i % 3 === 0 ? lit : i % 3 === 1 ? base : dark;
    ctx.fillStyle = `#${col.getHexString()}`;
    ctx.fill();
    ctx.restore();
  }
  const tex = markShared(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  procTexCache.set(`leaf|${foliageHex}`, tex);
  return tex;
}

/**
 * Alpha-masked fern frond cutout texture for lush trackside ground cards.
 */
export function createFernCardTexture(foliageHex = '#4a6b35') {
  const key = `fern|${foliageHex}`;
  if (procTexCache.has(key)) return procTexCache.get(key);
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);

  const base = new THREE.Color(foliageHex);
  const tip = base.clone().multiplyScalar(1.35);

  // Stem
  ctx.strokeStyle = `#${base.clone().multiplyScalar(0.7).getHexString()}`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(64, 122);
  ctx.quadraticCurveTo(66, 62, 64, 12);
  ctx.stroke();

  // Paired leaflets
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const y = 110 - t * 90;
    const span = (1 - t * 0.68) * 34;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(64, y);
      ctx.rotate(side * (0.48 - t * 0.14));
      ctx.beginPath();
      ctx.ellipse(side * span * 0.5, 0, span * 0.52, 5.5 - t * 2.2, 0, 0, Math.PI * 2);
      const col = i > 5 ? tip : base;
      ctx.fillStyle = `#${col.getHexString()}`;
      ctx.fill();
      ctx.restore();
    }
  }
  const tex = markShared(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  procTexCache.set(`fern|${foliageHex}`, tex);
  return tex;
}

/**
 * Procedural RG flow-map texture for dual-phase animated water ripples & foam.
 */
export function createFlowMapTexture() {
  if (procTexCache.has('flow')) return procTexCache.get('flow');
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = 0.5 + 0.35 * Math.sin(y * 0.09 + fbm(x * 0.08, y * 0.08, 2) * 3.0);
      const fy = 0.5 + 0.35 * Math.cos(x * 0.08 + fbm(x * 0.07 + 4.0, y * 0.07, 2) * 3.0);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(fx * 255);
      img.data[idx + 1] = Math.round(fy * 255);
      img.data[idx + 2] = 128;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = markShared(new THREE.CanvasTexture(c));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  procTexCache.set('flow', tex);
  return tex;
}

/**
 * Soft additive glow sprite for bloom halos around lamps, lanterns & LED tail lights.
 */
let cachedGlowTex = null;
export function getBloomHaloTexture() {
  if (cachedGlowTex) return cachedGlowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.22, 'rgba(255,230,190,0.58)');
  g.addColorStop(0.55, 'rgba(255,190,120,0.16)');
  g.addColorStop(1.0, 'rgba(255,160,80,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  cachedGlowTex = markShared(new THREE.CanvasTexture(c));
  return cachedGlowTex;
}

/**
 * Generates a subtle radial AO contact shadow disc (used under trees, stands, cliffs).
 */
let cachedAODisc = null;
export function getAODiscTexture() {
  if (cachedAODisc) return cachedAODisc;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(8,8,10,0.52)');
  g.addColorStop(0.55, 'rgba(8,8,10,0.22)');
  g.addColorStop(1.0, 'rgba(8,8,10,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  cachedAODisc = markShared(new THREE.CanvasTexture(c));
  return cachedAODisc;
}

/**
 * High-detail alpha-masked pine needle sprig card for layered conifer/evergreen trees.
 */
export function createPineCardTexture(foliageHex = '#2c4d32') {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);

  const base = new THREE.Color(foliageHex);
  const lit = base.clone().multiplyScalar(1.38);
  const deep = base.clone().multiplyScalar(0.54);

  // Branch spine
  ctx.strokeStyle = '#3b2b1e';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(64, 124);
  ctx.lineTo(64, 14);
  ctx.stroke();

  // Layered needle fan tufts fanning downward/outward like real pine boughs
  for (let row = 0; row < 12; row++) {
    const t = row / 11;
    const y = 112 - t * 92;
    const spread = (1 - t * 0.65) * 46 + 10;
    for (let k = -4; k <= 4; k++) {
      if (k === 0 && row < 10) continue;
      const dx = (k / 4) * spread;
      const col = k > 1 || row > 8 ? lit : row < 3 ? deep : base;
      ctx.strokeStyle = `#${col.getHexString()}`;
      ctx.lineWidth = 4.2 - t * 1.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(64, y);
      ctx.lineTo(64 + dx, y + 10 - t * 6);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Converts a procedural grayscale height canvas into a true tangent-space RGB Normal Map (Sobel filter).
 */
export function heightToNormalMap(heightCanvas, strength = 2.4) {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const src = heightCanvas.getContext('2d').getImageData(0, 0, w, h).data;
  const outC = document.createElement('canvas');
  outC.width = w;
  outC.height = h;
  const outCtx = outC.getContext('2d');
  const outImg = outCtx.createImageData(w, h);
  const sample = (x, y) => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return src[(wy * w + wx) * 4] / 255;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * strength;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * strength;
      const nz = 1.0;
      const len = Math.hypot(dx, dy, nz) || 1;
      const idx = (y * w + x) * 4;
      outImg.data[idx] = Math.round(((-dx / len) * 0.5 + 0.5) * 255);
      outImg.data[idx + 1] = Math.round(((-dy / len) * 0.5 + 0.5) * 255);
      outImg.data[idx + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      outImg.data[idx + 3] = 255;
    }
  }
  outCtx.putImageData(outImg, 0, 0);
  const tex = new THREE.CanvasTexture(outC);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Generates paired procedural Asphalt Albedo + RGB Normal Map + Roughness Map
 * (polished dark racing-line rubber vs matte rough aggregate shoulders!).
 */
export function createAsphaltPBRTextures(baseColor = '#333130') {
  const key = `asphalt|${baseColor}`;
  if (procTexCache.has(key)) return procTexCache.get(key);
  const size = 512;
  const colC = document.createElement('canvas');
  const hC = document.createElement('canvas');
  const rC = document.createElement('canvas');
  colC.width = hC.width = rC.width = size;
  colC.height = hC.height = rC.height = size;
  const ctx = colC.getContext('2d');
  const hCtx = hC.getContext('2d');
  const rCtx = rC.getContext('2d');
  const img = ctx.createImageData(size, size);
  const hImg = hCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const base = new THREE.Color(baseColor);
  const br = Math.round(base.r * 255);
  const bg = Math.round(base.g * 255);
  const bb = Math.round(base.b * 255);
  let seed = 133791;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const g = (rand() - 0.5) * 18;
      const streak = Math.sin(x * 0.11 + Math.sin(x * 0.03) * 2.0) * 3.5;
      const delta = g + streak;
      img.data[idx] = Math.max(0, Math.min(255, br + delta));
      img.data[idx + 1] = Math.max(0, Math.min(255, bg + delta));
      img.data[idx + 2] = Math.max(0, Math.min(255, bb + delta));
      img.data[idx + 3] = 255;

      const hv = Math.max(0, Math.min(255, Math.round(128 + g * 5.2)));
      hImg.data[idx] = hImg.data[idx + 1] = hImg.data[idx + 2] = hv;
      hImg.data[idx + 3] = 255;

      // Smooth natural tarmac roughness (worn center lanes slightly smoother, zero hard steps!)
      const u = x / size;
      const laneWear = 0.5 + 0.5 * Math.cos((u - 0.5) * Math.PI * 2.0);
      const roughBase = 0.92 - laneWear * 0.14;
      const rv = Math.max(165, Math.min(252, Math.round((roughBase + (rand() - 0.5) * 0.07) * 255)));
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  hCtx.putImageData(hImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  // Smooth C1-continuous rubber wear shading (albedo only — NEVER passed to bumpMap!)
  const groove = ctx.createLinearGradient(0, 0, size, 0);
  groove.addColorStop(0.00, 'rgba(14,13,13,0.22)');
  groove.addColorStop(0.12, 'rgba(14,13,13,0.08)');
  groove.addColorStop(0.30, 'rgba(15,14,14,0.02)');
  groove.addColorStop(0.50, 'rgba(10,9,9,0.16)');
  groove.addColorStop(0.70, 'rgba(15,14,14,0.02)');
  groove.addColorStop(0.88, 'rgba(14,13,13,0.08)');
  groove.addColorStop(1.00, 'rgba(14,13,13,0.22)');
  ctx.fillStyle = groove;
  ctx.fillRect(0, 0, size, size);
  // Subtle crisp painted edge lines (albedo only!)
  ctx.fillStyle = 'rgba(246,242,235,0.92)';
  ctx.fillRect(10, 0, 11, size);
  ctx.fillRect(491, 0, 11, size);

  const map = new THREE.CanvasTexture(colC);
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  // Dedicated micro-aggregate bumpMap (pure fine asphalt grain, ZERO slope cliffs!)
  const bumpMap = new THREE.CanvasTexture(hC);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;

  const normalMap = heightToNormalMap(hC, 1.4);
  normalMap.wrapS = THREE.RepeatWrapping;

  const roughnessMap = markShared(new THREE.CanvasTexture(rC));
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  markShared(map);
  markShared(bumpMap);
  markShared(normalMap);
  const bundle = { map, bumpMap, normalMap, roughnessMap };
  procTexCache.set(`asphalt|${baseColor}`, bundle);
  return bundle;
}

/**
 * Injects warm translucent Subsurface Scattering (SSS) backlighting into alpha-masked foliage materials.
 */
export function applyFoliageSSS(material, sssHex = '#9bd45d', intensity = 0.48) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSSSColor = { value: new THREE.Color(sssHex) };
    shader.uniforms.uSSSIntensity = { value: intensity };
    shader.uniforms.uSunDirSSS = { value: new THREE.Vector3(-0.34, 0.34, -0.88).normalize() };
    shader.fragmentShader =
      `uniform vec3 uSSSColor;\nuniform float uSSSIntensity;\nuniform vec3 uSunDirSSS;\n` +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
          vec3 sssViewDir = normalize(vViewPosition);
          vec3 sssSunView = normalize((viewMatrix * vec4(uSunDirSSS, 0.0)).xyz);
          float backLit = pow(clamp(dot(sssViewDir, -sssSunView), 0.0, 1.0), 5.0);
          float sideWrap = clamp(dot(normal, sssSunView) * 0.5 + 0.5, 0.0, 1.0);
          outgoingLight += uSSSColor * (backLit * 0.85 + sideWrap * 0.08) * uSSSIntensity;
          #include <opaque_fragment>
        `
      );
  };
  return material;
}

/**
 * Injects view-dependent GLSL Fresnel rim lighting on hero bikes/helmets/suits
 * so riders silhouette sharply across sunlit & dark wet night circuits.
 */
export function applyFresnelRim(material, rimHex = '#d8efff', power = 3.2, strength = 0.38) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = { value: new THREE.Color(rimHex) };
    shader.uniforms.uRimPower = { value: power };
    shader.uniforms.uRimStrength = { value: strength };
    shader.fragmentShader =
      `uniform vec3 uRimColor;\nuniform float uRimPower;\nuniform float uRimStrength;\n` +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
          float rimDot = 1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
          float fresnelRim = pow(rimDot, uRimPower) * uRimStrength;
          outgoingLight += mix(diffuseColor.rgb, uRimColor, 0.45) * fresnelRim;
          #include <opaque_fragment>
        `
      );
  };
  return material;
}

/**
 * Multi-octave FBM high-res ground/meadow albedo + paired RGB normalMap + roughnessMap.
 */
export function createRichGroundTextures(baseColorHex = '#6c7c48') {
  const key = `ground|${baseColorHex}`;
  if (procTexCache.has(key)) return procTexCache.get(key);
  const size = 256; // 4x faster generation with identical repeat-tiled world detail!
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  colC.width = bumpC.width = roughC.width = size;
  colC.height = bumpC.height = roughC.height = size;
  const cCtx = colC.getContext('2d');
  const bCtx = bumpC.getContext('2d');
  const rCtx = roughC.getContext('2d');
  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const base = new THREE.Color(baseColorHex);
  const alt = base.clone().offsetHSL(0.03, -0.08, -0.10);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const macro = fbm(x * 0.030, y * 0.030, 4);
      const mid = fbm(x * 0.11 + 11.2, y * 0.11 + 3.7, 3);
      const micro = hash2(x * 1.3, y * 1.7) * 0.16;
      const t = Math.max(0, Math.min(1, macro * 0.65 + mid * 0.35));
      const shade = 0.72 + mid * 0.42 + micro - 0.14;
      const r = (base.r * t + alt.r * (1 - t)) * shade;
      const g = (base.g * t + alt.g * (1 - t)) * shade;
      const b = (base.b * t + alt.b * (1 - t)) * shade;
      const idx = (y * size + x) * 4;
      cImg.data[idx] = Math.max(0, Math.min(255, Math.round(r * 255)));
      cImg.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      cImg.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      cImg.data[idx + 3] = 255;

      const bv = Math.max(0, Math.min(255, Math.round((mid * 0.65 + micro * 2.2) * 255)));
      bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;

      // Roughness map: dry patches rougher, damp shaded moss slightly smoother
      const rv = Math.max(140, Math.min(250, Math.round((0.92 - macro * 0.22) * 255)));
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(colC);
  const bumpMap = new THREE.CanvasTexture(bumpC);
  const normalMap = heightToNormalMap(bumpC, 2.2);
  const roughnessMap = new THREE.CanvasTexture(roughC);
  [map, bumpMap, normalMap, roughnessMap].forEach((tx) => {
    tx.wrapS = tx.wrapT = THREE.RepeatWrapping;
    tx.repeat.set(28, 28);
    markShared(tx);
  });
  map.colorSpace = THREE.SRGBColorSpace;
  const bundle = { map, bumpMap, normalMap, roughnessMap };
  procTexCache.set(`ground|${baseColorHex}`, bundle);
  return bundle;
}

/**
 * Builds a lush, volumetric multi-tier layered conifer/pine prototype
 * (furrowed bark trunk + 6 overlapping scalloped tiers of alpha-masked pine bough cards,
 * replacing primitive ConeGeometry "pine cones"!).
 */
export function buildLayeredPinePrototype() {
  const segs = [];
  const trunk = new THREE.CylinderGeometry(0.11, 0.34, 8.6, 8, 2);
  trunk.translate(0, 4.3, 0);
  segs.push(trunk);

  const branchGeo = mergeBufferGeometriesSimple(segs);
  segs.forEach(g => g.dispose());

  const boughCards = [];
  const tiers = [
    { y: 1.9, r: 2.15, scale: 3.1, count: 6, pitch: 0.42 },
    { y: 3.2, r: 1.85, scale: 2.85, count: 6, pitch: 0.38 },
    { y: 4.5, r: 1.52, scale: 2.55, count: 5, pitch: 0.34 },
    { y: 5.8, r: 1.18, scale: 2.20, count: 5, pitch: 0.30 },
    { y: 7.0, r: 0.80, scale: 1.82, count: 4, pitch: 0.25 },
    { y: 8.1, r: 0.38, scale: 1.48, count: 3, pitch: 0.18 },
  ];
  tiers.forEach((tier, ti) => {
    for (let i = 0; i < tier.count; i++) {
      const a = (i / tier.count) * Math.PI * 2 + ti * 0.62;
      boughCards.push({
        pos: new THREE.Vector3(Math.cos(a) * tier.r * 0.55, tier.y, Math.sin(a) * tier.r * 0.55),
        scale: tier.scale,
        rotY: a + Math.PI * 0.5,
        pitch: tier.pitch,
        ao: 0.68 + (ti / (tiers.length - 1)) * 0.42, // darker base AO -> sunlit tips!
      });
    }
  });
  return { branchGeo, boughCards };
}

/**
 * Alpha-masked hanging vine drape card for arches, pit roofs & rock ledges.
 */
export function createVineCardTexture(foliageHex = '#3f6a34') {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 256);

  const base = new THREE.Color(foliageHex);
  const lit = base.clone().multiplyScalar(1.32);
  const dark = base.clone().multiplyScalar(0.62);

  for (let s = 0; s < 4; s++) {
    const sx = 20 + s * 28;
    const len = 165 + ((s * 37) % 75);
    ctx.strokeStyle = '#314424';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.bezierCurveTo(sx + Math.sin(s * 2) * 14, len * 0.35, sx - Math.cos(s) * 16, len * 0.7, sx + 6, len);
    ctx.stroke();

    for (let y = 14; y < len; y += 18) {
      const sway = Math.sin(y * 0.06 + s) * 8;
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(sx + sway + side * 9, y);
        ctx.rotate(side * 0.7 + Math.sin(y) * 0.25);
        ctx.beginPath();
        ctx.ellipse(0, 0, 11, 6, 0, 0, Math.PI * 2);
        const col = (y + s) % 3 === 0 ? lit : (y % 2 === 0 ? base : dark);
        ctx.fillStyle = `#${col.getHexString()}`;
        ctx.fill();
        ctx.restore();
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Procedural hazard warning stripe texture for concrete Jersey construction hurdles.
 */
export function createHazardStripeTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#c8c4bc';
  ctx.fillRect(0, 0, 256, 128);
  // Seeded organic concrete speckle (zero diagonal dotted lattice!)
  let cSeed = 88421;
  const cRand = () => {
    cSeed = (cSeed * 1664525 + 1013904223) >>> 0;
    return cSeed / 4294967296;
  };
  for (let i = 0; i < 2400; i++) {
    const x = Math.floor(cRand() * 256);
    const y = Math.floor(cRand() * 128);
    ctx.fillStyle = cRand() > 0.5 ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.09)';
    ctx.fillRect(x, y, 2, 2);
  }
  // Bold diagonal orange/white chevron warning band on upper half
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, 256, 70);
  ctx.clip();
  ctx.fillStyle = '#f8f5ef';
  ctx.fillRect(0, 0, 256, 70);
  ctx.fillStyle = '#ff5722';
  for (let x = -80; x < 340; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 70);
    ctx.lineTo(x + 24, 70);
    ctx.lineTo(x + 56, 0);
    ctx.lineTo(x + 32, 0);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  // Bottom ambient occlusion grime
  const ao = ctx.createLinearGradient(0, 70, 0, 128);
  ao.addColorStop(0, 'rgba(0,0,0,0)');
  ao.addColorStop(1, 'rgba(18,16,14,0.48)');
  ctx.fillStyle = ao;
  ctx.fillRect(0, 70, 256, 58);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates a glowing horizontal neon billboard sign texture for night city towers.
 */
export function createNeonBillboardTexture(label, accentHex = '#00e5ff') {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#090e18';
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 8;
  ctx.shadowColor = accentHex;
  ctx.shadowBlur = 18;
  ctx.strokeRect(8, 8, 496, 112);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'italic bold 68px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 256, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds distinct fractal branching tree variants (umbrella, oak, wind-swept gnarled)
 * so groves look natural and organic instead of repeated clones!
 */
export function buildFractalTreeVariant(variant = 0) {
  const segs = [];
  const leafCards = [];
  const seed = variant * 17.3 + 3.1;
  const sRand = (k) => {
    const x = Math.sin(seed + k * 43.7) * 43758.5453;
    return x - Math.floor(x);
  };

  // Root flare buttress
  const root = new THREE.CylinderGeometry(0.30, 0.58, 0.95, 8, 1);
  root.translate(0, 0.44, 0);
  segs.push(root);

  const trunkLen = variant === 0 ? 3.3 : variant === 1 ? 2.7 : 2.9;
  const baseLean = variant === 2 ? new THREE.Vector3(0.18, 0.98, 0.08).normalize() : new THREE.Vector3(0.04 * (sRand(1) - 0.5), 1, 0.04 * (sRand(2) - 0.5)).normalize();
  const baseSpread = variant === 0 ? 0.82 : variant === 1 ? 0.56 : 0.72;
  const cardScale = variant === 0 ? 3.2 : variant === 1 ? 2.7 : 2.95;

  const pushBranch = (p0, dir, len, rBottom, rTop, depth, idxTag) => {
    const p1 = p0.clone().addScaledVector(dir, len);
    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const geo = new THREE.CylinderGeometry(rTop, rBottom, len, depth === 0 ? 8 : 5, 1);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    geo.applyQuaternion(quat);
    geo.translate(mid.x, mid.y, mid.z);
    segs.push(geo);

    if (depth >= 2) {
      for (let c = 0; c < 3; c++) {
        const ang = (c / 3) * Math.PI * 2 + sRand(idxTag + c) * 1.4;
        const off = new THREE.Vector3(Math.cos(ang) * 0.68, (c - 1) * 0.32, Math.sin(ang) * 0.68);
        leafCards.push({
          pos: p1.clone().add(off),
          scale: cardScale * (0.82 + sRand(idxTag * 3 + c) * 0.36),
          rotY: ang + sRand(c + idxTag) * 0.8,
          ao: 0.68 + Math.max(0, Math.min(0.46, (p1.y - 2.6) * 0.14)),
        });
      }
      return;
    }

    const children = depth === 0 ? (variant === 0 ? 4 : 3) : 3;
    for (let i = 0; i < children; i++) {
      const az = (i / children) * Math.PI * 2 + sRand(idxTag + i * 2.1) * 0.9 + variant * 0.6;
      const spread = (depth === 0 ? baseSpread : baseSpread * 0.78) * (0.82 + sRand(idxTag + i) * 0.36);
      const lift = variant === 0 ? 0.14 : 0.28;
      const nextDir = dir.clone()
        .add(new THREE.Vector3(Math.cos(az) * spread, lift, Math.sin(az) * spread))
        .normalize();
      pushBranch(p1, nextDir, len * (0.64 + sRand(idxTag + i * 5) * 0.14), rTop * 0.96, rTop * 0.54, depth + 1, idxTag * 7 + i + 1);
    }
  };

  pushBranch(new THREE.Vector3(0, 0.25, 0), baseLean, trunkLen, 0.35, 0.21, 0, 1);
  const branchGeo = mergeBufferGeometriesSimple(segs);
  segs.forEach(g => g.dispose());
  return { branchGeo, leafCards };
}

/**
 * Builds distinct multi-tier layered conifer/pine variants (tall spruce vs wide alpine fir).
 */
export function buildLayeredPineVariant(variant = 0) {
  const height = variant === 0 ? 9.4 : 7.6;
  const maxR = variant === 0 ? 2.05 : 2.55;
  const trunk = new THREE.CylinderGeometry(0.10, 0.36, height, 8, 2);
  trunk.translate(0, height * 0.5, 0);
  const branchGeo = mergeBufferGeometriesSimple([trunk]);
  trunk.dispose();

  const boughCards = [];
  const tierCount = variant === 0 ? 7 : 6;
  for (let ti = 0; ti < tierCount; ti++) {
    const t = ti / (tierCount - 1);
    const y = 1.6 + t * (height - 2.3);
    const r = maxR * (1 - t * 0.80);
    const count = t < 0.45 ? 6 : t < 0.78 ? 5 : 4;
    const scale = (variant === 0 ? 3.0 : 3.4) * (1 - t * 0.52);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + ti * 0.73 + variant * 1.1;
      boughCards.push({
        pos: new THREE.Vector3(Math.cos(a) * r * 0.52, y, Math.sin(a) * r * 0.52),
        scale,
        rotY: a + Math.PI * 0.5,
        pitch: 0.44 - t * 0.24,
        ao: 0.62 + t * 0.48,
      });
    }
  }
  return { branchGeo, boughCards };
}

export function buildFractalTreePrototype() {
  return buildFractalTreeVariant(0);
}

function mergeBufferGeometriesSimple(geos) {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const g of geos) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idx = new Uint32Array(totalIdx);

  let vOff = 0;
  let iOff = 0;
  for (const g of geos) {
    const p = g.attributes.position.array;
    const n = g.attributes.normal.array;
    const u = g.attributes.uv.array;
    pos.set(p, vOff * 3);
    norm.set(n, vOff * 3);
    uv.set(u, vOff * 2);
    if (g.index) {
      const ix = g.index.array;
      for (let i = 0; i < ix.length; i++) idx[iOff + i] = ix[i] + vOff;
      iOff += ix.length;
    } else {
      for (let i = 0; i < g.attributes.position.count; i++) idx[iOff + i] = vOff + i;
      iOff += g.attributes.position.count;
    }
    vOff += g.attributes.position.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/**
 * Seamless procedural damp-puddle roughnessMap for wet night/dusk tarmac.
 * Sampled periodically so there is ZERO center seam, and clamped (0.38..0.82)
 * so puddles subtly reflect neon & sky without blinding out bikes!
 */
export function createWetRoughnessMap() {
  if (procTexCache.has('wetRough')) return procTexCache.get('wetRough');
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    const vy = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      // Seamless horizontal & vertical cosine mapping -> ZERO tile seams!
      const vx = (x / size) * Math.PI * 2;
      const n =
        0.5
        + 0.26 * Math.sin(vx * 2.0 + Math.cos(vy * 2.0) * 1.4)
        + 0.16 * Math.cos(vy * 3.0 - Math.sin(vx * 2.0) * 1.1)
        + 0.08 * Math.sin(vx * 5.0 + vy * 4.0);
      const puddle = n < 0.44 ? (0.44 - n) / 0.44 : 0;
      const r = Math.max(0.48, Math.min(0.84, 0.74 - puddle * 0.26));
      const v = Math.round(r * 255);
      const idx = (y * size + x) * 4;
      img.data[idx] = v;
      img.data[idx + 1] = v;
      img.data[idx + 2] = v;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = markShared(new THREE.CanvasTexture(c));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 3);
  procTexCache.set('wetRough', tex);
  return tex;
}

/**
 * High-detail procedural skyscraper curtain-wall facade (256x512):
 * structural concrete pilasters, horizontal spandrels, varied lit office interiors
 * with gradient warmth, mechanical louver floors & bottom-to-top AO shading!
 */
export function createCityTowerTexture(seed = 0) {
  const w = 256;
  const h = 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0c121e';
  ctx.fillRect(0, 0, w, h);

  const cols = 10;
  const rows = 30;
  const cellW = w / cols;
  const cellH = h / rows;

  // Vertical structural aluminum mullions
  ctx.fillStyle = '#182235';
  for (let col = 0; col <= cols; col++) {
    ctx.fillRect(col * cellW - 2, 0, 4, h);
  }

  for (let r = 0; r < rows; r++) {
    const isMechFloor = r === 9 || r === 20 || r === 0;
    if (isMechFloor) {
      // Dark louvered mechanical setback floor
      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, r * cellH, w, cellH);
      ctx.fillStyle = '#1b2638';
      for (let ly = 2; ly < cellH; ly += 4) {
        ctx.fillRect(0, r * cellH + ly, w, 1.5);
      }
      continue;
    }

    const rowLitBias = hash2(r * 1.9 + seed, seed * 3.1);
    for (let col = 0; col < cols; col++) {
      const hv = hash2(col * 3.7 + seed, r * 5.3 + seed * 1.3);
      const px = col * cellW + 3;
      const py = r * cellH + 3;
      const pw = cellW - 6;
      const ph = cellH - 6;

      if (hv + rowLitBias * 0.25 > 0.72) {
        const g = ctx.createLinearGradient(px, py, px, py + ph);
        if (hv > 0.93) { g.addColorStop(0, '#ff453a'); g.addColorStop(1, '#7f1d1d'); }
        else if (hv > 0.80) { g.addColorStop(0, '#67e8f9'); g.addColorStop(1, '#0e7490'); }
        else if (hv > 0.65) { g.addColorStop(0, '#ffe4ad'); g.addColorStop(1, '#b45309'); }
        else { g.addColorStop(0, '#93c5fd'); g.addColorStop(1, '#1e3a8a'); }
        ctx.fillStyle = g;
        ctx.fillRect(px, py, pw, ph);
        // Subtle interior ceiling blind / desk silhouette!
        if (hv > 0.75) {
          ctx.fillStyle = 'rgba(8, 12, 20, 0.35)';
          ctx.fillRect(px, py + ph * 0.65, pw, ph * 0.35);
        }
      } else {
        // Reflective dark sky glass tint
        ctx.fillStyle = '#0e1726';
        ctx.fillRect(px, py, pw, ph);
      }
    }
    // Concrete floor spandrel divider
    ctx.fillStyle = '#151d2c';
    ctx.fillRect(0, r * cellH, w, 3);
  }

  // Street-level ambient occlusion grounding gradient + subtle rooftop edge shadow
  const ao = ctx.createLinearGradient(0, h * 0.62, 0, h);
  ao.addColorStop(0, 'rgba(0,0,0,0)');
  ao.addColorStop(1, 'rgba(4,6,12,0.72)');
  ctx.fillStyle = ao;
  ctx.fillRect(0, h * 0.62, w, h * 0.38);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}
