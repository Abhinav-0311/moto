import { BOT_DIFFICULTIES, BOT_DIFFICULTY_DEFAULT, PHYSICS, RIDER_PRESETS, SPEED_TO_KMH, TICK_DT } from '../shared/constants.js';
import { DEADLINE_ARENAS, TRACK_LIST, getDeadlineArena, getTrack } from '../shared/tracks.js';
import { createRider, resolveRiderCollisions, stepRider, updateStandings } from '../shared/physics.js';
import { computeBotInput } from '../shared/botAI.js';
import { computeDeadlineBotInput, createDeadlineMatch, resetDeadlineRound, stepDeadlineMatch } from '../shared/deadline.js';
import { MotoRenderer } from './renderer.js';
import { MotoAudio } from './audio.js';
import { preloadAllBikes } from './bikeBuilder.js';

const params = new URLSearchParams(window.location.search);
const autoDemo = params.get('demo') === '1';
const initialMode = params.get('mode') === 'deadline' ? 'deadline' : 'sprint';
const initialTrackId = params.get('track') || 'sunset_gp';
const initialArenaId = params.get('arena') || 'iron_foundry';

// DOM references
const canvas = document.getElementById('game-canvas');
const minimapCanvas = document.getElementById('minimap');
const minimapCtx = minimapCanvas.getContext('2d');
const btnBrandHome = document.getElementById('btn-brand-home');
const topModeBadge = document.getElementById('top-mode-badge');
const topMapPill = document.getElementById('top-map-pill');
const btnPause = document.getElementById('btn-pause');
const btnLobby = document.getElementById('btn-lobby');
const btnCam = document.getElementById('btn-cam');
const btnAudio = document.getElementById('btn-audio');
const hudLayer = document.getElementById('hud-layer');
const standingsList = document.getElementById('standings-list');
const raceHeader = document.getElementById('race-header');
const hudLap = document.getElementById('hud-lap');
const hudTime = document.getElementById('hud-time');
const speedoCard = document.getElementById('speedo-card');
const hudSpeed = document.getElementById('hud-speed');
const boostSegmentsWrap = document.getElementById('boost-segments');
const boostSegments = Array.from(document.querySelectorAll('#boost-segments span'));
const nitroSegments = Array.from(document.querySelectorAll('#nitro-segments span'));
const speedBlur = document.getElementById('speed-blur');
const nitroVignette = document.getElementById('nitro-vignette');
const impactFlash = document.getElementById('impact-flash');
const deadlineDock = document.getElementById('deadline-dock');
const controlsHint = document.getElementById('controls-hint');
const statusToast = document.getElementById('status-toast');
const driftKeyBadge = document.getElementById('drift-key-badge');
const countdownHud = document.getElementById('countdown-hud');
const countdownNum = document.getElementById('countdown-num');
const startLights = Array.from(document.querySelectorAll('#start-lights span'));
const posPop = document.getElementById('pos-pop');
const riderLabel = document.getElementById('rider-label');
const riderPillsWrap = document.getElementById('rider-pills');
const lobbyOverlay = document.getElementById('lobby-overlay');
const pauseOverlay = document.getElementById('pause-overlay');
const rotateOverlay = document.getElementById('rotate-overlay');
const btnRotateLobby = document.getElementById('btn-rotate-lobby');
const volSlider = document.getElementById('vol-slider');
const volLabel = document.getElementById('vol-label');
const wobbleLabel = document.getElementById('wobble-label');
const wobblePills = Array.from(document.querySelectorAll('#wobble-pills button'));
const btnResume = document.getElementById('btn-resume');
const btnPauseRestart = document.getElementById('btn-pause-restart');
const btnPauseLobby = document.getElementById('btn-pause-lobby');
const btnNextTrack = document.getElementById('btn-next-track');
const tabSprint = document.getElementById('tab-sprint');
const tabDeadline = document.getElementById('tab-deadline');
const modeRule = document.getElementById('mode-rule');
const heroSvg = document.getElementById('hero-svg');
const heroBadge = document.getElementById('hero-badge');
const heroTitle = document.getElementById('hero-title');
const heroVibe = document.getElementById('hero-vibe');
const heroSig = document.getElementById('hero-sig');
const diffLabel = document.getElementById('diff-label');
const diffPills = Array.from(document.querySelectorAll('#diff-pills button'));
const selectorTitle = document.getElementById('selector-title');
const selectorMeta = document.getElementById('selector-meta');
const mapGrid = document.getElementById('map-grid');
const btnPlay = document.getElementById('btn-play');
const btnDemo = document.getElementById('btn-demo');
const finishOverlay = document.getElementById('finish-overlay');
const finishEyebrow = document.getElementById('finish-eyebrow');
const finishTitle = document.getElementById('finish-title');
const finishStats = document.getElementById('finish-stats');
const finishTable = document.getElementById('finish-table');
const btnRestart = document.getElementById('btn-restart');
const btnFinishLobby = document.getElementById('btn-finish-lobby');
const recStatsEl = document.getElementById('rec-stats');

// Touch Controls DOM
const touchControlsEl = document.getElementById('touch-controls');
const touchSprintActions = document.getElementById('touch-sprint-actions');
const touchDeadlineActions = document.getElementById('touch-deadline-actions');
const touchDriftBtn = document.querySelector('[data-action="drift"]');
const touchDriftState = document.getElementById('touch-drift-state');
const touchNitroState = document.getElementById('touch-nitro-state');
const touchHopBtn = document.querySelector('[data-action="hop"]');
const touchHopState = document.getElementById('touch-hop-state');
const touchDboostBtn = document.querySelector('[data-action="dboost"]');
const touchDboostState = document.getElementById('touch-dboost-state');
const touchZonedBtn = document.querySelector('[data-action="zoned"]');
const touchZonedState = document.getElementById('touch-zoned-state');

// Boot Loader & Error Recovery DOM
const bootLoader = document.getElementById('boot-loader');
const bootStage = document.getElementById('boot-stage');
const bootProgressWrap = document.getElementById('boot-progress-wrap');
const bootFill = document.getElementById('boot-fill');
const bootPct = document.getElementById('boot-pct');
const bootError = document.getElementById('boot-error');
const bootErrorMsg = document.getElementById('boot-error-msg');
const btnBootRetry = document.getElementById('btn-boot-retry');
const btnBootReload = document.getElementById('btn-boot-reload');

// Local Session Record (preserves legacy motogp_session_stats_v1 on upgrade!)
const STATS_KEY = 'moto_session_stats_v1';
const LEGACY_STATS_KEY = 'motogp_session_stats_v1';
function loadStats() {
  try {
    const cur = localStorage.getItem(STATS_KEY);
    if (cur) return JSON.parse(cur);
    const legacy = localStorage.getItem(LEGACY_STATS_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      localStorage.setItem(STATS_KEY, JSON.stringify(parsed));
      return parsed;
    }
  } catch {}
  return { matches: 0, wins: 0, kills: 0, streak: 0 };
}
let sessionStats = loadStats();
function saveStats() {
  try { localStorage.setItem(STATS_KEY, JSON.stringify(sessionStats)); } catch {}
  if (recStatsEl) {
    recStatsEl.textContent = `Matches: ${sessionStats.matches} · Wins: ${sessionStats.wins} · Kills: ${sessionStats.kills} · Streak: ${sessionStats.streak}`;
  }
}
saveStats();

