import * as THREE from '../vendor/three.module.js';

/**
 * Pass 2 — Zero-GC razor-sharp elongated spark streaks (InstancedMesh),
 * gravel dust plumes, and persistent tire skid marks.
 */
export class VFXSystem {
  constructor(scene) {
    this.scene = scene;

    // ---- Velocity-Aligned Razor-Sharp Spark Streaks ----
    this.sparkCount = 190;
    this.sparkPos = [];
    this.sparkVel = [];
    this.sparkLife = new Float32Array(this.sparkCount);
    this.sparkCursor = 0;

    const sparkGeo = new THREE.BoxGeometry(0.011, 0.011, 0.24);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: '#ff8a24',
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparks = new THREE.InstancedMesh(sparkGeo, sparkMat, this.sparkCount);
    this.sparks.frustumCulled = false;

    this.zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < this.sparkCount; i++) {
      this.sparkPos.push(new THREE.Vector3(0, -999, 0));
      this.sparkVel.push(new THREE.Vector3());
      this.sparks.setMatrixAt(i, this.zeroMatrix);
    }
    this.sparks.instanceMatrix.needsUpdate = true;
    scene.add(this.sparks);

    // ---- Gravel Dust Plumes ----
    this.dustCount = 140;
    this.dustPos = new Float32Array(this.dustCount * 3);
    this.dustVel = new Float32Array(this.dustCount * 3);
    this.dustLife = new Float32Array(this.dustCount);
    this.dustCursor = 0;

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(this.dustPos, 3));
    const dustMat = new THREE.PointsMaterial({
      color: '#d8be98',
      size: 2.6,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      map: createSoftDotTexture('rgba(220,196,162,0.75)', 'rgba(180,152,115,0)'),
    });
    this.dust = new THREE.Points(dustGeo, dustMat);
    this.dust.frustumCulled = false;
    scene.add(this.dust);

    // ---- Continuous Rubber Tire Skid Marks (soft tapered rubber streaks!) ----
    this.skidMax = 920;
    this.skidCursor = 0;
    const skidGeo = new THREE.PlaneGeometry(0.24, 0.96);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      map: createSkidTexture(),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.skids = new THREE.InstancedMesh(skidGeo, skidMat, this.skidMax);
    this.skids.frustumCulled = false;
    for (let i = 0; i < this.skidMax; i++) {
      this.skids.setMatrixAt(i, this.zeroMatrix);
    }
    this.skids.instanceMatrix.needsUpdate = true;
    scene.add(this.skids);

    // ---- Stylized Directional Tire Drift Smoke Wisps (flat velocity-aligned ribbons, NO round dots!) ----
    this.smokeCount = 72;
    this.smokePos = [];
    this.smokeVel = [];
    this.smokeLife = new Float32Array(this.smokeCount);
    this.smokeCursor = 0;
    const smokeGeo = new THREE.PlaneGeometry(0.28, 1.35);
    smokeGeo.rotateX(-Math.PI / 2);
    const smokeMat = new THREE.MeshBasicMaterial({
      color: '#e8e5df',
      map: createWispTexture(),
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.smoke = new THREE.InstancedMesh(smokeGeo, smokeMat, this.smokeCount);
    this.smoke.frustumCulled = false;
    for (let i = 0; i < this.smokeCount; i++) {
      this.smokePos.push(new THREE.Vector3(0, -999, 0));
      this.smokeVel.push(new THREE.Vector3());
      this.smoke.setMatrixAt(i, this.zeroMatrix);
    }
    this.smoke.instanceMatrix.needsUpdate = true;
    scene.add(this.smoke);

    this.dummy = new THREE.Object3D();
    this.tmpTarget = new THREE.Vector3();
    this.skidLastPos = new Map();
    this.isWet = false;

    // ---- Stylized Expanding Shockwave Rings on Collisions / Crashes / Boost Bursts! ----
    this.ringPool = [];
    const ringGeo = new THREE.RingGeometry(0.45, 0.78, 24);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 12; i++) {
      const rm = new THREE.MeshBasicMaterial({
        color: '#ff9d3b',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeo, rm);
      mesh.visible = false;
      scene.add(mesh);
      this.ringPool.push({ mesh, mat: rm, life: 0, maxLife: 0.42, maxScale: 4.5 });
    }
    this.ringCursor = 0;

    // ---- Stylized Directional Rear-Tire Water Spray Streaks (NO blurry white polka dots!) ----
    this.sprayCount = 96;
    this.sprayPos = [];
    this.sprayVel = [];
    this.sprayLife = new Float32Array(this.sprayCount);
    this.sprayCursor = 0;
    const sprayGeo = new THREE.PlaneGeometry(0.22, 1.15);
    sprayGeo.rotateX(-Math.PI / 2);
    const sprayMat = new THREE.MeshBasicMaterial({
      color: '#d4ecfa',
      map: createWispTexture(),
      transparent: true,
      opacity: 0.20,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.spray = new THREE.InstancedMesh(sprayGeo, sprayMat, this.sprayCount);
    this.spray.frustumCulled = false;
    for (let i = 0; i < this.sprayCount; i++) {
      this.sprayPos.push(new THREE.Vector3(0, -999, 0));
      this.sprayVel.push(new THREE.Vector3());
      this.spray.setMatrixAt(i, this.zeroMatrix);
    }
    this.spray.instanceMatrix.needsUpdate = true;
    scene.add(this.spray);

    // ---- Falling Rain Streaks (single LineSegments draw call centered on camera!) ----
    this.rainCount = 340;
    this.rainArr = new Float32Array(this.rainCount * 6);
    this.rainBase = [];
    for (let i = 0; i < this.rainCount; i++) {
      this.rainBase.push({
        ox: (Math.random() - 0.5) * 44,
        oy: Math.random() * 24,
        oz: (Math.random() - 0.5) * 44,
        spd: 24 + Math.random() * 14,
      });
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainArr, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: '#b8dcff',
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    this.rain = new THREE.LineSegments(rainGeo, rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);

    // ---- Obstacle Collision Blast Explosion System (Fireball + Dark Smoke + Debris + Flash Light!) ----
    const fireTex = createExplosionPuffTexture('fire');
    const sootTex = createExplosionPuffTexture('smoke');

    this.fireMax = 48;
    this.firePool = [];
    this.fireCursor = 0;
    for (let i = 0; i < this.fireMax; i++) {
      const mat = new THREE.SpriteMaterial({
        map: fireTex,
        color: '#ffaa38',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      scene.add(sp);
      this.firePool.push({ sp, mat, vel: new THREE.Vector3(), life: 0, maxLife: 0.48, startS: 0.8, endS: 4.5 });
    }

    this.blastSmokeMax = 56;
    this.blastSmokePool = [];
    this.blastSmokeCursor = 0;
    for (let i = 0; i < this.blastSmokeMax; i++) {
      const mat = new THREE.SpriteMaterial({
        map: sootTex,
        color: '#2a2422',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      scene.add(sp);
      this.blastSmokePool.push({ sp, mat, vel: new THREE.Vector3(), life: 0, maxLife: 1.4, startS: 1.2, endS: 6.2 });
    }

    // Tumbling angular barrier/rubber/metal debris chunks flying on parabolic arcs!
    this.debrisCount = 64;
    this.debrisPos = [];
    this.debrisVel = [];
    this.debrisRot = [];
    this.debrisSpin = [];
    this.debrisLife = new Float32Array(this.debrisCount);
    this.debrisCursor = 0;
    const debrisGeo = new THREE.DodecahedronGeometry(0.16, 0);
    const debrisMat = new THREE.MeshStandardMaterial({ color: '#3b332e', roughness: 0.82, metalness: 0.25 });
    this.debris = new THREE.InstancedMesh(debrisGeo, debrisMat, this.debrisCount);
    this.debris.frustumCulled = false;
    for (let i = 0; i < this.debrisCount; i++) {
      this.debrisPos.push(new THREE.Vector3(0, -999, 0));
      this.debrisVel.push(new THREE.Vector3());
      this.debrisRot.push(new THREE.Euler());
      this.debrisSpin.push(new THREE.Vector3());
      this.debris.setMatrixAt(i, this.zeroMatrix);
    }
    this.debris.instanceMatrix.needsUpdate = true;
    scene.add(this.debris);

    // Reusable warm dynamic flash light illuminating tarmac & barriers at blast point!
    this.blastLight = new THREE.PointLight('#ff8f32', 0, 26, 2);
    this.blastLightLife = 0;
    scene.add(this.blastLight);
  }

  emitSparks(rider, count = 6) {
    const fx = Math.sin(rider.yaw);
    const fz = Math.cos(rider.yaw);
    const rx = -fz;
    const rz = fx;
    // Emit tightly beneath the leaning inside knee/peg contact patch, hugging the tarmac!
    const sideBias = Math.sign(rider.lean || 1) * 0.24;
    const bx = rider.x - fx * 0.65 + rx * sideBias;
    const bz = rider.z - fz * 0.65 + rz * sideBias;

    for (let i = 0; i < count; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % this.sparkCount;

      this.sparkPos[idx].set(
        bx + (Math.random() - 0.5) * 0.14,
        rider.y + 0.04 + Math.random() * 0.05,
        bz + (Math.random() - 0.5) * 0.14
      );

      const spread = (Math.random() - 0.5) * 2.8;
      const backSpeed = 14 + Math.random() * 14;
      this.sparkVel[idx].set(
        -fx * backSpeed + rx * spread,
        0.35 + Math.random() * 0.95,
        -fz * backSpeed + rz * spread
      );
      this.sparkLife[idx] = 0.08 + Math.random() * 0.11;
    }
  }

  emitDust(rider, count = 2) {
    const fx = Math.sin(rider.yaw);
    const fz = Math.cos(rider.yaw);
    const bx = rider.x - fx * 0.9;
    const bz = rider.z - fz * 0.9;

    for (let i = 0; i < count; i++) {
      const idx = this.dustCursor;
      this.dustCursor = (this.dustCursor + 1) % this.dustCount;

      this.dustPos[idx * 3] = bx + (Math.random() - 0.5) * 0.9;
      this.dustPos[idx * 3 + 1] = rider.y + 0.25 + Math.random() * 0.35;
      this.dustPos[idx * 3 + 2] = bz + (Math.random() - 0.5) * 0.9;

      this.dustVel[idx * 3] = -fx * 2.5 + (Math.random() - 0.5) * 2.4;
      this.dustVel[idx * 3 + 1] = 1.0 + Math.random() * 1.6;
      this.dustVel[idx * 3 + 2] = -fz * 2.5 + (Math.random() - 0.5) * 2.4;
      this.dustLife[idx] = 0.55 + Math.random() * 0.45;
    }
  }

  addSkidMark(rider, dt, forceWidth = 1.0) {
    const fx = Math.sin(rider.yaw);
    const fz = Math.cos(rider.yaw);
    // Exact rear-tire contact patch directly behind axle
    const rx = rider.x - fx * 0.78;
    const rz = rider.z - fz * 0.78;
    const last = this.skidLastPos.get(rider.id);
    if (last) {
      const dist = Math.hypot(rx - last.x, rz - last.z);
      if (dist < 0.34) return;
      // Place seamlessly aligned streak between previous rear patch & current rear patch
      const midX = (rx + last.x) * 0.5;
      const midZ = (rz + last.z) * 0.5;
      const segYaw = Math.atan2(rx - last.x, rz - last.z);
      const lenScale = Math.min(2.2, Math.max(0.7, (dist + 0.18) / 0.96));
      const idx = this.skidCursor;
      this.skidCursor = (this.skidCursor + 1) % this.skidMax;
      this.dummy.position.set(midX, rider.y + 0.036, midZ);
      this.dummy.rotation.set(0, segYaw, 0);
      this.dummy.scale.set(forceWidth, 1, lenScale);
      this.dummy.updateMatrix();
      this.skids.setMatrixAt(idx, this.dummy.matrix);
      this.skids.instanceMatrix.needsUpdate = true;
    }
    this.skidLastPos.set(rider.id, { x: rx, z: rz });
  }

  emitTireSmoke(rider, count = 1) {
    const fx = Math.sin(rider.yaw);
    const fz = Math.cos(rider.yaw);
    const rx = -fz;
    const rz = fx;
    const bx = rider.x - fx * 0.88;
    const bz = rider.z - fz * 0.88;
    for (let i = 0; i < count; i++) {
      const idx = this.smokeCursor;
      this.smokeCursor = (this.smokeCursor + 1) % this.smokeCount;
      this.smokePos[idx].set(
        bx + rx * (Math.random() - 0.5) * 0.22,
        rider.y + 0.08 + Math.random() * 0.08,
        bz + rz * (Math.random() - 0.5) * 0.22
      );
      this.smokeVel[idx].set(
        -fx * (6 + Math.random() * 4) + rx * (Math.random() - 0.5) * 0.9,
        0.18 + Math.random() * 0.28,
        -fz * (6 + Math.random() * 4) + rz * (Math.random() - 0.5) * 0.9
      );
      this.smokeLife[idx] = 0.22 + Math.random() * 0.16;
    }
  }

  emitExhaustEmbers(rider, count = 2) {
    // Emit crisp amber embers straight out of the right-side titanium exhaust tip (NOT off the knee!)
    const fx = Math.sin(rider.yaw);
    const fz = Math.cos(rider.yaw);
    const rx = -fz;
    const rz = fx;
    const bx = rider.x - fx * 1.15 + rx * 0.25;
    const bz = rider.z - fz * 1.15 + rz * 0.25;
    for (let i = 0; i < count; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % this.sparkCount;
      this.sparkPos[idx].set(
        bx + (Math.random() - 0.5) * 0.08,
        rider.y + 0.66 + (Math.random() - 0.5) * 0.08,
        bz + (Math.random() - 0.5) * 0.08
      );
      const back = 18 + Math.random() * 14;
      this.sparkVel[idx].set(
        -fx * back + (Math.random() - 0.5) * 1.4,
        (Math.random() - 0.5) * 1.2,
        -fz * back + (Math.random() - 0.5) * 1.4
      );
      this.sparkLife[idx] = 0.07 + Math.random() * 0.09;
    }
  }

  emitExplosion(pos, strength = 1.0) {
    const s = Math.max(0.5, Math.min(1.3, strength));
    const px = pos.x;
    const py = (pos.y || 0) + 0.45;
    const pz = pos.z;

    // 1. Dual ground shockwave rings: fast white-gold inner + wide lagging fiery orange!
    this.emitShockwave({ x: px, y: pos.y || 0, z: pz }, '#fff0c4', 5.8 * s, 0.28);
    this.emitShockwave({ x: px, y: pos.y || 0, z: pz }, '#ff5a18', 9.2 * s, 0.52);

    // 2. Multi-stage fiery explosion fireball core (white-hot -> amber -> deep orange-red)
    const firePalette = ['#fff8dc', '#ffd068', '#ff7e1a', '#e83810'];
    const fireCount = Math.round(14 * s);
    for (let i = 0; i < fireCount; i++) {
      const f = this.firePool[this.fireCursor];
      this.fireCursor = (this.fireCursor + 1) % this.fireMax;
      const a = Math.random() * Math.PI * 2;
      const spd = 2.0 + Math.random() * 7.5 * s;
      f.sp.position.set(px + (Math.random() - 0.5) * 0.9, py + Math.random() * 0.7, pz + (Math.random() - 0.5) * 0.9);
      f.vel.set(Math.cos(a) * spd, 2.2 + Math.random() * 6.5 * s, Math.sin(a) * spd);
      f.startS = (0.9 + Math.random() * 0.7) * s;
      f.endS = (3.4 + Math.random() * 2.8) * s;
      f.maxLife = 0.34 + Math.random() * 0.28;
      f.life = f.maxLife;
      f.mat.color.set(firePalette[i % firePalette.length]);
      f.mat.opacity = 0.96;
      f.sp.visible = true;
    }

    // 3. Billowing dark blast smoke plume lingering after fireball fades!
    const smokeCount = Math.round(16 * s);
    for (let i = 0; i < smokeCount; i++) {
      const sm = this.blastSmokePool[this.blastSmokeCursor];
      this.blastSmokeCursor = (this.blastSmokeCursor + 1) % this.blastSmokeMax;
      const a = Math.random() * Math.PI * 2;
      const spd = 1.2 + Math.random() * 5.2 * s;
      sm.sp.position.set(px + (Math.random() - 0.5) * 1.4, py + 0.35 + Math.random() * 0.9, pz + (Math.random() - 0.5) * 1.4);
      sm.vel.set(Math.cos(a) * spd, 2.6 + Math.random() * 4.8 * s, Math.sin(a) * spd);
      sm.startS = (1.3 + Math.random() * 0.9) * s;
      sm.endS = (5.2 + Math.random() * 3.0) * s;
      sm.maxLife = 1.05 + Math.random() * 0.65;
      sm.life = sm.maxLife;
      sm.mat.color.set(i % 3 === 0 ? '#3c2b22' : '#1d1b1b');
      sm.mat.opacity = 0.78;
      sm.sp.visible = true;
    }

    // 4. Flying tumbling barrier / rubber / metal debris shards!
    const debrisN = Math.round(28 * s);
    for (let i = 0; i < debrisN; i++) {
      const idx = this.debrisCursor;
      this.debrisCursor = (this.debrisCursor + 1) % this.debrisCount;
      const a = Math.random() * Math.PI * 2;
      const spd = 6.0 + Math.random() * 14.0 * s;
      this.debrisPos[idx].set(px + (Math.random() - 0.5) * 1.0, py + 0.3 + Math.random() * 0.6, pz + (Math.random() - 0.5) * 1.0);
      this.debrisVel[idx].set(Math.cos(a) * spd, 4.5 + Math.random() * 10.5 * s, Math.sin(a) * spd);
      this.debrisRot[idx].set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      this.debrisSpin[idx].set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
      this.debrisLife[idx] = 0.75 + Math.random() * 0.75;
    }

    // 5. Radial blazing hot ember shower
    const emberN = Math.round(40 * s);
    for (let i = 0; i < emberN; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % this.sparkCount;
      const a = Math.random() * Math.PI * 2;
      const spd = 10 + Math.random() * 18 * s;
      this.sparkPos[idx].set(px + (Math.random() - 0.5) * 0.8, py + Math.random() * 0.6, pz + (Math.random() - 0.5) * 0.8);
      this.sparkVel[idx].set(Math.cos(a) * spd, 2.5 + Math.random() * 9.5 * s, Math.sin(a) * spd);
      this.sparkLife[idx] = 0.24 + Math.random() * 0.28;
    }

    // 6. Dynamic local flash lighting surrounding asphalt & barriers!
    this.blastLight.position.set(px, py + 1.8, pz);
    this.blastLight.intensity = 28 * s;
    this.blastLightLife = 0.28;
    this.emitDust({ x: px, y: pos.y || 0, z: pz, yaw: 0 }, 10);
  }

  emitNitroBurst(rider) {
    this.emitShockwave(rider, '#ffaa44', 4.2, 0.28);
    this.emitExhaustEmbers(rider, 12);
  }

  emitShockwave(pos, colorHex = '#ff8c2a', maxScale = 4.6, dur = 0.38) {
    const r = this.ringPool[this.ringCursor];
    this.ringCursor = (this.ringCursor + 1) % this.ringPool.length;
    r.mesh.position.set(pos.x, (pos.y || 0) + 0.22, pos.z);
    r.mesh.scale.setScalar(0.35);
    r.mesh.visible = true;
    r.mat.color.set(colorHex);
    r.mat.opacity = 0.9;
    r.life = dur;
    r.maxLife = dur;
    r.maxScale = maxScale;
  }

  emitWallImpact(rider, strength = 0.6) {
    this.emitShockwave(rider, strength > 0.7 ? '#ff4422' : '#ffaa3b', 2.8 + strength * 4.2, 0.34 + strength * 0.16);
    const sparkCount = Math.round(10 + strength * 18);
    for (let i = 0; i < sparkCount; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % this.sparkCount;
      this.sparkPos[idx].set(
        rider.x + (Math.random() - 0.5) * 0.6,
        rider.y + 0.18 + Math.random() * 0.42,
        rider.z + (Math.random() - 0.5) * 0.6
      );
      this.sparkVel[idx].set(
        (Math.random() - 0.5) * (9 + strength * 10),
        0.9 + Math.random() * (2.6 + strength * 3.2),
        (Math.random() - 0.5) * (9 + strength * 10)
      );
      this.sparkLife[idx] = 0.14 + Math.random() * 0.18;
    }
    this.emitDust(rider, Math.round(4 + strength * 6));
  }

  setWetWeather(wet) {
    this.isWet = Boolean(wet);
    this.rain.visible = this.isWet;
  }

  emitSpray(rider, count = 2) {
    const fx = Math.sin(rider.yaw);
    const fz = Math.cos(rider.yaw);
    const rx = -fz;
    const rz = fx;
    const bx = rider.x - fx * 0.92;
    const bz = rider.z - fz * 0.92;
    for (let i = 0; i < count; i++) {
      const idx = this.sprayCursor;
      this.sprayCursor = (this.sprayCursor + 1) % this.sprayCount;
      const spread = (Math.random() - 0.5) * 0.42;
      this.sprayPos[idx].set(
        bx + rx * spread,
        rider.y + 0.04 + Math.random() * 0.06,
        bz + rz * spread
      );
      this.sprayVel[idx].set(
        -fx * (9 + Math.random() * 7) + rx * spread * 2.2,
        0.18 + Math.random() * 0.32,
        -fz * (9 + Math.random() * 7) + rz * spread * 2.2
      );
      this.sprayLife[idx] = 0.16 + Math.random() * 0.12;
    }
  }

  update(riders, dt, focusPos = null) {
    for (const r of riders) {
      if (r.hitHazard && r.crashed) {
        // Full multi-stage blast explosion on obstacle collision!
        this.emitExplosion(r, 1.05);
      } else if (r.impactStrength > 0.22) {
        this.emitWallImpact(r, r.impactStrength);
      } else if (r.wallScrape) {
        this.emitSparks(r, 8);
      }
      if (r.hitNitroPad) {
        this.emitNitroBurst(r);
      }
      if ((r.isNitro || r.isBoosting) && r.speed > 34) {
        this.emitExhaustEmbers(r, r.isNitro ? 2 : 1);
      }
      if (r.isSparking) {
        this.emitSparks(r, 7);
        this.addSkidMark(r, dt, 1.08);
        if (!r.onGravel && !this.isWet && r.speed > 34) this.emitTireSmoke(r, 1);
      } else if (!r.onGravel && Math.abs(r.lean) > 0.26 && r.speed > 24) {
        // Continuous rubber marks on every real sweeping drift/lean corner!
        this.addSkidMark(r, dt, 0.85 + Math.min(0.45, Math.abs(r.lean) * 0.6));
        if (Math.abs(r.lean) > 0.42 && !this.isWet && Math.random() < 0.35) this.emitTireSmoke(r, 1);
      } else {
        this.skidLastPos.delete(r.id);
      }
      if (r.onGravel) {
        this.emitDust(r, 2);
      } else if (this.isWet && r.speed > 22) {
        this.emitSpray(r, r.isNitro ? 3 : 2);
      }
    }

    // Update elongated spark streaks oriented along velocity
    for (let i = 0; i < this.sparkCount; i++) {
      const life = this.sparkLife[i];
      if (life <= 0) {
        this.sparks.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      this.sparkLife[i] = life - dt;
      const p = this.sparkPos[i];
      const v = this.sparkVel[i];
      p.addScaledVector(v, dt);
      v.y -= 9.5 * dt;
      if (p.y < 0.03) {
        p.y = 0.03;
        v.y *= -0.3;
      }
      this.dummy.position.copy(p);
      this.tmpTarget.copy(p).add(v);
      this.dummy.lookAt(this.tmpTarget);
      const streak = Math.min(1.25, 0.45 + life * 3.8);
      this.dummy.scale.set(1, 1, streak);
      this.dummy.updateMatrix();
      this.sparks.setMatrixAt(i, this.dummy.matrix);
    }
    this.sparks.instanceMatrix.needsUpdate = true;

    // Update gravel dust
    for (let i = 0; i < this.dustCount; i++) {
      if (this.dustLife[i] <= 0) {
        this.dustPos[i * 3 + 1] = -999;
        continue;
      }
      this.dustLife[i] -= dt;
      this.dustPos[i * 3] += this.dustVel[i * 3] * dt;
      this.dustPos[i * 3 + 1] += this.dustVel[i * 3 + 1] * dt;
      this.dustPos[i * 3 + 2] += this.dustVel[i * 3 + 2] * dt;
      this.dustVel[i * 3] *= 0.94;
      this.dustVel[i * 3 + 2] *= 0.94;
    }
    this.dust.geometry.attributes.position.needsUpdate = true;

    // Update expanding stylized collision / burst shockwave rings
    for (const r of this.ringPool) {
      if (r.life <= 0) {
        r.mesh.visible = false;
        continue;
      }
      r.life -= dt;
      const t = 1 - Math.max(0, r.life / r.maxLife);
      const easeOut = 1 - (1 - t) * (1 - t);
      r.mesh.scale.setScalar(0.35 + easeOut * r.maxScale);
      r.mat.opacity = (1 - t) * 0.88;
    }

    // Update directional drift tire smoke wisps
    for (let i = 0; i < this.smokeCount; i++) {
      const life = this.smokeLife[i];
      if (life <= 0) {
        this.smoke.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      this.smokeLife[i] = life - dt;
      const p = this.smokePos[i];
      const v = this.smokeVel[i];
      p.addScaledVector(v, dt);
      v.multiplyScalar(0.92);
      this.dummy.position.copy(p);
      this.dummy.rotation.set(0, Math.atan2(v.x, v.z), 0);
      const t = 1 - Math.max(0, life / 0.36);
      this.dummy.scale.set(0.8 + t * 0.9, 1, 0.9 + t * 0.8);
      this.dummy.updateMatrix();
      this.smoke.setMatrixAt(i, this.dummy.matrix);
    }
    this.smoke.instanceMatrix.needsUpdate = true;

    // Update directional rear-tire water spray streaks
    for (let i = 0; i < this.sprayCount; i++) {
      const life = this.sprayLife[i];
      if (life <= 0) {
        this.spray.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      this.sprayLife[i] = life - dt;
      const p = this.sprayPos[i];
      const v = this.sprayVel[i];
      p.addScaledVector(v, dt);
      v.y -= 1.2 * dt;
      this.dummy.position.copy(p);
      this.dummy.rotation.set(0, Math.atan2(v.x, v.z), 0);
      const s = 0.7 + (1 - Math.max(0, life / 0.28)) * 0.85;
      this.dummy.scale.set(s * 0.9, 1, s * 1.25);
      this.dummy.updateMatrix();
      this.spray.setMatrixAt(i, this.dummy.matrix);
    }
    this.spray.instanceMatrix.needsUpdate = true;

    // Update fireball blast core sprites
    for (const f of this.firePool) {
      if (f.life <= 0) { f.sp.visible = false; continue; }
      f.life -= dt;
      const t = 1 - Math.max(0, f.life / f.maxLife);
      f.sp.position.addScaledVector(f.vel, dt);
      f.vel.multiplyScalar(0.90);
      const sc = f.startS + (f.endS - f.startS) * (1 - (1 - t) * (1 - t));
      f.sp.scale.set(sc, sc, 1);
      f.mat.opacity = (1 - t) * (1 - t) * 0.96;
    }

    // Update billowing dark blast smoke plume
    for (const sm of this.blastSmokePool) {
      if (sm.life <= 0) { sm.sp.visible = false; continue; }
      sm.life -= dt;
      const t = 1 - Math.max(0, sm.life / sm.maxLife);
      sm.sp.position.addScaledVector(sm.vel, dt);
      sm.vel.x *= 0.94;
      sm.vel.z *= 0.94;
      sm.vel.y = sm.vel.y * 0.95 + 0.8 * dt;
      const sc = sm.startS + (sm.endS - sm.startS) * Math.sqrt(t);
      sm.sp.scale.set(sc, sc, 1);
      sm.mat.opacity = Math.sin(Math.min(1, t * 2.4) * Math.PI * 0.5) * (1 - t) * 0.72;
    }

    // Update tumbling flying blast debris chunks with gravity & road bounce
    for (let i = 0; i < this.debrisCount; i++) {
      const life = this.debrisLife[i];
      if (life <= 0) {
        this.debris.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      this.debrisLife[i] = life - dt;
      const p = this.debrisPos[i];
      const v = this.debrisVel[i];
      const rot = this.debrisRot[i];
      const sp = this.debrisSpin[i];
      p.addScaledVector(v, dt);
      v.y -= 18.5 * dt;
      if (p.y < 0.14) {
        p.y = 0.14;
        v.y *= -0.36;
        v.x *= 0.76;
        v.z *= 0.76;
      }
      rot.x += sp.x * dt;
      rot.y += sp.y * dt;
      rot.z += sp.z * dt;
      this.dummy.position.copy(p);
      this.dummy.rotation.copy(rot);
      const shrink = Math.min(1, life * 3.0);
      this.dummy.scale.setScalar(shrink * (0.7 + (i % 4) * 0.25));
      this.dummy.updateMatrix();
      this.debris.setMatrixAt(i, this.dummy.matrix);
    }
    this.debris.instanceMatrix.needsUpdate = true;

    // Decay dynamic blast flash light
    if (this.blastLightLife > 0) {
      this.blastLightLife = Math.max(0, this.blastLightLife - dt);
      this.blastLight.intensity = 28 * Math.pow(this.blastLightLife / 0.28, 2);
    } else if (this.blastLight.intensity !== 0) {
      this.blastLight.intensity = 0;
    }

    // Update falling rain streaks around focus camera/rider
    if (this.isWet && focusPos) {
      for (let i = 0; i < this.rainCount; i++) {
        const rb = this.rainBase[i];
        rb.oy -= rb.spd * dt;
        if (rb.oy < -1) rb.oy = 23;
        const x = focusPos.x + rb.ox;
        const y = rb.oy;
        const z = focusPos.z + rb.oz;
        const b = i * 6;
        this.rainArr[b] = x;
        this.rainArr[b + 1] = y;
        this.rainArr[b + 2] = z;
        this.rainArr[b + 3] = x - 0.14;
        this.rainArr[b + 4] = y - 1.35;
        this.rainArr[b + 5] = z - 0.18;
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
  }

  clear() {
    this.sparkLife.fill(0);
    this.dustLife.fill(0);
    this.sprayLife.fill(0);
    this.smokeLife.fill(0);
    this.debrisLife.fill(0);
    this.blastLightLife = 0;
    this.blastLight.intensity = 0;
    for (const f of this.firePool) { f.life = 0; f.sp.visible = false; }
    for (const sm of this.blastSmokePool) { sm.life = 0; sm.sp.visible = false; }
    for (const r of this.ringPool) { r.life = 0; r.mesh.visible = false; }
    for (let i = 0; i < this.debrisCount; i++) this.debris.setMatrixAt(i, this.zeroMatrix);
    for (let i = 0; i < this.sparkCount; i++) this.sparks.setMatrixAt(i, this.zeroMatrix);
    for (let i = 0; i < this.smokeCount; i++) this.smoke.setMatrixAt(i, this.zeroMatrix);
    for (let i = 0; i < this.sprayCount; i++) this.spray.setMatrixAt(i, this.zeroMatrix);
    for (let i = 0; i < this.skidMax; i++) this.skids.setMatrixAt(i, this.zeroMatrix);
    this.debris.instanceMatrix.needsUpdate = true;
    this.sparks.instanceMatrix.needsUpdate = true;
    this.smoke.instanceMatrix.needsUpdate = true;
    this.spray.instanceMatrix.needsUpdate = true;
    this.skids.instanceMatrix.needsUpdate = true;
    this.skidLastPos.clear();
  }
}

function createWispTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d');
  const gx = ctx.createLinearGradient(0, 0, 64, 0);
  gx.addColorStop(0.0, 'rgba(255,255,255,0)');
  gx.addColorStop(0.5, 'rgba(255,255,255,0.85)');
  gx.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = gx;
  ctx.fillRect(0, 0, 64, 128);
  // Soft taper front & back so streaks feather seamlessly into the road
  ctx.globalCompositeOperation = 'destination-in';
  const gy = ctx.createLinearGradient(0, 0, 0, 128);
  gy.addColorStop(0.0, 'rgba(0,0,0,0)');
  gy.addColorStop(0.28, 'rgba(0,0,0,1)');
  gy.addColorStop(0.76, 'rgba(0,0,0,0.85)');
  gy.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = gy;
  ctx.fillRect(0, 0, 64, 128);
  return new THREE.CanvasTexture(c);
}

function createSkidTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 64, 0);
  g.addColorStop(0.0, 'rgba(12,11,10,0.0)');
  g.addColorStop(0.22, 'rgba(12,11,10,0.72)');
  g.addColorStop(0.50, 'rgba(10,10,10,0.92)');
  g.addColorStop(0.78, 'rgba(12,11,10,0.72)');
  g.addColorStop(1.0, 'rgba(12,11,10,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 128);
  return new THREE.CanvasTexture(c);
}

function createExplosionPuffTexture(mode = 'fire') {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
  if (mode === 'fire') {
    g.addColorStop(0.0, 'rgba(255,255,245,1.0)');
    g.addColorStop(0.28, 'rgba(255,205,95,0.88)');
    g.addColorStop(0.62, 'rgba(255,88,20,0.42)');
    g.addColorStop(1.0, 'rgba(120,18,0,0.0)');
  } else {
    g.addColorStop(0.0, 'rgba(42,36,34,0.88)');
    g.addColorStop(0.45, 'rgba(30,26,26,0.58)');
    g.addColorStop(0.78, 'rgba(24,22,22,0.20)');
    g.addColorStop(1.0, 'rgba(18,16,16,0.0)');
  }
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(64, 64, 60, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftDotTexture(inner, outer) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, inner);
  g.addColorStop(0.5, outer);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
