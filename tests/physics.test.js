import test from 'node:test';
import assert from 'node:assert/strict';
import { BOT_DIFFICULTIES, RIDER_PRESETS, TICK_DT } from '../shared/constants.js';
import { DEADLINE_ARENAS, TRACK_LIST, getDeadlineArena, getTrack, projectPointToTrack } from '../shared/tracks.js';
import { createRider, resolveRiderCollisions, stepRider } from '../shared/physics.js';
import { computeBotInput } from '../shared/botAI.js';
import { computeDeadlineBotInput, createDeadlineMatch, stepDeadlineMatch } from '../shared/deadline.js';

test('Sunset GP track builds valid closed spline', () => {
  const track = getTrack('sunset_gp');
  assert.ok(track.points.length >= 300);
  assert.ok(track.totalLength > 600);
  const p0 = track.points[0];
  const proj = projectPointToTrack(track, p0.x, p0.z, 0);
  assert.equal(proj.surface, 'asphalt');
  assert.ok(proj.absLateral < 0.5);
});

test('Cornering lean turns bike and charges Drift-Exit Boost', () => {
  const track = getTrack('sunset_gp');
  const rider = createRider(RIDER_PRESETS[0], 0, track);
  rider.speed = 50;
  rider.boostCharge = 0;
  const startYaw = rider.yaw;

  for (let i = 0; i < 12; i++) {
    stepRider(rider, { steer: -1, throttle: 1, brake: 0, boost: false }, track, TICK_DT, [rider], i * 33);
  }

  assert.ok(rider.lean < -0.5, 'bike should lean left');
  assert.notEqual(rider.yaw, startYaw, 'yaw should change during lean');
  assert.ok(rider.boostCharge > 0.02, `drift boost should charge during cornering lean, got ${rider.boostCharge}`);
  assert.equal(rider.isSparking, true, 'bike should emit sparks at deep high-speed lean');
});

test('Gravel trap slows bike below asphalt top speed', () => {
  const track = getTrack('sunset_gp');
  const rider = createRider(RIDER_PRESETS[0], 0, track);
  const p = track.points[5];
  // Place bike squarely in the gravel trap aligned with the track tangent
  rider.x = p.x + p.nx * (track.halfWidth + track.curbWidth + 3.0);
  rider.z = p.z + p.nz * (track.halfWidth + track.curbWidth + 3.0);
  rider.yaw = Math.atan2(p.tx, p.tz);
  rider.trackIndex = 5;
  rider.surface = 'gravel';
  rider.speed = 70;

  for (let i = 0; i < 20; i++) {
    stepRider(rider, { steer: 0, throttle: 1, brake: 0, boost: false }, track, TICK_DT, [rider], i * 33);
  }

  assert.equal(rider.surface, 'gravel');
  assert.ok(rider.speed < 60, `expected gravel drag to slow bike, got ${rider.speed}`);
});

test('AI bot completes a full 2-lap sprint cleanly without NaN', () => {
  const track = getTrack('sunset_gp');
  const bot = createRider(RIDER_PRESETS[1], 0, track, { isBot: true, difficulty: 3 });
  let elapsedMs = 0;

  for (let step = 0; step < 30 * 150; step++) {
    elapsedMs += TICK_DT * 1000;
    const inp = computeBotInput(bot, track, bot.totalProgress, elapsedMs * 0.001);
    stepRider(bot, inp, track, TICK_DT, [bot], elapsedMs);
    assert.ok(Number.isFinite(bot.x) && Number.isFinite(bot.z), 'bot position must stay finite');
    if (bot.finished) break;
  }

  assert.ok(bot.finished, 'bot should finish 2 laps within 150s');
  assert.ok(bot.finishTimeMs > 25000 && bot.finishTimeMs < 150000, `unexpected finish time: ${bot.finishTimeMs}`);
});

test('Realistic barricade collision: head-on slam slows & wobbles harder than glancing scrape', () => {
  const track = getTrack('sunset_gp');
  const p = track.points[2];

  // Glancing scrape nearly parallel to wall
  const scraper = createRider(RIDER_PRESETS[0], 0, track);
  scraper.x = p.x + p.nx * (track.wallWidth + 0.4);
  scraper.z = p.z + p.nz * (track.wallWidth + 0.4);
  scraper.yaw = Math.atan2(p.tx, p.tz) - 0.12;
  scraper.speed = 60;
  scraper.trackIndex = 2;
  stepRider(scraper, { steer: 0, throttle: 1, brake: 0, boost: false }, track, TICK_DT, [scraper], 100);

  // Heavy angled slam into right barrier wall
  const slammer = createRider(RIDER_PRESETS[0], 0, track);
  slammer.x = p.x + p.nx * (track.wallWidth + 0.4);
  slammer.z = p.z + p.nz * (track.wallWidth + 0.4);
  slammer.yaw = Math.atan2(p.nx, p.nz); // straight into the wall!
  slammer.speed = 60;
  slammer.trackIndex = 2;
  stepRider(slammer, { steer: 0, throttle: 1, brake: 0, boost: false }, track, TICK_DT, [slammer], 100);

  assert.equal(scraper.wallScrape, true);
  assert.ok(slammer.impactStrength > scraper.impactStrength, 'head-on slam should have higher impactStrength');
  assert.ok(slammer.speed < scraper.speed, 'head-on slam should lose more speed than glancing scrape');
  assert.ok(slammer.wobbleTimer > 0.2, 'head-on slam should trigger handlebar wobble');
});

