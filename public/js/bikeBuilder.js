import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { applyFresnelRim, getBloomHaloTexture } from './proceduralMaterials.js';

/**
 * Loads the articulated HD MotoGP 09 Blender 5.3 GLB (embedded PBR textures:
 * perforated leather suit + bump, 2x2 carbon weave, scrubbed racing slicks,
 * brushed heat-anodized titanium exhaust, drilled brake rotors, TFT dash)
 * and drives live procedural MotoGP animations on every rider every frame:
 *   - Spinning rear & front wheels (Y-spokes, brake discs, rear sprocket)
 *   - Subtle fork & clip-on counter-steering
 *   - MotoGP 09 rider hang-off (hips slide off seat into corner)
 *   - Inside knee-out flaring toward the apex curbing
 *   - Apex-tracking helmet head turn & tilt
 *   - Aero speed/Nitro tuck + suspension squat pitch
 */

let gltfPromise = null;
let cachedGltfTemplate = null;
const loader = new GLTFLoader();

// Precomputed 4096-entry linear -> sRGB LUT eliminates millions of Math.pow() calls per boot!
const SRGB_LUT = new Uint8Array(4096);
for (let i = 0; i < 4096; i++) {
  SRGB_LUT[i] = Math.min(255, Math.round(Math.pow(i / 4095, 1 / 2.2) * 255));
}
function toSRGB8(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  return SRGB_LUT[(v * 4095) | 0];
}

const MASK_FILES = {
  MAT_Mask_Fairing: 'mask_fairing.png',
  MAT_Mask_Tank: 'mask_tank.png',
  MAT_Mask_Tail: 'mask_tail.png',
  MAT_Mask_Torso: 'mask_torso.png',
  MAT_Mask_Helmet: 'mask_helmet.png',
  MAT_Mask_Arm: 'mask_arm.png',
  MAT_Mask_Leg: 'mask_leg.png',
};

const maskImageCache = new Map();
const compositedTexCache = new Map();

function loadMaskImage(filename) {
  if (!maskImageCache.has(filename)) {
    const p = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = `./assets/masks/${filename}`;
    });
    maskImageCache.set(filename, p);
  }
  return maskImageCache.get(filename);
}

