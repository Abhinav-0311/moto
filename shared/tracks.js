// Single source of truth for all 10 Grand Prix Sprint circuits & 3 Deadline arenas.
// Pure JS (zero DOM/Three.js dependencies) so Node server & browser physics match exactly.

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1) +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

function buildSplineTrack(def) {
  // Double track scale (2.0x) so races feel like full sweeping MotoGP circuits!
  const scale = def.scale ?? 2.0;
  const ctrl = def.controlPoints.map(p => [p[0] * scale, p[1] ?? 0, p[2] * scale]);
  const nCtrl = ctrl.length;
  const denseCount = def.samples || 720;
  const raw = [];

  for (let i = 0; i < denseCount; i++) {
    const u = (i / denseCount) * nCtrl;
    const seg = Math.floor(u) % nCtrl;
    const t = u - Math.floor(u);

    const p0 = ctrl[(seg - 1 + nCtrl) % nCtrl];
    const p1 = ctrl[seg];
    const p2 = ctrl[(seg + 1) % nCtrl];
    const p3 = ctrl[(seg + 2) % nCtrl];

    raw.push({
      x: catmullRom(p0[0], p1[0], p2[0], p3[0], t),
      y: catmullRom(p0[1] ?? 0, p1[1] ?? 0, p2[1] ?? 0, p3[1] ?? 0, t),
      z: catmullRom(p0[2], p1[2], p2[2], p3[2], t),
    });
  }

  const points = [];
  let totalLength = 0;

  for (let i = 0; i < denseCount; i++) {
    const prev = raw[(i - 1 + denseCount) % denseCount];
    const curr = raw[i];
    const next = raw[(i + 1) % denseCount];

    if (i > 0) totalLength += Math.hypot(curr.x - prev.x, curr.z - prev.z);

    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    const tx = dx / len;
    const tz = dz / len;
    const nx = -tz;
    const nz = tx;

    const v1x = curr.x - prev.x;
    const v1z = curr.z - prev.z;
    const l1 = Math.hypot(v1x, v1z) || 1;
    const v2x = next.x - curr.x;
    const v2z = next.z - curr.z;
    const l2 = Math.hypot(v2x, v2z) || 1;
    const cross = (v1x * v2z - v1z * v2x) / (l1 * l2);
    const segLen = (l1 + l2) * 0.5 || 1;

    points.push({
      x: curr.x,
      y: curr.y,
      z: curr.z,
      tx,
      tz,
      nx,
      nz,
      s: totalLength,
      u: i / denseCount,
      curvature: cross / segLen,
    });
  }

  totalLength += Math.hypot(raw[0].x - raw[denseCount - 1].x, raw[0].z - raw[denseCount - 1].z);

  const smoothK = 5;
  for (let i = 0; i < denseCount; i++) {
    let sum = 0;
    for (let k = -smoothK; k <= smoothK; k++) {
      sum += points[(i + k + denseCount) % denseCount].curvature;
    }
    points[i].smoothCurvature = sum / (smoothK * 2 + 1);
  }

  // Well-spaced track hurdles/hazards replacing road speed pads!
  // Start after opening launch straight (u >= 0.14) and keep >65% of road width open.
  const hazardSpecs = [
    { u: 0.14, lat: 4.1, type: 'barrier' },
    { u: 0.26, lat: -3.8, type: 'drums' },
    { u: 0.39, lat: 3.6, type: 'barrier' },
    { u: 0.52, lat: -4.0, type: 'barrier' },
    { u: 0.65, lat: 3.9, type: 'drums' },
    { u: 0.78, lat: -3.6, type: 'barrier' },
    { u: 0.90, lat: 3.8, type: 'drums' },
  ];
  const hazards = hazardSpecs.map((spec, id) => {
    const idx = Math.floor(spec.u * denseCount) % denseCount;
    const p = points[idx];
    return {
      id,
      index: idx,
      type: spec.type,
      lat: spec.lat,
      x: p.x + p.nx * spec.lat,
      y: p.y,
      z: p.z + p.nz * spec.lat,
      yaw: Math.atan2(p.tx, p.tz),
      radius: spec.type === 'barrier' ? 1.85 : 1.45,
    };
  });

  return {
    id: def.id,
    num: def.num,
    name: def.name,
    vibe: def.vibe,
    signature: def.signature,
    dualMode: Boolean(def.dualMode),
    laps: def.laps ?? 2,
    halfWidth: def.halfWidth ?? 8.6,
    curbWidth: def.curbWidth ?? 1.5,
    gravelWidth: def.gravelWidth ?? 7.8,
    wallWidth: def.wallWidth ?? 16.4,
    sectorCount: def.sectorCount ?? 6,
    theme: def.theme,
    points,
    hazards,
    nitroPads: [],
    totalLength,
    startIndex: 0,
    minX: Math.min(...points.map(p => p.x)),
    maxX: Math.max(...points.map(p => p.x)),
    minZ: Math.min(...points.map(p => p.z)),
    maxZ: Math.max(...points.map(p => p.z)),
  };
}