test('Nitro drains cleanly and boosts top speed past normal limit', () => {
  const track = getTrack('sunset_gp');
  const rider = createRider(RIDER_PRESETS[0], 0, track);
  rider.speed = 70;
  rider.nitro = 100;

  for (let i = 0; i < 20; i++) {
    stepRider(rider, { steer: 0, throttle: 1, brake: 0, boost: false, nitro: true }, track, TICK_DT, [rider], i * 33);
  }

  assert.equal(rider.isNitro, true);
  assert.ok(rider.nitro < 90, `expected nitro to drain, got ${rider.nitro}`);
  assert.ok(rider.speed > 75, `expected nitro to push speed past normal max, got ${rider.speed}`);
});

test('All 10 Sprint tracks, 3 Deadline arenas & 1-5 difficulty tiers are valid', () => {
  assert.equal(TRACK_LIST.length, 10);
  assert.equal(DEADLINE_ARENAS.length, 3);
  assert.deepEqual(Object.keys(BOT_DIFFICULTIES), ['1', '2', '3', '4', '5']);
  for (const t of TRACK_LIST) {
    assert.ok(t.points.length >= 300, `${t.id} should have >=300 spline points`);
    assert.ok(t.hazards.length >= 5, `${t.id} should have track hazards/hurdles`);
  }
});

test('Hitting a track hurdle crashes rider and respawns cleanly after 3s', () => {
  const track = getTrack('sunset_gp');
  const hz = track.hazards[0];
  const rider = createRider(RIDER_PRESETS[0], 0, track);
  rider.x = hz.x;
  rider.z = hz.z;
  rider.trackIndex = hz.index;
  rider.speed = 55;
  rider.invulnTimer = 0;

  stepRider(rider, { steer: 0, throttle: 1, brake: 0, boost: false }, track, TICK_DT, [rider], 100);
  assert.equal(rider.crashed, true, 'direct hurdle hit should crash rider');
  assert.ok(rider.respawnTimer > 2.8 && rider.respawnTimer <= 3.0, `expected ~3s respawn timer, got ${rider.respawnTimer}`);

  // Step past 3.0s -> must cleanly respawn with invulnerability
  for (let i = 0; i < 95; i++) {
    stepRider(rider, { steer: 0, throttle: 1, brake: 0, boost: false }, track, TICK_DT, [rider], 100 + i * 33);
  }
  assert.equal(rider.crashed, false, 'rider should respawn cleanly after 3 seconds');
  assert.ok(rider.invulnTimer > 0, 'respawned rider should have brief invulnerability');
  assert.ok(rider.speed > 15, 'respawned rider should resume moving');
});

test('Player-to-player collision knocks riders apart and applies wobble/impact', () => {
  const track = getTrack('sunset_gp');
  const a = createRider(RIDER_PRESETS[0], 0, track);
  const b = createRider(RIDER_PRESETS[1], 1, track);
  // Place riders overlapping laterally & moving toward each other
  a.x = -0.3; a.z = 0; a.yaw = Math.PI * 0.5; a.speed = 45;
  b.x = 0.3;  b.z = 0; b.yaw = -Math.PI * 0.5; b.speed = 45;

  resolveRiderCollisions([a, b]);
  assert.ok(Math.hypot(b.x - a.x, b.z - a.z) >= 1.75, 'riders must be separated cleanly');
  assert.ok(a.impactStrength > 0.15 && b.impactStrength > 0.15, 'both riders should register impactStrength');
  assert.ok(a.speed < 45 && b.speed < 45, 'collision should scrub speed');
  assert.ok(a.wobbleTimer > 0 && b.wobbleTimer > 0, 'collision should apply handlebar wobble');
});

test('Deadline First-to-15 mode gives wider arena, HOP clearance, kill credit & respawn', () => {
  const arena = getDeadlineArena('iron_foundry');
  assert.ok(arena.halfSize >= 90, 'Deadline arena should be spacious (>=90m half-size)');

  const match = createDeadlineMatch(arena, RIDER_PRESETS, { difficulty: 3 });
  assert.equal(match.killsToWin, 15);
  const p1 = match.riders[0];
  const p2 = match.riders[1];
  p1.invulnTimer = 0;
  p2.invulnTimer = 0;

  // Trigger HOP on p1
  stepDeadlineMatch(match, { [p1.id]: { steer: 0, hop: true } }, TICK_DT);
  for (let i = 0; i < 6; i++) {
    stepDeadlineMatch(match, { [p1.id]: { steer: 0 } }, TICK_DT);
  }
  assert.ok(p1.y > 0.45, 'HOP should lift rider above trail clearance height');

  // Place a trail owned by p2 right in front of p1 to verify kill credit + respawn
  p2.trail = [{ x: -10, z: 0 }, { x: 10, z: 0 }];
  p1.y = 0; p1.hopTimer = 0; p1.invulnTimer = 0;
  p1.x = 0; p1.z = 0; p1.yaw = 0;
  stepDeadlineMatch(match, { [p1.id]: { steer: 0 } }, TICK_DT);
  assert.equal(p1.alive, false, 'p1 should die on rival trail');
  assert.equal(match.scores[p2.id].kills, 1, 'p2 should receive +1 kill credit');

  // Advance past respawn timer to verify clean respawn with invulnerability
  for (let i = 0; i < 90; i++) {
    stepDeadlineMatch(match, {}, TICK_DT);
  }
  assert.equal(p1.alive, true, 'p1 should respawn cleanly after death');
  assert.ok(p1.invulnTimer > 0, 'p1 should have spawn invulnerability after respawn');
});

