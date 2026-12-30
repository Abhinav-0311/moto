import { BOT_DIFFICULTIES, DEADLINE_CONFIG, clamp, lerp, normalizeAngle } from './constants.js';

function distToSegmentSq(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-6) {
    const dx = px - ax;
    const dz = pz - az;
    return dx * dx + dz * dz;
  }
  const t = clamp(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1);
  const cx = ax + abx * t;
  const cz = az + abz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

function getSafeSpawnPoint(match, idx) {
  const hs = match.halfSize * 0.68;
  const candidates = [
    { x: -hs, z: hs, yaw: Math.PI * 0.75 },
    { x: hs, z: hs, yaw: -Math.PI * 0.75 },
    { x: -hs, z: -hs, yaw: Math.PI * 0.25 },
    { x: hs, z: -hs, yaw: -Math.PI * 0.25 },
    { x: 0, z: hs * 0.85, yaw: Math.PI },
    { x: 0, z: -hs * 0.85, yaw: 0 },
    { x: -hs * 0.85, z: 0, yaw: Math.PI * 0.5 },
    { x: hs * 0.85, z: 0, yaw: -Math.PI * 0.5 },
  ];

  // Pick candidate farthest from alive rivals
  let best = candidates[idx % candidates.length];
  let bestMinDist = -1;
  for (const c of candidates) {
    let minDist = Infinity;
    for (const r of match.riders || []) {
      if (!r.alive) continue;
      minDist = Math.min(minDist, Math.hypot(r.x - c.x, r.z - c.z));
    }
    if (minDist > bestMinDist) {
      bestMinDist = minDist;
      best = c;
    }
  }
  return best;
}

export function createDeadlineMatch(arena, presets, { difficulty = 3, allBots = false, playerId = 'bey_boy' } = {}) {
  const match = {
    arena,
    difficulty,
    allBots,
    playerId,
    killsToWin: DEADLINE_CONFIG.KILLS_TO_WIN,
    roundTime: 0,
    halfSize: arena.halfSize,
    shrinkWarning: false,
    matchOver: false,
    matchWinnerId: null,
    events: [],
    lastKillText: '',
    lastKillTimer: 0,
    scores: Object.fromEntries(presets.slice(0, 4).map(p => [p.id, { kills: 0, deaths: 0, streak: 0 }])),
    riders: [],
  };
  resetDeadlineRound(match, presets);
  return match;
}

export function resetDeadlineRound(match, presets) {
  match.roundTime = 0;
  match.halfSize = match.arena.halfSize;
  match.shrinkWarning = false;
  match.matchOver = false;
  match.matchWinnerId = null;
  match.events = [];
  match.lastKillText = '';
  match.lastKillTimer = 0;
  match.scores = Object.fromEntries(presets.slice(0, 4).map(p => [p.id, { kills: 0, deaths: 0, streak: 0 }]));

  const hs = match.arena.halfSize * 0.68;
  const spawns = [
    { x: -hs, z: hs, yaw: Math.PI * 0.75 },
    { x: hs, z: hs, yaw: -Math.PI * 0.75 },
    { x: -hs, z: -hs, yaw: Math.PI * 0.25 },
    { x: hs, z: -hs, yaw: -Math.PI * 0.25 },
  ];

  match.riders = presets.slice(0, 4).map((p, idx) => {
    const sp = spawns[idx % spawns.length];
    return {
      id: p.id,
      name: p.name,
      color: p.color,
      isBot: match.allBots || p.id !== (match.playerId || 'bey_boy'),
      difficulty: match.difficulty,
      x: sp.x,
      y: 0,
      z: sp.z,
      yaw: sp.yaw,
      lean: 0,
      speed: DEADLINE_CONFIG.BASE_SPEED,
      wheelSpin: 0,
      alive: true,
      respawnTimer: 0,
      invulnTimer: 1.2, // brief start grace
      eliminatedBy: null,
      trail: [{ x: sp.x - Math.sin(sp.yaw) * DEADLINE_CONFIG.TRAIL_REAR_OFFSET, z: sp.z - Math.cos(sp.yaw) * DEADLINE_CONFIG.TRAIL_REAR_OFFSET, t: 0 }],
      trailDirty: true,
      // Power-ups: Q = HOP, E = BOOST, R = ZONED
      hopTimer: 0,
      hopCooldown: 0,
      boostTimer: 0,
      boostCooldown: 0,
      zonedTimer: 0,
      zonedCooldown: 0,
      isBoosting: false,
      isNitro: false,
      impactStrength: 0,
    };
  });
}

function getRearPos(r) {
  const back = DEADLINE_CONFIG.TRAIL_REAR_OFFSET || 1.18;
  return {
    x: r.x - Math.sin(r.yaw) * back,
    z: r.z - Math.cos(r.yaw) * back,
  };
}

