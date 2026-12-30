export const TICK_RATE = 30;
export const TICK_DT = 1 / TICK_RATE;
export const SNAPSHOT_RATE = 15;

export const LAPS_DEFAULT = 2;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Visual scale: 1 m/s -> 3.6 km/h (shows ~248 KM/H at cruising race lean like reference)
export const SPEED_TO_KMH = 3.6;

export const PHYSICS = {
  MAX_SPEED: 74.0,          // ~266 km/h nominal top speed
  BOOST_BONUS_SPEED: 13.0,  // ~313 km/h when drift-boosting
  NITRO_BONUS_SPEED: 20.0,  // ~338 km/h when firing NITRO
  SLIPSTREAM_BONUS: 9.0,
  ACCEL_RATE: 32.0,
  BRAKE_RATE: 46.0,
  COAST_DRAG: 8.5,
  GRAVEL_DRAG: 28.0,
  GRAVEL_SPEED_RATIO: 0.62,
  WALL_BOUNCE_RATIO: 0.78,

  // Dedicated Nitro system — deliberate, earned bursts that last ~4.2s
  NITRO_MAX: 100,
  NITRO_DRAIN_RATE: 24.0,
  NITRO_MIN_TO_FIRE: 20.0,
  NITRO_LEANS_RECHARGE: 9.0,
  NITRO_DRAFT_RECHARGE: 12.0,
  NITRO_PASSIVE_RECHARGE: 0.8,
  NITRO_PAD_REFILL: 35.0,

  MAX_LEAN: 0.84,           // ~48 degrees
  LEAN_RESPONSE: 4.4,       // weightier MotoGP 07/09 bike transfer feel
  LEAN_RETURN: 4.0,
  TURN_RATE_BASE: 1.58,     // smoother long-corner sweeping arcs
  TURN_RATE_LOW_SPEED: 2.25,

  // Drift-exit boost — steady apex charge, ~2.8s clean burn
  DRIFT_CHARGE_SPEED_MIN: 36.0,
  DRIFT_CHARGE_LEAN_MIN: 0.34,
  DRIFT_CHARGE_RATE: 0.22,
  BOOST_MIN_TO_FIRE: 0.30,
  BOOST_DRAIN_RATE: 0.36,

  // Spark visual threshold
  SPARK_LEAN_MIN: 0.42,
  SPARK_SPEED_MIN: 32.0,

  // Slipstream cone behind rival
  SLIPSTREAM_DIST: 28.0,
  SLIPSTREAM_HALF_ANGLE: 0.28,
  SLIPSTREAM_CHARGE_RATE: 1.4,
};

// Matches our Visual North Star reference — Cyan, Blaze Orange, Emerald Green, Magenta
export const RIDER_PRESETS = [
  {
    id: 'bey_boy',
    name: 'BEY_BOY',
    number: '42',
    color: '#00E5FF',
    primary: '#0EA5E9',
    secondary: '#172554',
    accent: '#38BDF8',
    helmet: '#00D4F5',
    suit: '#0E7490',
    suitTrim: '#1E293B',
    dotColor: '#00E5FF',
  },
  {
    id: 'nitro_x',
    name: 'NITRO_X',
    number: '07',
    color: '#FF5722',
    primary: '#F97316',
    secondary: '#27272A',
    accent: '#FDBA74',
    helmet: '#FF5722',
    suit: '#EA580C',
    suitTrim: '#1C1917',
    dotColor: '#FF5722',
  },
  {
    id: 'jump_king',
    name: 'JUMP_KING',
    number: '19',
    color: '#22C55E',
    primary: '#16A34A',
    secondary: '#14532D',
    accent: '#86EFAC',
    helmet: '#22C55E',
    suit: '#15803D',
    suitTrim: '#14261C',
    dotColor: '#22C55E',
  },
  {
    id: 'mag_rider',
    name: 'MAG_RIDER',
    number: '88',
    color: '#E879F9',
    primary: '#C026D3',
    secondary: '#3B0764',
    accent: '#F5D0FE',
    helmet: '#E879F9',
    suit: '#A21CAF',
    suitTrim: '#23112E',
    dotColor: '#E879F9',
  },
];

export const BOT_DIFFICULTY_DEFAULT = 3;
export const BOT_DIFFICULTIES = {
  1: { label: '1 · Recruit', pace: 0.78, mistake: 0.20, boostThreshold: 0.90, deadlineAvoid: 0.62, hopChance: 0.18 },
  2: { label: '2 · Casual',  pace: 0.85, mistake: 0.13, boostThreshold: 0.76, deadlineAvoid: 0.74, hopChance: 0.34 },
  3: { label: '3 · Trooper', pace: 0.91, mistake: 0.08, boostThreshold: 0.62, deadlineAvoid: 0.84, hopChance: 0.52 },
  4: { label: '4 · Veteran', pace: 0.96, mistake: 0.04, boostThreshold: 0.50, deadlineAvoid: 0.92, hopChance: 0.70 },
  5: { label: '5 · Ace',     pace: 1.02, mistake: 0.015, boostThreshold: 0.38, deadlineAvoid: 0.97, hopChance: 0.86 },
};

export const DEADLINE_CONFIG = {
  KILLS_TO_WIN: 15,       // First rider to 15 kills wins (GTA-style Deadline Deathmatch)
  RESPAWN_TIME: 2.2,      // seconds before exploding rider respawns
  SPAWN_INVULN_TIME: 2.0, // ghost/invulnerable grace window on respawn
  ARENA_HALF_SIZE: 96,    // Spacious open arena (192m x 192m!)
  BASE_SPEED: 35.0,
  BOOST_SPEED: 56.0,
  BOOST_DURATION: 1.9,
  BOOST_COOLDOWN: 5.5,
  ZONED_SPEED: 26.0,
  ZONED_DURATION: 1.6,
  ZONED_COOLDOWN: 7.5,
  TURN_RATE: 3.1,
  ZONED_TURN_MULT: 1.75,
  HOP_DURATION: 0.72,
  HOP_HEIGHT: 2.6,
  HOP_CLEARANCE_Y: 0.45,
  HOP_COOLDOWN: 4.5,
  TRAIL_SAMPLE_DIST: 0.9,
  TRAIL_LIFETIME: 2.8,    // seconds before tail segment disappears cleanly
  TRAIL_REAR_OFFSET: 1.18,// emit behind rear tire (never from bike center)
  SELF_GRACE_POINTS: 5,   // ignore newest points behind rear wheel
  HIT_RADIUS: 0.72,
  MAX_TRAIL_POINTS: 85,   // shorter, crisper GTA Deadline trail length
};

export function normalizeAngle(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}