const DEFAULT_THEME = {
  zenith: '#6a97c2',
  mid: '#d9cbb8',
  horizon: '#ffe5b4',
  fog: '#e8d4b7',
  fogDensity: 0.0021,
  land: '#b49a6d',
  asphalt: '#333130',
  curbA: '#cc3824',
  curbB: '#f0ebe2',
  gravel: '#c19e72',
  ocean: '#5d8ba0',
  showOcean: true,
  isNight: false,
  sunColor: '#ffd79a',
  sunIntensity: 2.45,
  hemiSky: '#ffe9c4',
  hemiGround: '#7a6953',
  hemiIntensity: 1.15,
  cliff: '#c99c6e',
  foliage: '#4c6533',
};

const TRACK_DEFS = [
  {
    num: '01', id: 'sunset_gp', name: 'Sunset GP',
    vibe: 'Mediterranean Coastal Circuit',
    signature: 'Long front straight & sweeping final hairpin',
    theme: { ...DEFAULT_THEME },
    controlPoints: [
      [0, 0, 120], [0, 0, 20], [0, 0, -55], [-16, 0, -108], [-68, 0, -138],
      [-132, 0, -120], [-168, 0, -68], [-176, 0, 20], [-148, 0, 96],
      [-108, 0, 134], [-82, 0, 178], [-38, 0, 206], [16, 0, 188],
    ],
  },
  {
    num: '02', id: 'red_rock_ring', name: 'Red Rock Ring',
    vibe: 'Desert Canyon Track',
    signature: 'Fast S-curves, warm lighting & wide gravel runoff',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#4f7ca8', mid: '#e0b084', horizon: '#ffd09c', fog: '#dfb893',
      land: '#c2794b', gravel: '#c98856', cliff: '#a84d2c', foliage: '#6c7a42',
      showOcean: false, sunColor: '#ffbe7d', hemiSky: '#ffd9b0',
    },
    controlPoints: [
      [0, 0, 140], [0, 0, 30], [18, 0, -45], [-20, 0, -110], [-85, 0, -90],
      [-115, 0, -145], [-178, 0, -120], [-192, 0, -30], [-140, 0, 45],
      [-165, 0, 125], [-100, 0, 182], [-28, 0, 188],
    ],
  },
  {
    num: '03', id: 'neon_harbour', name: 'Neon Harbour', dualMode: true,
    vibe: 'Night-Time Dockyard Circuit',
    signature: 'High-contrast floodlights, dual-mode compatible',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#0c1018', mid: '#18202c', horizon: '#2a3342', fog: '#161b24', fogDensity: 0.0032,
      land: '#22262e', asphalt: '#25272d', curbA: '#00a8c6', curbB: '#e6edf3', gravel: '#363b45',
      ocean: '#142433', showOcean: true, isNight: true,
      sunColor: '#90c8f0', sunIntensity: 1.3, hemiSky: '#3b4f6b', hemiGround: '#1a1c21', hemiIntensity: 0.9,
      cliff: '#2e3440', foliage: '#233b30',
    },
    controlPoints: [
      [0, 0, 130], [0, 0, 0], [0, 0, -95], [-60, 0, -128], [-135, 0, -128],
      [-168, 0, -68], [-125, 0, -18], [-168, 0, 48], [-142, 0, 132], [-65, 0, 165],
    ],
  },
  {
    num: '04', id: 'alpine_switch', name: 'Alpine Switch',
    vibe: 'Mountain Pass Circuit',
    signature: 'Crisp elevation feel & tight back-to-back hairpins',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#4c80b8', mid: '#9ec0dc', horizon: '#e6f0f7', fog: '#cadbe8',
      land: '#698a5a', gravel: '#b8b2a6', cliff: '#7a8088', foliage: '#2c4d32',
      showOcean: false, sunColor: '#fff2dc', sunIntensity: 2.2, hemiSky: '#d4e6f5',
      curbA: '#1d4ed8', curbB: '#f1f5f9',
    },
    controlPoints: [
      [0, 0, 135], [0, 0, 20], [-24, 0, -45], [22, 0, -108], [-42, 0, -162],
      [-120, 0, -135], [-78, 0, -62], [-152, 0, -12], [-166, 0, 75],
      [-110, 0, 148], [-45, 0, 182],
    ],
  },
  {
    num: '05', id: 'metro_overpass', name: 'Metro Overpass',
    vibe: 'Urban Elevated Highway',
    signature: 'Barrier-lined straights & rapid chicane traps',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#565f6b', mid: '#919ba8', horizon: '#cbd2d9', fog: '#b5bdc7',
      land: '#5c6169', asphalt: '#2c2e33', gravel: '#7b8089', cliff: '#4a4f57', foliage: '#4a5f42',
      showOcean: false, sunColor: '#f3ede0', sunIntensity: 1.9, hemiSky: '#cbd5e1',
    },
    controlPoints: [
      [0, 0, 160], [0, 0, 0], [0, 0, -130], [-75, 0, -142], [-155, 0, -130],
      [-155, 0, -28], [-115, 0, 12], [-155, 0, 62], [-155, 0, 155], [-75, 0, 168],
    ],
  },
  {
    num: '06', id: 'emerald_valley', name: 'Emerald Valley',
    vibe: 'Classic European Park Track',
    signature: 'High-speed grassy sweepers & technical mid-sector',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#4b86c4', mid: '#9dc4e6', horizon: '#dcebf7', fog: '#cfe2f0',
      land: '#4e7c3e', gravel: '#bfb49f', cliff: '#627d4e', foliage: '#2d572c',
      showOcean: false, sunColor: '#fff5dd', sunIntensity: 2.3, hemiSky: '#d9ecff',
    },
    controlPoints: [
      [0, 0, 125], [8, 0, 10], [-14, 0, -78], [-82, 0, -145], [-162, 0, -108],
      [-172, 0, -16], [-118, 0, 26], [-152, 0, 104], [-96, 0, 168], [-22, 0, 174],
    ],
  },
  {
    num: '07', id: 'sakura_bay', name: 'Sakura Bay',
    vibe: 'Dusk Japanese Coastal Circuit',
    signature: 'Warm dusk sheen, glowing pit wall & flowing curves',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#3c4166', mid: '#c48ea3', horizon: '#ffd2c2', fog: '#d9b1b5',
      land: '#69725c', asphalt: '#2e2b33', curbA: '#db2777', curbB: '#fdf2f8',
      gravel: '#a9979c', ocean: '#445573', showOcean: true,
      sunColor: '#ffb3a7', sunIntensity: 2.0, hemiSky: '#f5c2d1', cliff: '#5b5263', foliage: '#d988a5',
    },
    controlPoints: [
      [0, 0, 125], [0, 0, 15], [-20, 0, -68], [-88, 0, -132], [-166, 0, -98],
      [-182, 0, -12], [-158, 0, 72], [-102, 0, 118], [-74, 0, 176], [-18, 0, 186],
    ],
  },
  {
    num: '08', id: 'iron_foundry', name: 'Iron Foundry', dualMode: true,
    vibe: 'Industrial Rooftop Circuit',
    signature: 'Sodium-lit rooftop deck with tight apex overtakes',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#16171b', mid: '#262422', horizon: '#4f3a2a', fog: '#26201c', fogDensity: 0.003,
      land: '#282524', asphalt: '#262423', curbA: '#FF5722', curbB: '#e5dfd5', gravel: '#403833',
      showOcean: false, isNight: true,
      sunColor: '#ff9d4d', sunIntensity: 1.55, hemiSky: '#5c4332', hemiGround: '#1a1817', hemiIntensity: 0.85,
      cliff: '#383330', foliage: '#3b3733',
    },
    controlPoints: [
      [0, 0, 118], [0, 0, 0], [0, 0, -95], [-48, 0, -128], [-128, 0, -110],
      [-150, 0, -30], [-108, 0, 28], [-152, 0, 96], [-92, 0, 156], [-22, 0, 152],
    ],
  },
  {
    num: '09', id: 'oasis_dunes', name: 'Oasis Dunes',
    vibe: 'Golden-Hour Desert Stadium',
    signature: 'Wide banked corners for huge drift-exit boosts',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#3e77a8', mid: '#d9be8d', horizon: '#ffeba8', fog: '#e6cf9c',
      land: '#d4b374', gravel: '#d9bc82', cliff: '#b3894c', foliage: '#4a7a42',
      showOcean: false, sunColor: '#ffe091', sunIntensity: 2.6, hemiSky: '#ffefc2',
    },
    controlPoints: [
      [0, 0, 118], [0, 0, 10], [-18, 0, -86], [-96, 0, -144], [-176, 0, -96],
      [-188, 0, 14], [-154, 0, 118], [-82, 0, 174], [-22, 0, 164],
    ],
  },
  {
    num: '10', id: 'campus_quad', name: 'Campus Quad', dualMode: true,
    vibe: 'Wide-Open Festival / Grid',
    signature: 'Symmetrical fast layout built for campus matches',
    theme: {
      ...DEFAULT_THEME,
      zenith: '#5489c2', mid: '#b6cce0', horizon: '#f0eadb', fog: '#dce0dc',
      land: '#6a8d56', curbA: '#22C55E', curbB: '#f4f2ec', gravel: '#c4b89f',
      cliff: '#7f8a75', foliage: '#3b6636', showOcean: false,
      sunColor: '#ffeac2', sunIntensity: 2.3, hemiSky: '#e8f1fa',
    },
    controlPoints: [
      [0, 0, 115], [0, 0, 0], [0, 0, -115], [-85, 0, -138], [-170, 0, -115],
      [-170, 0, 0], [-170, 0, 115], [-85, 0, 138],
    ],
  },
];

