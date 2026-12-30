import * as THREE from '../vendor/three.module.js';
import { EffectComposer } from '../vendor/postprocessing/EffectComposer.js';
import { RenderPass } from '../vendor/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../vendor/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from '../vendor/postprocessing/ShaderPass.js';
import { OutputPass } from '../vendor/postprocessing/OutputPass.js';
import { clamp, lerp, normalizeAngle } from '../shared/constants.js';
import { buildBikeMesh, syncBikeMesh } from './bikeBuilder.js';
import { buildTrackScene } from './trackBuilder.js';
import { VFXSystem } from './vfx.js';
import { getBloomHaloTexture } from './proceduralMaterials.js';
import { buildIBLScene, CrepuscularRaysShader } from './atmosphere.js';

export class MotoRenderer {
  constructor(canvas, track, presets, opts = {}) {
    this.canvas = canvas;
    this.track = track;
    this.presets = presets;
    this.cameraMode = 'chase'; // 'chase' | 'iso'
    this.loadedMode = null;
    this.loadedId = null;
    this.iblCache = new Map();

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2('#e8d4b7', 0.0021);

    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.25, 2200);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    const isCoarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isCoarse ? 1.5 : 1.75));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.96;

    this.setupLighting();

    // Real-time IBL generator from our actual Rayleigh sky dome
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmrem.compileEquirectangularShader();
    this.envRT = null;
    this.sunDir = new THREE.Vector3(-0.34, 0.14, -0.93).normalize();
    this._sunProj = new THREE.Vector3();
    this._camFwd = new THREE.Vector3();

    // Real-time HDR Emissive Bloom + Crepuscular Rays (god-rays) pipeline (NaN-safe!)
    this.composer = null;
    this.bloomPass = null;
    this.raysPass = null;
    try {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight),
        0.20, // crisp subtle glow for daylight
        0.30, // tight radius
        1.12  // high threshold so sky stays saturated while emissives & sun bloom!
      );
      this.composer.addPass(this.bloomPass);
      this.raysPass = new ShaderPass(CrepuscularRaysShader);
      this.composer.addPass(this.raysPass);
      this.composer.addPass(new OutputPass());
    } catch {
      this.composer = null;
    }

    this.vfx = new VFXSystem(this.scene);
    this.trackGroup = null;
    this.deadlineGroup = null;
    this.trailMeshes = new Map();
    this.perimeterGroup = null;
    this.trauma = 0;

    // Bike rigs keyed by rider id (must exist before loadTrack)
    this.bikeRigs = new Map();
    for (const p of presets) {
      const rig = buildBikeMesh(p);
      this.scene.add(rig.root);
      this.bikeRigs.set(p.id, rig);
    }

    if (!opts.skipInitialLoad) {
      this.loadTrack(track);
    }

    // Smoothed camera rig state
    this.camPos = new THREE.Vector3(0, 2.5, 128);
    this.camLook = new THREE.Vector3(0, 0.8, 100);
    this.camLean = 0;
    this.camYaw = Math.PI;
    this.wobbleScale = 0.0; // default OFF — rock-steady horizon, zero camera shake!
    this.camInitialized = false;
    this.elapsed = 0;

    this.onResizeBound = () => this.resize();
    window.addEventListener('resize', this.onResizeBound);
  }

  setupLighting() {
    this.hemiLight = new THREE.HemisphereLight('#ffe9c4', '#7a6953', 1.15);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#ffd79a', 2.45);
    this.sunLight.position.set(-48, 38, -110);
    this.sunLight.castShadow = true;
    const isCoarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const shadowRes = isCoarse ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.sunLight.shadow.radius = 4.0; // soft penumbra shadows
    this.sunLight.shadow.normalBias = 0.038;
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 190;
    const s = 42;
    this.sunLight.shadow.camera.left = -s;
    this.sunLight.shadow.camera.right = s;
    this.sunLight.shadow.camera.top = s;
    this.sunLight.shadow.camera.bottom = -s;
    this.sunLight.shadow.bias = -0.0004;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight('#8ec5e8', 0.55);
    this.rimLight.position.set(55, 22, 60);
    this.scene.add(this.rimLight);
  }

  disposeGroup(group) {
    if (!group) return;
    group.traverse((obj) => {
      if (obj.geometry && typeof obj.geometry.dispose === 'function') {
        obj.geometry.dispose();
      }
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !m.userData?.shared && typeof m.dispose === 'function') {
            m.dispose();
          }
        }
      }
    });
  }

  clearWorld() {
    if (this.trackGroup) {
      this.scene.remove(this.trackGroup);
      this.disposeGroup(this.trackGroup);
      this.trackGroup = null;
    }
    if (this.deadlineGroup) {
      this.scene.remove(this.deadlineGroup);
      this.disposeGroup(this.deadlineGroup);
      this.deadlineGroup = null;
    }
    this.trailMeshes.clear();
    this.perimeterGroup = null;
    this.hazardBeacons = [];
    this.volBeams = [];
    this.oceanMat = null;
    this.nitroPadMats = [];
    this.loadedMode = null;
    this.loadedId = null;
    if (this.vfx) this.vfx.clear();
  }

  loadTrack(track, force = false) {
    // Instant no-op when requested track is already built & mounted! (Eliminates 3x boot rebuild!)
    if (!force && this.loadedMode === 'sprint' && this.loadedId === track.id && this.trackGroup) {
      return false;
    }
    this.clearWorld();
    this.loadedMode = 'sprint';
    this.loadedId = track.id;
    this.track = track;
    const th = track.theme || {};
    this.scene.fog = new THREE.FogExp2(th.fog || '#e8d4b7', th.fogDensity ?? 0.0021);
    this.hemiLight.color.set(th.hemiSky || '#ffe9c4');
    this.hemiLight.groundColor.set(th.hemiGround || '#7a6953');
    this.hemiLight.intensity = th.hemiIntensity ?? 1.15;
    this.sunLight.color.set(th.sunColor || '#ffd79a');
    this.sunLight.intensity = th.sunIntensity ?? 2.45;

    const { group, oceanMat, hazardBeacons, volBeams, isWet, sunDir } = buildTrackScene(track);
    this.trackGroup = group;
    this.oceanMat = oceanMat;
    this.hazardBeacons = hazardBeacons || [];
    this.volBeams = volBeams || [];
    this.nitroPadMats = [];
    this.sunDir = sunDir || new THREE.Vector3(-0.34, th.isNight ? 0.22 : 0.14, -0.93).normalize();
    this.vfx.setWetWeather(isWet);
    this.scene.add(group);
    const showLights = Boolean(th.isNight || track.id === 'sakura_bay' || track.id === 'metro_overpass');

    // Bake real-time Image-Based Lighting (IBL) from our Rayleigh sky dome (cached per track!)
    this.updateIBL(`track_${track.id}`, th, this.sunDir, showLights ? 0.46 : 0.62);

    // Stronger cool silver-blue rim light + tuned ACES exposure, Emissive Bloom & Crepuscular Rays!
    this.rimLight.intensity = showLights ? 1.15 : 0.62;
    this.rimLight.color.set(showLights ? '#a6d4ff' : '#8ec5e8');
    this.renderer.toneMappingExposure = showLights ? 1.05 : 0.94;
    if (this.bloomPass) {
      this.bloomPass.threshold = showLights ? 0.92 : 1.14;
      this.bloomPass.strength = showLights ? 0.34 : 0.18;
      this.bloomPass.radius = showLights ? 0.40 : 0.30;
    }
    if (this.raysPass) {
      this.raysPass.uniforms.uRayColor.value.set(th.sunColor || '#ffe3ae');
      this.raysPass.uniforms.uIntensity.value = th.isNight ? 0.05 : (track.id === 'sakura_bay' ? 0.09 : 0.09);
    }
    this.isWet = isWet;
    for (const rig of this.bikeRigs.values()) {
      rig.root.visible = true;
      if (rig.headlightGroup) rig.headlightGroup.visible = showLights;
      if (rig.underGlow) rig.underGlow.visible = false;
    }
    // Pre-compile GLSL programs before revealing frame to eliminate first-frame stutter!
    try { this.renderer.compile(this.scene, this.camera); } catch {}
    return true;
  }

  loadDeadlineArena(arena, force = false) {
    if (!force && this.loadedMode === 'deadline' && this.loadedId === arena.id && this.deadlineGroup) {
      return false;
    }
    this.clearWorld();
    this.loadedMode = 'deadline';
    this.loadedId = arena.id;
    this.scene.fog = new THREE.FogExp2(arena.sky || '#121318', 0.0042);
    this.hemiLight.color.set('#b8c7dc');
    this.hemiLight.groundColor.set('#1f2126');
    this.hemiLight.intensity = 1.15;
    this.sunLight.color.set(arena.accent || '#ff9d4d');
    this.sunLight.intensity = 1.35;

    const g = new THREE.Group();
    this.deadlineGroup = g;

    // Dark grid arena floor
    const floorSize = arena.halfSize * 2 + 24;
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(floorSize, floorSize),
      new THREE.MeshStandardMaterial({ color: arena.floor, roughness: 0.72, metalness: 0.12 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    g.add(floor);

    const grid = new THREE.GridHelper(arena.halfSize * 2, 36, arena.accent, arena.grid);
    grid.position.y = 0.03;
    g.add(grid);

    // Arena industrial pillars / container stacks
    const pillarMat = new THREE.MeshStandardMaterial({ color: '#2b2e35', roughness: 0.65, metalness: 0.35 });
    const stripeMat = new THREE.MeshBasicMaterial({ color: arena.accent });
    for (const p of arena.pillars || []) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(p.r, p.r, 5.4, 8), pillarMat);
      m.position.set(p.x, 2.7, p.z);
      m.castShadow = true;
      g.add(m);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(p.r + 0.08, 0.16, 6, 16), stripeMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(p.x, 0.65, p.z);
      g.add(ring);
    }

    // Shrinking glowing perimeter wall (4 sides scaled dynamically to match.halfSize)
    const wallGroup = new THREE.Group();
    const wallMat = new THREE.MeshBasicMaterial({
      color: arena.wall,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
    });
    const wallGeo = new THREE.PlaneGeometry(2, 3.6);
    const sides = [
      { pos: [0, 1.8, -1], ry: 0 },
      { pos: [0, 1.8, 1], ry: 0 },
      { pos: [-1, 1.8, 0], ry: Math.PI / 2 },
      { pos: [1, 1.8, 0], ry: Math.PI / 2 },
    ];
    sides.forEach(s => {
      const m = new THREE.Mesh(wallGeo, wallMat);
      m.position.set(s.pos[0], s.pos[1], s.pos[2]);
      m.rotation.y = s.ry;
      wallGroup.add(m);
    });
    this.perimeterGroup = wallGroup;
    g.add(wallGroup);

    // Wild neon aesthetics: towering corner light monoliths & sky-beams!
    const neonColors = ['#00E5FF', '#E879F9', '#FF5722', '#22C55E'];
    const hs = arena.halfSize;
    const corners = [
      [-hs, -hs], [hs, -hs], [-hs, hs], [hs, hs],
    ];
    corners.forEach(([cx, cz], i) => {
      const col = neonColors[i % neonColors.length];
      const beamMat = new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const tower = new THREE.Mesh(new THREE.BoxGeometry(3.2, 46, 3.2), beamMat);
      tower.position.set(cx, 23, cz);
      g.add(tower);

      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: getBloomHaloTexture(),
        color: col,
        transparent: true,
        opacity: 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }));
      halo.position.set(cx, 4.5, cz);
      halo.scale.set(22, 22, 1);
      g.add(halo);
    });

    // Giant floating overhead neon rings for wild cyber-arena skyline depth!
    [
      { r: 28, y: 18, color: '#E879F9' },
      { r: 52, y: 26, color: '#00E5FF' },
      { r: 78, y: 34, color: arena.accent || '#FF5722' },
    ].forEach((ringSpec) => {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(ringSpec.r, 0.45, 10, 64),
        new THREE.MeshBasicMaterial({ color: ringSpec.color, transparent: true, opacity: 0.65 })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = ringSpec.y;
      g.add(ring);
    });

    // Pre-allocate solid glowing vertical neon trail ribbons for each rider
    for (const p of this.presets) {
      const maxPts = 96;
      const geo = new THREE.BufferGeometry();
      const posArr = new Float32Array(maxPts * 2 * 3);
      geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      const indices = [];
      for (let i = 0; i < maxPts - 1; i++) {
        const b = i * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
      geo.setIndex(indices);
      geo.setDrawRange(0, 0);
      const mat = new THREE.MeshBasicMaterial({
        color: p.color,
        transparent: true,
        opacity: 0.90,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      g.add(mesh);

      // Sleek low floor glow strip fused beneath vertical wall so trail stays solid from DEAD BEHIND!
      const floorGeo = new THREE.BufferGeometry();
      const floorArr = new Float32Array(maxPts * 2 * 3);
      floorGeo.setAttribute('position', new THREE.BufferAttribute(floorArr, 3));
      floorGeo.setIndex(indices);
      floorGeo.setDrawRange(0, 0);
      const floorMat = new THREE.MeshBasicMaterial({
        color: p.color,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const floorMesh = new THREE.Mesh(floorGeo, floorMat);
      floorMesh.frustumCulled = false;
      g.add(floorMesh);

      this.trailMeshes.set(p.id, { mesh, posArr, floorMesh, floorArr, maxPts });
    }

    // Bake subtle night arena IBL reflections (cached per arena!) & disable daylight god-rays
    this.updateIBL(`arena_${arena.id}`, {
      zenith: '#0c1018',
      mid: '#1a2030',
      horizon: arena.accent || '#ff5722',
      sunColor: arena.accent || '#ff9d4d',
      isNight: true,
    }, new THREE.Vector3(-0.34, 0.25, -0.9).normalize(), 0.42);
    if (this.raysPass) this.raysPass.uniforms.uIntensity.value = 0.04;

    this.scene.add(g);
    try { this.renderer.compile(this.scene, this.camera); } catch {}
    return true;
    this.isWet = false;
    this.vfx.setWetWeather(false);
    this.rimLight.intensity = 1.25;
    this.rimLight.color.set('#b8dfff');
    this.renderer.toneMappingExposure = 1.12;
    if (this.bloomPass) {
      this.bloomPass.threshold = 0.84;
      this.bloomPass.strength = 0.48;
      this.bloomPass.radius = 0.48;
    }
    for (const rig of this.bikeRigs.values()) {
      if (rig.headlightGroup) rig.headlightGroup.visible = true;
      if (rig.underGlow) rig.underGlow.visible = true;
    }
  }

  renderDeadline(match, focusRider, dt) {
    this.elapsed += dt;

    // Scale shrinking perimeter barrier wall to current safe halfSize
    if (this.perimeterGroup) {
      const hs = match.halfSize;
      const children = this.perimeterGroup.children;
      children[0].position.set(0, 1.8, -hs); children[0].scale.set(hs, 1, 1);
      children[1].position.set(0, 1.8, hs);  children[1].scale.set(hs, 1, 1);
      children[2].position.set(-hs, 1.8, 0); children[2].scale.set(hs, 1, 1);
      children[3].position.set(hs, 1.8, 0);  children[3].scale.set(hs, 1, 1);
      const pulse = match.shrinkWarning ? (0.45 + Math.sin(this.elapsed * 16) * 0.35) : 0.48;
      children[0].material.opacity = pulse;
    }

    for (const r of match.riders) {
      const rig = this.bikeRigs.get(r.id);
      if (rig) {
        const blink = r.invulnTimer > 0 ? Math.floor(this.elapsed * 14) % 2 === 0 : true;
        rig.root.visible = r.alive && blink;
        if (r.alive) syncBikeMesh(rig, r);
      }
      const tm = this.trailMeshes.get(r.id);
      if (tm && (r.trailDirty || !r.alive)) {
        const pts = r.trail;
        const count = Math.min(pts.length, tm.maxPts);
        const h = 0.30; // sleek low laser trail (halved from 0.68m — no tall ribbon!)
        const halfW = 0.12;
        for (let i = 0; i < count; i++) {
          const base = i * 6;
          const p = pts[i];
          tm.posArr[base] = p.x;     tm.posArr[base + 1] = 0.04; tm.posArr[base + 2] = p.z;
          tm.posArr[base + 3] = p.x; tm.posArr[base + 4] = h;    tm.posArr[base + 5] = p.z;

          // Compute local lateral normal for continuous horizontal base ribbon
          const pPrev = pts[Math.max(0, i - 1)];
          const pNext = pts[Math.min(count - 1, i + 1)];
          const dx = pNext.x - pPrev.x;
          const dz = pNext.z - pPrev.z;
          const len = Math.hypot(dx, dz) || 1;
          const nx = -dz / len;
          const nz = dx / len;
          tm.floorArr[base] = p.x - nx * halfW;     tm.floorArr[base + 1] = 0.055; tm.floorArr[base + 2] = p.z - nz * halfW;
          tm.floorArr[base + 3] = p.x + nx * halfW; tm.floorArr[base + 4] = 0.055; tm.floorArr[base + 5] = p.z + nz * halfW;
        }
        tm.mesh.geometry.attributes.position.needsUpdate = true;
        tm.mesh.geometry.setDrawRange(0, count > 1 ? (count - 1) * 6 : 0);
        tm.floorMesh.geometry.attributes.position.needsUpdate = true;
        tm.floorMesh.geometry.setDrawRange(0, count > 1 ? (count - 1) * 6 : 0);
        r.trailDirty = false;
      }
    }

    for (const ev of match.events || []) {
      if (ev.type === 'elim') {
        this.vfx.emitExplosion({ x: ev.x, y: ev.y || 0.2, z: ev.z }, 0.95);
        this.trauma = Math.min(1, this.trauma + 0.85);
      } else if (ev.type === 'bump') {
        this.vfx.emitWallImpact({ x: ev.x, y: 0.4, z: ev.z }, 0.35);
        this.trauma = Math.min(1, this.trauma + 0.32);
      }
    }

    this.vfx.update([], dt);

    const targetRider = (focusRider && focusRider.alive)
      ? focusRider
      : (match.riders.find(r => r.alive) || match.riders[0]);
    if (targetRider) {
      this.updateDeadlineCamera(targetRider, dt);
    }
    this.presentFrame();
  }

  updateIBL(cacheKey, th, sunDir, intensity = 0.58) {
    if (!this.pmrem) return;
    if (this.iblCache.has(cacheKey)) {
      const cached = this.iblCache.get(cacheKey);
      this.envRT = cached;
      this.scene.environment = cached.texture;
      this.scene.environmentIntensity = intensity;
      return;
    }
    try {
      const envScene = buildIBLScene(th, sunDir);
      const nextRT = this.pmrem.fromScene(envScene, 0.04);
      this.iblCache.set(cacheKey, nextRT);
      this.envRT = nextRT;
      this.scene.environment = nextRT.texture;
      this.scene.environmentIntensity = intensity;
    } catch {
      // Safe fallback to hemisphere + directional lighting if PMREM unavailable
    }
  }

  presentFrame() {
    if (this.raysPass && this.sunDir) {
      // Project distant sun direction into camera screen-space UV [0..1]
      this._sunProj.copy(this.camera.position).addScaledVector(this.sunDir, 900);
      this._sunProj.project(this.camera);
      const inFront = this._sunProj.z < 1.0;
      const sx = this._sunProj.x * 0.5 + 0.5;
      const sy = this._sunProj.y * 0.5 + 0.5;
      this.raysPass.uniforms.uSunScreen.value.set(sx, sy);
      // Fade rays smoothly off-screen or when looking away from sun
      const viewDot = Math.max(0, this.sunDir.dot(this.camera.getWorldDirection(this._camFwd)));
      const gate = inFront ? Math.pow(viewDot, 2.2) : 0;
      this.raysPass.uniforms.uDensity.value = 0.54 * gate;
    }
    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  updateDeadlineCamera(rider, dt) {
    if (!this.camInitialized) this.camYaw = rider.yaw;
    else this.camYaw = normalizeAngle(this.camYaw + normalizeAngle(rider.yaw - this.camYaw) * clamp(dt * 11.0, 0, 1));
    const fx = Math.sin(this.camYaw);
    const fz = Math.cos(this.camYaw);
    const rx = -fz;
    const rz = fx;

    let targetPos;
    let targetLook;
    let targetFov = 62;
    if (this.cameraMode === 'iso') {
      // High tactical overhead angle (press C to toggle)
      targetPos = new THREE.Vector3(rider.x - fx * 11, 22.0, rider.z - fz * 11);
      targetLook = new THREE.Vector3(rider.x + fx * 6, 0.2, rider.z + fz * 6);
      targetFov = 54;
    } else {
      // GTA Online Deadline-style dynamic elevated Chase Cam:
      // low enough to feel fast and heroic with full horizon view,
      // high enough to read approaching neon trails cleanly!
      // Rock-steady Deadline chase cam — zero camLook lag, zero random jitter!
      this.camLean = lerp(this.camLean, rider.lean || 0, clamp(dt * 6.0, 0, 1));
      const dist = 6.8 + (rider.isBoosting ? 0.35 : 0);
      const height = 3.85;
      const sideShift = -this.camLean * 0.04 * this.wobbleScale;
      targetPos = new THREE.Vector3(
        rider.x - fx * dist + rx * sideShift,
        height,
        rider.z - fz * dist + rz * sideShift
      );
      targetLook = new THREE.Vector3(
        rider.x + fx * 12.0,
        0.72,
        rider.z + fz * 12.0
      );
      targetFov = rider.isBoosting ? 64 : 61;
    }

    if (!this.camInitialized) {
      this.camPos.copy(targetPos);
      this.camLook.copy(targetLook);
      this.camInitialized = true;
    } else if (this.cameraMode === 'iso') {
      this.camPos.lerp(targetPos, clamp(dt * 6.5, 0, 1));
      this.camLook.lerp(targetLook, clamp(dt * 10.0, 0, 1));
    } else {
      // Lock BOTH camPos AND camLook cleanly to rider frame (eliminates lag judder!)
      this.camPos.copy(targetPos);
      this.camLook.copy(targetLook);
    }

    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);

    if (this.cameraMode !== 'iso' && this.wobbleScale > 0) {
      this.camera.rotation.z += this.camLean * 0.014 * this.wobbleScale;
    }

    this.trauma = clamp(this.trauma - Math.max(0, dt) * 5.0, 0, 1);
    if (this.wobbleScale > 0 && this.trauma > 0.05) {
      const shakeAmt = this.trauma * this.trauma * 0.08 * this.wobbleScale;
      this.camera.position.x += Math.sin(this.elapsed * 42) * shakeAmt;
      this.camera.position.y += Math.cos(this.elapsed * 36) * shakeAmt * 0.5;
    }
    this.camera.position.y = Math.max(0.8, this.camera.position.y);
    this.camera.fov = lerp(this.camera.fov, targetFov, clamp(dt * 6, 0, 1));
    this.camera.updateProjectionMatrix();
    this.sunLight.position.set(rider.x - 24, 48, rider.z - 28);
    this.sunLight.target.position.set(rider.x, 0, rider.z);
  }

  setWobbleMode(mode) {
    this.wobbleScale = mode === 'off' ? 0 : mode === 'full' ? 1.0 : 0.45;
  }

  toggleCameraMode() {
    this.cameraMode = this.cameraMode === 'chase' ? 'iso' : 'chase';
    return this.cameraMode;
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (this.composer) this.composer.setSize(w, h);
    if (this.bloomPass) this.bloomPass.resolution.set(w, h);
  }

  snapCameraTo(rider) {
    this.camInitialized = false;
    this.updateCamera(rider, 0.016, false);
  }

  updateCamera(rider, dt, smooth = true) {
    if (!this.camInitialized || !smooth) this.camYaw = rider.yaw;
    else this.camYaw = normalizeAngle(this.camYaw + normalizeAngle(rider.yaw - this.camYaw) * clamp(dt * 10.5, 0, 1));
    const fx = Math.sin(this.camYaw);
    const fz = Math.cos(this.camYaw);
    const rx = -fz; // right-hand perpendicular when facing +Z
    const rz = fx;

    let targetPos;
    let targetLook;
    let targetFov = 62;

    if (this.cameraMode === 'iso') {
      // High-angle dynamic isometric preview camera
      targetPos = new THREE.Vector3(rider.x - fx * 11 + rx * 6, rider.y + 16, rider.z - fz * 11 + rz * 6);
      targetLook = new THREE.Vector3(rider.x + fx * 6, rider.y + 0.5, rider.z + fz * 6);
      targetFov = 48;
    } else {
      // Rock-steady MotoGP 09 elevated 3rd-person Chase Cam:
      // ZERO camLook lag, ZERO random white-noise jitter, optional gentle roll in Pause menu!
      this.camLean = smooth ? lerp(this.camLean, rider.lean || 0, clamp(dt * 5.5, 0, 1)) : (rider.lean || 0);
      const dist = 3.75;
      const height = 2.38;
      const sideShift = -this.camLean * 0.04 * this.wobbleScale;

      targetPos = new THREE.Vector3(
        rider.x - fx * dist + rx * sideShift,
        rider.y + height,
        rider.z - fz * dist + rz * sideShift
      );
      targetLook = new THREE.Vector3(
        rider.x + fx * 9.8 - rx * (this.camLean * 0.02 * this.wobbleScale),
        rider.y + 0.62,
        rider.z + fz * 9.8 - rz * (this.camLean * 0.02 * this.wobbleScale)
      );
      targetFov = 58 + (rider.speed / 74) * 5.0 + (rider.isBoosting ? 3.5 : 0) + (rider.isNitro ? 5.5 : 0) + (rider.isDrafting ? 1.5 : 0);
    }

    if (!this.camInitialized || !smooth) {
      this.camPos.copy(targetPos);
      this.camLook.copy(targetLook);
      this.camInitialized = true;
    } else if (this.cameraMode === 'iso') {
      const kPos = clamp(dt * 8.5, 0, 1);
      const kLook = clamp(dt * 12.0, 0, 1);
      this.camPos.lerp(targetPos, kPos);
      this.camLook.lerp(targetLook, kLook);
    } else {
      // Lock BOTH camPos AND camLook strictly to rider frame (fixes 6.6m look-target judder!)
      this.camPos.copy(targetPos);
      this.camLook.copy(targetLook);
    }

    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);

    if (rider.impactStrength > 0.12) {
      this.trauma = Math.min(1, this.trauma + rider.impactStrength * 0.35);
    }
    this.trauma = clamp(this.trauma - Math.max(0, dt) * 5.0, 0, 1);
    if (this.wobbleScale > 0 && this.trauma > 0.05) {
      const shakeAmt = this.trauma * this.trauma * 0.08 * this.wobbleScale;
      this.camera.position.x += Math.sin(this.elapsed * 42) * shakeAmt;
      this.camera.position.y += Math.cos(this.elapsed * 36) * shakeAmt * 0.5;
    }
    // Never let camera dip below the asphalt surface
    this.camera.position.y = Math.max(rider.y + 0.55, this.camera.position.y);

    if (this.cameraMode === 'chase' && this.wobbleScale > 0) {
      this.camera.rotation.z += this.camLean * 0.016 * this.wobbleScale;
    }

    this.camera.fov = lerp(this.camera.fov, targetFov, clamp(dt * 6, 0, 1));
    this.camera.updateProjectionMatrix();

    // Keep shadow frustum locked tightly around player bike for razor-sharp shadows
    this.sunLight.position.set(rider.x - 42, rider.y + 34, rider.z - 52);
    this.sunLight.target.position.set(rider.x, rider.y, rider.z);
  }

  render(riders, focusRider, dt) {
    this.elapsed += dt;

    // Live flow-map ocean shader animation & scrolling Nitro chevron pads
    if (this.oceanMat?.uniforms?.uTime) {
      this.oceanMat.uniforms.uTime.value = this.elapsed;
    } else if (this.oceanMat?.map) {
      this.oceanMat.map.offset.x = (this.elapsed * 0.015) % 1;
      this.oceanMat.map.offset.y = (this.elapsed * 0.01) % 1;
    }
    for (const tex of this.nitroPadMats) {
      tex.offset.y = (this.elapsed * 1.55) % 1;
    }

    // Pulse hazard warning amber beacons & sway subtle volumetric neon sky-beams
    const beaconOn = Math.sin(this.elapsed * 9.5) > -0.15;
    for (const b of this.hazardBeacons || []) {
      b.visible = beaconOn;
    }
    for (let i = 0; i < (this.volBeams || []).length; i++) {
      const vb = this.volBeams[i];
      vb.rotation.z = vb.userData.baseRotZ + Math.sin(this.elapsed * 0.45 + i * 1.1) * 0.14;
    }

    for (const r of riders) {
      const rig = this.bikeRigs.get(r.id);
      if (rig) {
        const blink = r.invulnTimer > 0 ? Math.floor(this.elapsed * 14) % 2 === 0 : true;
        rig.root.visible = !r.crashed && blink;
        if (!r.crashed) syncBikeMesh(rig, r);
      }
    }

    this.vfx.update(riders, dt, focusRider);
    if (focusRider) {
      this.updateCamera(focusRider, dt, true);
    }

    this.presentFrame();
  }

  dispose() {
    window.removeEventListener('resize', this.onResizeBound);
    this.renderer.dispose();
  }
}