function respawnRider(match, r, idx) {
  const sp = getSafeSpawnPoint(match, idx);
  r.x = sp.x;
  r.y = 0;
  r.z = sp.z;
  r.yaw = sp.yaw;
  r.lean = 0;
  r.speed = DEADLINE_CONFIG.BASE_SPEED;
  r.alive = true;
  r.respawnTimer = 0;
  r.invulnTimer = DEADLINE_CONFIG.SPAWN_INVULN_TIME;
  r.hopTimer = 0;
  r.boostTimer = 0;
  r.zonedTimer = 0;
  const rear = getRearPos(r);
  r.trail = [{ x: rear.x, z: rear.z, t: match.roundTime }];
  r.trailDirty = true;
  match.events.push({ type: 'respawn', riderId: r.id, x: r.x, z: r.z });
}

function isHazardAt(match, x, z, selfId, checkSelf = true) {
  if (Math.abs(x) >= match.halfSize - 1.2 || Math.abs(z) >= match.halfSize - 1.2) return 'wall';

  for (const p of match.arena.pillars || []) {
    if (Math.hypot(x - p.x, z - p.z) <= p.r + DEADLINE_CONFIG.HIT_RADIUS + 0.4) return 'pillar';
  }

  const hitR2 = DEADLINE_CONFIG.HIT_RADIUS * DEADLINE_CONFIG.HIT_RADIUS;
  for (const owner of match.riders) {
    if (!owner.alive) continue;
    const pts = owner.trail;
    const isSelf = owner.id === selfId;
    if (isSelf && !checkSelf) continue;
    const endIdx = isSelf ? Math.max(0, pts.length - DEADLINE_CONFIG.SELF_GRACE_POINTS) : pts.length - 1;
    for (let i = 0; i < endIdx; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!b) break;
      if (distToSegmentSq(x, z, a.x, a.z, b.x, b.z) <= hitR2) {
        return owner.id;
      }
    }
  }
  return null;
}