// Runtime state
let lastLapSeen = 1;
let wasNitro = false;
let hitstopTimer = 0;
let slowMoTimer = 0;
let crashCooldown = 0;
let impactFlashAlpha = 0;
let selectedRiderId = 'bey_boy';
let countdownTimer = 0;
let countdownLastNum = 4;
let openingTipTimer = 0;
let lastPlaceSeen = 3;
let posPopTimer = 0;
let isPaused = false;
let rotatePaused = false;
let wobbleMode = 'off';
let selectedMode = initialMode;
let selectedTrackId = initialTrackId;
let selectedArenaId = initialArenaId;
let botDifficulty = BOT_DIFFICULTY_DEFAULT;
let screenState = 'lobby'; // 'lobby' | 'playing' | 'demo' | 'finished'

let activeTrack = getTrack(selectedTrackId);
let activeArena = getDeadlineArena(selectedArenaId);
let renderer = null;
const audio = new MotoAudio();

let sprintRiders = [];
let playerRider = null;
let deadlineMatch = null;
let elapsedMs = 0;
let accumulator = 0;
let lastFrameTime = performance.now();
let rafId = null;

const isTouchDevice = () =>
  window.matchMedia('(pointer: coarse)').matches ||
  window.matchMedia('(hover: none)').matches ||
  (navigator.maxTouchPoints > 0 && window.innerWidth <= 1024);

const isPortraitPhone = () =>
  isTouchDevice() && window.innerHeight > window.innerWidth && window.innerWidth <= 760;

// Reliable Multi-Touch Pointer Map + Keyboard Set
const keys = new Set();
const activePointers = new Map(); // pointerId -> action string
const touchActions = new Set();   // active action names

function syncTouchClasses() {
  const showTouch = isTouchDevice() && screenState === 'playing' && !isPaused && !rotatePaused;
  touchControlsEl.classList.toggle('hidden', !showTouch);
  document.body.classList.toggle('touch-play', showTouch);
  const isDeadline = selectedMode === 'deadline';
  touchSprintActions.classList.toggle('hidden', isDeadline);
  touchDeadlineActions.classList.toggle('hidden', !isDeadline);
}

function clearHeldInputs() {
  keys.clear();
  activePointers.clear();
  touchActions.clear();
  touchControlsEl.querySelectorAll('.touch-btn.pressed').forEach(b => b.classList.remove('pressed'));
}

function rebuildTouchActions() {
  touchActions.clear();
  for (const act of activePointers.values()) touchActions.add(act);
  touchControlsEl.querySelectorAll('.touch-btn').forEach(b => {
    b.classList.toggle('pressed', touchActions.has(b.dataset.action));
  });
}

function checkOrientationGate() {
  const shouldGate = screenState === 'playing' && isPortraitPhone();
  if (shouldGate && !rotatePaused) {
    rotatePaused = true;
    rotateOverlay.classList.remove('hidden');
    clearHeldInputs();
    audio.silenceEngine();
  } else if (!shouldGate && rotatePaused) {
    rotatePaused = false;
    rotateOverlay.classList.add('hidden');
    lastFrameTime = performance.now();
    if (renderer) renderer.resize();
  }
  syncTouchClasses();
}

function triggerCrashJuice(strength = 0.7) {
  if (crashCooldown > 0 || screenState !== 'playing') return;
  const s = Math.max(0.3, Math.min(1, strength));
  hitstopTimer = 0.042 + s * 0.028;
  slowMoTimer = 0.22 + s * 0.16;
  crashCooldown = 1.25;
  impactFlashAlpha = 0.45 + s * 0.5;
}

function setPaused(next) {
  if (screenState !== 'playing') return;
  isPaused = Boolean(next);
  pauseOverlay.classList.toggle('hidden', !isPaused);
  if (isPaused) {
    audio.silenceEngine();
    clearHeldInputs();
    if (btnResume) btnResume.focus();
  } else {
    lastFrameTime = performance.now();
  }
  syncTouchClasses();
}

function setBootProgress(pct, label) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (bootFill) bootFill.style.width = `${clamped}%`;
  if (bootPct) bootPct.textContent = `${clamped}%`;
  if (bootStage && label) bootStage.textContent = label;
}

function showBootError(message) {
  if (bootProgressWrap) bootProgressWrap.classList.add('hidden');
  if (bootStage) bootStage.textContent = 'Startup error';
  if (bootErrorMsg) bootErrorMsg.textContent = message;
  if (bootError) bootError.classList.remove('hidden');
  if (bootLoader) bootLoader.classList.remove('done');
}

// ---- SVG Mini-Loop Helper ----
function trackPointsToSvgPath(track, w, h, pad = 12) {
  const sx = (w - pad * 2) / (track.maxX - track.minX || 1);
  const sz = (h - pad * 2) / (track.maxZ - track.minZ || 1);
  const sc = Math.min(sx, sz);
  const cx = (track.minX + track.maxX) * 0.5;
  const cz = (track.minZ + track.maxZ) * 0.5;
  return track.points
    .filter((_, i) => i % 4 === 0)
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${(w * 0.5 + (p.x - cx) * sc).toFixed(1)},${(h * 0.5 + (p.z - cz) * sc).toFixed(1)}`)
    .join(' ') + ' Z';
}

function renderArenaSvg(arena, w, h) {
  const s = Math.min(w, h) * 0.66;
  const x = (w - s) * 0.5;
  const y = (h - s) * 0.5;
  const pillars = (arena.pillars || []).map(p => {
    const px = w * 0.5 + (p.x / arena.halfSize) * (s * 0.5);
    const py = h * 0.5 + (p.z / arena.halfSize) * (s * 0.5);
    return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${(p.r / arena.halfSize * s * 0.55).toFixed(1)}" fill="${arena.accent}" opacity="0.72"/>`;
  }).join('');
  return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${s.toFixed(1)}" height="${s.toFixed(1)}" rx="6" fill="rgba(17,18,21,0.45)" stroke="${arena.accent}" stroke-width="3"/>${pillars}`;
}

