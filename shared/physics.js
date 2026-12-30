import { PHYSICS, clamp, lerp, normalizeAngle } from './constants.js';
import { getSpawnPose, projectPointToTrack } from './tracks.js';

export function createRider(preset, gridIndex, track, { isBot = false, difficulty = 2 } = {}) {
  const pose = getSpawnPose(track, gridIndex);
  return {
    id: preset.id,
    name: preset.name,
    number: preset.number,
    color: preset.color,
    isBot,
    difficulty,
    gridIndex,

    // Spatial state
    x: pose.x,
    y: pose.y,
    z: pose.z,
    yaw: pose.yaw,          // heading in XZ plane (0 = +Z, PI = -Z, forward = sin(yaw), cos(yaw))
    speed: 0,
    lean: 0,                // -MAX_LEAN (left) .. +MAX_LEAN (right)
    wheelSpin: 0,

    // Track progress & race state
    trackIndex: pose.trackIndex,
    u: track.points[pose.trackIndex].u,
    lateral: 0,
    surface: 'asphalt',
    lap: 1,
    sector: 0,
    maxSectorReached: 0,
    totalProgress: (pose.trackIndex / track.points.length) - 1, // slightly negative before crossing S/F
    finished: false,
    finishTimeMs: 0,
    lapStartMs: 0,
    bestLapMs: 0,
    place: gridIndex + 1,

    // Boost / Nitro / drafting / VFX / hazard crash & respawn feedback flags
    boostCharge: 0.0,       // drift-exit boost earned from sustained apex leans (0..1)
    isBoosting: false,
    nitro: 40,              // start with partial Nitro tank so leaning & drafting matters
    isNitro: false,
    hitHazard: false,
    crashed: false,
    respawnTimer: 0,
    invulnTimer: 0,
    isDrafting: false,
    draftTime: 0,
    isSparking: false,
    onGravel: false,
    offTrackHit: false,
    impactStrength: 0,      // 0..1 intensity of last barricade hit for shake/audio/sparks
    wallScrape: false,
    wobbleTimer: 0,         // post-impact handlebar wobble seconds
    wobbleSign: 1,
    lastInputSeq: 0,
  };
}

