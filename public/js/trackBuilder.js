import * as THREE from '../vendor/three.module.js';
import { projectPointToTrack } from '../shared/tracks.js';
import { Reflector } from '../vendor/objects/Reflector.js';
import { buildGeometryClipmaps } from './aaaTerrain.js';
import { buildRayleighSkyDome } from './atmosphere.js';
import { buildWFCCitySkyline } from './wfcDistrict.js';
import {
  applyFoliageSSS,
  buildFractalTreeVariant,
  buildLayeredPineVariant,
  createAsphaltPBRTextures,
  createBarkTexture,
  createCityTowerTexture,
  createCliffTextures,
  createFernCardTexture,
  createFlowMapTexture,
  createHazardStripeTexture,
  createLeafCardTexture,
  createNeonBillboardTexture,
  createPineCardTexture,
  createRichGroundTextures,
  createVineCardTexture,
  createWetRoughnessMap,
  createWoodGrainTexture,
  getAODiscTexture,
  getBloomHaloTexture,
} from './proceduralMaterials.js';

/**
 * Pass 2 — Richer Sunset GP Mediterranean coastal circuit:
 *  - Deeper warm sunlit charcoal asphalt with sharp racing-line rubber & crisp white edge lines
 *  - Continuous dense alternating red/white tire-stack walls
 *  - Deeply grounded limestone cliffs (zero floating!) + dramatic coastal headlands
 *  - Open shimmering Mediterranean ocean directly ahead/left of the sweeping hairpin
 *  - Spectator grandstand with tiered color dots overlooking the apex
 */