function refreshLobbyUI() {
  const isDeadline = selectedMode === 'deadline';
  tabSprint.classList.toggle('active', !isDeadline);
  tabSprint.setAttribute('aria-selected', String(!isDeadline));
  tabDeadline.classList.toggle('active', isDeadline);
  tabDeadline.setAttribute('aria-selected', String(isDeadline));
  tabDeadline.classList.toggle('deadline-tab', isDeadline);

  if (modeRule) {
    modeRule.textContent = isDeadline
      ? 'Cut rival bikes off with your neon trail. First rider to 15 kills wins.'
      : 'Lean through corners to charge Drift Boost, burn Nitro on straights, and dodge hazards.';
  }

  const dInfo = BOT_DIFFICULTIES[botDifficulty] || BOT_DIFFICULTIES[3];
  diffLabel.textContent = dInfo.label;
  diffPills.forEach(b => b.classList.toggle('active', Number(b.dataset.diff) === botDifficulty));

  const chosenPreset = RIDER_PRESETS.find(p => p.id === selectedRiderId) || RIDER_PRESETS[0];
  if (riderLabel) riderLabel.textContent = chosenPreset.name;
  if (riderPillsWrap) {
    riderPillsWrap.innerHTML = RIDER_PRESETS.map(p => `
      <button type="button" class="rider-pill ${p.id === selectedRiderId ? 'active' : ''}" data-rider="${p.id}" style="--rcol:${p.color}">
        <span class="rider-swatch" style="background:${p.color}"></span>
        <span>${p.name.split('_')[0]}</span>
      </button>
    `).join('');
    riderPillsWrap.querySelectorAll('[data-rider]').forEach(btn => {
      btn.addEventListener('click', () => {
        audio.unlock();
        audio.playCue('uiTick');
        selectedRiderId = btn.dataset.rider;
        refreshLobbyUI();
      });
    });
  }

  if (isDeadline) {
    activeArena = getDeadlineArena(selectedArenaId);
    heroSvg.innerHTML = renderArenaSvg(activeArena, 260, 150);
    heroBadge.textContent = `${activeArena.num} · DEADLINE`;
    heroTitle.textContent = activeArena.name;
    heroVibe.textContent = activeArena.vibe;
    heroSig.textContent = activeArena.twist;
    selectorTitle.textContent = '3 DEADLINE ARENAS';
    selectorMeta.textContent = 'FIRST TO 15 KILLS · SOLO VS BOTS';
    btnPlay.textContent = 'PLAY DEADLINE →';
    if (btnNextTrack) btnNextTrack.textContent = 'NEXT ARENA';
    mapGrid.classList.add('arena-mode');
    mapGrid.innerHTML = DEADLINE_ARENAS.map(a => `
      <button type="button" class="map-card ${a.id === selectedArenaId ? 'selected' : ''}" data-arena="${a.id}">
        <div class="map-thumb"><svg viewBox="0 0 66 44">${renderArenaSvg(a, 66, 44)}</svg></div>
        <div class="map-info">
          <div class="map-name-row"><span class="map-num">${a.num}</span><span class="map-name">${a.name}</span></div>
          <div class="map-sub">${a.twist}</div>
        </div>
      </button>
    `).join('');
    mapGrid.querySelectorAll('[data-arena]').forEach(btn => {
      btn.addEventListener('click', () => {
        selectedArenaId = btn.dataset.arena;
        refreshLobbyUI();
      });
    });
  } else {
    activeTrack = getTrack(selectedTrackId);
    const stroke = activeTrack.theme?.curbA || '#FF5722';
    heroSvg.innerHTML = `<path d="${trackPointsToSvgPath(activeTrack, 260, 150, 20)}" fill="none" stroke="rgba(17,18,21,0.72)" stroke-width="13" stroke-linejoin="round"/><path d="${trackPointsToSvgPath(activeTrack, 260, 150, 20)}" fill="none" stroke="${stroke}" stroke-width="4" stroke-linejoin="round"/>`;
    heroBadge.textContent = `${activeTrack.num} · SPRINT`;
    heroTitle.textContent = activeTrack.name;
    heroVibe.textContent = activeTrack.vibe;
    heroSig.textContent = activeTrack.signature;
    selectorTitle.textContent = 'ALL 10 SPRINT CIRCUITS';
    selectorMeta.textContent = '2 LAPS · SOLO VS BOTS';
    btnPlay.textContent = 'RACE NOW →';
    if (btnNextTrack) btnNextTrack.textContent = 'NEXT TRACK';
    mapGrid.classList.remove('arena-mode');
    mapGrid.innerHTML = TRACK_LIST.map(t => `
      <button type="button" class="map-card ${t.id === selectedTrackId ? 'selected' : ''}" data-track="${t.id}">
        <div class="map-thumb" style="background:linear-gradient(135deg, ${t.theme?.zenith || '#232834'}55, ${t.theme?.horizon || '#1a1d24'}33)"><svg viewBox="0 0 66 44"><path d="${trackPointsToSvgPath(t, 66, 44, 6)}" fill="none" stroke="${t.theme?.curbA || '#FF5722'}" stroke-width="2.5"/></svg></div>
        <div class="map-info">
          <div class="map-name-row">
            <span class="map-num">${t.num}</span>
            <span class="map-name">${t.name}</span>
            ${t.dualMode ? '<span class="dual-tag">DUAL</span>' : ''}
          </div>
          <div class="map-sub">${t.vibe}</div>
        </div>
      </button>
    `).join('');
    mapGrid.querySelectorAll('[data-track]').forEach(btn => {
      btn.addEventListener('click', () => {
        selectedTrackId = btn.dataset.track;
        activeTrack = getTrack(selectedTrackId);
        refreshLobbyUI();
      });
    });
  }

  topModeBadge.textContent = isDeadline ? 'DEADLINE' : 'SPRINT';
  topModeBadge.classList.toggle('deadline', isDeadline);
  topMapPill.textContent = (isDeadline ? activeArena.name : activeTrack.name).toUpperCase();
}

function showLobby() {
  screenState = 'lobby';
  isPaused = false;
  rotatePaused = false;
  countdownTimer = 0;
  clearHeldInputs();
  if (countdownHud) countdownHud.classList.add('hidden');
  if (pauseOverlay) pauseOverlay.classList.add('hidden');
  if (rotateOverlay) rotateOverlay.classList.add('hidden');
  if (posPop) posPop.classList.add('hidden');
  audio.silenceEngine();
  lobbyOverlay.classList.remove('hidden');
  hudLayer.classList.add('hidden');
  finishOverlay.classList.add('hidden');
  btnLobby.classList.add('hidden');
  btnPause.classList.add('hidden');
  nitroVignette.classList.remove('active');
  speedBlur.style.opacity = '0';
  syncTouchClasses();
  refreshLobbyUI();

  if (renderer) {
    activeTrack = getTrack(selectedTrackId);
    renderer.loadTrack(activeTrack);
    initSprintRiders(true);
  }
}

function initSprintRiders(allBots) {
  elapsedMs = 0;
  accumulator = 0;
  lastLapSeen = 1;
  wasNitro = false;
  const gridOrder = [RIDER_PRESETS[1], RIDER_PRESETS[2], RIDER_PRESETS[0], RIDER_PRESETS[3]];
  sprintRiders = gridOrder.map((preset, idx) =>
    createRider(preset, idx, activeTrack, {
      isBot: allBots || preset.id !== selectedRiderId,
      difficulty: botDifficulty,
    })
  );
  for (const r of sprintRiders) r.speed = allBots ? 54 : 0;
  playerRider = sprintRiders.find(r => r.id === selectedRiderId) || sprintRiders[0];
  lastPlaceSeen = playerRider.place || 3;
  updateStandings(sprintRiders);
  if (renderer) renderer.snapCameraTo(playerRider);
}