export const TRACKS = Object.fromEntries(TRACK_DEFS.map(d => [d.id, buildSplineTrack(d)]));
export const TRACK_LIST = TRACK_DEFS.map(d => TRACKS[d.id]);

export const DEADLINE_ARENAS = [
  {
    id: 'iron_foundry',
    num: '01',
    name: 'Iron Foundry',
    vibe: 'Industrial Rooftop Night Arena',
    twist: 'Spacious 192m deck, sodium floodlights & wide steel lanes',
    halfSize: 96,
    accent: '#FF5722',
    floor: '#242322',
    grid: '#3a3430',
    wall: '#FF5722',
    sky: '#151518',
    pillars: [
      { x: -38, z: -38, r: 5.0 }, { x: 38, z: -38, r: 5.0 },
      { x: -38, z: 38, r: 5.0 },  { x: 38, z: 38, r: 5.0 },
    ],
  },
  {
    id: 'neon_harbour',
    num: '02',
    name: 'Neon Harbour',
    vibe: 'Floodlit Container Dockyard',
    twist: 'Huge 208m dockyard for long sweeping cut-off traps',
    halfSize: 104,
    accent: '#00E5FF',
    floor: '#1c212b',
    grid: '#2b3547',
    wall: '#00E5FF',
    sky: '#0c111a',
    pillars: [
      { x: -46, z: 0, r: 6.0 }, { x: 46, z: 0, r: 6.0 },
      { x: 0, z: -48, r: 4.8 }, { x: 0, z: 48, r: 4.8 },
    ],
  },
  {
    id: 'campus_quad',
    num: '03',
    name: 'Campus Quad',
    vibe: 'Symmetrical Open Festival Grid',
    twist: 'Pure wide-open 180m neon arena built for high-speed kills',
    halfSize: 90,
    accent: '#22C55E',
    floor: '#1f2622',
    grid: '#2d3f35',
    wall: '#22C55E',
    sky: '#121916',
    pillars: [
      { x: 0, z: 0, r: 5.5 },
    ],
  },
];