export function buildTrackScene(track) {
  const th = track.theme || {};
  const group = new THREE.Group();
  group.name = `track_${track.id}`;

  // 1. Physically-Inspired Rayleigh + Mie Scattering Sky Dome (shared sun direction!)
  const sunDir = new THREE.Vector3(-0.34, th.isNight ? 0.22 : 0.14, -0.93).normalize();
  group.add(buildRayleighSkyDome(th, sunDir));

  // 2. Reflective Flow-Map + Caustics Ocean & Planar Reflection Coastal Bay
  let oceanMat = null;
  if (th.showOcean !== false) {
    oceanMat = buildOceanMaterial(th.ocean || '#5d8ba0', th);
    const ocean = new THREE.Mesh(new THREE.PlaneGeometry(4200, 4200), oceanMat);
    ocean.rotation.x = -Math.PI / 2;
    ocean.position.set(-280, -2.8, -240);
    group.add(ocean);

    // Real-time planar mirror Reflector sheet blended gracefully over coastal water!
    try {
      const mirror = new Reflector(new THREE.PlaneGeometry(540, 620), {
        clipBias: 0.004,
        textureWidth: 512,
        textureHeight: 512,
        color: th.isNight ? 0x3b4d6b : 0x8eaec4,
      });
      mirror.rotation.x = -Math.PI / 2;
      mirror.position.set(-340, -2.65, -260);
      if (mirror.material) {
        mirror.material.transparent = true;
        mirror.material.opacity = th.isNight ? 0.42 : 0.34;
      }
      group.add(mirror);
    } catch {
      // Fallback safely to Fresnel ocean shader if Reflector unavailable
    }

    group.add(buildCoastalMistParticles(track, th));
  }

  // 3. Landmass plateau with high-res FBM PBR albedo + RGB normalMap + roughnessMap!
  const landGeo = th.showOcean !== false ? new THREE.BoxGeometry(740, 4.5, 860) : new THREE.PlaneGeometry(3400, 3400);
  const { map: landMap, normalMap: landNormal, roughnessMap: landRough } = createRichGroundTextures(th.land || '#6c7c48');
  const landMat = new THREE.MeshStandardMaterial({
    map: landMap,
    normalMap: landNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: landRough,
    roughness: 1.0,
  });
  const land = new THREE.Mesh(landGeo, landMat);
  if (th.showOcean !== false) {
    land.position.set(-140, -2.52, 120);
  } else {
    land.rotation.x = -Math.PI / 2;
    land.position.set(-160, -0.22, 0);
  }
  land.receiveShadow = true;
  group.add(land);

  // 4. Asphalt Ribbon with matte-satin racing surface (pure micro-grain bump, zero center seam or glare!)
  const isWet = Boolean(th.isNight || track.id === 'sakura_bay' || track.id === 'metro_overpass');
  const { map: asphaltTex, bumpMap: asphaltBump, roughnessMap: asphaltRough } = createAsphaltPBRTextures(th.asphalt || '#333130');
  const asphaltGeo = buildRibbonGeometry(track, -track.halfWidth, track.halfWidth, 0.02, 20, true, 6);
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltTex,
    bumpMap: asphaltBump,
    bumpScale: 0.014,
    roughnessMap: isWet ? createWetRoughnessMap() : asphaltRough,
    roughness: isWet ? 0.92 : 1.0,
    metalness: isWet ? 0.04 : 0.01, // dielectric tarmac: subtle wet sheen, zero blinding glare!
  });
  const asphalt = new THREE.Mesh(asphaltGeo, asphaltMat);
  asphalt.receiveShadow = true;
  group.add(asphalt);

  // 4b. Subtle Painted Apex / Braking-Zone Racing Line (helps new players nail hairpins!)
  group.add(buildApexRacingLine(track));

  // 5. Alternating Apex Curbing themed per track
  const curbTex = createCurbTexture(th.curbA || '#cc3824', th.curbB || '#f0ebe2');
  const curbMat = new THREE.MeshStandardMaterial({ map: curbTex, roughness: 0.72, side: THREE.DoubleSide });
  group.add(new THREE.Mesh(
    buildRibbonGeometry(track, -track.halfWidth - track.curbWidth, -track.halfWidth + 0.08, 0.045, 2.2, false),
    curbMat
  ));
  group.add(new THREE.Mesh(
    buildRibbonGeometry(track, track.halfWidth - 0.08, track.halfWidth + track.curbWidth, 0.045, 2.2, false),
    curbMat
  ));

  // 5b. Subtle Ambient Occlusion contact strips where road meets curbs & gravel
  const aoStripMat = new THREE.MeshBasicMaterial({
    color: '#0b0a09',
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  group.add(new THREE.Mesh(buildRibbonGeometry(track, -track.halfWidth - 0.15, -track.halfWidth + 0.55, 0.032, 4, false), aoStripMat));
  group.add(new THREE.Mesh(buildRibbonGeometry(track, track.halfWidth - 0.55, track.halfWidth + 0.15, 0.032, 4, false), aoStripMat));

  // 6. Raked Gravel Runoff Traps themed per track
  const gravelTex = createGravelTexture(th.gravel || '#c19e72');
  const gravelMat = new THREE.MeshStandardMaterial({ map: gravelTex, roughness: 0.98 });
  const gravelLeft = new THREE.Mesh(
    buildRibbonGeometry(track, -track.wallWidth - 1.5, -track.halfWidth - track.curbWidth + 0.1, -0.01, 10, false),
    gravelMat
  );
  gravelLeft.receiveShadow = true;
  group.add(gravelLeft);

  const gravelRight = new THREE.Mesh(
    buildRibbonGeometry(track, track.halfWidth + track.curbWidth - 0.1, track.wallWidth + 1.5, -0.01, 10, false),
    gravelMat
  );
  gravelRight.receiveShadow = true;
  group.add(gravelRight);

  // 7. Continuous Red & White Tire-Stack Walls + Steel Guardrails (matched 1:1 to physics wallWidth!)
  group.add(buildBarriers(track, th));

  // 8. Catch Fencing behind outer tire barriers + trackside floodlight poles & flags
  group.add(buildTracksideFurniture(track));

  // 9. Pit Garage Building & Race Control Tower on start straight
  group.add(buildPitComplex(track));

  // 10. Track Hurdles & Hazards replacing speed pads (dodge or crash + 3s respawn!)
  const hazardBeacons = buildTrackHazards(track, group);

  // 11. Hydraulically Eroded Geometry Clipmaps + 5-Layer Texture Splatting!
  group.add(buildGeometryClipmaps(track, th, sunDir));

  // 12. Dense Spline-Safe Foliage (Umbrella Pines, Cypresses, Olive Bushes & Boulders)
  group.add(buildMediterraneanTrees(track, th));
  group.add(buildBushesAndBoulders(track, th));

  // 13. Spline-Safe Grandstand Bleachers + Colorful Spectator Dots
  group.add(buildGrandstand(track));

  // 14. Sleek Start/Finish Gantry, Checkered Line, Overhead Arches & Braking Markers
  group.add(buildStartFinishGantry(track));
  group.add(buildCourseArchesAndMarkers(track, th));

  // 15. Biome atmospheric floating particles + volumetric drifting valley fog layers!
  group.add(buildAmbientParticles(track, th));
  group.add(buildVolumetricFogLayers(track, th));

  // 16. Subtle Volumetric Sun-Shaft Haze Planes (or WFC + Interior-Mapped Night City Skyline!)
  let volBeams = [];
  if (th.isNight || track.id === 'metro_overpass') {
    const city = buildWFCCitySkyline(track, th);
    group.add(city.group);
    volBeams = city.volBeams;
  } else {
    group.add(buildVolumetricLightShafts(track, th));
  }

  return { group, oceanMat, hazardBeacons, volBeams, nitroPadMats: [], isWet, sunDir };
}

function buildRibbonGeometry(track, latMin, latMax, yOffset, tileLength, stretchU, lateralSegs = 1) {
  const pts = track.points;
  const n = pts.length;
  const cols = lateralSegs + 1;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= n; i++) {
    const p = pts[i % n];
    const vCoord = i === n ? track.totalLength / tileLength : p.s / tileLength;
    for (let c = 0; c < cols; c++) {
      const t = c / lateralSegs;
      const lat = latMin + (latMax - latMin) * t;
      positions.push(p.x + p.nx * lat, p.y + yOffset, p.z + p.nz * lat);
      uvs.push(stretchU ? t : t, vCoord);
    }

    if (i < n) {
      const row = i * cols;
      const nextRow = (i + 1) * cols;
      for (let c = 0; c < lateralSegs; c++) {
        const a = row + c;
        const b = row + c + 1;
        const d = nextRow + c;
        const e = nextRow + c + 1;
        indices.push(a, b, d);
        indices.push(b, e, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildBarriers(track, th = {}) {
  const g = new THREE.Group();
  const pts = track.points;
  const n = pts.length;

  // 1. Real stacked dark rubber racing tires + painted barrier strap (zero oil-drum cylinders!)
  const tireWallGeo = new THREE.TorusGeometry(0.46, 0.24, 6, 12);
  tireWallGeo.rotateX(Math.PI / 2);
  const darkRubberMat = new THREE.MeshStandardMaterial({ color: '#1b1d21', roughness: 0.90 });
  const redStrapMat = new THREE.MeshStandardMaterial({ color: th.curbA || '#c43b29', roughness: 0.62 });
  const whiteStrapMat = new THREE.MeshStandardMaterial({ color: th.curbB || '#ece7dd', roughness: 0.62 });
  const guardrailMat = new THREE.MeshStandardMaterial({ color: '#a3aab5', roughness: 0.40, metalness: 0.70 });
  const postMat = new THREE.MeshStandardMaterial({ color: '#3f444e', roughness: 0.6, metalness: 0.5 });

  const tireRubberTransforms = [];
  const redTransforms = [];
  const whiteTransforms = [];
  const railTransforms = [];
  const postTransforms = [];
  const dummy = new THREE.Object3D();

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const yaw = Math.atan2(p.tx, p.tz);

    for (const side of [-1, 1]) {
      const isOuter = (p.smoothCurvature > 0.004 && side === -1) || (p.smoothCurvature < -0.004 && side === 1);
      const bx = p.x + p.nx * side * (track.wallWidth + 0.58);
      const bz = p.z + p.nz * side * (track.wallWidth + 0.58);

      if (isOuter || Math.abs(p.smoothCurvature) > 0.01) {
        // 3 stacked tires per wall column + painted safety strap band on front edge
        for (const hOff of [0.24, 0.72, 1.20]) {
          dummy.position.set(bx, p.y + hOff, bz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1.05, 1.0, 1.05);
          dummy.updateMatrix();
          tireRubberTransforms.push(dummy.matrix.clone());
        }
        dummy.position.set(bx - p.nx * side * 0.46, p.y + 0.74, bz - p.nz * side * 0.46);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(0.18, 1.28, 2.55);
        dummy.updateMatrix();
        if (Math.floor(i / 2) % 2 === 0) redTransforms.push(dummy.matrix.clone());
        else whiteTransforms.push(dummy.matrix.clone());
      } else if (i % 2 === 0) {
        // Place steel W-beam guardrail at exact physical wallWidth so visual & collision match 1:1!
        const rx = p.x + p.nx * side * (track.wallWidth + 0.15);
        const rz = p.z + p.nz * side * (track.wallWidth + 0.15);
        dummy.position.set(rx, p.y + 0.72, rz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(0.18, 0.56, 4.6);
        dummy.updateMatrix();
        railTransforms.push(dummy.matrix.clone());

        if (i % 4 === 0) {
          dummy.position.set(rx, p.y + 0.48, rz);
          dummy.scale.set(0.16, 1.0, 0.16);
          dummy.updateMatrix();
          postTransforms.push(dummy.matrix.clone());
        }
      }
    }
  }

  const addInstanced = (geo, mat, matrices) => {
    if (!matrices.length) return;
    const im = new THREE.InstancedMesh(geo, mat, matrices.length);
    matrices.forEach((m, idx) => im.setMatrixAt(idx, m));
    im.castShadow = true;
    im.receiveShadow = true;
    im.instanceMatrix.needsUpdate = true;
    g.add(im);
  };

  addInstanced(tireWallGeo, darkRubberMat, tireRubberTransforms);
  addInstanced(new THREE.BoxGeometry(1, 1, 1), redStrapMat, redTransforms);
  addInstanced(new THREE.BoxGeometry(1, 1, 1), whiteStrapMat, whiteTransforms);
  addInstanced(new THREE.BoxGeometry(1, 1, 1), guardrailMat, railTransforms);
  addInstanced(new THREE.BoxGeometry(1, 1, 1), postMat, postTransforms);
  return g;
}

function isClearOfTrack(track, x, z, minClearance) {
  const proj = projectPointToTrack(track, x, z);
  return proj.absLateral >= track.wallWidth + minClearance;
}

/**
 * Checks center, 4 corners, and 4 edge midpoints of a rotated building footprint
 * so NO grandstand or pit garage corner can EVER encroach near the track on any circuit.
 */
function isBoxClearOfTrack(track, cx, cz, yaw, halfW, halfL, minClearance) {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const checks = [
    [0, 0],
    [-halfW, -halfL], [halfW, -halfL], [-halfW, halfL], [halfW, halfL],
    [0, -halfL], [0, halfL], [-halfW, 0], [halfW, 0],
  ];
  for (const [lx, lz] of checks) {
    const wx = cx + lx * cos + lz * sin;
    const wz = cz - lx * sin + lz * cos;
    if (!isClearOfTrack(track, wx, wz, minClearance)) return false;
  }
  return true;
}

function buildTracksideFurniture(track) {
  const g = new THREE.Group();
  const pts = track.points;
  const n = pts.length;
  const dummy = new THREE.Object3D();

  // Tall catch-fence poles behind barriers
  const poleMat = new THREE.MeshStandardMaterial({ color: '#3b3f47', roughness: 0.55, metalness: 0.6 });
  const poleGeo = new THREE.CylinderGeometry(0.08, 0.10, 4.4, 6);
  const isLampLit = Boolean(track.theme?.isNight || track.id === 'sakura_bay' || track.id === 'metro_overpass');
  const lampHeadMat = isLampLit
    ? new THREE.MeshStandardMaterial({ color: '#fff3d4', emissive: '#ffd58a', emissiveIntensity: 0.95 })
    : new THREE.MeshStandardMaterial({ color: '#d4d8de', roughness: 0.35, metalness: 0.6 });
  const boardMats = [
    new THREE.MeshStandardMaterial({ color: '#1f2127', roughness: 0.6 }),
    new THREE.MeshStandardMaterial({ color: '#d84a1b', roughness: 0.55 }),
    new THREE.MeshStandardMaterial({ color: '#eae4d7', roughness: 0.7 }),
  ];

  const fencePoles = [];
  const lampPoles = [];
  const lampHeads = [];
  const boards = [[], [], []];
  const flags = [];
  const flagColors = ['#FF5722', '#00E5FF', '#22C55E', '#F8F7F4'];

  for (let i = 0; i < n; i += 6) {
    const p = pts[i];
    const yaw = Math.atan2(p.tx, p.tz);
    for (const side of [-1, 1]) {
      const fx = p.x + p.nx * side * (track.wallWidth + 1.45);
      const fz = p.z + p.nz * side * (track.wallWidth + 1.45);

      // Catch-fence poles on curves & straight outer edges
      dummy.position.set(fx, p.y + 2.2, fz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      fencePoles.push(dummy.matrix.clone());

      // Trackside sponsor boards hugging behind barrier every 12 segments
      if (i % 12 === 0 && side === 1) {
        const sx = p.x + p.nx * side * (track.wallWidth + 1.1);
        const sz = p.z + p.nz * side * (track.wallWidth + 1.1);
        dummy.position.set(sx, p.y + 1.45, sz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(0.22, 1.15, 7.6);
        dummy.updateMatrix();
        boards[(i / 12) % 3].push(dummy.matrix.clone());
      }

      // Tall overhead light poles spaced around circuit
      if (i % 24 === 0 && side === -1) {
        const lx = p.x + p.nx * side * (track.wallWidth + 2.8);
        const lz = p.z + p.nz * side * (track.wallWidth + 2.8);
        dummy.position.set(lx, p.y + 5.2, lz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1.2, 2.4, 1.2);
        dummy.updateMatrix();
        lampPoles.push(dummy.matrix.clone());

        dummy.position.set(lx - p.nx * side * 0.85, p.y + 10.3, lz - p.nz * side * 0.85);
        dummy.scale.set(1.6, 0.25, 0.65);
        dummy.updateMatrix();
        lampHeads.push(dummy.matrix.clone());
      }

      // Colorful marshal/festival flags near corners
      if (i % 18 === 0 && Math.abs(p.smoothCurvature) > 0.008) {
        flags.push({ x: fx + p.nx * side * 0.8, y: p.y, z: fz + p.nz * side * 0.8, yaw, color: flagColors[(i / 18) % flagColors.length] });
      }
    }
  }

  const addInstanced = (geo, mat, mats) => {
    if (!mats.length) return;
    const im = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((m, idx) => im.setMatrixAt(idx, m));
    im.castShadow = true;
    im.instanceMatrix.needsUpdate = true;
    g.add(im);
  };

  addInstanced(poleGeo, poleMat, fencePoles);
  addInstanced(poleGeo, poleMat, lampPoles);
  addInstanced(new THREE.BoxGeometry(1, 1, 1), lampHeadMat, lampHeads);
  const boardGeo = new THREE.BoxGeometry(1, 1, 1);
  boards.forEach((list, idx) => addInstanced(boardGeo, boardMats[idx], list));

  // Only glow floodlight bloom halos on dusk/night circuits (clean sky in daylight!)
  if (isLampLit) {
    const haloMat = new THREE.SpriteMaterial({
      map: getBloomHaloTexture(),
      color: '#ffe2a8',
      transparent: true,
      opacity: 0.58,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const tmpPos = new THREE.Vector3();
    lampHeads.forEach((m) => {
      tmpPos.setFromMatrixPosition(m);
      const sp = new THREE.Sprite(haloMat);
      sp.position.copy(tmpPos);
      sp.scale.set(5.4, 5.4, 1);
      g.add(sp);
    });
  }

  // Translucent catch-fence horizontal top wire strip around the circuit
  const wireMat = new THREE.MeshBasicMaterial({ color: '#8e959e', transparent: true, opacity: 0.34, side: THREE.DoubleSide });
  const wireL = new THREE.Mesh(buildRibbonGeometry(track, -track.wallWidth - 1.45, -track.wallWidth - 1.42, 3.85, 8, false), wireMat);
  const wireR = new THREE.Mesh(buildRibbonGeometry(track, track.wallWidth + 1.42, track.wallWidth + 1.45, 3.85, 8, false), wireMat);
  g.add(wireL, wireR);

  // Flag poles + banners
  const flagBannerGeo = new THREE.BoxGeometry(0.08, 1.05, 1.65);
  for (const f of flags) {
    const fp = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 5.2, 5), poleMat);
    fp.position.set(f.x, f.y + 2.6, f.z);
    g.add(fp);

    const banner = new THREE.Mesh(flagBannerGeo, new THREE.MeshStandardMaterial({ color: f.color, roughness: 0.55 }));
    banner.position.set(f.x, f.y + 4.55, f.z);
    banner.rotation.y = f.yaw + 0.45;
    g.add(banner);
  }

  return g;
}

function buildPitComplex(track) {
  const g = new THREE.Group();
  const concreteMat = new THREE.MeshStandardMaterial({ color: '#ddd7cd', roughness: 0.8 });
  const darkMat = new THREE.MeshStandardMaterial({ color: '#24272f', roughness: 0.55, metalness: 0.35 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#2d4559', roughness: 0.14, metalness: 0.78 });
  const accentMat = new THREE.MeshStandardMaterial({ color: track.theme?.curbA || '#FF5722', roughness: 0.4 });

  // Place spline-safely beside the main start straight (all 9 footprint points verified clear!)
  const p = track.points[10];
  const yaw = Math.atan2(p.tx, p.tz);
  const px = p.x + p.nx * (track.wallWidth + 18.0);
  const pz = p.z + p.nz * (track.wallWidth + 18.0);
  if (!isBoxClearOfTrack(track, px, pz, yaw, 8.5, 36, 4.5)) return g;

  const pit = new THREE.Group();
  pit.position.set(px, 0, pz);
  pit.rotation.y = yaw;

  const main = new THREE.Mesh(new THREE.BoxGeometry(13, 7.2, 58), concreteMat);
  main.position.y = 3.6;
  main.castShadow = true;
  main.receiveShadow = true;
  pit.add(main);

  const roof = new THREE.Mesh(new THREE.BoxGeometry(15, 0.7, 60), darkMat);
  roof.position.y = 7.5;
  roof.castShadow = true;
  pit.add(roof);

  const stripe = new THREE.Mesh(new THREE.BoxGeometry(15.1, 0.48, 60.1), accentMat);
  stripe.position.y = 6.95;
  pit.add(stripe);

  for (let bz = -20; bz <= 20; bz += 10) {
    const bay = new THREE.Mesh(new THREE.BoxGeometry(0.4, 3.6, 7.4), darkMat);
    bay.position.set(-6.55, 1.8, bz);
    pit.add(bay);
  }

  const tower = new THREE.Mesh(new THREE.BoxGeometry(9.5, 18.0, 10), concreteMat);
  tower.position.set(1.5, 9.0, -34);
  tower.castShadow = true;
  pit.add(tower);

  const towerGlass = new THREE.Mesh(new THREE.BoxGeometry(10.1, 3.6, 10.6), glassMat);
  towerGlass.position.set(1.5, 15.6, -34);
  pit.add(towerGlass);

  const towerCap = new THREE.Mesh(new THREE.BoxGeometry(10.9, 0.9, 11.4), darkMat);
  towerCap.position.set(1.5, 18.0, -34);
  pit.add(towerCap);

  g.add(pit);
  return g;
}

function buildTrackHazards(track, parent) {
  const beacons = [];
  const stripeTex = createHazardStripeTexture();
  const barrierMat = new THREE.MeshStandardMaterial({ map: stripeTex, roughness: 0.78, metalness: 0.08 });
  const drumRedMat = new THREE.MeshStandardMaterial({ color: '#d9381e', roughness: 0.55, metalness: 0.32 });
  const drumWhiteMat = new THREE.MeshStandardMaterial({ color: '#f1ede4', roughness: 0.5 });
  const coneMat = new THREE.MeshStandardMaterial({ color: '#ff5722', roughness: 0.62 });
  const aoMat = new THREE.MeshBasicMaterial({ map: getAODiscTexture(), transparent: true, opacity: 0.75, depthWrite: false });
  const beaconMat = new THREE.MeshBasicMaterial({ color: '#ffaa00' });
  const haloMat = new THREE.SpriteMaterial({
    map: getBloomHaloTexture(),
    color: '#ff9d00',
    transparent: true,
    opacity: 0.82,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const barrierGeo = new THREE.BoxGeometry(3.4, 1.15, 0.88);
  const drumGeo = new THREE.CylinderGeometry(0.42, 0.42, 1.12, 12);
  const bandGeo = new THREE.CylinderGeometry(0.435, 0.435, 0.24, 12);
  const coneGeo = new THREE.ConeGeometry(0.28, 0.72, 10);
  const aoGeo = new THREE.PlaneGeometry(4.4, 2.6);
  aoGeo.rotateX(-Math.PI / 2);

  for (const hz of (track.hazards || [])) {
    const hg = new THREE.Group();
    hg.position.set(hz.x, hz.y, hz.z);
    hg.rotation.y = hz.yaw;

    const ao = new THREE.Mesh(aoGeo, aoMat);
    ao.position.y = 0.035;
    hg.add(ao);

    if (hz.type === 'barrier') {
      const block = new THREE.Mesh(barrierGeo, barrierMat);
      block.position.y = 0.57;
      block.castShadow = true;
      block.receiveShadow = true;
      hg.add(block);

      for (const sx of [-1.25, 1.25]) {
        const bg = new THREE.Group();
        bg.position.set(sx, 1.28, 0);
        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), beaconMat);
        const halo = new THREE.Sprite(haloMat);
        halo.scale.set(2.4, 2.4, 1);
        bg.add(bulb, halo);
        hg.add(bg);
        beacons.push(bg);
      }
    } else {
      // Cluster of hazard steel barrels + warning cones
      for (const [dx, dz] of [[-0.55, 0.2], [0.55, 0.15], [0.0, -0.52]]) {
        const drum = new THREE.Mesh(drumGeo, drumRedMat);
        drum.position.set(dx, 0.56, dz);
        drum.castShadow = true;
        drum.receiveShadow = true;
        hg.add(drum);
        const band = new THREE.Mesh(bandGeo, drumWhiteMat);
        band.position.set(dx, 0.66, dz);
        hg.add(band);
      }
      for (const [cx, cz] of [[-1.18, 0.45], [1.18, -0.35]]) {
        const cone = new THREE.Mesh(coneGeo, coneMat);
        cone.position.set(cx, 0.36, cz);
        cone.castShadow = true;
        hg.add(cone);
      }
      const bg = new THREE.Group();
      bg.position.set(0, 1.32, 0);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 8), beaconMat);
      const halo = new THREE.Sprite(haloMat);
      halo.scale.set(2.2, 2.2, 1);
      bg.add(bulb, halo);
      hg.add(bg);
      beacons.push(bg);
    }

    parent.add(hg);
  }
  return beacons;
}

function buildBushesAndBoulders(track, th = {}) {
  const g = new THREE.Group();
  const bushMat = new THREE.MeshStandardMaterial({ color: th.foliage || '#55693c', roughness: 0.9, flatShading: true });
  const rockMat = new THREE.MeshStandardMaterial({ color: th.cliff || '#a58c6c', roughness: 0.94, flatShading: true });
  const bushGeo = new THREE.DodecahedronGeometry(1.15, 0);
  const rockGeo = new THREE.DodecahedronGeometry(0.95, 0);

  const bushes = [];
  const rocks = [];
  const dummy = new THREE.Object3D();

  // Dense shrubs & boulders checked against the full spline so ZERO overlap ANY track!
  for (let i = 0; i < track.points.length; i += 2) {
    const p = track.points[i];
    for (const side of [-1, 1]) {
      const dist = track.wallWidth + 4.4 + ((i * 13 + (side > 0 ? 7 : 3)) % 20);
      const bx = p.x + p.nx * side * dist;
      const bz = p.z + p.nz * side * dist;
      if (!isClearOfTrack(track, bx, bz, 3.2)) continue;
      const s = 0.85 + ((i * 17) % 10) * 0.14;

      dummy.position.set(bx, 0.35 * s, bz);
      dummy.rotation.set(0, i * 0.8, 0);
      dummy.scale.set(s * 1.45, s * 0.7, s * 1.25);
      dummy.updateMatrix();
      if ((i + side) % 3 === 0) rocks.push(dummy.matrix.clone());
      else bushes.push(dummy.matrix.clone());
    }
  }

  const addInstanced = (geo, mat, list) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((m, i) => im.setMatrixAt(i, m));
    im.castShadow = true;
    im.receiveShadow = true;
    im.instanceMatrix.needsUpdate = true;
    g.add(im);
  };

  addInstanced(bushGeo, bushMat, bushes);
  addInstanced(rockGeo, rockMat, rocks);
  return g;
}

function buildMediterraneanTrees(track, th = {}) {
  const g = new THREE.Group();
  // Procedural bark + recursive fractal branching prototype + alpha-masked leaf cards!
  const barkMat = new THREE.MeshStandardMaterial({ map: createBarkTexture(), roughness: 0.94 });
  const sssAmt = th.isNight ? 0.0 : 0.20;
  const leafMat = applyFoliageSSS(new THREE.MeshStandardMaterial({
    map: createLeafCardTexture(th.foliage || '#4c6533'),
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.84,
  }), track.id === 'sakura_bay' ? '#ffbfd6' : '#a8dc6a', sssAmt);
  const fernMat = applyFoliageSSS(new THREE.MeshStandardMaterial({
    map: createFernCardTexture(th.foliage || '#4a6b35'),
    alphaTest: 0.4,
    side: THREE.DoubleSide,
    roughness: 0.86,
  }), '#9cd45e', sssAmt * 0.85);
  // Keep evergreens natural dark pine-green even on Sakura Bay (ZERO primitive cones!)
  const isSakura = track.id === 'sakura_bay';
  const pineLeafMat = applyFoliageSSS(new THREE.MeshStandardMaterial({
    map: createPineCardTexture(isSakura ? '#26452e' : new THREE.Color(th.foliage || '#2d4d2c').multiplyScalar(0.84).getStyle()),
    alphaTest: 0.36,
    side: THREE.DoubleSide,
    roughness: 0.86,
  }), '#6ea858', sssAmt * 0.72);
  const aoMat = new THREE.MeshBasicMaterial({
    map: getAODiscTexture(),
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
  });

  // 3 distinct fractal tree prototypes + 2 distinct layered conifer variants + random tinting!
  const treeVariants = [buildFractalTreeVariant(0), buildFractalTreeVariant(1), buildFractalTreeVariant(2)];
  const pineVariants = [buildLayeredPineVariant(0), buildLayeredPineVariant(1)];
  const treeBuckets = [[], [], []];
  const pineBuckets = [[], []];
  const fernSpots = [];
  const n = track.points.length;

  const sRand = (k) => {
    const x = Math.sin(k * 91.7 + 12.3) * 43758.5453;
    return x - Math.floor(x);
  };

  for (let i = 0; i < n; i += 4) {
    const p = track.points[i];
    for (const side of [-1, 1]) {
      const jitter = (sRand(i * 3 + side) - 0.5) * 6.5;
      const distA = track.wallWidth + 8.5 + sRand(i * 7 + side * 11) * 24 + jitter;
      const ax = p.x + p.nx * side * distA;
      const az = p.z + p.nz * side * distA;
      if (isClearOfTrack(track, ax, az, 6.2)) {
        const s = 0.80 + sRand(i * 5 + side) * 0.62;
        const lean = (sRand(i * 9 + side) - 0.5) * 0.14;
        const pick = sRand(i * 13 + side * 2);
        if (pick < 0.36) pineBuckets[Math.floor(sRand(i * 17 + side) * 2)].push([ax, 0, az, s, lean]);
        else treeBuckets[Math.floor(sRand(i * 19 + side) * 3)].push([ax, 0, az, s, lean]);
      }

      // Randomized alpha-masked fern clusters along verge
      if (i % 4 === 0) {
        const distF = track.wallWidth + 2.4 + sRand(i * 23 + side) * 5.8;
        const fx = p.x + p.nx * side * distF;
        const fz = p.z + p.nz * side * distF;
        if (isClearOfTrack(track, fx, fz, 1.6)) {
          fernSpots.push([fx, 0, fz, 0.85 + sRand(i * 29 + side) * 0.65]);
        }
      }
    }
  }

  const dummy = new THREE.Object3D();
  const tintCol = new THREE.Color();
  const aoPlane = new THREE.PlaneGeometry(6.8, 6.8);
  aoPlane.rotateX(-Math.PI / 2);

  treeBuckets.forEach((spots, vIdx) => {
    if (!spots.length) return;
    const { branchGeo, leafCards } = treeVariants[vIdx];
    const branches = new THREE.InstancedMesh(branchGeo, barkMat, spots.length);
    const leafCardGeo = new THREE.PlaneGeometry(1, 1);
    const leaves = new THREE.InstancedMesh(leafCardGeo, leafMat, spots.length * leafCards.length * 2);
    const aoDiscs = new THREE.InstancedMesh(aoPlane, aoMat, spots.length);
    let lIdx = 0;

    spots.forEach(([x, y, z, scale, lean], i) => {
      const ry = sRand(i * 11 + vIdx * 31) * Math.PI * 2;
      const hueShift = 0.86 + sRand(i * 13 + vIdx) * 0.28;
      dummy.position.set(x, y, z);
      dummy.rotation.set(lean * 0.6, ry, lean);
      dummy.scale.set(scale, scale, scale);
      dummy.updateMatrix();
      branches.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x, 0.04, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(scale * 1.1, 1, scale * 1.1);
      dummy.updateMatrix();
      aoDiscs.setMatrixAt(i, dummy.matrix);

      const cos = Math.cos(ry);
      const sin = Math.sin(ry);
      for (const lc of leafCards) {
        const lx = x + (lc.pos.x * cos + lc.pos.z * sin) * scale;
        const ly = y + lc.pos.y * scale;
        const lz = z + (-lc.pos.x * sin + lc.pos.z * cos) * scale;
        const shade = (lc.ao ?? 0.9) * hueShift;
        tintCol.setRGB(shade, shade * (0.96 + sRand(i + lIdx) * 0.1), shade * 0.94);
        for (const cross of [0, Math.PI * 0.5]) {
          dummy.position.set(lx, ly, lz);
          dummy.rotation.set(0.22, lc.rotY + ry + cross, 0);
          dummy.scale.set(lc.scale * scale, lc.scale * scale, 1);
          dummy.updateMatrix();
          leaves.setMatrixAt(lIdx, dummy.matrix);
          leaves.setColorAt(lIdx, tintCol);
          lIdx++;
        }
      }
    });

    branches.castShadow = true;
    branches.receiveShadow = true;
    leaves.castShadow = true;
    if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
    g.add(branches, leaves, aoDiscs);
  });

  if (fernSpots.length) {
    const fernGeo = new THREE.PlaneGeometry(1.65, 1.55);
    const ferns = new THREE.InstancedMesh(fernGeo, fernMat, fernSpots.length * 2);
    let fi = 0;
    fernSpots.forEach(([x, y, z, s], i) => {
      const fTint = 0.78 + sRand(i * 17) * 0.36;
      tintCol.setRGB(fTint, fTint * 1.04, fTint * 0.92);
      for (const cross of [0, Math.PI * 0.5]) {
        dummy.position.set(x, 0.62 * s, z);
        dummy.rotation.set(0.18 + (sRand(i) - 0.5) * 0.2, sRand(i * 3) * Math.PI + cross, 0);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        ferns.setMatrixAt(fi, dummy.matrix);
        ferns.setColorAt(fi, tintCol);
        fi++;
      }
    });
    if (ferns.instanceColor) ferns.instanceColor.needsUpdate = true;
    g.add(ferns);
  }

  pineBuckets.forEach((spots, vIdx) => {
    if (!spots.length) return;
    const { branchGeo: pineTrunkGeo, boughCards } = pineVariants[vIdx];
    const pineTrunks = new THREE.InstancedMesh(pineTrunkGeo, barkMat, spots.length);
    const pineCardGeo = new THREE.PlaneGeometry(1, 1);
    const boughs = new THREE.InstancedMesh(pineCardGeo, pineLeafMat, spots.length * boughCards.length);
    const aoDiscs = new THREE.InstancedMesh(aoPlane, aoMat, spots.length);
    let bIdx = 0;

    spots.forEach(([x, y, z, s, lean], i) => {
      const ry = sRand(i * 21 + vIdx * 17) * Math.PI * 2;
      const pShift = 0.82 + sRand(i * 9 + vIdx) * 0.30;
      dummy.position.set(x, y, z);
      dummy.rotation.set(lean * 0.4, ry, lean * 0.6);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      pineTrunks.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x, 0.04, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(s * 0.9, 1, s * 0.9);
      dummy.updateMatrix();
      aoDiscs.setMatrixAt(i, dummy.matrix);

      const cos = Math.cos(ry);
      const sin = Math.sin(ry);
      for (const bc of boughCards) {
        const bx = x + (bc.pos.x * cos + bc.pos.z * sin) * s;
        const by = y + bc.pos.y * s;
        const bz = z + (-bc.pos.x * sin + bc.pos.z * cos) * s;
        dummy.position.set(bx, by, bz);
        dummy.rotation.set(bc.pitch, bc.rotY + ry, 0);
        dummy.scale.set(bc.scale * s, bc.scale * s, 1);
        dummy.updateMatrix();
        boughs.setMatrixAt(bIdx, dummy.matrix);
        tintCol.setRGB(bc.ao * pShift, bc.ao * pShift * 1.04, bc.ao * pShift * 0.96);
        boughs.setColorAt(bIdx, tintCol);
        bIdx++;
      }
    });

    pineTrunks.castShadow = true;
    boughs.castShadow = true;
    if (boughs.instanceColor) boughs.instanceColor.needsUpdate = true;
    g.add(pineTrunks, boughs, aoDiscs);
  });

  return g;
}

function buildGrandstand(track) {
  const g = new THREE.Group();
  const concreteMat = new THREE.MeshStandardMaterial({ color: '#d5cfc5', roughness: 0.85 });
  const seatMat = new THREE.MeshStandardMaterial({ map: createWoodGrainTexture('#a86c45'), roughness: 0.78 });
  const roofMat = new THREE.MeshStandardMaterial({ color: '#272930', roughness: 0.65 });
  const specGeo = new THREE.BoxGeometry(0.45, 0.7, 0.45);
  const specColors = ['#f8fafc', '#ff5722', '#0ea5e9', '#eab308', '#22c55e', '#334155'];
  const n = track.points.length;

  // Place grandstands spline-safely beside key straights & corners across ALL 10 tracks
  const standIndices = [
    { idx: Math.floor(n * 0.04), side: -1, len: 36 },
    { idx: Math.floor(n * 0.14), side: 1, len: 34 },
    { idx: Math.floor(n * 0.52), side: 1, len: 34 },
    { idx: Math.floor(n * 0.86), side: -1, len: 32 },
  ];

  const dummy = new THREE.Object3D();
  for (const s of standIndices) {
    const p = track.points[s.idx % n];
    const yaw = Math.atan2(p.tx, p.tz);
    const sx = p.x + p.nx * s.side * (track.wallWidth + 13.5);
    const sz = p.z + p.nz * s.side * (track.wallWidth + 13.5);
    const standYaw = yaw + (s.side < 0 ? Math.PI : 0);
    if (!isBoxClearOfTrack(track, sx, sz, standYaw, 6.5, s.len * 0.52, 4.2)) continue;

    const sg = new THREE.Group();
    sg.position.set(sx, 0, sz);
    sg.rotation.y = standYaw;

    const specs = [];
    for (let tier = 0; tier < 5; tier++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.0, s.len), tier % 2 === 0 ? concreteMat : seatMat);
      step.position.set(tier * 1.8, tier * 0.95 + 0.5, 0);
      step.castShadow = true;
      step.receiveShadow = true;
      sg.add(step);

      for (let z = -s.len * 0.44; z <= s.len * 0.44; z += 1.9) {
        if (((Math.round(z * 10) + tier * 7) & 3) !== 0) {
          specs.push({ x: tier * 1.8 - 0.1, y: tier * 0.95 + 1.35, z });
        }
      }
    }

    const crowd = new THREE.InstancedMesh(specGeo, new THREE.MeshStandardMaterial({ roughness: 0.7 }), specs.length);
    const col = new THREE.Color();
    specs.forEach((sp, i) => {
      dummy.position.set(sp.x, sp.y, sp.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      crowd.setMatrixAt(i, dummy.matrix);
      col.set(specColors[i % specColors.length]);
      crowd.setColorAt(i, col);
    });
    sg.add(crowd);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(10.5, 0.35, s.len + 1.5), roofMat);
    roof.position.set(3.8, 7.6, 0);
    roof.rotation.z = -0.12;
    roof.castShadow = true;
    sg.add(roof);

    for (const pz of [-s.len * 0.44, 0, s.len * 0.44]) {
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 7.8, 6), roofMat);
      pillar.position.set(7.8, 3.9, pz);
      sg.add(pillar);
    }

    g.add(sg);
  }
  return g;
}

function buildStartFinishGantry(track) {
  const g = new THREE.Group();
  const p = track.points[0];
  const yaw = Math.atan2(p.tx, p.tz);
  g.position.set(p.x, p.y, p.z);
  g.rotation.y = yaw;

  const darkMat = new THREE.MeshStandardMaterial({ color: '#1f2127', roughness: 0.5, metalness: 0.4 });
  const orangeMat = new THREE.MeshStandardMaterial({ color: '#FF5722', roughness: 0.4, emissive: '#FF5722', emissiveIntensity: 0.22 });

  // Span past outer physics barrier walls (wallWidth) so riders can NEVER clip through gantry legs!
  const span = track.wallWidth * 2 + 2.4;
  for (const side of [-1, 1]) {
    const tower = new THREE.Mesh(new THREE.BoxGeometry(1.15, 8.6, 1.45), darkMat);
    tower.position.set(side * (span * 0.5), 4.3, 0);
    tower.castShadow = true;
    g.add(tower);
  }

  const banner = new THREE.Mesh(new THREE.BoxGeometry(span + 1.2, 1.55, 0.9), darkMat);
  banner.position.set(0, 7.6, 0);
  banner.castShadow = true;
  g.add(banner);

  const stripe = new THREE.Mesh(new THREE.BoxGeometry(span + 1.24, 0.24, 0.94), orangeMat);
  stripe.position.set(0, 6.86, 0);
  g.add(stripe);

  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext('2d');
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 16; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#f4f2ec' : '#1b1d22';
      ctx.fillRect(x * 32, y * 32, 32, 32);
    }
  }
  const checker = new THREE.Mesh(
    new THREE.PlaneGeometry(track.halfWidth * 2, 2.2),
    new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(c), roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -2 })
  );
  checker.rotation.x = -Math.PI / 2;
  checker.position.y = 0.04;
  g.add(checker);

  return g;
}