function startSession(nextState = 'playing') {
  if (!renderer) return;
  clearHeldInputs();
  screenState = nextState;
  isPaused = false;
  rotatePaused = false;
  hitstopTimer = 0;
  slowMoTimer = 0;
  impactFlashAlpha = 0;
  if (pauseOverlay) pauseOverlay.classList.add('hidden');
  if (rotateOverlay) rotateOverlay.classList.add('hidden');
  if (posPop) posPop.classList.add('hidden');
  lobbyOverlay.classList.add('hidden');
  finishOverlay.classList.add('hidden');
  hudLayer.classList.remove('hidden');
  btnLobby.classList.remove('hidden');
  btnPause.classList.toggle('hidden', nextState !== 'playing');

  const isDeadline = selectedMode === 'deadline';
  speedoCard.classList.toggle('hidden', isDeadline);
  deadlineDock.classList.toggle('hidden', !isDeadline);
  topModeBadge.textContent = isDeadline ? 'DEADLINE' : 'SPRINT';
  topModeBadge.classList.toggle('deadline', isDeadline);
  if (btnNextTrack) btnNextTrack.textContent = isDeadline ? 'NEXT ARENA' : 'NEXT TRACK';

  if (isDeadline) {
    activeArena = getDeadlineArena(selectedArenaId);
    topMapPill.textContent = activeArena.name.toUpperCase();
    controlsHint.textContent = 'A/D STEER · Q HOP · E BOOST · R ZONED · P PAUSE · C CAM';
    renderer.loadDeadlineArena(activeArena);
    deadlineMatch = createDeadlineMatch(activeArena, RIDER_PRESETS, {
      difficulty: botDifficulty,
      allBots: nextState === 'demo',
      playerId: selectedRiderId,
    });
    for (const r of deadlineMatch.riders) {
      r.isBot = nextState === 'demo' || r.id !== selectedRiderId;
    }
    playerRider = deadlineMatch.riders.find(r => r.id === selectedRiderId) || deadlineMatch.riders[0];
    if (nextState === 'demo') {
      for (let i = 0; i < 48; i++) {
        const inps = Object.fromEntries(deadlineMatch.riders.map(r => [r.id, computeDeadlineBotInput(r, deadlineMatch)]));
        stepDeadlineMatch(deadlineMatch, inps, TICK_DT);
        if (deadlineMatch.roundOver) {
          resetDeadlineRound(deadlineMatch, RIDER_PRESETS);
          deadlineMatch.scores = Object.fromEntries(RIDER_PRESETS.map(p => [p.id, { kills: 0, deaths: 0, streak: 0 }]));
        }
      }
      playerRider = deadlineMatch.riders.find(r => r.id === selectedRiderId) || deadlineMatch.riders[0];
    }
    countdownTimer = 0;
    if (countdownHud) countdownHud.classList.add('hidden');
    renderer.camInitialized = false;
  } else {
    activeTrack = getTrack(selectedTrackId);
    topMapPill.textContent = activeTrack.name.toUpperCase();
    controlsHint.textContent = 'A/D STEER · S BRAKE · SPACE DRIFT BOOST · SHIFT NITRO · P PAUSE';
    renderer.loadTrack(activeTrack);
    initSprintRiders(nextState === 'demo');
    if (nextState === 'demo') {
      countdownTimer = 0;
      openingTipTimer = 0;
      if (countdownHud) countdownHud.classList.add('hidden');
      for (let s = 0; s < 128; s++) {
        elapsedMs += TICK_DT * 1000;
        const leaderProg = Math.max(...sprintRiders.map(x => x.totalProgress));
        for (const r of sprintRiders) {
          stepRider(r, computeBotInput(r, activeTrack, leaderProg, elapsedMs * 0.001), activeTrack, TICK_DT, sprintRiders, elapsedMs);
        }
        resolveRiderCollisions(sprintRiders);
        updateStandings(sprintRiders);
      }
      renderer.snapCameraTo(playerRider);
    } else {
      countdownTimer = 2.6;
      countdownLastNum = 4;
      openingTipTimer = 0;
      if (countdownHud) countdownHud.classList.remove('hidden');
      startLights.forEach(l => l.classList.remove('red', 'green'));
      if (countdownNum) countdownNum.textContent = '3';
    }
  }
  lastFrameTime = performance.now();
  checkOrientationGate();
  updateHUD();
}

function getSprintInput() {
  let steer = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft') || touchActions.has('left')) steer -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight') || touchActions.has('right')) steer += 1;
  const braking = keys.has('KeyS') || keys.has('ArrowDown') || touchActions.has('brake');
  const throttle = braking ? 0 : (isTouchDevice() || keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
  const boost = keys.has('Space') || touchActions.has('drift');
  const nitro = keys.has('KeyN') || keys.has('ShiftLeft') || keys.has('ShiftRight') || touchActions.has('nitro');
  return { steer, throttle, brake: braking ? 1 : 0, boost, nitro };
}

function getDeadlineInput() {
  let steer = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft') || touchActions.has('left')) steer -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight') || touchActions.has('right')) steer += 1;
  return {
    steer,
    hop: keys.has('KeyQ') || touchActions.has('hop'),
    boost: keys.has('KeyE') || keys.has('Space') || touchActions.has('dboost'),
    zoned: keys.has('KeyR') || touchActions.has('zoned'),
  };
}

function formatTime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')}`;
}

function updatePowerUpRow(elId, activeTimer, cooldown, touchBtn, touchStateEl) {
  const el = document.getElementById(elId);
  const state = el.querySelector('.pw-state');
  const isActive = activeTimer > 0;
  const isCooling = !isActive && cooldown > 0;
  const label = isActive ? `${activeTimer.toFixed(1)}s` : isCooling ? `${cooldown.toFixed(1)}s` : 'READY';
  el.classList.toggle('active', isActive);
  el.classList.toggle('cooling', isCooling);
  state.textContent = label;
  if (touchBtn) {
    touchBtn.classList.toggle('active', isActive);
    touchBtn.classList.toggle('cooling', isCooling);
  }
  if (touchStateEl) touchStateEl.textContent = label;
}