export function stepRider(rider, input, track, dt, allRiders = [], elapsedMs = 0) {
  const steer = clamp(Number(input?.steer) || 0, -1, 1);
  const throttle = clamp(Number(input?.throttle) || 0, 0, 1);
  const brake = clamp(Number(input?.brake) || 0, 0, 1);
  const wantBoost = Boolean(input?.boost);
  const wantNitro = Boolean(input?.nitro);

  rider.offTrackHit = false;
  rider.wallScrape = false;
  rider.impactStrength = 0;
  rider.hitHazard = false;
  if (rider.wobbleTimer > 0) rider.wobbleTimer = Math.max(0, rider.wobbleTimer - dt);
  if (rider.invulnTimer > 0) rider.invulnTimer = Math.max(0, rider.invulnTimer - dt);

  // If crashed into a track hurdle, count down 3.0s respawn timer then rejoin cleanly!
  if (rider.crashed) {
    rider.speed = 0;
    rider.isSparking = false;
    rider.isNitro = false;
    rider.isBoosting = false;
    rider.onGravel = false;
    rider.respawnTimer = Math.max(0, rider.respawnTimer - dt);
    if (rider.respawnTimer <= 0) {
      const safeIdx = (rider.trackIndex + 2) % track.points.length;
      const sp = track.points[safeIdx];
      rider.x = sp.x;
      rider.y = sp.y;
      rider.z = sp.z;
      rider.yaw = Math.atan2(sp.tx, sp.tz);
      rider.lean = 0;
      rider.speed = 24;
      rider.lateral = 0;
      rider.trackIndex = safeIdx;
      rider.crashed = false;
      rider.invulnTimer = 2.2;
      rider.wobbleTimer = 0;
    }
    return;
  }

  // Slipstream drafting check against riders ahead
  let draftingNow = false;
  if (rider.speed > 26 && allRiders.length > 1) {
    const fx = Math.sin(rider.yaw);
    const fz = Math.cos(rider.yaw);
    for (const other of allRiders) {
      if (other.id === rider.id) continue;
      const dx = other.x - rider.x;
      const dz = other.z - rider.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 3.2 && dist <= PHYSICS.SLIPSTREAM_DIST) {
        const dot = (dx * fx + dz * fz) / dist;
        const angle = Math.acos(clamp(dot, -1, 1));
        if (angle <= PHYSICS.SLIPSTREAM_HALF_ANGLE) {
          draftingNow = true;
          break;
        }
      }
    }
  }
  rider.isDrafting = draftingNow;
  rider.draftTime = draftingNow
    ? Math.min(1, rider.draftTime + PHYSICS.SLIPSTREAM_CHARGE_RATE * dt)
    : Math.max(0, rider.draftTime - 2.0 * dt);

  // Boost activation & drain
  if (wantBoost && (rider.isBoosting || rider.boostCharge >= PHYSICS.BOOST_MIN_TO_FIRE)) {
    rider.isBoosting = true;
  }
  if (rider.isBoosting) {
    rider.boostCharge = Math.max(0, rider.boostCharge - PHYSICS.BOOST_DRAIN_RATE * dt);
    if (rider.boostCharge <= 0.01) {
      rider.isBoosting = false;
    }
  }

  // Dedicated Nitro activation & drain (explosive burst!)
  if (wantNitro && (rider.isNitro || rider.nitro >= PHYSICS.NITRO_MIN_TO_FIRE)) {
    rider.isNitro = true;
  } else if (!wantNitro && rider.isNitro) {
    rider.isNitro = false;
  }
  if (rider.isNitro) {
    rider.nitro = Math.max(0, rider.nitro - PHYSICS.NITRO_DRAIN_RATE * dt);
    if (rider.nitro <= 0.5) rider.isNitro = false;
  } else {
    // Passive trickle + drafting bonus recharge
    rider.nitro = Math.min(
      PHYSICS.NITRO_MAX,
      rider.nitro + (PHYSICS.NITRO_PASSIVE_RECHARGE + (draftingNow ? PHYSICS.NITRO_DRAFT_RECHARGE : 0)) * dt
    );
  }

  // Lean response (gentle, controlled post-impact handlebar wobble — no violent whip!)
  const wobbleOffset = rider.wobbleTimer > 0
    ? Math.sin(rider.wobbleTimer * 18) * rider.wobbleTimer * 0.22 * rider.wobbleSign
    : 0;
  const targetLean = clamp(steer * PHYSICS.MAX_LEAN + wobbleOffset, -PHYSICS.MAX_LEAN, PHYSICS.MAX_LEAN);
  const leanRate = Math.abs(steer) > 0.05 ? PHYSICS.LEAN_RESPONSE : PHYSICS.LEAN_RETURN;
  rider.lean = lerp(rider.lean, targetLean, clamp(leanRate * dt, 0, 1));

  // Speed limit based on surface, drafting, drift-boost, and nitro
  const isGravel = rider.surface === 'gravel';
  let topSpeed = PHYSICS.MAX_SPEED;
  if (rider.isDrafting) topSpeed += PHYSICS.SLIPSTREAM_BONUS * rider.draftTime;
  if (rider.isBoosting) topSpeed += PHYSICS.BOOST_BONUS_SPEED;
  if (rider.isNitro) topSpeed += PHYSICS.NITRO_BONUS_SPEED;
  if (isGravel) topSpeed *= rider.isNitro ? 0.76 : PHYSICS.GRAVEL_SPEED_RATIO;

  // Acceleration / braking / drag
  if (throttle > 0.02 || rider.isBoosting || rider.isNitro) {
    const accelMult = rider.isNitro ? 2.0 : rider.isBoosting ? 1.55 : throttle;
    rider.speed += PHYSICS.ACCEL_RATE * accelMult * dt;
  } else {
    rider.speed -= PHYSICS.COAST_DRAG * dt;
  }

  if (brake > 0.02) {
    rider.speed -= PHYSICS.BRAKE_RATE * brake * dt;
  }

  if (isGravel && rider.speed > topSpeed) {
    rider.speed = Math.max(topSpeed, rider.speed - PHYSICS.GRAVEL_DRAG * dt);
  } else if (rider.speed > topSpeed) {
    rider.speed = lerp(rider.speed, topSpeed, clamp(3.0 * dt, 0, 1));
  }

  rider.speed = clamp(rider.speed, 0, topSpeed + 2);

  // Turning rate derived from lean angle (arcade-sim motorcycle feel)
  const speedFactor = clamp(rider.speed / 16.0, 0, 1);
  const highSpeedFactor = clamp(rider.speed / PHYSICS.MAX_SPEED, 0, 1);
  const turnRate = lerp(PHYSICS.TURN_RATE_LOW_SPEED, PHYSICS.TURN_RATE_BASE, highSpeedFactor);
  // Note: steer = -1 (left) decreases yaw? Wait: forward = (sin(yaw), cos(yaw)).
  // At yaw = PI (facing -Z): forward = (0, -1). Left is -X, right is +X.
  // Increasing yaw to PI + 0.1 gives sin = -0.1 (left!), cos = -0.995.
  // So POSITIVE yaw delta turns LEFT, NEGATIVE yaw delta turns RIGHT!
  rider.yaw = normalizeAngle(rider.yaw - (rider.lean / PHYSICS.MAX_LEAN) * turnRate * speedFactor * dt);

  // Integrate XZ motion (save previous position for swept anti-tunneling hazard checks)
  const prevX = rider.x;
  const prevZ = rider.z;
  const fx = Math.sin(rider.yaw);
  const fz = Math.cos(rider.yaw);
  rider.x += fx * rider.speed * dt;
  rider.z += fz * rider.speed * dt;
  rider.wheelSpin += rider.speed * dt * 2.2;

  // Drift-exit boost & Nitro charging while leaning smoothly on asphalt or curb
  const absLean = Math.abs(rider.lean);
  if (!isGravel && rider.speed >= PHYSICS.DRIFT_CHARGE_SPEED_MIN && absLean >= PHYSICS.DRIFT_CHARGE_LEAN_MIN) {
    const intensity = clamp((absLean - PHYSICS.DRIFT_CHARGE_LEAN_MIN) / (PHYSICS.MAX_LEAN - PHYSICS.DRIFT_CHARGE_LEAN_MIN), 0.25, 1.0);
    if (!rider.isBoosting) {
      rider.boostCharge = Math.min(1.0, rider.boostCharge + PHYSICS.DRIFT_CHARGE_RATE * intensity * dt);
    }
    if (!rider.isNitro) {
      rider.nitro = Math.min(PHYSICS.NITRO_MAX, rider.nitro + PHYSICS.NITRO_LEANS_RECHARGE * intensity * dt);
    }
  }

  // Check Track Hazards / Hurdles with swept anti-tunneling (graze slowdown or 3s crash-respawn!)
  if (track.hazards && rider.invulnTimer <= 0) {
    const segX = rider.x - prevX;
    const segZ = rider.z - prevZ;
    const segLenSq = segX * segX + segZ * segZ;
    for (const hz of track.hazards) {
      let closestX = rider.x;
      let closestZ = rider.z;
      if (segLenSq > 1e-6) {
        const t = clamp(((hz.x - prevX) * segX + (hz.z - prevZ) * segZ) / segLenSq, 0, 1);
        closestX = prevX + segX * t;
        closestZ = prevZ + segZ * t;
      }
      const dx = closestX - hz.x;
      const dz = closestZ - hz.z;
      const distSq = dx * dx + dz * dz;
      const solidR = hz.radius;
      const grazeR = hz.radius + 0.95;
      if (distSq <= solidR * solidR && rider.speed > 18) {
        // Direct hurdle crash -> 3.0s respawn!
        rider.crashed = true;
        rider.respawnTimer = 3.0;
        rider.speed = 0;
        rider.hitHazard = true;
        rider.impactStrength = 1.0;
        rider.isNitro = false;
        rider.isBoosting = false;
        break;
      } else if (distSq <= grazeR * grazeR) {
        // Glancing scrape slows heavily & wobbles bike
        const dist = Math.max(0.01, Math.sqrt(distSq));
        rider.x += (dx / dist) * (grazeR - dist + 0.12);
        rider.z += (dz / dist) * (grazeR - dist + 0.12);
        rider.speed *= 0.62;
        rider.wobbleTimer = 0.52;
        rider.wobbleSign = dx >= 0 ? 1 : -1;
        rider.hitHazard = true;
        rider.impactStrength = Math.max(rider.impactStrength, 0.65);
        break;
      }
    }
  }

  // Spark emission only when leaned deep at high speed (Nitro emits exhaust embers from pipe!)
  rider.isSparking = !isGravel && absLean >= PHYSICS.SPARK_LEAN_MIN && rider.speed >= PHYSICS.SPARK_SPEED_MIN;

  // Project back onto track spline
  const prevIdx = rider.trackIndex;
  const proj = projectPointToTrack(track, rider.x, rider.z, rider.trackIndex);
  rider.trackIndex = proj.index;
  rider.u = proj.u;
  rider.lateral = proj.lateral;
  rider.y = proj.point.y;
  rider.surface = proj.surface;
  rider.onGravel = proj.surface === 'gravel' && rider.speed > 12;

  // Realistic Barricade / Tire-Wall Collision (angle-dependent slam vs glancing scrape)
  const maxLat = track.wallWidth;
  if (Math.abs(rider.lateral) > maxLat) {
    const sign = rider.lateral >= 0 ? 1 : -1;
    // Wall normal pointing outward from track into barrier
    const wallNx = proj.point.nx * sign;
    const wallNz = proj.point.nz * sign;
    const vDotWall = Math.max(0, fx * wallNx + fz * wallNz); // 0 = parallel scrape, 1 = head-on slam
    const normalImpact = vDotWall * rider.speed;

    // Physical position clamp with elastic rebound bounce proportional to impact angle
    const reboundDist = vDotWall > 0.35 ? 0.55 + vDotWall * 1.15 : 0.08;
    rider.x = proj.point.x + proj.point.nx * sign * (maxLat - reboundDist);
    rider.z = proj.point.z + proj.point.nz * sign * (maxLat - reboundDist);
    rider.lateral = sign * (maxLat - reboundDist);

    const tangentYaw = Math.atan2(proj.point.tx, proj.point.tz);
    const yawDiff = normalizeAngle(tangentYaw - rider.yaw);

    if (vDotWall < 0.32) {
      // Glancing barricade scrape: moderate scrub, keeps racing flow alive
      rider.speed *= 0.91;
      rider.yaw = normalizeAngle(rider.yaw + yawDiff * 0.34);
      rider.lean = lerp(rider.lean, -sign * 0.22, 0.45);
      rider.wallScrape = rider.speed > 8;
      rider.impactStrength = clamp(normalImpact / 38, 0.08, 0.32);
    } else {
      // Heavy tire-wall slam: realistic energy absorption, deflect & handlebar wobble!
      const retain = clamp(1 - vDotWall * 0.72, 0.26, 0.74);
      rider.speed *= retain;
      rider.yaw = normalizeAngle(rider.yaw + yawDiff * 0.68);
      rider.lean = -sign * clamp(vDotWall * 0.58, 0.25, 0.62);
      rider.wobbleTimer = clamp(vDotWall * 0.62, 0.22, 0.58);
      rider.wobbleSign = -sign;
      rider.impactStrength = clamp(normalImpact / 46, 0.38, 1.0);
    }
    rider.offTrackHit = true;
  }

  // Ordered sector & lap tracking (prevents reverse-lap cheating)
  const sector = Math.min(track.sectorCount - 1, Math.floor(rider.u * track.sectorCount));
  if (sector === rider.maxSectorReached + 1) {
    rider.maxSectorReached = sector;
  }
  rider.sector = sector;

  const n = track.points.length;
  const wrappedForward = prevIdx > n * 0.8 && rider.trackIndex < n * 0.2;
  if (wrappedForward && rider.maxSectorReached >= track.sectorCount - 2) {
    const lapTime = elapsedMs - rider.lapStartMs;
    if (rider.lap >= 1 && lapTime > 4000 && (rider.bestLapMs === 0 || lapTime < rider.bestLapMs)) {
      rider.bestLapMs = lapTime;
    }
    rider.lapStartMs = elapsedMs;
    rider.maxSectorReached = 0;

    if (rider.lap >= track.laps) {
      if (!rider.finished) {
        rider.finished = true;
        rider.finishTimeMs = elapsedMs;
      }
    } else {
      rider.lap += 1;
    }
  }

  // Monotonic race progress for real-time standings
  if (rider.finished) {
    rider.totalProgress = track.laps + 100 - rider.finishTimeMs * 0.0001;
  } else {
    // Handle initial pre-start grid (u > 0.85 before crossing start line for Lap 1)
    let uEffective = rider.u;
    if (rider.lap === 1 && rider.maxSectorReached === 0 && rider.u > 0.78) {
      uEffective = rider.u - 1.0;
    }
    rider.totalProgress = (rider.lap - 1) + uEffective;
  }
}