function buildOceanMaterial(baseColor = '#5d8ba0', th = {}) {
  // Flow-map + Fresnel planar-style reflective ocean shader (ripples follow current!)
  const flowTex = createFlowMapTexture();
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFlowMap: { value: flowTex },
      uDeep: { value: new THREE.Color(baseColor).multiplyScalar(0.65) },
      uSky: { value: new THREE.Color(th.horizon || '#ffe5b4') },
      uSunDir: { value: new THREE.Vector3(-0.34, 0.14, -0.93).normalize() },
      uSunColor: { value: new THREE.Color(th.sunColor || '#fff2cc') },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv * 28.0;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform sampler2D uFlowMap;
      uniform vec3 uDeep;
      uniform vec3 uSky;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vec2 flow = (texture2D(uFlowMap, vUv * 0.2).rg - 0.5) * 0.45;
        float t0 = fract(uTime * 0.16);
        float t1 = fract(uTime * 0.16 + 0.5);
        float blend = abs(2.0 * t0 - 1.0);
        vec2 uv0 = vUv + flow * t0;
        vec2 uv1 = vUv + flow * t1;
        float r0 = sin(uv0.x * 12.0 + uv0.y * 5.0) * 0.5 + 0.5;
        float r1 = sin(uv1.x * 11.0 - uv1.y * 6.0) * 0.5 + 0.5;
        float ripple = mix(r0, r1, blend);

        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 N = normalize(vec3((ripple - 0.5) * 0.18, 1.0, (ripple - 0.5) * 0.14));
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 col = mix(uDeep, uSky * 0.85, clamp(fresnel * 0.82 + 0.12, 0.0, 1.0));
        // Animated dual-layer GLSL water caustics shimmering beneath the surface!
        vec2 cUvA = vWorldPos.xz * 0.045 + vec2(uTime * 0.18, uTime * 0.12) + flow * 1.4;
        vec2 cUvB = vWorldPos.xz * 0.052 - vec2(uTime * 0.14, -uTime * 0.16) - flow * 1.1;
        float caA = abs(sin(cUvA.x * 3.1 + sin(cUvA.y * 2.7)) * cos(cUvA.y * 2.9));
        float caB = abs(sin(cUvB.x * 2.8 - cos(cUvB.y * 3.2)) * cos(cUvB.x * 3.1));
        float caustic = pow(1.0 - min(caA, caB), 5.0);
        col += vec3(0.55, 0.88, 0.96) * caustic * 0.32 * (1.0 - fresnel * 0.6);

        // Planar-style mirrored mountain silhouette reflection across calm water
        float mtnRefl = smoothstep(0.0, 0.16, sin(vWorldPos.x * 0.012 + ripple * 0.4) * 0.09 + 0.08);
        col = mix(col, uDeep * 0.52 + uSky * 0.22, mtnRefl * fresnel * 0.42);
        // Subtle foam crests on ripples
        col += vec3(0.95, 0.96, 0.94) * smoothstep(0.84, 0.97, ripple) * 0.16;
        // Golden sun reflection sheen across water
        vec3 R = reflect(-V, N);
        float spec = pow(max(dot(R, uSunDir), 0.0), 28.0);
        col += uSunColor * spec * 0.65;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function buildCoastalMistParticles(track, th = {}) {
  const count = 90;
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = -260 + ((i * 47) % 340);
    pos[i * 3 + 1] = -0.8 + ((i * 13) % 8);
    pos[i * 3 + 2] = -240 + ((i * 71) % 220);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: th.horizon || '#ffe8c4',
    size: 16,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    map: getBloomHaloTexture(),
  });
  return new THREE.Points(geo, mat);
}