function updateHUD() {
  if (selectedMode === 'deadline' && deadlineMatch) {
    const sorted = [...deadlineMatch.riders].sort(
      (a, b) => deadlineMatch.scores[b.id].kills - deadlineMatch.scores[a.id].kills
    );
    standingsList.innerHTML = sorted.map((r, i) => {
      const sc = deadlineMatch.scores[r.id];
      const isMe = r.id === playerRider?.id;
      return `<li class="${isMe ? 'is-player' : ''} ${!r.alive ? 'is-dead' : ''}">
        <span class="st-pos">#${i + 1}</span>
        <span class="st-dot" style="background:${r.color}; box-shadow:0 0 7px ${r.color}"></span>
        <span class="st-name">${r.name}</span>
        <span class="st-meta">${sc.kills}/${deadlineMatch.killsToWin}K</span>
      </li>`;
    }).join('');
    const myKills = playerRider ? deadlineMatch.scores[playerRider.id].kills : 0;
    hudLap.textContent = `FIRST TO ${deadlineMatch.killsToWin} · ${myKills}K`;
    hudTime.textContent = formatTime(deadlineMatch.roundTime * 1000);
    if (playerRider) {
      updatePowerUpRow('pw-hop', playerRider.hopTimer, playerRider.hopCooldown, touchHopBtn, touchHopState);
      updatePowerUpRow('pw-boost', playerRider.boostTimer, playerRider.boostCooldown, touchDboostBtn, touchDboostState);
      updatePowerUpRow('pw-zoned', playerRider.zonedTimer, playerRider.zonedCooldown, touchZonedBtn, touchZonedState);
      nitroVignette.classList.toggle('active', playerRider.zonedTimer > 0);
      speedBlur.style.opacity = playerRider.isBoosting ? '0.68' : '0';
      speedBlur.classList.toggle('nitro', playerRider.isBoosting);
    }
    if (playerRider && !playerRider.alive) {
      statusToast.textContent = `RESPAWNING IN ${playerRider.respawnTimer.toFixed(1)}s`;
      statusToast.style.background = 'rgba(220, 38, 38, 0.94)';
      statusToast.classList.remove('hidden');
    } else if (deadlineMatch.lastKillTimer > 0 && deadlineMatch.lastKillText) {
      statusToast.textContent = deadlineMatch.lastKillText;
      statusToast.style.background = 'rgba(255, 87, 34, 0.94)';
      statusToast.classList.remove('hidden');
    } else if (deadlineMatch.shrinkWarning) {
      statusToast.textContent = 'BOUNDARY SHRINKING';
      statusToast.style.background = 'rgba(220, 38, 38, 0.88)';
      statusToast.classList.remove('hidden');
    } else {
      statusToast.classList.add('hidden');
    }
    drawDeadlineMinimap();
    return;
  }

  if (!playerRider) return;
  const sorted = updateStandings(sprintRiders);
  standingsList.innerHTML = sorted.slice(0, 4).map((r, i) => {
    const suffix = i === 0 ? 'st' : i === 1 ? 'nd' : i === 2 ? 'rd' : 'th';
    return `<li class="${r.id === playerRider.id ? 'is-player' : ''}">
      <span class="st-pos">${i + 1}${suffix}</span>
      <span class="st-dot" style="background:${r.color}; box-shadow:0 0 7px ${r.color}"></span>
      <span class="st-name">${r.name}</span>
    </li>`;
  }).join('');

  hudLap.textContent = `LAP ${Math.min(playerRider.lap, activeTrack.laps)}/${activeTrack.laps}`;
  hudTime.textContent = formatTime(elapsedMs);
  hudSpeed.textContent = String(Math.round(playerRider.speed * SPEED_TO_KMH));

  const filledCount = Math.round(playerRider.boostCharge * boostSegments.length);
  const driftReady = playerRider.boostCharge >= PHYSICS.BOOST_MIN_TO_FIRE && !playerRider.isBoosting;
  boostSegmentsWrap.classList.toggle('ready-pulse', driftReady);
  if (driftKeyBadge) driftKeyBadge.classList.toggle('ready', driftReady);
  boostSegments.forEach((seg, idx) => {
    seg.classList.toggle('filled', idx < filledCount && !playerRider.isBoosting);
    seg.classList.toggle('boosting', idx < filledCount && playerRider.isBoosting);
  });

  const nitroPct = Math.round((playerRider.nitro / PHYSICS.NITRO_MAX) * 100);
  const nitroCount = Math.round((playerRider.nitro / PHYSICS.NITRO_MAX) * nitroSegments.length);
  nitroSegments.forEach((seg, idx) => {
    seg.classList.toggle('filled', idx < nitroCount && !playerRider.isNitro);
    seg.classList.toggle('boosting', idx < nitroCount && playerRider.isNitro);
  });
  nitroVignette.classList.toggle('active', playerRider.isNitro);

  if (touchDriftBtn) touchDriftBtn.classList.toggle('ready', driftReady);
  if (touchDriftState) touchDriftState.textContent = playerRider.isBoosting ? 'ACTIVE' : driftReady ? 'READY' : `${Math.round(playerRider.boostCharge * 100)}%`;
  if (touchNitroState) touchNitroState.textContent = playerRider.isNitro ? 'ON' : `${nitroPct}%`;

  const kmh = playerRider.speed * SPEED_TO_KMH;
  const baseRush = Math.max(0, Math.min(0.45, (kmh - 210) / 140));
  const boostAdd = playerRider.isNitro ? 0.52 : playerRider.isBoosting ? 0.42 : 0;
  speedBlur.style.opacity = String(Math.min(0.88, baseRush + boostAdd));
  speedBlur.classList.toggle('nitro', playerRider.isNitro);
  speedBlur.classList.toggle('warm', playerRider.isBoosting && !playerRider.isNitro);

  if (playerRider.crashed) {
    statusToast.textContent = `CRASHED · RESPAWNING IN ${playerRider.respawnTimer.toFixed(1)}s`;
    statusToast.style.background = 'rgba(220, 38, 38, 0.94)';
    statusToast.classList.toggle('hidden', screenState === 'demo');
  } else if (playerRider.isNitro) {
    statusToast.textContent = 'NITRO OVERDRIVE';
    statusToast.style.background = 'rgba(234, 88, 12, 0.94)';
    statusToast.classList.toggle('hidden', screenState === 'demo');
  } else if (playerRider.isBoosting) {
    statusToast.textContent = 'DRIFT EXIT BOOST';
    statusToast.style.background = 'rgba(255, 87, 34, 0.92)';
    statusToast.classList.toggle('hidden', screenState === 'demo');
  } else if (playerRider.impactStrength > 0.25) {
    statusToast.textContent = 'IMPACT';
    statusToast.style.background = 'rgba(220, 38, 38, 0.92)';
    statusToast.classList.toggle('hidden', screenState === 'demo');
  } else if (driftReady && Math.abs(playerRider.lean || 0) < 0.22 && playerRider.speed > 40) {
    statusToast.textContent = isTouchDevice() ? 'DRIFT BOOST READY · TAP DRIFT BOOST' : 'DRIFT BOOST READY · PRESS SPACE';
    statusToast.style.background = 'rgba(255, 112, 34, 0.94)';
    statusToast.classList.toggle('hidden', screenState === 'demo');
  } else if (openingTipTimer > 0 && screenState === 'playing') {
    statusToast.textContent = isTouchDevice()
      ? 'AUTO-THROTTLE ON · STEER TO DRIFT · NITRO FOR STRAIGHTS'
      : 'A/D STEER · S BRAKE · SPACE DRIFT BOOST · SHIFT NITRO';
    statusToast.style.background = 'rgba(25, 28, 33, 0.92)';
    statusToast.classList.remove('hidden');
  } else if (playerRider.isDrafting) {
    statusToast.textContent = 'SLIPSTREAM';
    statusToast.style.background = 'rgba(255, 87, 34, 0.92)';
    statusToast.classList.toggle('hidden', screenState === 'demo');
  } else if (playerRider.onGravel) {
    statusToast.textContent = 'GRAVEL TRAP';
    statusToast.style.background = 'rgba(180, 120, 50, 0.92)';
    statusToast.classList.toggle('hidden', screenState === 'demo');
  } else {
    statusToast.classList.add('hidden');
  }

  drawSprintMinimap(sorted);
}