export function stepDeadlineMatch(match, inputsById, dt) {
  match.events = [];
  if (match.matchOver) return;

  match.roundTime += dt;
  if (match.lastKillTimer > 0) match.lastKillTimer = Math.max(0, match.lastKillTimer - dt);

  // Progressive Deadline arena boundary shrink (starts warning at 14s, shrinks smoothly 18s..90s down to 56%!)
  const minHalf = match.arena.halfSize * 0.56;
  if (match.roundTime >= 14 && match.halfSize > minHalf + 0.5) {
    match.shrinkWarning = true;
    if (match.roundTime >= 18) {
      match.halfSize = Math.max(minHalf, match.halfSize - (match.arena.halfSize - minHalf) * (dt / 72));
    }
  } else {
    match.shrinkWarning = false;
  }

  for (let idx = 0; idx < match.riders.length; idx++) {
    const r = match.riders[idx];
    r.impactStrength = 0;

    if (!r.alive) {
      r.respawnTimer -= dt;
      if (r.respawnTimer <= 0) {
        respawnRider(match, r, idx);
      }
      continue;
    }

    if (r.invulnTimer > 0) r.invulnTimer = Math.max(0, r.invulnTimer - dt);

    const input = inputsById[r.id] || {};
    const steer = clamp(Number(input.steer) || 0, -1, 1);

    if (r.hopCooldown > 0) r.hopCooldown = Math.max(0, r.hopCooldown - dt);
    if (r.boostCooldown > 0) r.boostCooldown = Math.max(0, r.boostCooldown - dt);
    if (r.zonedCooldown > 0) r.zonedCooldown = Math.max(0, r.zonedCooldown - dt);

    if (input.hop && r.hopCooldown <= 0 && r.hopTimer <= 0) {
      r.hopTimer = DEADLINE_CONFIG.HOP_DURATION;
      r.hopCooldown = DEADLINE_CONFIG.HOP_COOLDOWN;
      match.events.push({ type: 'hop', riderId: r.id, x: r.x, z: r.z });
    }
    if (input.boost && r.boostCooldown <= 0 && r.boostTimer <= 0) {
      r.boostTimer = DEADLINE_CONFIG.BOOST_DURATION;
      r.boostCooldown = DEADLINE_CONFIG.BOOST_COOLDOWN;
      match.events.push({ type: 'boost', riderId: r.id, x: r.x, z: r.z });
    }
    if (input.zoned && r.zonedCooldown <= 0 && r.zonedTimer <= 0) {
      r.zonedTimer = DEADLINE_CONFIG.ZONED_DURATION;
      r.zonedCooldown = DEADLINE_CONFIG.ZONED_COOLDOWN;
      match.events.push({ type: 'zoned', riderId: r.id, x: r.x, z: r.z });
    }

    if (r.hopTimer > 0) {
      r.hopTimer = Math.max(0, r.hopTimer - dt);
      const t = 1 - r.hopTimer / DEADLINE_CONFIG.HOP_DURATION;
      r.y = Math.sin(t * Math.PI) * DEADLINE_CONFIG.HOP_HEIGHT;
    } else {
      r.y = 0;
    }

    if (r.boostTimer > 0) r.boostTimer = Math.max(0, r.boostTimer - dt);
    if (r.zonedTimer > 0) r.zonedTimer = Math.max(0, r.zonedTimer - dt);

    r.isBoosting = r.boostTimer > 0;
    r.isNitro = r.zonedTimer > 0;

    let speed = DEADLINE_CONFIG.BASE_SPEED;
    let turnRate = DEADLINE_CONFIG.TURN_RATE;
    if (r.boostTimer > 0) speed = DEADLINE_CONFIG.BOOST_SPEED;
    else if (r.zonedTimer > 0) {
      speed = DEADLINE_CONFIG.ZONED_SPEED;
      turnRate *= DEADLINE_CONFIG.ZONED_TURN_MULT;
    }
    r.speed = lerp(r.speed, speed, clamp(dt * 8, 0, 1));

    const targetLean = steer * 0.78;
    r.lean = lerp(r.lean, targetLean, clamp(dt * 10, 0, 1));
    r.yaw = normalizeAngle(r.yaw - steer * turnRate * dt);

    const prevX = r.x;
    const prevZ = r.z;
    r.x += Math.sin(r.yaw) * r.speed * dt;
    r.z += Math.cos(r.yaw) * r.speed * dt;
    r.wheelSpin += r.speed * dt * 2.2;

    // Arena boundary clamp during invulnerability, lethal otherwise
    const maxWall = match.halfSize - 0.85;
    let hit = null;
    if (Math.abs(r.x) >= maxWall || Math.abs(r.z) >= maxWall) {
      if (r.invulnTimer > 0) {
        r.x = clamp(r.x, -maxWall, maxWall);
        r.z = clamp(r.z, -maxWall, maxWall);
        r.yaw = normalizeAngle(Math.atan2(-r.x, -r.z));
      } else {
        hit = 'wall';
      }
    } else if (r.invulnTimer <= 0) {
      for (const p of match.arena.pillars || []) {
        if (Math.hypot(r.x - p.x, r.z - p.z) <= p.r + DEADLINE_CONFIG.HIT_RADIUS) {
          hit = 'pillar';
          break;
        }
      }
    }

    // Trail collision check with midpoint anti-tunneling (ignored while HOP airborne or spawn-invulnerable!)
    if (!hit && r.invulnTimer <= 0 && r.y < DEADLINE_CONFIG.HOP_CLEARANCE_Y) {
      const hitR2 = DEADLINE_CONFIG.HIT_RADIUS * DEADLINE_CONFIG.HIT_RADIUS;
      const midX = (prevX + r.x) * 0.5;
      const midZ = (prevZ + r.z) * 0.5;
      for (const owner of match.riders) {
        if (!owner.alive) continue;
        const pts = owner.trail;
        const isSelf = owner.id === r.id;
        const endIdx = isSelf ? Math.max(0, pts.length - DEADLINE_CONFIG.SELF_GRACE_POINTS) : pts.length - 1;
        for (let i = 0; i < endIdx; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          if (!b) break;
          if (
            distToSegmentSq(r.x, r.z, a.x, a.z, b.x, b.z) <= hitR2 ||
            distToSegmentSq(midX, midZ, a.x, a.z, b.x, b.z) <= hitR2
          ) {
            hit = owner.id;
            break;
          }
        }
        if (hit) break;
      }
    }

    if (hit) {
      r.alive = false;
      r.respawnTimer = DEADLINE_CONFIG.RESPAWN_TIME;
      r.eliminatedBy = hit;
      r.impactStrength = 1.0;
      r.trail = [];
      r.trailDirty = true;

      const victimScore = match.scores[r.id];
      victimScore.deaths += 1;
      victimScore.streak = 0;

      if (hit !== 'wall' && hit !== 'pillar' && hit !== r.id && match.scores[hit]) {
        const killer = match.riders.find(x => x.id === hit);
        match.scores[hit].kills += 1;
        match.scores[hit].streak += 1;
        match.lastKillText = `${killer ? killer.name : hit} CUT OFF ${r.name}`;
        match.lastKillTimer = 2.4;

        if (match.scores[hit].kills >= match.killsToWin) {
          match.matchOver = true;
          match.matchWinnerId = hit;
        }
      } else {
        match.lastKillText = `${r.name} CRASHED`;
        match.lastKillTimer = 1.8;
      }

      match.events.push({ type: 'elim', riderId: r.id, killerId: hit, x: r.x, y: r.y, z: r.z, color: r.color });
      continue;
    }

    // Expire old trail vertices so the glowing ribbon disappears quickly!
    const cutoff = match.roundTime - DEADLINE_CONFIG.TRAIL_LIFETIME;
    while (r.trail.length > 0 && r.trail[0].t !== undefined && r.trail[0].t < cutoff) {
      r.trail.shift();
      r.trailDirty = true;
    }

    // Append glowing trail vertex directly BEHIND the rear tire when grounded & not invulnerable
    if (r.y < 0.2 && r.invulnTimer <= 0.4) {
      const rear = getRearPos(r);
      const last = r.trail[r.trail.length - 1];
      if (!last || Math.hypot(rear.x - last.x, rear.z - last.z) >= DEADLINE_CONFIG.TRAIL_SAMPLE_DIST) {
        r.trail.push({ x: rear.x, z: rear.z, t: match.roundTime });
        if (r.trail.length > DEADLINE_CONFIG.MAX_TRAIL_POINTS) r.trail.shift();
        r.trailDirty = true;
      }
    }
  }

  // Elastic rider-to-rider collision in Deadline (prevents ghosting through bikes)
  const minDist = 1.8;
  for (let i = 0; i < match.riders.length; i++) {
    for (let j = i + 1; j < match.riders.length; j++) {
      const a = match.riders[i];
      const b = match.riders[j];
      if (!a.alive || !b.alive) continue;
      if (Math.abs(a.y - b.y) > 1.2) continue;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.001 && dist < minDist) {
        const nx = dx / dist;
        const nz = dz / dist;
        const push = (minDist - dist) * 0.58 + 0.05;
        a.x -= nx * push;
        a.z -= nz * push;
        b.x += nx * push;
        b.z += nz * push;
        a.speed *= 0.88;
        b.speed *= 0.88;
        a.impactStrength = Math.max(a.impactStrength, 0.5);
        b.impactStrength = Math.max(b.impactStrength, 0.5);
        match.events.push({ type: 'bump', x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5 });
      }
    }
  }
}