function buildCourseArchesAndMarkers(track, th = {}) {
  const g = new THREE.Group();
  const n = track.points.length;
  const accentHex = th.curbA || '#FF5722';
  const darkMat = new THREE.MeshStandardMaterial({ color: '#1d1f26', roughness: 0.5, metalness: 0.45 });
  const accentMat = new THREE.MeshStandardMaterial({ color: accentHex, emissive: accentHex, emissiveIntensity: 0.35, roughness: 0.35 });
  const vineMat = new THREE.MeshStandardMaterial({
    map: createVineCardTexture(track.id === 'sakura_bay' ? '#583f54' : '#3a6632'),
    alphaTest: 0.38,
    side: THREE.DoubleSide,
    roughness: 0.88,
  });

  // Overhead arched sponsor bridges at 33% and 66% around every 2x circuit (+ alpha-masked draping vines!)
  for (const frac of [0.33, 0.66]) {
    const p = track.points[Math.floor(n * frac)];
    const yaw = Math.atan2(p.tx, p.tz);
    const ag = new THREE.Group();
    ag.position.set(p.x, p.y, p.z);
    ag.rotation.y = yaw;
    // Anchor arch legs behind outer barrier walls (wallWidth) so NO rider can ever pass through them!
    const span = track.wallWidth * 2 + 2.4;
    for (const side of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(1.15, 8.0, 1.35), darkMat);
      leg.position.set(side * span * 0.5, 4.0, 0);
      leg.castShadow = true;
      ag.add(leg);
    }
    const cross = new THREE.Mesh(new THREE.BoxGeometry(span + 1.0, 1.25, 0.9), darkMat);
    cross.position.set(0, 7.2, 0);
    cross.castShadow = true;
    ag.add(cross);
    const glow = new THREE.Mesh(new THREE.BoxGeometry(span + 1.06, 0.24, 0.96), accentMat);
    glow.position.set(0, 6.52, 0);
    ag.add(glow);

    if (!th.isNight) {
      for (const vx of [-span * 0.38, -span * 0.16, span * 0.18, span * 0.36]) {
        const vine = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 2.3), vineMat);
        vine.position.set(vx, 5.6, 0.52);
        ag.add(vine);
      }
    }
    g.add(ag);
  }

  // Braking-zone distance marker boards (200 / 100 / 50) placed cleanly before sharp curves!
  const makeBoardTex = (label) => {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#f4f2ec'; ctx.fillRect(0, 0, 128, 64);
    ctx.strokeStyle = '#1d1f26'; ctx.lineWidth = 6; ctx.strokeRect(3, 3, 122, 58);
    ctx.fillStyle = '#141518'; ctx.font = 'bold 36px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, 64, 34);
    return new THREE.CanvasTexture(c);
  };
  const boardMats = [
    new THREE.MeshStandardMaterial({ map: makeBoardTex('200'), roughness: 0.65 }),
    new THREE.MeshStandardMaterial({ map: makeBoardTex('100'), roughness: 0.65 }),
    new THREE.MeshStandardMaterial({ map: makeBoardTex('50'), roughness: 0.65 }),
  ];
  const boardGeo = new THREE.BoxGeometry(1.75, 0.95, 0.14);

  for (let i = 40; i < n - 20; i += 28) {
    const p = track.points[i];
    if (Math.abs(p.smoothCurvature) > 0.008) {
      const side = p.smoothCurvature > 0 ? -1 : 1; // outer braking zone side
      const offsets = [22, 14, 7];
      offsets.forEach((back, idx) => {
        const bp = track.points[(i - back + n) % n];
        const bx = bp.x + bp.nx * side * (track.wallWidth + 1.2);
        const bz = bp.z + bp.nz * side * (track.wallWidth + 1.2);
        const bm = new THREE.Mesh(boardGeo, boardMats[idx]);
        bm.position.set(bx, 1.8, bz);
        bm.rotation.y = Math.atan2(bp.tx, bp.tz) + Math.PI;
        g.add(bm);
      });
    }
  }
  return g;
}