function hexToRgb01(hex) {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

async function getCompositedMaskTexture(maskFile, matName, preset) {
  const isSuit = matName === 'MAT_Mask_Torso' || matName === 'MAT_Mask_Arm' || matName === 'MAT_Mask_Leg';
  const primaryHex = isSuit ? preset.suit : preset.primary;
  const accentHex = preset.accent;
  const darkHex = preset.suitTrim || '#181d26';
  const key = `${maskFile}|${primaryHex}|${accentHex}|${darkHex}`;
  if (compositedTexCache.has(key)) return compositedTexCache.get(key);

  const img = await loadMaskImage(maskFile);
  if (!img) return null;

  const w = img.width;
  const h = img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data;

  const [pr, pg, pb] = hexToRgb01(primaryHex);
  const [ar, ag, ab] = hexToRgb01(accentHex);
  const [dr, dg, db] = hexToRgb01(darkHex);

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255;
    const g = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    // Deep glossy obsidian tint for visor / recessed cooling vents where R+G+B ~ 0
    const sum = r + g + b;
    const vis = Math.max(0, Math.min(1, 1.0 - sum * 3.0));
    const or = r * pr + g * ar + b * dr + vis * 0.025;
    const og = r * pg + g * ag + b * dg + vis * 0.045;
    const ob = r * pb + g * ab + b * db + vis * 0.085;
    // sRGB encode via precomputed LUT for instant vivid browser colors!
    d[i] = toSRGB8(or);
    d[i + 1] = toSRGB8(og);
    d[i + 2] = toSRGB8(ob);
  }
  ctx.putImageData(id, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false; // glTF V matches PIL top-to-bottom layout directly!
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  compositedTexCache.set(key, tex);
  return tex;
}

function loadBikeGLB() {
  if (cachedGltfTemplate) return Promise.resolve(cachedGltfTemplate);
  if (!gltfPromise) {
    gltfPromise = new Promise((resolve) => {
      loader.load(
        './assets/motogp_bike.glb',
        (gltf) => {
          cachedGltfTemplate = gltf.scene;
          resolve(gltf.scene);
        },
        undefined,
        () => resolve(null)
      );
    });
  }
  return gltfPromise;
}

/**
 * Preloads motogp_bike.glb + all mask PNGs in parallel and pre-composites
 * every rider livery texture BEFORE revealing the game (zero white-suit flashes!).
 */
export async function preloadAllBikes(presets = [], onProgress = () => {}) {
  const uniqueMasks = [...new Set(Object.values(MASK_FILES))];
  const totalSteps = 1 + uniqueMasks.length + presets.length * Object.keys(MASK_FILES).length;
  let done = 0;
  const bump = (label) => {
    done++;
    onProgress(Math.min(1, done / totalSteps), label);
  };

  onProgress(0, 'Loading 3D motorcycle & masks…');
  await Promise.all([
    loadBikeGLB().then((r) => { bump('3D motorcycle ready'); return r; }),
    ...uniqueMasks.map((f) => loadMaskImage(f).then((img) => { bump('Decoding livery mask…'); return img; })),
  ]);

  const maskEntries = Object.entries(MASK_FILES);
  const compTasks = [];
  for (const preset of presets) {
    for (const [matName, maskFile] of maskEntries) {
      compTasks.push(
        getCompositedMaskTexture(maskFile, matName, preset).then((tx) => {
          bump(`Painting ${preset.name} livery…`);
          return tx;
        })
      );
    }
  }
  await Promise.all(compTasks);
}

export function buildBikeMesh(preset) {
  const root = new THREE.Group();
  root.name = `bike_${preset.id}`;

  // Grounded contact shadow directly beneath the tires (never leans)
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.55, 2.95),
    new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      opacity: 0.76,
      depthWrite: false,
    })
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.03;
  root.add(contactShadow);

  const leanGroup = new THREE.Group();
  root.add(leanGroup);

  // Cohesive Grounded MotoGP Exhaust Afterburner Flame (3 feathered flame cards + warm muzzle glow,
  // zero rigid cones, zero floating torus donuts, zero neon cyan clash!)
  const boostFlame = new THREE.Group();
  boostFlame.position.set(0.246, 0.728, -1.01);
  boostFlame.rotation.x = -Math.PI / 2 - 0.14; // aligned seamlessly straight out of titanium exhaust tip
  boostFlame.visible = false;

  const flameTex = getExhaustFlameTexture();
  const flameMat = new THREE.MeshBasicMaterial({
    map: flameTex,
    color: '#ff9e38',
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const flameCoreMat = new THREE.MeshBasicMaterial({
    map: flameTex,
    color: '#fff4d4',
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Crossed intersecting tapered ribbon cards read volumetrically from every chase/orbit angle!
  const flamePlaneGeo = new THREE.PlaneGeometry(0.22, 0.86);
  flamePlaneGeo.translate(0, 0.43, 0);
  const flameCardA = new THREE.Mesh(flamePlaneGeo, flameMat);
  const flameCardB = new THREE.Mesh(flamePlaneGeo, flameMat);
  flameCardB.rotation.y = Math.PI / 3;
  const flameCardC = new THREE.Mesh(flamePlaneGeo, flameMat);
  flameCardC.rotation.y = -Math.PI / 3;

  const corePlaneGeo = new THREE.PlaneGeometry(0.11, 0.48);
  corePlaneGeo.translate(0, 0.24, 0);
  const flameCoreA = new THREE.Mesh(corePlaneGeo, flameCoreMat);
  const flameCoreB = new THREE.Mesh(corePlaneGeo, flameCoreMat);
  flameCoreB.rotation.y = Math.PI / 2;

  // Soft warm muzzle glow nestled directly inside the exhaust tip
  const flameHalo = new THREE.Sprite(new THREE.SpriteMaterial({
    map: getBloomHaloTexture(),
    color: '#ff9436',
    transparent: true,
    opacity: 0.62,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  }));
  flameHalo.position.set(0, 0.04, 0);
  flameHalo.scale.set(0.42, 0.42, 1);

  boostFlame.add(flameCardA, flameCardB, flameCardC, flameCoreA, flameCoreB, flameHalo);
  leanGroup.add(boostFlame);

  const tailLightMat = new THREE.MeshStandardMaterial({
    color: '#b80000',
    emissive: '#ff1408',
    emissiveIntensity: 2.2,
    roughness: 0.14,
  });

  const tailHaloMat = new THREE.SpriteMaterial({
    map: getBloomHaloTexture(),
    color: '#ff2b1a',
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const tailHalo = new THREE.Sprite(tailHaloMat);
  tailHalo.position.set(0, 0.99, -1.07);
  tailHalo.scale.set(0.76, 0.34, 1);
  leanGroup.add(tailHalo);

  // Subtle soft headlight glow + wet-road light pool (no hard cone geometry!)
  const headlightGroup = new THREE.Group();
  headlightGroup.visible = false;

  const frontHalo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: getBloomHaloTexture(),
      color: '#e6f3ff',
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  frontHalo.position.set(0, 0.68, 1.05);
  frontHalo.scale.set(0.92, 0.56, 1);
  headlightGroup.add(frontHalo);

  const roadPool = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 13.0),
    new THREE.MeshBasicMaterial({
      map: getBloomHaloTexture(),
      color: '#c8e6ff',
      transparent: true,
      opacity: 0.08,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    })
  );
  roadPool.rotation.x = -Math.PI / 2;
  roadPool.position.set(0, 0.055, 6.8);
  headlightGroup.add(roadPool);
  leanGroup.add(headlightGroup);

  // Subtle Deadline arena under-bike glow disc (hidden in normal Sprint races)
  const underGlowMat = new THREE.MeshBasicMaterial({
    map: getBloomHaloTexture(),
    color: preset.color || '#00e5ff',
    transparent: true,
    opacity: 0.45,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const underGlow = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 3.6), underGlowMat);
  underGlow.rotation.x = -Math.PI / 2;
  underGlow.position.set(0, 0.04, -0.05);
  underGlow.visible = false;
  root.add(underGlow);

  const rig = {
    root,
    leanGroup,
    contactShadow,
    underGlow,
    boostFlame,
    flameCardA,
    flameCardB,
    flameCardC,
    flameCoreA,
    flameCoreB,
    flameHalo,
    flameMat,
    flameCoreMat,
    tailLightMat,
    tailHalo,
    headlightGroup,
    pivots: {},
    baseHipsX: 0,
    prevSpeed: 0,
    animTime: 0,
    glbLoaded: false,
    // Secondary motion spring state (gives organic MotoGP 09 human weight!)
    hipLag: 0,
    torsoRollLag: 0,
    torsoTuckLag: 0,
    headYawLag: 0,
    headRollLag: 0,
    kneeLLag: 0,
    kneeRLag: 0,
    pitchLag: 0,
    brakeFlare: 0,
  };

  const attachModel = (template) => {
    if (!template) return;
    const model = template.clone(true);

    // Clone & tint materials per rider livery (preserving embedded PBR maps!)
    model.traverse((child) => {
      if (child.name && child.name.startsWith('Pivot_')) {
        rig.pivots[child.name] = child;
      }

      if (!child.isMesh) return;
      child.castShadow = true;
      child.receiveShadow = true;

      if (child.material) {
        const mat = child.material.clone();
        const mName = mat.name || '';
        const matchedMask = Object.keys(MASK_FILES).find((k) => mName.includes(k));
        if (matchedMask) {
          mat.color.set('#ffffff');
          if (matchedMask === 'MAT_Mask_Helmet') {
            mat.metalness = 0.34;
            mat.roughness = 1.0; // driven by embedded helmet_rough.png (0.04 visor / 0.18 dome!)
            applyFresnelRim(mat, '#eef6ff', 4.6, 0.22);
          } else if (matchedMask === 'MAT_Mask_Torso' || matchedMask === 'MAT_Mask_Arm' || matchedMask === 'MAT_Mask_Leg') {
            mat.metalness = 0.08;
            mat.roughness = 0.48;
            applyFresnelRim(mat, '#d8ecff', 5.0, 0.14);
          } else {
            mat.metalness = 0.30;
            mat.roughness = 0.19;
            applyFresnelRim(mat, '#e8f4ff', 4.6, 0.18);
          }
          const isSuit = matchedMask === 'MAT_Mask_Torso' || matchedMask === 'MAT_Mask_Arm' || matchedMask === 'MAT_Mask_Leg';
          const cacheKey = `${MASK_FILES[matchedMask]}|${isSuit ? preset.suit : preset.primary}|${preset.accent}|${preset.suitTrim || '#181d26'}`;
          if (compositedTexCache.has(cacheKey)) {
            mat.map = compositedTexCache.get(cacheKey);
            mat.needsUpdate = true;
          } else {
            getCompositedMaskTexture(MASK_FILES[matchedMask], matchedMask, preset).then((tex) => {
              if (!tex) return;
              mat.map = tex;
              mat.needsUpdate = true;
            });
          }
        } else if (mName.includes('MAT_LiveryAccent')) {
          mat.color.set(preset.accent);
          mat.roughness = 0.22;
          mat.metalness = 0.28;
        } else if (mName.includes('MAT_SuitDark')) {
          mat.color.set(preset.suitTrim || '#181d26');
        } else if (mName.includes('MAT_TailLED')) {
          child.material = rig.tailLightMat;
          return;
        }
        child.material = mat;
      }
    });

    if (rig.pivots.Pivot_RiderHips) {
      // Lift rider pelvis slightly off seat cowl to eliminate lower-back Z-clipping seam fuzz!
      rig.pivots.Pivot_RiderHips.position.y += 0.036;
      rig.baseHipsX = rig.pivots.Pivot_RiderHips.position.x;
    }

    leanGroup.add(model);
    rig.glbLoaded = true;
  };

  if (cachedGltfTemplate) {
    attachModel(cachedGltfTemplate);
  } else {
    loadBikeGLB().then(attachModel);
  }

  return rig;
}

let cachedFlameTex = null;
function getExhaustFlameTexture() {
  if (cachedFlameTex) return cachedFlameTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 64, 128);
  // Vertical tapered hot exhaust jet: bright incandescent base -> amber-gold -> fading ember tip
  const g = ctx.createRadialGradient(32, 114, 4, 32, 68, 66);
  g.addColorStop(0.0, 'rgba(255, 255, 240, 1.0)');
  g.addColorStop(0.22, 'rgba(255, 224, 130, 0.92)');
  g.addColorStop(0.54, 'rgba(255, 120, 32, 0.58)');
  g.addColorStop(0.84, 'rgba(200, 48, 12, 0.16)');
  g.addColorStop(1.0, 'rgba(120, 20, 0, 0.0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(14, 126);
  ctx.quadraticCurveTo(4, 82, 32, 4);
  ctx.quadraticCurveTo(60, 82, 50, 126);
  ctx.closePath();
  ctx.fill();
  cachedFlameTex = new THREE.CanvasTexture(c);
  cachedFlameTex.colorSpace = THREE.SRGBColorSpace;
  return cachedFlameTex;
}

let cachedShadowTex = null;
function getContactShadowTexture() {
  if (cachedShadowTex) return cachedShadowTex;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 128, 14, 64, 128, 96);
  g.addColorStop(0, 'rgba(8, 8, 10, 0.90)');
  g.addColorStop(0.55, 'rgba(8, 8, 10, 0.42)');
  g.addColorStop(1, 'rgba(8, 8, 10, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 256);
  cachedShadowTex = new THREE.CanvasTexture(c);
  return cachedShadowTex;
}

export function syncBikeMesh(rig, rider) {
  rig.animTime += 0.016;
  const leanNorm = Math.max(-1, Math.min(1, (rider.lean || 0) / 0.84));
  const speed = rider.speed || 0;
  const accel = speed - rig.prevSpeed;
  rig.prevSpeed = speed;

  // High-speed aero tuck amount (0..1)
  const speedTuck = Math.max(0, Math.min(1, (speed - 38) / 34));
  const tuck = rider.isNitro ? 1.0 : rider.isBoosting ? 0.85 : speedTuck;

  // Only subtle buzz when off-track on gravel (planted rock-steady on smooth asphalt!)
  const vibY = rider.onGravel ? Math.sin(rig.animTime * 42) * 0.010 : 0;
  const idleBreath = speed < 14 ? Math.sin(rig.animTime * 2.8) * 0.012 : 0;

  // Detect heavy braking / deceleration for MotoGP "air brake" sit-up & crimson brake-light flare
  const isBraking = accel < -0.14 && speed > 10 && !rider.isNitro && !rider.isBoosting;
  rig.brakeFlare = THREE.MathUtils.lerp(rig.brakeFlare, isBraking ? 1.0 : 0.0, 0.24);

  rig.root.position.set(rider.x, rider.y + vibY, rider.z);
  rig.root.rotation.y = rider.yaw;
  rig.leanGroup.rotation.z = rider.lean || 0;

  // Crisp squat / Nitro launch wheelie pitch vs braking nose dive
  const targetPitch = rider.isNitro
    ? -0.085
    : rider.isBoosting
      ? -0.052
      : isBraking
        ? 0.072
        : Math.max(-0.042, Math.min(0.055, -accel * 0.048));
  rig.pitchLag = THREE.MathUtils.lerp(rig.pitchLag, targetPitch, 0.16);
  rig.leanGroup.rotation.x = rig.pitchLag;

  // ---- Secondary-Motion Animated Blender Pivots (human lag & apex lead!) ----
  const wobbleJolt = (rider.wobbleTimer || 0) > 0
    ? Math.sin(rig.animTime * 26) * Math.min(1, rider.wobbleTimer) * 0.06
    : 0;
  const windBuffet = speed > 62 ? Math.sin(rig.animTime * 38) * 0.014 : 0;

  rig.hipLag = THREE.MathUtils.lerp(rig.hipLag, leanNorm, 0.14);
  rig.torsoRollLag = THREE.MathUtils.lerp(rig.torsoRollLag, leanNorm, 0.12);
  // Rider sits slightly UP into the wind while braking ("air brake"), tucks deeply under Nitro!
  const targetTuck = isBraking ? -0.26 : tuck;
  rig.torsoTuckLag = THREE.MathUtils.lerp(rig.torsoTuckLag, targetTuck, 0.14);
  // Head leads cleanly into the apex slightly faster than the torso!
  rig.headYawLag = THREE.MathUtils.lerp(rig.headYawLag, leanNorm, 0.22);
  rig.headRollLag = THREE.MathUtils.lerp(rig.headRollLag, leanNorm, 0.18);
  const leftOut = Math.max(0, -leanNorm);
  const rightOut = Math.max(0, leanNorm);
  rig.kneeLLag = THREE.MathUtils.lerp(rig.kneeLLag, leftOut, 0.17);
  rig.kneeRLag = THREE.MathUtils.lerp(rig.kneeRLag, rightOut, 0.17);

  const p = rig.pivots;
  if (p.Pivot_WheelRear) p.Pivot_WheelRear.rotation.x = rider.wheelSpin || 0;
  if (p.Pivot_WheelFront) p.Pivot_WheelFront.rotation.x = (rider.wheelSpin || 0) * 1.06;

  // Subtle counter-steering fork twist
  if (p.Pivot_Steer) {
    p.Pivot_Steer.rotation.y = -leanNorm * 0.115 + wobbleJolt * 0.45;
  }

  // MotoGP 09 Rider Hang-Off: hips slide sideways off saddle toward apex with organic weight lag!
  if (p.Pivot_RiderHips) {
    p.Pivot_RiderHips.position.x = rig.baseHipsX - rig.hipLag * 0.165;
  }

  // Upper body leans deeper, breathes, reacts to wall slams & air-brakes on deceleration
  if (p.Pivot_RiderTorso) {
    p.Pivot_RiderTorso.rotation.z = rig.torsoRollLag * 0.23 + wobbleJolt * 0.7;
    p.Pivot_RiderTorso.rotation.x = rig.torsoTuckLag * 0.17 + idleBreath;
  }

  // Rider head leads into the upcoming apex with subtle high-speed wind buffet
  if (p.Pivot_RiderHead) {
    p.Pivot_RiderHead.rotation.y = -rig.headYawLag * 0.28 + wobbleJolt * 0.5;
    p.Pivot_RiderHead.rotation.z = rig.headRollLag * 0.14;
    p.Pivot_RiderHead.rotation.x = -Math.max(-0.1, rig.torsoTuckLag) * 0.11 + windBuffet;
  }

  // Inside knee flares smoothly outward toward the apex curbing
  if (p.Pivot_Leg_L) p.Pivot_Leg_L.rotation.z = -rig.kneeLLag * 0.58;
  if (p.Pivot_Leg_R) p.Pivot_Leg_R.rotation.z = rig.kneeRLag * 0.58;

  // Contact shadow stretches slightly with deep lean
  rig.contactShadow.scale.set(1 + Math.abs(leanNorm) * 0.35, 1, 1);

  // Cohesive Grounded MotoGP Exhaust Afterburner Flame (keeps brake light RED!)
  const flicker = 0.86 + Math.sin(rig.animTime * 72) * 0.15 + Math.sin(rig.animTime * 119) * 0.08;
  const widthFlicker = 0.94 + Math.sin(rig.animTime * 88) * 0.08;
  if (rider.isNitro) {
    rig.boostFlame.visible = true;
    rig.flameMat.color.set('#ff8f28');
    rig.flameMat.opacity = 0.90;
    rig.flameCoreMat.color.set('#d8f0ff'); // authentic lean blue-white high-octane core!
    rig.flameCoreMat.opacity = 0.94;
    rig.flameHalo.material.color.set('#ffaa48');
    rig.flameHalo.material.opacity = 0.56;
    rig.flameHalo.scale.set(0.46 * widthFlicker, 0.46 * widthFlicker, 1);
    const len = 1.02 * flicker;
    rig.flameCardA.scale.set(widthFlicker, len, 1);
    rig.flameCardB.scale.set(widthFlicker, len * 0.92, 1);
    rig.flameCardC.scale.set(widthFlicker, len * 0.96, 1);
    rig.flameCoreA.scale.set(0.95, 1.08 * flicker, 1);
    rig.flameCoreB.scale.set(0.95, 1.02 * flicker, 1);
    rig.tailLightMat.emissiveIntensity = 2.6;
    rig.tailHalo.material.color.set('#ff2b1a');
    rig.tailHalo.material.opacity = 0.46;
    rig.tailHalo.scale.set(0.84, 0.36, 1);
  } else if (rider.isBoosting) {
    rig.boostFlame.visible = true;
    rig.flameMat.color.set('#ff6c1a');
    rig.flameMat.opacity = 0.78;
    rig.flameCoreMat.color.set('#fff0bc');
    rig.flameCoreMat.opacity = 0.88;
    rig.flameHalo.material.color.set('#ff8432');
    rig.flameHalo.material.opacity = 0.44;
    rig.flameHalo.scale.set(0.36 * widthFlicker, 0.36 * widthFlicker, 1);
    const len = 0.72 * flicker;
    rig.flameCardA.scale.set(0.88, len, 1);
    rig.flameCardB.scale.set(0.88, len * 0.90, 1);
    rig.flameCardC.scale.set(0.88, len * 0.94, 1);
    rig.flameCoreA.scale.set(0.84, 0.82 * flicker, 1);
    rig.flameCoreB.scale.set(0.84, 0.78 * flicker, 1);
    rig.tailLightMat.emissiveIntensity = 2.4;
    rig.tailHalo.material.color.set('#ff2b1a');
    rig.tailHalo.material.opacity = 0.42;
    rig.tailHalo.scale.set(0.80, 0.34, 1);
  } else if (rig.brakeFlare > 0.12) {
    rig.boostFlame.visible = false;
    rig.tailLightMat.emissiveIntensity = 2.2 + rig.brakeFlare * 2.6;
    rig.tailHalo.material.color.set('#ff1c14');
    rig.tailHalo.material.opacity = 0.42 + rig.brakeFlare * 0.44;
    const sc = 0.78 + rig.brakeFlare * 0.52;
    rig.tailHalo.scale.set(sc, sc * 0.44, 1);
  } else {
    rig.boostFlame.visible = false;
    rig.tailLightMat.emissiveIntensity = 2.2;
    rig.tailHalo.material.color.set('#ff2b1a');
    rig.tailHalo.material.opacity = 0.40;
    rig.tailHalo.scale.set(0.74, 0.32, 1);
  }
}