export function updateStandings(riders) {
  const sorted = [...riders].sort((a, b) => b.totalProgress - a.totalProgress);
  sorted.forEach((r, idx) => {
    r.place = idx + 1;
  });
  return sorted;
}

/**
 * Realistic bike-to-bike horizontal collision with elastic knockback,
 * speed scrub, lean nudge, handlebar wobble, and impact feedback strength.
 */
export function resolveRiderCollisions(riders) {
  const minDist = 1.75;
  for (let i = 0; i < riders.length; i++) {
    for (let j = i + 1; j < riders.length; j++) {
      const a = riders[i];
      const b = riders[j];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.001 && dist < minDist) {
        const nx = dx / dist;
        const nz = dz / dist;
        const overlap = minDist - dist;
        const push = overlap * 0.58 + 0.04;

        // Separate riders cleanly so bikes never ghost through each other
        a.x -= nx * push;
        a.z -= nz * push;
        b.x += nx * push;
        b.z += nz * push;

        // Relative velocity along contact normal
        const vax = Math.sin(a.yaw) * a.speed;
        const vaz = Math.cos(a.yaw) * a.speed;
        const vbx = Math.sin(b.yaw) * b.speed;
        const vbz = Math.cos(b.yaw) * b.speed;
        const relVelN = (vax - vbx) * nx + (vaz - vbz) * nz;

        if (relVelN > 0) {
          const hitNorm = clamp(relVelN / 28, 0.16, 0.85);
          // Transfer speed & scrub momentum slightly on bump
          const scrub = 1 - hitNorm * 0.16;
          a.speed *= scrub;
          b.speed *= scrub;

          // Deflect lean & trigger brief handlebar wobble
          const aRight = -Math.cos(a.yaw) * nx + Math.sin(a.yaw) * nz;
          const nudgeSign = aRight >= 0 ? -1 : 1;
          a.lean = lerp(a.lean, nudgeSign * 0.45, 0.5);
          b.lean = lerp(b.lean, -nudgeSign * 0.45, 0.5);

          a.wobbleTimer = Math.max(a.wobbleTimer, hitNorm * 0.34);
          a.wobbleSign = nudgeSign;
          b.wobbleTimer = Math.max(b.wobbleTimer, hitNorm * 0.34);
          b.wobbleSign = -nudgeSign;

          // Feed VFX spark burst, camera trauma shake & impact audio
          a.impactStrength = Math.max(a.impactStrength, hitNorm * 0.72);
          b.impactStrength = Math.max(b.impactStrength, hitNorm * 0.72);
          a.wallScrape = true;
          b.wallScrape = true;
        }
      }
    }
  }
}