function drawSprintMinimap(sorted) {
  const ctx = minimapCtx;
  const w = minimapCanvas.width;
  const h = minimapCanvas.height;
  ctx.clearRect(0, 0, w, h);

  const pad = 22;
  const sc = Math.min((w - pad * 2) / (activeTrack.maxX - activeTrack.minX), (h - pad * 2) / (activeTrack.maxZ - activeTrack.minZ));
  const cx = (activeTrack.minX + activeTrack.maxX) * 0.5;
  const cz = (activeTrack.minZ + activeTrack.maxZ) * 0.5;
  const toM = (x, z) => [w * 0.5 + (x - cx) * sc, h * 0.5 + (z - cz) * sc];

  ctx.beginPath();
  activeTrack.points.forEach((p, idx) => {
    const [mx, my] = toM(p.x, p.z);
    if (idx === 0) ctx.moveTo(mx, my); else ctx.lineTo(mx, my);
  });
  ctx.closePath();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 8;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  for (let i = sorted.length - 1; i >= 0; i--) {
    const r = sorted[i];
    const [mx, my] = toM(r.x, r.z);
    const isMe = r.id === playerRider.id;
    ctx.beginPath();
    ctx.arc(mx, my, isMe ? 5.8 : 4.2, 0, Math.PI * 2);
    ctx.fillStyle = r.color;
    ctx.fill();
    ctx.lineWidth = isMe ? 2 : 1.2;
    ctx.strokeStyle = '#111215';
    ctx.stroke();
  }
}