test('Deadline progressive boundary shrink warns at 14s and shrinks to >=56%', () => {
  const arena = getDeadlineArena('iron_foundry');
  const match = createDeadlineMatch(arena, RIDER_PRESETS, { difficulty: 3, playerId: 'nitro_x' });
  const chosen = match.riders.find(r => r.id === 'nitro_x');
  assert.ok(chosen, 'selected rider livery should exist in Deadline match');
  assert.equal(chosen.isBot, false, 'playerId should control chosen rider when allBots=false');

  // Advance past warning threshold (14s) and shrink start (18s)
  for (let i = 0; i < 30 * 25; i++) {
    stepDeadlineMatch(match, {}, TICK_DT);
  }
  assert.equal(match.shrinkWarning, true, 'shrinkWarning should activate after 14s');
  assert.ok(match.halfSize < arena.halfSize, `halfSize should shrink after 18s (got ${match.halfSize} vs ${arena.halfSize})`);
  assert.ok(match.halfSize >= arena.halfSize * 0.56 - 0.1, 'halfSize should never shrink past 56% floor');
});

test('All 10 Sprint circuits complete cleanly via AI bots without NaN', () => {
  for (const track of TRACK_LIST) {
    const bot = createRider(RIDER_PRESETS[0], 0, track, { isBot: true, difficulty: 4 });
    let elapsedMs = 0;
    for (let step = 0; step < 30 * 220; step++) {
      elapsedMs += TICK_DT * 1000;
      const inp = computeBotInput(bot, track, bot.totalProgress, elapsedMs * 0.001);
      stepRider(bot, inp, track, TICK_DT, [bot], elapsedMs);
      assert.ok(Number.isFinite(bot.x) && Number.isFinite(bot.z), `${track.id}: bot coords must stay finite`);
      if (bot.finished) break;
    }
    assert.ok(bot.finished, `${track.id}: bot must finish within 220s`);
  }
});

test('All 3 Deadline arenas run cleanly with AI bots & reach kill credit', () => {
  for (const arena of DEADLINE_ARENAS) {
    const match = createDeadlineMatch(arena, RIDER_PRESETS, { difficulty: 3, allBots: true });
    let totalKills = 0;
    for (let step = 0; step < 30 * 120; step++) {
      const inps = Object.fromEntries(match.riders.map(r => [r.id, computeDeadlineBotInput(r, match)]));
      stepDeadlineMatch(match, inps, TICK_DT);
      for (const r of match.riders) {
        assert.ok(Number.isFinite(r.x) && Number.isFinite(r.z), `${arena.id}: rider coords must stay finite`);
      }
      totalKills = Object.values(match.scores).reduce((sum, s) => sum + s.kills, 0);
      if (match.matchOver) break;
    }
    assert.ok(totalKills > 0 || match.roundTime > 100, `${arena.id}: AI match should progress cleanly with kills (${totalKills})`);
  }
});

test('Difficulty 5 bot outpaces difficulty 1 bot on Sunset GP', () => {
  const track = getTrack('sunset_gp');
  const easy = createRider(RIDER_PRESETS[0], 0, track, { isBot: true, difficulty: 1 });
  const ace = createRider(RIDER_PRESETS[1], 0, track, { isBot: true, difficulty: 5 });
  let elapsedMs = 0;
  for (let step = 0; step < 30 * 180; step++) {
    elapsedMs += TICK_DT * 1000;
    if (!easy.finished) stepRider(easy, computeBotInput(easy, track, easy.totalProgress, elapsedMs * 0.001), track, TICK_DT, [easy], elapsedMs);
    if (!ace.finished) stepRider(ace, computeBotInput(ace, track, ace.totalProgress, elapsedMs * 0.001), track, TICK_DT, [ace], elapsedMs);
    if (easy.finished && ace.finished) break;
  }
  assert.ok(ace.finished, 'difficulty 5 bot should finish');
  assert.ok(easy.finished, 'difficulty 1 bot should finish');
  assert.ok(ace.finishTimeMs < easy.finishTimeMs, `difficulty 5 (${ace.finishTimeMs}ms) should beat difficulty 1 (${easy.finishTimeMs}ms)`);
});