export function getTrack(trackId = 'sunset_gp') {
  return TRACKS[trackId] || TRACKS.sunset_gp;
}

export function getDeadlineArena(arenaId = 'iron_foundry') {
  return DEADLINE_ARENAS.find(a => a.id === arenaId) || DEADLINE_ARENAS[0];
}

export function projectPointToTrack(track, x, z, hintIndex = -1) {
  const pts = track.points;
  const n = pts.length;
  let bestIdx = 0;
  let bestDistSq = Infinity;

  if (hintIndex >= 0 && hintIndex < n) {
    const win = 28;
    for (let k = -win; k <= win; k++) {
      const idx = (hintIndex + k + n) % n;
      const p = pts[idx];
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = idx;
      }
    }
  }

  if (bestDistSq > 48 * 48 || hintIndex < 0) {
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }
  }

  const p = pts[bestIdx];
  const dx = x - p.x;
  const dz = z - p.z;
  const lateral = dx * p.nx + dz * p.nz;
  const forward = dx * p.tx + dz * p.tz;

  return {
    index: bestIdx,
    point: p,
    lateral,
    forward,
    absLateral: Math.abs(lateral),
    distSq: bestDistSq,
    u: p.u,
    surface: classifySurface(track, Math.abs(lateral)),
  };
}

export function classifySurface(track, absLateral) {
  if (absLateral <= track.halfWidth - 0.1) return 'asphalt';
  if (absLateral <= track.halfWidth + track.curbWidth) return 'curb';
  if (absLateral <= track.halfWidth + track.curbWidth + track.gravelWidth) return 'gravel';
  return 'wall';
}

export function getSpawnPose(track, gridIndex = 0) {
  const n = track.points.length;
  const row = Math.floor(gridIndex / 2);
  const col = gridIndex % 2;
  const idx = (track.startIndex - row * 5 + n) % n;
  const p = track.points[idx];
  const lateralOffset = (col === 0 ? -2.4 : 2.4) * (row % 2 === 0 ? 1 : -1);
  return {
    x: p.x + p.nx * lateralOffset,
    y: p.y,
    z: p.z + p.nz * lateralOffset,
    yaw: Math.atan2(p.tx, p.tz),
    trackIndex: idx,
  };
}