function drawDeadlineMinimap() {
  const ctx = minimapCtx;
  const w = minimapCanvas.width;
  const h = minimapCanvas.height;
  ctx.clearRect(0, 0, w, h);

  const scale = (w * 0.72) / (deadlineMatch.arena.halfSize * 2);
  const toM = (x, z) => [w * 0.5 + x * scale, h * 0.5 + z * scale];

  const hs = deadlineMatch.halfSize * scale;
  ctx.strokeStyle = deadlineMatch.shrinkWarning ? '#ef4444' : deadlineMatch.arena.accent;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(w * 0.5 - hs, h * 0.5 - hs, hs * 2, hs * 2);

  for (const r of deadlineMatch.riders) {
    if (r.trail.length > 1) {
      ctx.beginPath();
      r.trail.forEach((p, idx) => {
        const [mx, my] = toM(p.x, p.z);
        if (idx === 0) ctx.moveTo(mx, my); else ctx.lineTo(mx, my);
      });
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    if (r.alive) {
      const [mx, my] = toM(r.x, r.z);
      ctx.beginPath();
      ctx.arc(mx, my, r.id === playerRider.id ? 4.8 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = r.color;
      ctx.fill();
    }
  }
}

function showFinish() {
  screenState = 'finished';
  isPaused = false;
  clearHeldInputs();
  btnPause.classList.add('hidden');
  syncTouchClasses();
  audio.silenceEngine();
  audio.playFinish();

  if (selectedMode === 'deadline') {
    const winRider = RIDER_PRESETS.find(p => p.id === deadlineMatch.matchWinnerId);
    const won = deadlineMatch.matchWinnerId === playerRider?.id;
    sessionStats.matches += 1;
    sessionStats.kills += deadlineMatch.scores[playerRider?.id]?.kills || 0;
    if (won) { sessionStats.wins += 1; sessionStats.streak += 1; } else { sessionStats.streak = 0; }
    saveStats();
    finishEyebrow.textContent = `DEADLINE · ${activeArena.name.toUpperCase()}`;
    finishTitle.textContent = winRider ? `${winRider.name} WINS` : 'MATCH COMPLETE';
    finishStats.textContent = `First to ${deadlineMatch.killsToWin} Kills · Difficulty ${botDifficulty}/5 · Solo vs Bots`;
    if (btnNextTrack) btnNextTrack.textContent = 'NEXT ARENA';
    const sorted = [...deadlineMatch.riders].sort(
      (a, b) => deadlineMatch.scores[b.id].kills - deadlineMatch.scores[a.id].kills
    );
    finishTable.innerHTML = sorted.map((r, i) => {
      const sc = deadlineMatch.scores[r.id];
      return `<div class="finish-row"><span><strong style="color:${r.color}">#${i + 1} ${r.name}</strong></span><span>${sc.kills}K · ${sc.deaths}D</span></div>`;
    }).join('');
  } else {
    const sorted = updateStandings(sprintRiders);
    const won = playerRider.place === 1;
    sessionStats.matches += 1;
    if (won) { sessionStats.wins += 1; sessionStats.streak += 1; } else { sessionStats.streak = 0; }
    saveStats();
    finishEyebrow.textContent = `CHECKERED FLAG · ${activeTrack.name.toUpperCase()}`;
    finishTitle.textContent = `P${playerRider.place} FINISH`;
    finishStats.textContent = `Time ${formatTime(playerRider.finishTimeMs || elapsedMs)} · Difficulty ${botDifficulty}/5 · Solo vs Bots`;
    if (btnNextTrack) btnNextTrack.textContent = 'NEXT TRACK';
    finishTable.innerHTML = sorted.map((r, i) => `<div class="finish-row"><span><strong style="color:${r.color}">#${i + 1}</strong> &nbsp;${r.name}</span><span>${r.finished ? formatTime(r.finishTimeMs) : 'RACING'}</span></div>`).join('');
  }
  finishOverlay.classList.remove('hidden');
  if (btnRestart) btnRestart.focus();
}

function fixedStep(dt) {
  if (screenState === 'lobby') {
    elapsedMs += dt * 1000;
    const leaderProg = Math.max(...sprintRiders.map(x => x.totalProgress));
    for (const r of sprintRiders) {
      stepRider(r, computeBotInput(r, activeTrack, leaderProg, elapsedMs * 0.001), activeTrack, dt, sprintRiders, elapsedMs);
    }
    resolveRiderCollisions(sprintRiders);
    return;
  }

  if (screenState !== 'playing' && screenState !== 'demo') return;

  if (selectedMode === 'deadline') {
    const inps = Object.fromEntries(deadlineMatch.riders.map(r => [
      r.id,
      r.isBot ? computeDeadlineBotInput(r, deadlineMatch) : getDeadlineInput(),
    ]));
    stepDeadlineMatch(deadlineMatch, inps, dt);
    if (screenState === 'playing') {
      for (const ev of deadlineMatch.events) {
        if (ev.type === 'elim') {
          audio.playCue('elimBurst');
          if (ev.riderId === playerRider?.id || ev.killerId === playerRider?.id) {
            triggerCrashJuice(ev.riderId === playerRider?.id ? 0.95 : 0.55);
          }
        }
        if (ev.type === 'elim' && ev.killerId === playerRider?.id) audio.playCue('killCredit');
        if (ev.type === 'hop' && ev.riderId === playerRider?.id) audio.playCue('hop');
        if (ev.type === 'zoned' && ev.riderId === playerRider?.id) audio.playCue('zoned');
        if (ev.type === 'boost' && ev.riderId === playerRider?.id) audio.playNitroPad();
      }
    }
    if (deadlineMatch.matchOver && screenState === 'playing') {
      showFinish();
    } else if (deadlineMatch.matchOver && screenState === 'demo') {
      resetDeadlineRound(deadlineMatch, RIDER_PRESETS);
      deadlineMatch.scores = Object.fromEntries(RIDER_PRESETS.map(p => [p.id, { kills: 0, deaths: 0, streak: 0 }]));
      playerRider = deadlineMatch.riders.find(r => r.id === selectedRiderId) || deadlineMatch.riders[0];
      renderer.camInitialized = false;
    }
    return;
  }

  // Grand Prix Sprint
  if (screenState === 'playing' && countdownTimer > 0) {
    countdownTimer = Math.max(0, countdownTimer - dt);
    const num = Math.ceil(countdownTimer);
    if (num < countdownLastNum && num >= 1) {
      countdownLastNum = num;
      if (countdownNum) countdownNum.textContent = String(num);
      const litCount = 4 - num;
      startLights.forEach((l, idx) => l.classList.toggle('red', idx < litCount));
      audio.playCue('uiTick');
    }
    if (countdownTimer <= 0) {
      startLights.forEach(l => { l.classList.remove('red'); l.classList.add('green'); });
      if (countdownNum) countdownNum.textContent = 'GO!';
      audio.playStart();
      openingTipTimer = 4.2;
      const holdingThrottle = keys.has('KeyW') || keys.has('ArrowUp') || isTouchDevice();
      for (const r of sprintRiders) r.speed = 20;
      if (holdingThrottle && playerRider) {
        playerRider.speed = 32;
        playerRider.boostCharge = Math.max(playerRider.boostCharge, 0.35);
      }
      setTimeout(() => { if (countdownHud) countdownHud.classList.add('hidden'); }, 650);
    }
    return;
  }

  if (openingTipTimer > 0) openingTipTimer = Math.max(0, openingTipTimer - dt);
  if (posPopTimer > 0) {
    posPopTimer = Math.max(0, posPopTimer - dt);
    if (posPopTimer <= 0 && posPop) posPop.classList.add('hidden');
  }

  elapsedMs += dt * 1000;
  const leaderProg = Math.max(...sprintRiders.map(x => x.totalProgress));
  for (const r of sprintRiders) {
    const inp = r.isBot ? computeBotInput(r, activeTrack, leaderProg, elapsedMs * 0.001) : getSprintInput();
    stepRider(r, inp, activeTrack, dt, sprintRiders, elapsedMs);
  }
  resolveRiderCollisions(sprintRiders);
  updateStandings(sprintRiders);

  if (screenState === 'playing' && playerRider.place !== lastPlaceSeen && elapsedMs > 2500) {
    const gained = playerRider.place < lastPlaceSeen;
    if (posPop) {
      posPop.textContent = `${gained ? '▲' : '▼'} P${playerRider.place}`;
      posPop.classList.toggle('down', !gained);
      posPop.classList.remove('hidden');
      posPopTimer = 1.35;
    }
    lastPlaceSeen = playerRider.place;
  } else if (playerRider) {
    lastPlaceSeen = playerRider.place;
  }

  if (screenState === 'playing') {
    if (playerRider.lap > lastLapSeen && !playerRider.finished) audio.playLap();
    lastLapSeen = playerRider.lap;
    if (playerRider.isNitro && !wasNitro) audio.playCue('nitroFire');
    wasNitro = playerRider.isNitro;
    if (playerRider.hitHazard && playerRider.crashed) {
      audio.playExplosion();
      triggerCrashJuice(1.0);
    } else if (playerRider.hitHazard) {
      audio.playImpact(playerRider.impactStrength || 0.9);
    }
    if (playerRider.impactStrength > 0.14 && !playerRider.crashed) audio.playImpact(playerRider.impactStrength);
    if (playerRider.impactStrength >= 0.48 && !playerRider.crashed) triggerCrashJuice(playerRider.impactStrength);
    if (playerRider.finished) showFinish();
  }
}

function frame(now) {
  rafId = requestAnimationFrame(frame);
  const rawDt = Math.max(0, Math.min((now - lastFrameTime) * 0.001, 0.05));
  lastFrameTime = now;

  if (crashCooldown > 0) crashCooldown = Math.max(0, crashCooldown - rawDt);
  if (impactFlashAlpha > 0.01) {
    impactFlashAlpha = Math.max(0, impactFlashAlpha - rawDt * 2.8);
    impactFlash.style.opacity = impactFlashAlpha.toFixed(2);
  } else if (impactFlash.style.opacity !== '0') {
    impactFlash.style.opacity = '0';
  }

  if (isPaused || rotatePaused) {
    if (renderer) renderer.presentFrame();
    return;
  }

  let simScale = 1.0;
  if (hitstopTimer > 0) {
    hitstopTimer = Math.max(0, hitstopTimer - rawDt);
    simScale = 0.0;
  } else if (slowMoTimer > 0) {
    slowMoTimer = Math.max(0, slowMoTimer - rawDt);
    simScale = 0.38;
  }
  const scaledDt = rawDt * simScale;

  accumulator += scaledDt;
  while (accumulator >= TICK_DT) {
    fixedStep(TICK_DT);
    accumulator -= TICK_DT;
  }

  const renderDt = hitstopTimer > 0 ? 0.001 : scaledDt;
  if (renderer) {
    if (selectedMode === 'deadline' && deadlineMatch && screenState !== 'lobby') {
      renderer.renderDeadline(deadlineMatch, playerRider, renderDt);
      if (screenState === 'playing' && playerRider?.alive) {
        audio.updateEngine(playerRider.speed * (0.65 + 0.35 * simScale), 42, playerRider.isBoosting, false, false, Math.abs(playerRider.lean || 0), false);
      } else {
        audio.silenceEngine();
      }
    } else {
      renderer.render(sprintRiders, playerRider, renderDt);
      if (screenState === 'playing') {
        audio.updateEngine(
          (playerRider?.speed || 0) * (0.65 + 0.35 * simScale),
          PHYSICS.MAX_SPEED,
          playerRider?.isBoosting,
          playerRider?.isNitro,
          playerRider?.onGravel,
          Math.abs(playerRider?.lean || 0),
          Boolean(renderer.isWet)
        );
      } else {
        audio.silenceEngine();
      }
    }
  }
  if (screenState !== 'lobby') updateHUD();
}

// ---- Events ----
tabSprint.addEventListener('click', () => { audio.unlock(); audio.playCue('uiSelect'); selectedMode = 'sprint'; refreshLobbyUI(); });
tabDeadline.addEventListener('click', () => { audio.unlock(); audio.playCue('uiSelect'); selectedMode = 'deadline'; refreshLobbyUI(); });
diffPills.forEach(btn => btn.addEventListener('click', () => {
  audio.unlock();
  audio.playCue('uiTick');
  botDifficulty = Number(btn.dataset.diff);
  refreshLobbyUI();
}));

btnBrandHome.addEventListener('click', () => { if (screenState !== 'lobby') showLobby(); });
btnPlay.addEventListener('click', () => { audio.unlock(); startSession('playing'); });
btnDemo.addEventListener('click', () => { audio.unlock(); startSession('demo'); });
btnRestart.addEventListener('click', () => { audio.unlock(); startSession('playing'); });
if (btnNextTrack) btnNextTrack.addEventListener('click', () => {
  audio.unlock();
  if (selectedMode === 'deadline') {
    const i = DEADLINE_ARENAS.findIndex(a => a.id === selectedArenaId);
    selectedArenaId = DEADLINE_ARENAS[(i + 1) % DEADLINE_ARENAS.length].id;
  } else {
    const i = TRACK_LIST.findIndex(t => t.id === selectedTrackId);
    selectedTrackId = TRACK_LIST[(i + 1) % TRACK_LIST.length].id;
  }
  startSession('playing');
});
if (btnPause) btnPause.addEventListener('click', () => setPaused(!isPaused));
if (btnResume) btnResume.addEventListener('click', () => setPaused(false));
if (btnPauseRestart) btnPauseRestart.addEventListener('click', () => { audio.unlock(); startSession('playing'); });
if (btnPauseLobby) btnPauseLobby.addEventListener('click', showLobby);
if (btnRotateLobby) btnRotateLobby.addEventListener('click', showLobby);
if (volSlider) volSlider.addEventListener('input', () => {
  const v = Number(volSlider.value);
  if (volLabel) volLabel.textContent = `${v}%`;
  audio.setVolume(v / 100);
});
wobblePills.forEach(btn => btn.addEventListener('click', () => {
  wobbleMode = btn.dataset.wobble;
  wobblePills.forEach(b => b.classList.toggle('active', b === btn));
  if (wobbleLabel) wobbleLabel.textContent = wobbleMode === 'full' ? 'MED' : wobbleMode === 'calm' ? 'LOW' : 'OFF';
  if (renderer) renderer.setWobbleMode(wobbleMode);
}));
btnLobby.addEventListener('click', showLobby);
btnFinishLobby.addEventListener('click', showLobby);
btnCam.addEventListener('click', () => {
  if (!renderer) return;
  btnCam.textContent = `CAM: ${renderer.toggleCameraMode().toUpperCase()}`;
});
btnAudio.addEventListener('click', () => {
  audio.unlock();
  btnAudio.textContent = `SFX: ${audio.toggleMute() ? 'OFF' : 'ON'}`;
});
if (btnBootRetry) btnBootRetry.addEventListener('click', () => bootApp());
if (btnBootReload) btnBootReload.addEventListener('click', () => window.location.reload());

// Scoped keyboard shortcuts per screen
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if (screenState === 'lobby') {
    if (e.code === 'Enter' && !inInput && tag !== 'BUTTON' && tag !== 'A') {
      e.preventDefault();
      audio.unlock();
      startSession('playing');
    }
    return;
  }

  if (screenState === 'finished') {
    if (e.code === 'Escape') showLobby();
    return;
  }

  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
    e.preventDefault();
  }

  if (e.code === 'KeyM') {
    audio.unlock();
    btnAudio.textContent = `SFX: ${audio.toggleMute() ? 'OFF' : 'ON'}`;
    return;
  }

  if (screenState === 'playing' && (e.code === 'KeyP' || e.code === 'Escape') && !rotatePaused) {
    e.preventDefault();
    setPaused(!isPaused);
    return;
  }

  if (screenState === 'demo' && e.code === 'Escape') {
    showLobby();
    return;
  }

  if (isPaused || rotatePaused) return;

  keys.add(e.code);
  audio.unlock();

  if (e.code === 'KeyC' && renderer) {
    btnCam.textContent = `CAM: ${renderer.toggleCameraMode().toUpperCase()}`;
  } else if (e.code === 'KeyR' && selectedMode === 'sprint' && screenState === 'playing' && countdownTimer <= 0) {
    // Allow quick restart on Sprint only when not using R for Deadline Zoned
    if (!e.repeat) startSession('playing');
  }
});