export function computeDeadlineBotInput(bot, match) {
  if (!bot.alive) return { steer: 0, hop: false, boost: false, zoned: false };

  const diff = BOT_DIFFICULTIES[match.difficulty] || BOT_DIFFICULTIES[3];
  const probeDist = 8.0 + diff.deadlineAvoid * 10.0;

  const probe = (angleOffset, dist) => {
    const a = bot.yaw + angleOffset;
    const px = bot.x + Math.sin(a) * dist;
    const pz = bot.z + Math.cos(a) * dist;
    return isHazardAt(match, px, pz, bot.id, true) !== null;
  };

  const frontBlocked = probe(0, probeDist * 0.68) || probe(0, probeDist);
  const leftBlocked = probe(0.55, probeDist * 0.85) || probe(0.95, probeDist * 0.65);
  const rightBlocked = probe(-0.55, probeDist * 0.85) || probe(-0.95, probeDist * 0.65);

  let steer = 0;
  let hop = false;
  let boost = false;
  let zoned = false;

  if (frontBlocked) {
    if (!leftBlocked && rightBlocked) steer = -1;
    else if (leftBlocked && !rightBlocked) steer = 1;
    else if (leftBlocked && rightBlocked) {
      if (bot.hopCooldown <= 0 && Math.random() < diff.hopChance) hop = true;
      else if (bot.zonedCooldown <= 0) zoned = true;
      steer = bot.x * bot.z >= 0 ? -1 : 1;
    } else {
      const toCenterYaw = Math.atan2(-bot.x, -bot.z);
      const err = normalizeAngle(toCenterYaw - bot.yaw);
      steer = err >= 0 ? -1 : 1;
    }
  } else {
    const edgeDist = Math.max(Math.abs(bot.x), Math.abs(bot.z)) / match.halfSize;
    if (edgeDist > 0.78) {
      const toCenterYaw = Math.atan2(-bot.x, -bot.z);
      const err = normalizeAngle(toCenterYaw - bot.yaw);
      steer = clamp(-err * 1.4, -0.78, 0.78);
    } else {
      steer = Math.sin(match.roundTime * 1.1 + bot.x * 0.05) * (0.25 + (1 - diff.deadlineAvoid) * 0.35);
      if (bot.boostCooldown <= 0 && !frontBlocked && Math.random() < 0.008 * match.difficulty) boost = true;
    }
  }

  return { steer, hop, boost, zoned };
}
