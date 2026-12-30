import * as THREE from '../vendor/three.module.js';
import { projectPointToTrack } from '../shared/tracks.js';
import { createNeonBillboardTexture, getBloomHaloTexture } from './proceduralMaterials.js';

/**
 * Wavefunction Collapse (WFC) District Solver + 3D Analytical Interior Mapping Shader.
 *  - WFC: constrained tile adjacency solver (min-entropy collapse + propagation + safe restart)
 *         generating coherent city blocks (towers, plazas, neon arcades, courtyards, corridors)
 *  - Interior Mapping: true ray-vs-AABB parallax room projection on every skyscraper window!
 */

const TILE_TYPES = {
  EMPTY: 0,
  STREET: 1,
  PLAZA: 2,
  TOWER: 3,
  HIGHRISE: 4,
  BILLBOARD: 5,
};

// Allowed directional neighbor rules (symmetric N/E/S/W) for coherent city blocks!
const WFC_RULES = {
  [TILE_TYPES.EMPTY]: [TILE_TYPES.EMPTY, TILE_TYPES.STREET, TILE_TYPES.PLAZA],
  [TILE_TYPES.STREET]: [TILE_TYPES.EMPTY, TILE_TYPES.STREET, TILE_TYPES.PLAZA, TILE_TYPES.TOWER, TILE_TYPES.BILLBOARD],
  [TILE_TYPES.PLAZA]: [TILE_TYPES.EMPTY, TILE_TYPES.STREET, TILE_TYPES.PLAZA, TILE_TYPES.HIGHRISE, TILE_TYPES.TOWER],
  [TILE_TYPES.TOWER]: [TILE_TYPES.STREET, TILE_TYPES.PLAZA, TILE_TYPES.HIGHRISE, TILE_TYPES.BILLBOARD],
  [TILE_TYPES.HIGHRISE]: [TILE_TYPES.PLAZA, TILE_TYPES.TOWER, TILE_TYPES.BILLBOARD],
  [TILE_TYPES.BILLBOARD]: [TILE_TYPES.STREET, TILE_TYPES.TOWER, TILE_TYPES.HIGHRISE],
};

// Relative spawn weights bias rich downtown silhouettes without random noise clutter
const TILE_WEIGHTS = {
  [TILE_TYPES.EMPTY]: 1.0,
  [TILE_TYPES.STREET]: 2.0,
  [TILE_TYPES.PLAZA]: 1.2,
  [TILE_TYPES.TOWER]: 2.6,
  [TILE_TYPES.HIGHRISE]: 1.9,
  [TILE_TYPES.BILLBOARD]: 1.5,
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Entropy-based Wavefunction Collapse solver returning a coherent W × H tile grid.
 */
export function solveWFCDistrict(w, h, seed = 42) {
  const allTiles = [0, 1, 2, 3, 4, 5];
  for (let attempt = 0; attempt < 8; attempt++) {
    const rand = mulberry32(seed + attempt * 997);
    const cells = Array.from({ length: w * h }, () => [...allTiles]);
    let failed = false;

    const propagate = (startIdx) => {
      const queue = [startIdx];
      while (queue.length > 0) {
        const idx = queue.shift();
        const opts = cells[idx];
        if (opts.length === 0) { failed = true; return; }
        const cx = idx % w;
        const cy = Math.floor(idx / w);
        const allowed = new Set();
        for (const t of opts) {
          for (const nb of WFC_RULES[t]) allowed.add(nb);
        }
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (const [dx, dy] of dirs) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          const before = cells[ni].length;
          const next = cells[ni].filter(t => allowed.has(t));
          if (next.length === 0) { failed = true; return; }
          if (next.length < before) {
            cells[ni] = next;
            queue.push(ni);
          }
        }
      }
    };

    // Seed outer border edges with streets/empty so district frames cleanly
    for (let i = 0; i < w * h; i++) {
      const x = i % w;
      const y = Math.floor(i / w);
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        cells[i] = [TILE_TYPES.EMPTY, TILE_TYPES.STREET];
        propagate(i);
      }
    }

    while (!failed) {
      let bestIdx = -1;
      let bestEntropy = Infinity;
      for (let i = 0; i < cells.length; i++) {
        const len = cells[i].length;
        if (len <= 1) continue;
        const score = len + rand() * 0.25;
        if (score < bestEntropy) {
          bestEntropy = score;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      const opts = cells[bestIdx];
      let totalW = 0;
      for (const t of opts) totalW += TILE_WEIGHTS[t] || 1;
      let pick = rand() * totalW;
      let chosen = opts[0];
      for (const t of opts) {
        pick -= TILE_WEIGHTS[t] || 1;
        if (pick <= 0) { chosen = t; break; }
      }
      cells[bestIdx] = [chosen];
      propagate(bestIdx);
    }

    if (!failed) return cells.map(c => c[0]);
  }

  // Deterministic safe fallback pattern if extreme seed hits contradiction
  const out = new Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      out[y * w + x] = (x + y) % 3 === 0 ? TILE_TYPES.HIGHRISE : (x % 2 === 0 ? TILE_TYPES.TOWER : TILE_TYPES.STREET);
    }
  }
  return out;
}