window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', clearHeldInputs);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearHeldInputs();
    audio.silenceEngine();
    if (screenState === 'playing' && !isPaused) setPaused(true);
  }
});
window.addEventListener('resize', () => checkOrientationGate());
window.addEventListener('orientationchange', () => setTimeout(checkOrientationGate, 120));

// Multi-touch pointer capture binding (supports simultaneous steer + action!)
touchControlsEl.querySelectorAll('.touch-btn').forEach((btn) => {
  const action = btn.dataset.action;
  if (!action) return;
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    audio.unlock();
    try { btn.setPointerCapture(e.pointerId); } catch {}
    activePointers.set(e.pointerId, action);
    rebuildTouchActions();
  });
  const release = (e) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.delete(e.pointerId);
      rebuildTouchActions();
    }
  };
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('lostpointercapture', release);
});

// Boot: preload 3D bike + masks first, kick off audio preload in background (non-blocking!),
// and show clear recovery UI if WebGL or assets fail.
async function bootApp() {
  if (bootError) bootError.classList.add('hidden');
  if (bootProgressWrap) bootProgressWrap.classList.remove('hidden');
  refreshLobbyUI();

  try {
    // Check WebGL availability using a throwaway canvas so #game-canvas keeps Three.js attrs
    const probeCanvas = document.createElement('canvas');
    const testCtx = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl') || probeCanvas.getContext('experimental-webgl');
    if (!testCtx) {
      throw new Error('WebGL is unavailable in this browser or device. Enable hardware acceleration or try another browser.');
    }

    setBootProgress(6, 'Loading motorcycles and liveries...');
    await new Promise((r) => requestAnimationFrame(r));

    // Defer non-essential audio preload to run in parallel without blocking menu display!
    audio.preload().catch(() => {});

    await preloadAllBikes(RIDER_PRESETS, (frac, label) => {
      setBootProgress(8 + frac * 54, label);
    });

    setBootProgress(68, 'Initializing 3D renderer...');
    if (!renderer) {
      renderer = new MotoRenderer(canvas, activeTrack, RIDER_PRESETS, { skipInitialLoad: true });
    }

    setBootProgress(82, `Preparing ${selectedMode === 'deadline' ? activeArena.name : activeTrack.name}...`);
    await new Promise((r) => requestAnimationFrame(r));

    if (autoDemo) {
      startSession('demo');
    } else {
      showLobby();
    }

    setBootProgress(96, 'Warming up frame...');
    renderer.presentFrame();
    setBootProgress(100, 'Ready');

    if (!rafId) {
      lastFrameTime = performance.now();
      rafId = requestAnimationFrame(frame);
    }
    if (bootLoader) {
      setTimeout(() => bootLoader.classList.add('done'), 90);
    }
  } catch (err) {
    console.error('Moto boot failed:', err);
    showBootError(err?.message || 'Failed to load game assets. Check your connection and retry.');
  }
}

bootApp();