function buildVolumetricLightShafts(track, th = {}) {
  const g = new THREE.Group();
  if (th.isNight) return g;
  const mat = new THREE.MeshBasicMaterial({
    color: th.sunColor || '#ffe6b0',
    map: getBloomHaloTexture(),
    transparent: true,
    opacity: 0.08,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const shaftGeo = new THREE.PlaneGeometry(68, 190);
  const cx = (track.minX + track.maxX) * 0.5;
  const cz = (track.minZ + track.maxZ) * 0.5;
  for (let i = 0; i < 4; i++) {
    const m = new THREE.Mesh(shaftGeo, mat);
    m.position.set(cx - 55 + i * 42, 48, cz - 80 + (i % 2) * 60);
    m.rotation.set(0.28, -0.35, 0.42);
    g.add(m);
  }
  return g;
}

function createCurbTexture(colorA = '#cc3824', colorB = '#f0ebe2') {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = colorA;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = colorB;
  ctx.fillRect(0, 64, 64, 64);
  ctx.fillStyle = 'rgba(20,18,16,0.16)';
  ctx.fillRect(0, 0, 12, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function buildApexRacingLine(track) {
  const pts = track.points;
  const n = pts.length;
  const pos = [];
  const col = [];
  const idx = [];
  const halfW = 0.14;
  const cSafe = new THREE.Color('#2d2b29'); // blends softly into tarmac on straights
  const cWarn = new THREE.Color('#ffaa2b');
  const cBrake = new THREE.Color('#ff3b28');
  const tmp = new THREE.Color();

  for (let i = 0; i <= n; i++) {
    const p = pts[i % n];
    // Look 10 points ahead so braking zones light up BEFORE the turn-in!
    const ahead = pts[(i + 10) % n];
    const k = Math.max(Math.abs(p.smoothCurvature), Math.abs(ahead.smoothCurvature));
    const lat = Math.max(-track.halfWidth * 0.45, Math.min(track.halfWidth * 0.45, ahead.smoothCurvature * 190));
    const cx = p.x + p.nx * lat;
    const cz = p.z + p.nz * lat;
    pos.push(cx - p.nx * halfW, p.y + 0.030, cz - p.nz * halfW);
    pos.push(cx + p.nx * halfW, p.y + 0.030, cz + p.nz * halfW);

    if (k > 0.015) tmp.copy(cBrake);
    else if (k > 0.0085) tmp.copy(cWarn).lerp(cBrake, Math.min(1, (k - 0.0085) / 0.0065));
    else tmp.copy(cSafe).lerp(cWarn, Math.min(1, k / 0.0085));
    col.push(tmp.r, tmp.g, tmp.b, tmp.r, tmp.g, tmp.b);

    if (i < n) {
      const b = i * 2;
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  return new THREE.Mesh(geo, mat);
}

function createGravelTexture(baseColor = '#c19e72') {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(256, 256);
  const base = new THREE.Color(baseColor);
  const br = Math.round(base.r * 255);
  const bg = Math.round(base.g * 255);
  const bb = Math.round(base.b * 255);
  let seed = 492817;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let y = 0; y < 256; y++) {
    // Soft organic raked runoff streaks (no rigid repeating stripes!)
    const rake = Math.sin(y * 0.52) * 5.5 + Math.sin(y * 0.14) * 3.0;
    for (let x = 0; x < 256; x++) {
      const idx = (y * 256 + x) * 4;
      const pebble = (rand() - 0.5) * 28 + (rand() > 0.96 ? 18 : 0);
      const delta = rake + pebble;
      img.data[idx] = Math.max(0, Math.min(255, br + delta));
      img.data[idx + 1] = Math.max(0, Math.min(255, bg + delta));
      img.data[idx + 2] = Math.max(0, Math.min(255, bb + delta));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function buildVolumetricFogLayers(track, th = {}) {
  // Stylized continuous horizontal gradient horizon mist band (zero blurry circle blobs!)
  const g = new THREE.Group();
  const cx = (track.minX + track.maxX) * 0.5;
  const cz = (track.minZ + track.maxZ) * 0.5;
  const r = Math.max(track.maxX - track.minX, track.maxZ - track.minZ) * 0.5 + 150;
  const fogCol = th.fog || th.horizon || '#e5d4b8';

  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0.0, 'rgba(255,255,255,0.0)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.34)');
  grad.addColorStop(0.82, 'rgba(255,255,255,0.52)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 128);
  const mistTex = new THREE.CanvasTexture(c);

  const mat = new THREE.MeshBasicMaterial({
    color: fogCol,
    map: mistTex,
    transparent: true,
    opacity: th.isNight ? 0.18 : 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  // Two seamless concentric horizon mist cylinders cradling mountain foothills!
  const inner = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 34, 48, 1, true), mat);
  inner.position.set(cx, 12, cz);
  const outer = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.48, r * 1.48, 56, 48, 1, true), mat);
  outer.position.set(cx, 24, cz);
  g.add(inner, outer);
  return g;
}

function buildAmbientParticles(track, th = {}) {
  const isSakura = track.id === 'sakura_bay';
  const count = isSakura ? 180 : 120;
  const pos = new Float32Array(count * 3);
  const cx = (track.minX + track.maxX) * 0.5;
  const cz = (track.minZ + track.maxZ) * 0.5;
  const spanX = (track.maxX - track.minX) + 80;
  const spanZ = (track.maxZ - track.minZ) + 80;
  for (let i = 0; i < count; i++) {
    pos[i * 3] = cx + (Math.random() - 0.5) * spanX;
    pos[i * 3 + 1] = 1.5 + Math.random() * 16;
    pos[i * 3 + 2] = cz + (Math.random() - 0.5) * spanZ;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const col = isSakura ? '#ffb7d5' : th.isNight ? '#8fd8ff' : (th.sunColor || '#ffe8b0');
  const mat = new THREE.PointsMaterial({
    color: col,
    size: isSakura ? 0.95 : 0.72,
    transparent: true,
    opacity: isSakura ? 0.78 : 0.42,
    depthWrite: false,
    map: getBloomHaloTexture(),
  });
  return new THREE.Points(geo, mat);
}

function createNitroPadTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 256);

  // Subtle glowing track bed fill
  const bg = ctx.createLinearGradient(0, 0, 0, 256);
  bg.addColorStop(0, 'rgba(0, 229, 255, 0.08)');
  bg.addColorStop(0.5, 'rgba(0, 229, 255, 0.24)');
  bg.addColorStop(1, 'rgba(0, 229, 255, 0.08)');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 128, 256);

  // Arrows point toward +Y (bottom of canvas), which maps to +Z FORWARD after rotateX(-PI/2)!
  for (let i = 0; i < 3; i++) {
    const y = 34 + i * 78;
    ctx.beginPath();
    ctx.moveTo(14, y);
    ctx.lineTo(64, y + 48);
    ctx.lineTo(114, y);
    ctx.lineWidth = 15;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = i === 1 ? '#ffffff' : '#00F0FF';
    ctx.shadowColor = '#00E5FF';
    ctx.shadowBlur = 16;
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createDryGrassTexture(baseColor = '#b49a6d') {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3500; i++) {
    ctx.fillStyle = i % 3 === 0 ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.06)';
    ctx.fillRect((i * 61) % 256, (i * 131) % 256, 4, 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(22, 22);
  return tex;
}