/**
 * Genuine 3D analytical ray-vs-box Interior Mapping GLSL ShaderMaterial!
 * Every skyscraper window renders a depth-recessed 3D virtual room (floor, ceiling light panel,
 * left/right/back walls, interior silhouettes, blinds, varied warm/cyan/amber room lights)
 * that shifts realistically with camera parallax as you roar past at 290 KM/H!
 */
export function createInteriorMappingMaterial(seed = 0, cols = 6.0, rows = 14.0) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColsRows: { value: new THREE.Vector2(cols, rows) },
      uSeed: { value: seed },
      uWallFrame: { value: new THREE.Color('#131b2b') },
      uFogColor: { value: new THREE.Color('#161b24') },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vPosW;
      varying vec3 vNormalW;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vPosW = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec2 uColsRows;
      uniform float uSeed;
      uniform vec3 uWallFrame;
      uniform vec3 uFogColor;
      varying vec2 vUv;
      varying vec3 vPosW;
      varying vec3 vNormalW;

      float hash21(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }

      void main() {
        vec3 N = normalize(vNormalW);
        // Flat rooftops & bottoms -> clean dark concrete HVAC cap (prevents cross(up, N) = 0 NaN!)
        if (abs(N.y) > 0.65) {
          float roofFog = smoothstep(140.0, 960.0, length(cameraPosition - vPosW));
          gl_FragColor = vec4(mix(uWallFrame * 0.72, uFogColor, roofFog * 0.72), 1.0);
          return;
        }

        vec2 gridUv = vUv * uColsRows;
        vec2 roomId = floor(gridUv);
        vec2 f = fract(gridUv);

        // Structural curtain-wall concrete mullions & floor spandrel dividers
        float mullionX = step(0.11, f.x) * step(f.x, 0.89);
        float mullionY = step(0.16, f.y) * step(f.y, 0.86);
        float isGlass = mullionX * mullionY;

        vec3 V = normalize(cameraPosition - vPosW);
        float fresnel = pow(max(1.0 - clamp(dot(N, V), 0.0, 1.0), 1e-4), 3.6);

        if (isGlass < 0.5) {
          vec3 col = uWallFrame * (0.85 + 0.25 * hash21(roomId + uSeed));
          float fogAmt = smoothstep(140.0, 920.0, length(cameraPosition - vPosW));
          gl_FragColor = vec4(mix(col, uFogColor, fogAmt * 0.72), 1.0);
          return;
        }

        // Local tangent space projection for view ray inside virtual unit cube [0..1]x[0..1]x[-depth..0]
        float rnd = hash21(roomId + vec2(uSeed * 3.1, uSeed * 7.3));
        float isLit = step(0.36, rnd);

        // Pick office lighting palette: warm amber, cool cyan, crisp white, or neon red penthouse
        vec3 roomTint = rnd > 0.90
          ? vec3(1.0, 0.30, 0.24)
          : rnd > 0.72
            ? vec3(0.42, 0.92, 1.0)
            : rnd > 0.52
              ? vec3(1.0, 0.84, 0.56)
              : vec3(0.72, 0.86, 1.0);

        // Build facade tangent frame cleanly from face normal
        vec3 upRef = vec3(0.0, 1.0, 0.0);
        vec3 tanX = normalize(cross(upRef, N));
        vec3 tanY = upRef;
        vec3 rayDirW = normalize(vPosW - cameraPosition);
        // Project world ray into virtual room space (x = right, y = up, z = depth into building)
        vec3 rd = vec3(dot(rayDirW, tanX), dot(rayDirW, tanY), dot(rayDirW, -N));
        rd.z = max(rd.z, 0.14);

        vec2 pIn = vec2((f.x - 0.11) / 0.78, (f.y - 0.16) / 0.70); // [0..1] inside window glass
        float depth = 1.15;
        // Analytical ray-AABB slab intersection distances to floor, ceiling, left, right, back walls!
        float tx = rd.x > 0.0 ? (1.0 - pIn.x) / max(rd.x, 1e-3) : -pIn.x / min(rd.x, -1e-3);
        float ty = rd.y > 0.0 ? (1.0 - pIn.y) / max(rd.y, 1e-3) : -pIn.y / min(rd.y, -1e-3);
        float tz = depth / rd.z;
        float tHit = min(min(tx, ty), tz);
        vec3 hit = vec3(pIn, 0.0) + rd * tHit;

        vec3 interiorCol = vec3(0.03, 0.05, 0.09);
        if (isLit > 0.5) {
          float depthShade = exp(-hit.z * 0.48);
          if (tHit == ty && rd.y > 0.0) {
            // Ceiling + glowing recessed fluorescent light strip!
            float panel = step(0.28, hit.x) * step(hit.x, 0.72) * step(0.25, hit.z) * step(hit.z, 0.78);
            interiorCol = mix(roomTint * 0.42, roomTint * 1.48, panel) * depthShade;
          } else if (tHit == ty && rd.y <= 0.0) {
            // Floor catching soft bounce light
            interiorCol = roomTint * 0.24 * depthShade;
          } else if (tHit == tz) {
            // Back wall with subtle framed screen / art silhouette
            float desk = step(hit.y, 0.28) * step(0.18, hit.x) * step(hit.x, 0.82);
            float screen = step(0.32, hit.y) * step(hit.y, 0.58) * step(0.32, hit.x) * step(hit.x, 0.68) * step(0.62, rnd);
            interiorCol = mix(roomTint * 0.52, roomTint * 0.16, desk) * depthShade;
            interiorCol += roomTint * screen * 0.55;
          } else {
            // Left / right walls with vertical corner AO
            interiorCol = roomTint * 0.36 * depthShade;
          }
        }

        // Exterior window blinds/drapes on upper 20% of select rooms
        float blindMask = step(0.55, hash21(roomId + 19.3)) * step(0.80, pIn.y);
        interiorCol = mix(interiorCol, vec3(0.06, 0.09, 0.15), blindMask * 0.72);

        // Specular sky/moon Fresnel reflection across exterior glass pane!
        vec3 reflTint = vec3(0.18, 0.34, 0.58);
        vec3 col = mix(interiorCol, reflTint, fresnel * 0.58);
        float fogAmt = smoothstep(140.0, 960.0, length(cameraPosition - vPosW));
        col = mix(col, uFogColor, fogAmt * 0.72);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Generates a cohesive night city skyline surrounding the track using Wavefunction Collapse (WFC)
 * adjacency rules + 3D parallax Interior Mapping skyscrapers + neon signs & sky searchlights!
 */
export function buildWFCCitySkyline(track, th = {}) {
  const g = new THREE.Group();
  const volBeams = [];
  const cx = (track.minX + track.maxX) * 0.5;
  const cz = (track.minZ + track.maxZ) * 0.5;
  const radX = (track.maxX - track.minX) * 0.5 + 82;
  const radZ = (track.maxZ - track.minZ) * 0.5 + 82;

  const interiorMats = [0, 1, 2, 3].map((seed) => createInteriorMappingMaterial(seed * 2.3 + 1.0, 6.0, 14.0));
  interiorMats.forEach(m => m.uniforms.uFogColor.value.set(th.fog || '#161b24'));
  const concreteMat = new THREE.MeshStandardMaterial({ color: '#141c2b', roughness: 0.72, metalness: 0.32 });
  const beaconMat = new THREE.MeshBasicMaterial({ color: '#ff2b20' });
  const signColors = ['#ff2b20', '#00e5ff', '#ff5722', '#e879f9'];
  const labels = ['MOTO', 'APEX', 'NITRO', 'DRIFT', 'SPEED', 'SLOP'];
  const signMats = labels.map((lbl, idx) => new THREE.MeshBasicMaterial({
    map: createNeonBillboardTexture(lbl, signColors[idx % signColors.length]),
  }));

  // Solve a real 8x8 WFC district layout to place towers, plazas & corridors around the circuit!
  let seed = 37;
  for (let i = 0; i < track.id.length; i++) seed = (seed * 31 + track.id.charCodeAt(i)) >>> 0;
  const gw = 8;
  const gh = 8;
  const grid = solveWFCDistrict(gw, gh, seed);
  const cellSize = Math.max(radX, radZ) * 2.2 / gw;

  const placed = [];
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const tile = grid[gy * gw + gx];
      if (tile === TILE_TYPES.EMPTY || tile === TILE_TYPES.STREET) continue;

      const x = cx + (gx - (gw - 1) * 0.5) * cellSize;
      const z = cz + (gy - (gh - 1) * 0.5) * cellSize;
      const distCenter = Math.hypot(x - cx, z - cz);
      if (distCenter < Math.min(radX, radZ) * 0.72) continue;

      const proj = projectPointToTrack(track, x, z);
      const w = tile === TILE_TYPES.HIGHRISE ? 26 : tile === TILE_TYPES.TOWER ? 22 : 18;
      const d = tile === TILE_TYPES.PLAZA ? 26 : 20;
      if (proj.absLateral < track.wallWidth + Math.max(w, d) + 18) continue;

      const idx = placed.length;
      placed.push({ x, z, w, d, tile, idx });

      const h = tile === TILE_TYPES.HIGHRISE
        ? 86 + (idx % 4) * 24
        : tile === TILE_TYPES.TOWER
          ? 52 + (idx % 5) * 16
          : tile === TILE_TYPES.BILLBOARD
            ? 42 + (idx % 3) * 14
            : 12;

      const tg = new THREE.Group();
      tg.position.set(x, -2, z);
      tg.lookAt(cx, -2, cz);

      // Stepped architectural podium base (shared street-level AO anchor)
      const podium = new THREE.Mesh(new THREE.BoxGeometry(w * 1.18, 10, d * 1.18), concreteMat);
      podium.position.y = 5;
      tg.add(podium);

      if (tile === TILE_TYPES.PLAZA) {
        // Illuminated neon plaza deck & corner light bollards
        const plazaGlow = new THREE.Mesh(
          new THREE.BoxGeometry(w * 1.02, 0.8, d * 1.02),
          new THREE.MeshBasicMaterial({ color: signColors[idx % signColors.length], transparent: true, opacity: 0.45 })
        );
        plazaGlow.position.y = 10.4;
        tg.add(plazaGlow);
        g.add(tg);
        continue;
      }

      // 3D Interior-Mapped Skyscraper Shaft!
      const tower = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), interiorMats[idx % interiorMats.length]);
      tower.position.y = h * 0.5;
      tg.add(tower);

      // Recessed upper crown / setback tier
      const topH = 12 + (idx % 3) * 6;
      const crown = new THREE.Mesh(new THREE.BoxGeometry(w * 0.68, topH, d * 0.68), interiorMats[(idx + 1) % interiorMats.length]);
      crown.position.y = h + topH * 0.45;
      tg.add(crown);

      for (const sx of [-1, 1]) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(1.4, h + 1.5, 1.4), concreteMat);
        fin.position.set(sx * w * 0.5, h * 0.5, d * 0.5);
        tg.add(fin);
      }

      // Aviation spire & blinking warning beacon
      const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.35, 16, 6), concreteMat);
      spire.position.set(0, h + topH + 6, 0);
      tg.add(spire);
      const avLight = new THREE.Mesh(new THREE.SphereGeometry(0.9, 6, 6), beaconMat);
      avLight.position.set(0, h + topH + 14, 0);
      tg.add(avLight);

      const sc = signColors[idx % signColors.length];
      if (tile === TILE_TYPES.BILLBOARD || idx % 2 === 0) {
        const bill = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.94, 5.8), signMats[idx % signMats.length]);
        bill.position.set(0, h * 0.62, d * 0.53);
        tg.add(bill);
      }

      const accentStrip = new THREE.Mesh(new THREE.BoxGeometry(w * 1.04, 1.0, d * 1.04), new THREE.MeshBasicMaterial({ color: sc }));
      accentStrip.position.y = h - 2;
      tg.add(accentStrip);

      if (idx % 2 === 0) {
        const halo = new THREE.Sprite(new THREE.SpriteMaterial({
          map: getBloomHaloTexture(),
          color: sc,
          transparent: true,
          opacity: 0.48,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }));
        halo.position.set(0, h + 2, d * 0.35);
        halo.scale.set(42, 28, 1);
        tg.add(halo);
      }

      if (idx % 3 === 0) {
        const beamMat = new THREE.MeshBasicMaterial({
          color: sc,
          map: getBloomHaloTexture(),
          transparent: true,
          opacity: 0.22,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const beam = new THREE.Mesh(new THREE.PlaneGeometry(28, 175), beamMat);
        beam.position.set(0, h + 72, 0);
        beam.userData.baseRotZ = (idx % 6 === 0 ? 0.30 : -0.30);
        beam.rotation.z = beam.userData.baseRotZ;
        tg.add(beam);
        volBeams.push(beam);
      }

      g.add(tg);
    }
  }

  // Ensure dense urban rim even if track footprint fills much of inner WFC grid
  const rimCount = 20;
  for (let i = 0; i < rimCount; i++) {
    const a = (i / rimCount) * Math.PI * 2;
    const x = cx + Math.cos(a) * (radX + (i % 3) * 34 + 38);
    const z = cz + Math.sin(a) * (radZ + (i % 2) * 36 + 38);
    const w = 20 + (i % 3) * 7;
    const d = 19 + ((i + 1) % 3) * 6;
    const h = 58 + (i % 5) * 20;
    const proj = projectPointToTrack(track, x, z);
    if (proj.absLateral < track.wallWidth + Math.max(w, d) + 16) continue;

    const tg = new THREE.Group();
    tg.position.set(x, -2, z);
    tg.lookAt(cx, -2, cz);

    const tower = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), interiorMats[i % interiorMats.length]);
    tower.position.y = h * 0.5;
    tg.add(tower);

    const sc = signColors[i % signColors.length];
    const bill = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.90, 5.4), signMats[i % signMats.length]);
    bill.position.set(0, h * 0.64, d * 0.53);
    tg.add(bill);

    const accent = new THREE.Mesh(new THREE.BoxGeometry(w * 1.04, 1.0, d * 1.04), new THREE.MeshBasicMaterial({ color: sc }));
    accent.position.y = h - 2;
    tg.add(accent);

    g.add(tg);
  }

  return { group: g, volBeams };
}
