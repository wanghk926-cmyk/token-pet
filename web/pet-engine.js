/* 墨团 Token Pet — 60FPS Layered Physics, Edge Cling, 7 Idle Actions, Dual Reset Timers & Reset Bubble */

const SKIN_FILES = {
  energetic: 'pose-energetic.png',
  good: 'pose-good.png',
  reading: 'pose-read.png',
  tired: 'pose-tired.png',
  low: 'pose-low.png',
  weak: 'pose-weak.png',
  depleted: 'pose-depleted.png',
  handLeft: 'hand-left.png',
  handRight: 'hand-right.png',
  footLeft: 'foot-left.png',
  footRight: 'foot-right.png',
  energeticHandL: 'energetic-hand-l.png',
  energeticHandR: 'energetic-hand-r.png',
  energeticFootL: 'energetic-foot-l.png',
  energeticFootR: 'energetic-foot-r.png',
  lowFootL: 'low-foot-l.png',
  lowFootR: 'low-foot-r.png',
  brainLower: 'brain-lower.png',
  brainTopLeft: 'brain-top-left.png',
  brainTopRight: 'brain-top-right.png'
};

const MOOD_LABELS = {
  reading: '专注阅读',
  energetic: '能量充沛',
  good: '状态良好',
  tired: '开始疲惫',
  low: '能量不足',
  weak: '极度虚弱',
  depleted: '能量耗尽',
  confused: '疑惑待同步'
};

const ACTION_NAMES = {
  read_book: '捧书专注阅读',
  wave_hello: '欢呼打招呼',
  curious_look: '好奇左右张望',
  fluff_shake: '抖抖蓬松毛发',
  happy_hop: '开心原地小跳',
  stretch_yawn: '伸懒腰打哈欠',
  adjust_scarf: '整理针织围巾',
  chase_firefly: '追逐发光小萤火',
  doze_nod: '打盹点头惊醒',
  shy_peek: '害羞抱围巾偷瞄',
  sleep_bubble: '熟睡吹梦境泡泡'
};

// Each expression action uses the live-articulated Pixar rig (live eyes + blinking + moving arms!)
const ACTION_POSE_MAP = {
  read_book: 'reading',
  wave_hello: 'good',
  curious_look: 'good',
  fluff_shake: 'good',
  happy_hop: 'good',
  stretch_yawn: 'good',
  adjust_scarf: 'good',
  chase_firefly: 'good',
  doze_nod: 'good',
  shy_peek: 'low',
  sleep_bubble: 'depleted'
};

// Exact 512x512 eyeball & pupil specs per skin and pose (matched to our blank-sclera Pixar bases)
const EYE_SPECS = {
  obsidian: {
    good:    { L: { cx: 215, cy: 215, rx: 39, ry: 42, px: 235, py: 213 }, R: { cx: 302, cy: 206, rx: 39, ry: 44, px: 285, py: 208 }, pr: 12.2, lid: '#1A1B24', lash: '#E5E7EB', mouth: [256, 268] },
    reading: { L: { cx: 215, cy: 230, rx: 36, ry: 36, px: 235, py: 229 }, R: { cx: 298, cy: 220, rx: 37, ry: 37, px: 280, py: 224 }, pr: 11.4, lid: '#1A1B24', lash: '#E5E7EB', mouth: [256, 276] }
  },
  orange: {
    good:    { L: { cx: 218, cy: 229, rx: 35, ry: 35, px: 235, py: 230 }, R: { cx: 300, cy: 218, rx: 35, ry: 36, px: 282, py: 224 }, pr: 11.4, lid: '#E64B08', lash: '#FFF4E6', mouth: [256, 278] },
    reading: { L: { cx: 215, cy: 230, rx: 36, ry: 36, px: 235, py: 229 }, R: { cx: 298, cy: 220, rx: 37, ry: 37, px: 280, py: 224 }, pr: 11.4, lid: '#E64B08', lash: '#FFF4E6', mouth: [256, 276] }
  }
};

const skinImages = { orange: {}, obsidian: {} };
let imagesReady = false;

const canvas = document.getElementById('petCanvas');
const ctx = canvas.getContext('2d');
const stage = document.getElementById('desktopStage');
const cardsLayer = document.getElementById('galaxyCardsLayer');

const app = {
  summary: null,
  skin: 'orange', // 'orange' | 'obsidian'
  overrideMood: 'live',
  revealFull: false,
  petSize: 148,
  petX: 0,
  petY: 0,
  petRelX: 0.5,
  petRelY: 0.72,
  hasPositioned: false,
  dragging: false,
  dragMoved: false,
  dragOffsetX: 0,
  dragOffsetY: 0,
  mouseX: 0,
  mouseY: 0,
  mouseInStage: false,
  hoveringPet: false,
  hoverWave: 0, // 0..1 smooth hand-wave blend when mouse hovers over pet
  // Edge cling / peek ('none' | 'left' | 'right' | 'top')
  dockEdge: 'none',
  edgePeek: 0, // 0 = clinging/peeking half-body, 1 = popped out on hover/open
  // Autonomous idle behavior scheduler (lively 7-13s companion cadence!)
  idleAct: { name: 'none', t: 0, dur: 0, seed: 0, firedMid: false },
  nextIdleActAt: performance.now() + 4500,
  eyeLookX: 0,
  eyeLookY: 0,
  saccadeX: 0,
  saccadeY: 0,
  nextSaccadeAt: performance.now() + 1400,
  doubleBlinkQueued: false,
  // 3D Elastic Spin-Hop Transition (zero murky blob, zero 4-eye ghosting!)
  poseMorph: { current: 'good', prev: 'good', t: 1, dur: 0.56, kind: 'spin' },
  ctxMenuOpen: false,
  ctxAccOpen: { actions: false, moods: false },
  // Head-top reset notification bubble
  resetBubble: { active: false, text: '', color: '#65E6B5', t: 0, maxT: 18 },
  prevWindowState: {},
  notifiedResets: new Set(),
  // Petting detector
  pettingEnergy: 0,
  lastCrownX: null,
  lastCrownDir: 0,
  // Brain-open 4-stage animation state
  isOpen: false,
  openProgress: 0,
  openTarget: 0,
  openDurationMs: 800,
  closeDurationMs: 450,
  // Solar System Galaxy state (Center Sun = All, Orbiting Planets = Accounts)
  orbitAngle: 0.35,
  orbitSpeedScale: 1,
  hoverSolarId: null,
  solarHitNodes: [],
  // Recharge "swallow star" animation
  recharge: { active: false, t: 0, color: '#65E6B5' },
  lastKnownMinByProvider: {},
  // Blink & timers
  blinkProgress: 0,
  nextBlinkAt: performance.now() + 2600,
  peekTimer: 0,
  selectedAccountByProvider: {},
  particles: [],
  ambientStars: [],
  lastFrameMs: performance.now()
};

function el(id) { return document.getElementById(id); }

function showToast(msg) {
  const t = el('petToast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._tm);
  showToast._tm = setTimeout(() => t.classList.add('hidden'), 2200);
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function easeOutBack(t) {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}
function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

function loadImages() {
  const skinNames = Object.keys(skinImages);
  const fileEntries = Object.entries(SKIN_FILES);
  const total = skinNames.length * fileEntries.length;
  let loaded = 0;
  const bust = Date.now();
  skinNames.forEach((sk) => {
    fileEntries.forEach(([k, file]) => {
      const img = new Image();
      img.onload = () => {
        skinImages[sk][k] = img;
        loaded++;
        if (loaded === total) imagesReady = true;
      };
      img.src = `/assets/pet/skins/${sk}/${file}?t=${bust}`;
    });
  });
}

function activeSkinSprites() {
  return skinImages[app.skin] || skinImages.orange;
}

async function setPetSkin(nextSkin) {
  const clean = nextSkin === 'obsidian' ? 'obsidian' : 'orange';
  app.skin = clean;
  document.querySelectorAll('#skinPills .pill').forEach((b) => b.classList.toggle('active', b.dataset.skin === clean));
  const c = effectivePetCenter();
  spawnBurst(c.x, c.y - app.petSize * 0.25, clean === 'orange' ? '#FB923C' : '#A78BFA', 8, 'star');
  try {
    await fetch(`/api/config?t=${Date.now()}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pet: { skin: clean } })
    });
  } catch {}
  showToast(clean === 'orange' ? '已切换：🍊 活力橘团' : '已切换：🖤 曜石墨团');
  if (app.ctxMenuOpen) renderAppleCtxMenu();
}

function initAmbientStars() {
  app.ambientStars = [];
  for (let i = 0; i < 36; i++) {
    app.ambientStars.push({
      ang: Math.random() * Math.PI * 2,
      dist: Math.random(),
      r: 0.7 + Math.random() * 1.9,
      phase: Math.random() * Math.PI * 2,
      color: i % 3 === 0 ? '#A78BFA' : (i % 3 === 1 ? '#65E6B5' : '#F8FAFC')
    });
  }
}

function resizeCanvas() {
  const rect = stage.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (!app.hasPositioned) {
    app.petRelX = 0.5;
    app.petRelY = rect.width < 680 ? 0.78 : 0.72;
    app.petX = rect.width * app.petRelX;
    app.petY = Math.min(rect.height - app.petSize * 0.58, rect.height * app.petRelY);
    app.hasPositioned = true;
  } else if (app.dockEdge === 'left') {
    app.petX = app.petSize * 0.24;
    app.petY = clamp(rect.height * app.petRelY, app.petSize * 0.5, rect.height - app.petSize * 0.5);
  } else if (app.dockEdge === 'right') {
    app.petX = rect.width - app.petSize * 0.24;
    app.petY = clamp(rect.height * app.petRelY, app.petSize * 0.5, rect.height - app.petSize * 0.5);
  } else if (app.dockEdge === 'top') {
    app.petX = clamp(rect.width * app.petRelX, app.petSize * 0.5, rect.width - app.petSize * 0.5);
    app.petY = app.petSize * 0.24;
  } else {
    app.petX = clamp(rect.width * app.petRelX, app.petSize * 0.52, rect.width - app.petSize * 0.52);
    app.petY = clamp(rect.height * app.petRelY, app.petSize * 0.52, rect.height - app.petSize * 0.55);
  }
  if (app.isOpen) {
    const isMob = rect.width < 768;
    if (app.lastIsMobile !== undefined && app.lastIsMobile !== isMob) renderGalaxyCards(true);
    else positionGalaxyCards();
    app.lastIsMobile = isMob;
  } else {
    app.lastIsMobile = rect.width < 768;
  }
}

function currentMood() {
  if (app.overrideMood !== 'live') return app.overrideMood;
  return app.summary?.petState?.mood || 'confused';
}

function currentPlanets() {
  const real = app.summary?.petState?.planets;
  return Array.isArray(real) && real.length > 0 ? real : [];
}

function currentFocusState() {
  const ps = app.summary?.petState;
  const focusMode = ps?.focusMode || 'auto';
  const focusTarget = ps?.focusTarget || ps?.focusProvider || app.summary?.pet?.focusProvider || 'auto';
  return { focusMode, focusTarget };
}

function visibleGalaxyPlanets() {
  const planets = currentPlanets();
  const { focusMode, focusTarget } = currentFocusState();
  if (focusMode === 'planet') {
    const locked = planets.find((p) => (p.id || p.provider) === focusTarget);
    if (locked) return [locked];
  }
  return planets;
}

function syncFocusSelect() {
  const sel = el('focusSelect');
  if (!sel) return;
  const planets = currentPlanets();
  const { focusTarget } = currentFocusState();
  const opts = [
    `<option value="auto">自动追踪</option>`,
    `<option value="all">☀ 全部总览</option>`,
    ...planets.map((p) => {
      const pid = p.id || p.provider;
      const pct = p.activeRemainingPercent !== null && p.activeRemainingPercent !== undefined ? ` (${p.activeRemainingPercent}%)` : '';
      return `<option value="${escapeHtml(pid)}">${escapeHtml(p.shortLabel || p.label)}${pct}</option>`;
    })
  ];
  sel.innerHTML = opts.join('');
  sel.value = Array.from(sel.options).some((o) => o.value === focusTarget) ? focusTarget : 'auto';
}

function renderOrbitDock() {
  const dock = el('orbitDock');
  const hint = el('stageHint');
  if (!dock) return;
  const planets = currentPlanets();
  if (!app.isOpen || planets.length === 0) {
    dock.classList.add('hidden');
    if (hint) hint.classList.remove('hidden');
    return;
  }
  if (hint) hint.classList.add('hidden');
  dock.classList.remove('hidden');
  const { focusTarget } = currentFocusState();
  dock.innerHTML = [
    `<button class="dock-chip ${focusTarget === 'auto' ? 'active' : ''}" data-focus-target="auto" type="button"><span class="dock-dot" style="background:linear-gradient(135deg,#93c5fd,#c4b5fd)"></span>自动追踪</button>`,
    `<button class="dock-chip ${focusTarget === 'all' ? 'active' : ''}" data-focus-target="all" type="button"><span class="dock-dot" style="background:linear-gradient(135deg,#e0f2fe,#c4b5fd,#f5c2e7)"></span>✦ 全部 (${planets.length})</button>`,
    ...planets.map((p) => {
      const pid = p.id || p.provider;
      const pctStr = p.activeRemainingPercent !== null && p.activeRemainingPercent !== undefined ? ` ${p.activeRemainingPercent}%` : '';
      return `<button class="dock-chip ${focusTarget === pid ? 'active' : ''}" data-focus-target="${escapeHtml(pid)}" type="button"><span class="dock-dot" style="background:${p.color}"></span>${escapeHtml(p.shortLabel || p.label)}<span class="tabular-nums" style="opacity:.82">${pctStr}</span></button>`;
    })
  ].join('');
  dock.querySelectorAll('.dock-chip').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setFocusTarget(btn.dataset.focusTarget);
    });
  });
}

async function setFocusTarget(target) {
  app.overrideMood = 'live';
  document.querySelectorAll('#moodPills .pill').forEach((b) => b.classList.toggle('active', b.dataset.mood === 'live'));
  try {
    await fetch(`/api/config?t=${Date.now()}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pet: { focusProvider: target } })
    });
    await fetchSummary(true);
    if (target === 'all') showToast('中心太阳：显示全部账号状态');
    else if (target === 'auto') showToast('自动追踪：跟随当前活跃账号');
    else {
      const p = currentPlanets().find((x) => (x.id || x.provider) === target);
      showToast(p ? `已锁定 ${p.shortLabel || p.label}${p.activeRemainingPercent != null ? ' · ' + p.activeRemainingPercent + '%' : ''}` : '已切换关注星体');
    }
    if (app.ctxMenuOpen) renderAppleCtxMenu();
  } catch {
    showToast('切换关注星体失败');
  }
}

function updateMoodBadge() {
  const m = currentMood();
  const ps = app.summary?.petState;
  const badge = el('petMoodBadge');
  if (app.overrideMood === 'live' && ps) {
    const pctText = ps.effectivePercent !== null && ps.effectivePercent !== undefined ? ` ${ps.effectivePercent}%` : '';
    badge.textContent = `${MOOD_LABELS[m] || m} · ${ps.sourceLabel || ''}${pctText}`;
  } else {
    badge.textContent = `预览 · ${MOOD_LABELS[m] || m}`;
  }
}

function triggerResetBubble(text, color = '#65E6B5') {
  app.resetBubble = { active: true, text, color, t: 0, maxT: 18 };
  spawnBurst(app.petX, app.petY - app.petSize * 0.45, color, 7, 'star');
  spawnBurst(app.petX, app.petY - app.petSize * 0.42, '#FFFFFF', 4, 'heart');
}

function basePoseForMood(mood) {
  if (mood === 'reading') return 'reading';
  if (mood === 'energetic') return 'energetic';
  if (mood === 'tired') return 'tired';
  if (mood === 'low') return 'low';
  if (mood === 'weak') return 'weak';
  if (mood === 'depleted') return 'depleted';
  return 'good';
}

function desiredPoseKey(mood, stage2) {
  if (app.dockEdge !== 'none') return 'good';
  if (stage2 >= 0.06) return 'brain';
  if (app.recharge.active) return 'energetic';
  if (app.idleAct.name !== 'none') return ACTION_POSE_MAP[app.idleAct.name] || 'good';
  return basePoseForMood(mood);
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Natural "动动停停" burst-and-rest envelope: moves playfully during activeFrac of period, then rests calmly!
function limbBurstEnv(t, period, activeFrac, phase = 0) {
  const cyc = ((t + phase) % period + period) % period / period;
  if (cyc >= activeFrac) return 0;
  const u = cyc / activeFrac;
  return smoothstep(0, 0.22, u) * (1 - smoothstep(0.76, 1.0, u));
}

// Cinema-grade 3D Elastic Spin-Hop transition curve (clean edge-on swap + juicy landing squash-and-stretch!)
function morphSpringCurve(m, kind = 'spin') {
  if (m >= 1) return { sx: 1, sy: 1, jumpY: 0, tilt: 0, prevAlpha: 0, curAlpha: 1, ribbonAlpha: 0, landPulse: 0 };
  if (kind === 'gentle') {
    // Seamless crown split between good <-> brain without spinning away
    const s = Math.sin(m * Math.PI);
    return {
      sx: 1 + s * 0.06,
      sy: 1 - s * 0.05,
      jumpY: -s * 6,
      tilt: 0,
      prevAlpha: 1 - smoothstep(0.32, 0.58, m),
      curAlpha: smoothstep(0.38, 0.64, m),
      ribbonAlpha: 0,
      landPulse: 0
    };
  }
  let sx = 1, sy = 1, jumpY = 0, tilt = 0, landPulse = 0;
  if (m < 0.16) {
    // Phase 1: Anticipation crouch
    const p = easeInOutCubic(m / 0.16);
    sx = lerp(1.0, 1.18, p);
    sy = lerp(1.0, 0.80, p);
    jumpY = lerp(0, 7, p);
    tilt = lerp(0, -0.06, p);
  } else if (m < 0.46) {
    // Phase 2: Spring launch + 3D horizontal turn toward edge-on (1.18 -> 0.06)
    const p = (m - 0.16) / 0.30;
    const up = easeOutCubic(p);
    const spinIn = easeInOutCubic(p);
    sx = lerp(1.18, 0.06, spinIn);
    sy = lerp(0.82, 1.11, up);
    jumpY = lerp(7, -32, up);
    tilt = lerp(-0.06, 0.13, up);
  } else if (m < 0.78) {
    // Phase 3: Crisp post-swap 3D unfold + gravity drop-in (0.06 -> 1.14)
    const p = (m - 0.46) / 0.32;
    const unfold = easeOutBack(p);
    const drop = p * p;
    sx = clamp(lerp(0.06, 1.04, unfold), 0.06, 1.18);
    sy = lerp(1.11, 0.90, drop);
    jumpY = lerp(-32, 4, drop);
    tilt = lerp(-0.11, 0.02, p);
  } else {
    // Phase 4: Juicy damped Pixar landing squash-and-stretch settle
    const q = (m - 0.78) / 0.22;
    const bounce = Math.sin(q * Math.PI) * (1 - q * 0.45);
    sx = 1 + bounce * 0.16;
    sy = 1 - bounce * 0.15;
    jumpY = bounce * 4;
    tilt = 0;
    landPulse = Math.sin(q * Math.PI);
  }
  const prevAlpha = m < 0.46 ? 1 : 0;
  const curAlpha = m >= 0.46 ? 1 : 0;
  const ribbonAlpha = Math.min(smoothstep(0.10, 0.28, m), 1 - smoothstep(0.68, 0.94, m));
  return { sx, sy, jumpY, tilt, prevAlpha, curAlpha, ribbonAlpha, landPulse };
}

function drawMagicSpinRibbon(k, m, ribbonAlpha, landPulse, t) {
  if (ribbonAlpha <= 0.01 && landPulse <= 0.01) return;
  const isOrange = app.skin === 'orange';
  const c1 = isOrange ? '#FDE68A' : '#C4B5FD';
  const c2 = isOrange ? '#FDBA74' : '#BAE6FD';
  ctx.save();
  if (ribbonAlpha > 0.01) {
    const spinAng = m * Math.PI * 2.8;
    // Two sweeping stardust ribbon arcs hugging the 3D spin
    for (let r = 0; r < 2; r++) {
      ctx.save();
      ctx.globalAlpha = ribbonAlpha * (r === 0 ? 0.82 : 0.62);
      ctx.rotate((r === 0 ? -0.24 : 0.22) + Math.sin(spinAng) * 0.14);
      ctx.strokeStyle = r === 0 ? c1 : c2;
      ctx.lineWidth = (r === 0 ? 4.2 : 2.8) * k;
      ctx.lineCap = 'round';
      ctx.beginPath();
      const startA = spinAng + r * Math.PI;
      ctx.ellipse(0, (r === 0 ? -18 : 26) * k, (162 - r * 22) * k, (44 - r * 8) * k, 0, startA, startA + Math.PI * 0.85);
      ctx.stroke();
      ctx.restore();
    }
    // Orbiting crisp 4-point sparkles around the spin apex
    for (let i = 0; i < 6; i++) {
      const a = spinAng * 1.15 + (i * Math.PI * 2) / 6;
      const rx = (128 + (i % 2) * 34) * k;
      const ry = (56 + (i % 3) * 18) * k;
      const sx = Math.cos(a) * rx;
      const sy = Math.sin(a) * ry - 10 * k;
      const starSz = (4.2 + (i % 3) * 1.8) * k * (0.7 + 0.3 * Math.sin(t * 14 + i));
      drawFourStar(sx, sy, starSz, i % 2 === 0 ? '#FFFFFF' : c1, ribbonAlpha * 0.95);
    }
  }
  // Crisp soft magical shockwave ring on landing touchdown
  if (landPulse > 0.02) {
    const prog = clamp((m - 0.78) / 0.22, 0, 1);
    ctx.globalAlpha = (1 - prog) * 0.58;
    ctx.strokeStyle = c1;
    ctx.lineWidth = 2.6 * k * (1 - prog * 0.5);
    ctx.beginPath();
    ctx.ellipse(0, 214 * k, (95 + prog * 115) * k, (22 + prog * 20) * k, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function updatePoseMorph(targetPose, dt, center) {
  const pm = app.poseMorph;
  if (pm.current !== targetPose) {
    const isBrainPair = (pm.current === 'good' && targetPose === 'brain') || (pm.current === 'brain' && targetPose === 'good');
    pm.prev = pm.current;
    pm.current = targetPose;
    pm.t = 0;
    pm.kind = isBrainPair ? 'gentle' : 'spin';
    pm.dur = isBrainPair ? 0.34 : 0.56;
    if (!isBrainPair) {
      const col = app.skin === 'orange' ? '#FDE68A' : '#C4B5FD';
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI * 2) / 6 + Math.random() * 0.4;
        spawnParticle({
          x: center.x + Math.cos(a) * app.petSize * 0.22,
          y: center.y + Math.sin(a) * app.petSize * 0.16,
          vx: Math.cos(a) * (42 + Math.random() * 34),
          vy: Math.sin(a) * 28 - 22,
          size: 4.0 + Math.random() * 2.6,
          kind: i % 3 === 0 ? 'heart' : 'star',
          color: i % 2 === 0 ? '#FFFFFF' : col,
          maxLife: 0.65 + Math.random() * 0.25
        });
      }
    }
  }
  if (pm.t < 1) {
    pm.t = Math.min(1, pm.t + dt / pm.dur);
  }
}

function startIdleAction(forcedName = null) {
  const mood = currentMood();
  if (app.isOpen || app.dragging || app.recharge.active || app.dockEdge !== 'none') return;
  let pool;
  if (forcedName) {
    pool = [forcedName];
  } else if (mood === 'depleted') {
    pool = ['sleep_bubble'];
  } else if (mood === 'weak') {
    return; // stay genuinely weak & collapsed unless user explicitly triggers an action!
  } else if (mood === 'tired') {
    pool = ['stretch_yawn', 'doze_nod'];
  } else if (mood === 'low') {
    pool = ['shy_peek', 'adjust_scarf', 'curious_look'];
  } else if (mood === 'energetic' || mood === 'good' || mood === 'reading') {
    pool = ['read_book', 'wave_hello', 'curious_look', 'fluff_shake', 'happy_hop', 'adjust_scarf', 'chase_firefly', 'shy_peek', 'stretch_yawn'];
  } else {
    pool = ['read_book', 'wave_hello', 'curious_look', 'fluff_shake', 'happy_hop', 'stretch_yawn', 'adjust_scarf', 'chase_firefly', 'doze_nod', 'shy_peek'];
  }
  const name = pool[Math.floor(Math.random() * pool.length)];
  const durs = {
    read_book: 5.2,
    wave_hello: 2.35,
    curious_look: 2.9,
    fluff_shake: 1.35,
    happy_hop: 1.55,
    stretch_yawn: 2.5,
    adjust_scarf: 2.0,
    chase_firefly: 3.6,
    doze_nod: 2.8,
    shy_peek: 2.4,
    sleep_bubble: 2.7
  };
  app.idleAct = { name, t: 0, dur: durs[name] || 2.2, seed: Math.random() * 10, firedMid: false };
  const c = effectivePetCenter();
  if (name === 'fluff_shake') {
    spawnBurst(c.x, c.y - app.petSize * 0.25, '#FFFFFF', 5, 'heart');
    spawnBurst(c.x, c.y - app.petSize * 0.30, '#A78BFA', 4, 'star');
  } else if (name === 'adjust_scarf') {
    spawnBurst(c.x, c.y + app.petSize * 0.10, '#F8D778', 4, 'heart');
  } else if (name === 'happy_hop' || name === 'shy_peek' || name === 'wave_hello') {
    spawnBurst(c.x, c.y - app.petSize * 0.38, '#F472B6', 4, 'heart');
  }
}

async function fetchSummary(silent = true) {
  try {
    const res = await fetch(`/api/summary?t=${Date.now()}`);
    if (!res.ok) throw new Error('offline');
    const next = await res.json();

    // Detect real quota recovery & window reset reached!
    const nextPlanets = next.petState?.planets || [];
    for (const p of nextPlanets) {
      const pKey = p.id || p.provider;
      const pTitle = p.shortLabel || p.label;
      const prev = app.lastKnownMinByProvider[pKey];
      const cur = p.activeRemainingPercent;
      if (prev !== undefined && prev !== null && cur !== null && cur - prev >= 15) {
        triggerRecharge(p.color || '#65E6B5');
        triggerResetBubble(`✦ ${pTitle} 额度已回满`, p.color || '#65E6B5');
      }
      if (cur !== null) app.lastKnownMinByProvider[pKey] = cur;

      for (const acc of (p.accounts || [])) {
        for (const [wKey, wLabel, win] of [
          ['5h', '5h', acc.window5h],
          ['7d', '7d 周额度', acc.windowWeekly]
        ]) {
          if (!win) continue;
          const stateKey = `${acc.id}:${wKey}`;
          const prevSec = app.prevWindowState[stateKey];
          const curSec = win.resetsInSec;
          const reached = win.resetElapsed || (curSec !== null && curSec <= 0);
          const dedupKey = `${stateKey}:${win.resetsAt || 'now'}`;
          if (prevSec !== undefined && prevSec > 0 && reached && !app.notifiedResets.has(dedupKey)) {
            app.notifiedResets.add(dedupKey);
            triggerResetBubble(`✦ ${pTitle} ${wLabel}已重置`, p.color || '#65E6B5');
            triggerRecharge(p.color || '#65E6B5');
          }
          if (curSec !== null && curSec !== undefined) {
            app.prevWindowState[stateKey] = curSec;
          }
        }
      }
    }

    app.summary = next;
    if (next.pet?.skin && (next.pet.skin === 'orange' || next.pet.skin === 'obsidian')) {
      app.skin = next.pet.skin;
      document.querySelectorAll('#skinPills .pill').forEach((b) => b.classList.toggle('active', b.dataset.skin === app.skin));
    }
    syncFocusSelect();
    updateMoodBadge();
    renderOrbitDock();
    if (app.isOpen) renderGalaxyCards(true);
    if (!silent) showToast('已同步最新配额');
  } catch {
    if (!silent) showToast('采集服务离线');
  }
}

function triggerRecharge(color = '#65E6B5') {
  app.recharge = { active: true, t: 0, color };
  spawnBurst(app.petX, app.petY - app.petSize * 0.45, color, 8, 'star');
}

function spawnParticle(p) {
  if (app.particles.length > 90) app.particles.shift();
  app.particles.push({
    x: p.x,
    y: p.y,
    vx: p.vx ?? (Math.random() - 0.5) * 24,
    vy: p.vy ?? (-22 - Math.random() * 28),
    life: 0,
    maxLife: p.maxLife ?? (1.1 + Math.random() * 0.8),
    size: p.size ?? (5 + Math.random() * 5),
    kind: p.kind || 'heart',
    color: p.color || '#FFFFFF'
  });
}

function spawnBurst(x, y, color, count, kind = 'heart') {
  for (let i = 0; i < count; i++) {
    const ang = -Math.PI * 0.9 + Math.random() * Math.PI * 0.8;
    const spd = 30 + Math.random() * 65;
    spawnParticle({
      x: x + (Math.random() - 0.5) * 26,
      y: y + (Math.random() - 0.5) * 14,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - 12,
      size: 5 + Math.random() * 5,
      kind,
      color,
      maxLife: 0.9 + Math.random() * 0.7
    });
  }
}

function setOpenState(nextOpen) {
  if (app.isOpen === nextOpen) return;
  app.isOpen = nextOpen;
  app.openTarget = nextOpen ? 1 : 0;
  app.idleAct.name = 'none';
  if (nextOpen) {
    app.resetBubble.active = false;
    spawnBurst(app.petX, app.petY - app.petSize * 0.35, '#A78BFA', 10, 'star');
    spawnBurst(app.petX, app.petY - app.petSize * 0.32, '#FFFFFF', 5, 'heart');
    renderOrbitDock();
    renderGalaxyCards(false);
  } else {
    app.hoverSolarId = null;
    app.solarHitNodes = [];
    renderOrbitDock();
    const cards = cardsLayer.querySelectorAll('.planet-card');
    cards.forEach((c) => {
      const r = c.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      spawnBurst(r.left - sr.left + r.width / 2, r.top - sr.top + r.height / 2, '#A78BFA', 6, 'star');
      c.classList.remove('visible');
    });
    setTimeout(() => {
      if (!app.isOpen) cardsLayer.innerHTML = '';
    }, 340);
  }
}

function effectivePetCenter() {
  const rect = stage.getBoundingClientRect();
  const S = app.petSize;
  const peekOut = app.isOpen ? 1 : app.edgePeek;
  let x = app.petX;
  let y = app.petY;
  if (app.dockEdge === 'left') {
    x = lerp(S * 0.22, S * 0.62, peekOut);
  } else if (app.dockEdge === 'right') {
    x = lerp(rect.width - S * 0.22, rect.width - S * 0.62, peekOut);
  } else if (app.dockEdge === 'top') {
    y = lerp(S * 0.22, S * 0.62, peekOut);
  }
  // When opening near top/left/right, glide smoothly so the solar system always blooms cleanly above the head!
  if (app.openProgress > 0.001) {
    const moveEase = easeOutCubic(app.openProgress);
    const isMobile = rect.width < 768;
    if (isMobile) {
      x = lerp(x, rect.width * 0.5, moveEase);
      y = lerp(y, 198, moveEase);
    } else {
      const minOpenY = Math.max(S * 1.85, 290);
      const targetY = Math.max(y, Math.min(minOpenY, rect.height - S * 0.72 - 42));
      y = lerp(y, targetY, moveEase);
      const minOpenX = Math.min(rect.width * 0.5, 360);
      const targetX = clamp(x, minOpenX, rect.width - minOpenX);
      x = lerp(x, targetX, moveEase);
    }
  }
  return { x, y };
}

function computeGalaxyGeometry() {
  const rect = stage.getBoundingClientRect();
  const planets = currentPlanets();
  const S = app.petSize;
  const isMobile = rect.width < 768;

  let baseCenterX = app.petX;
  let baseCenterY = app.petY;
  if (app.dockEdge === 'left') baseCenterX = S * 0.62;
  else if (app.dockEdge === 'right') baseCenterX = rect.width - S * 0.62;
  else if (app.dockEdge === 'top') baseCenterY = S * 0.62;

  const centerX = isMobile ? rect.width * 0.5 : clamp(baseCenterX, Math.min(rect.width * 0.5, 360), rect.width - Math.min(rect.width * 0.5, 360));
  const minOpenY = Math.max(S * 1.85, 290);
  const centerY = isMobile ? 198 : Math.max(baseCenterY, Math.min(minOpenY, rect.height - S * 0.72 - 42));

  const coreX = centerX;
  const coreY = isMobile ? 96 : Math.max(92, centerY - Math.max(S * 1.15, 166));

  return { coreX, coreY, dirY: -1, isMobile, centerX, centerY, planets };
}

function barColor(pct) {
  if (pct === null || pct === undefined) return '#64748B';
  if (pct >= 70) return '#65E6B5';
  if (pct >= 45) return '#F8D778';
  if (pct >= 20) return '#FF9F5A';
  return '#FF7979';
}

function formatResetDetail(prefix, win) {
  if (!win) return `${prefix}：待同步`;
  if (win.resetElapsed) return `<span class="is-ready">${prefix}：已重置</span>`;
  const sec = win.resetsInSec;
  if (sec === null || sec === undefined) return `${prefix}：未设置`;
  if (sec <= 0) return `<span class="is-ready">${prefix}：即将重置</span>`;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${prefix}：${d}天 ${h}小时后`;
  if (h > 0) return `${prefix}：${h}小时 ${m}分后`;
  return `${prefix}：${Math.max(1, m)}分钟后`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderGalaxyCards(instant = false) {
  const planets = visibleGalaxyPlanets();
  const { focusMode, focusTarget } = currentFocusState();
  cardsLayer.innerHTML = '';

  planets.forEach((planet, idx) => {
    const accounts = planet.accounts || [];
    if (accounts.length === 0) return;
    const acc = accounts[0];
    const pid = planet.id || planet.provider;
    const isLocked = focusMode === 'planet' && focusTarget === pid;
    const displayName = app.revealFull ? (acc.fullName || acc.name) : acc.name;

    const card = document.createElement('div');
    card.className = `${instant ? 'planet-card visible' : 'planet-card'}${isLocked ? ' is-selected' : ''}`;

    const meterBlock = (label, resetPrefix, win) => {
      const pct = win ? win.remainingPercent : null;
      const col = barColor(pct);
      const trackCls = pct === null ? 'pc-bar-track unsynced' : 'pc-bar-track';
      return `
        <div class="pc-meter-group">
          <div class="pc-row">
            <span class="pc-row-label">${label}</span>
            <div class="${trackCls}">
              <div class="pc-bar-fill" style="width:${pct ?? 0}%;background:${col};box-shadow:0 0 10px ${col}66"></div>
            </div>
            <span class="pc-pct tabular-nums" style="color:${pct !== null && pct <= 20 ? '#FF7979' : '#F5F5F7'}">${pct !== null ? pct + '%' : '--'}</span>
          </div>
          <div class="pc-reset-sub tabular-nums"><span>${formatResetDetail(resetPrefix, win)}</span></div>
        </div>
      `;
    };

    const isAgy = planet.provider === 'antigravity';
    const claudeBlocks = [
      acc.claude5h ? meterBlock('Claude 5h', 'Claude 5h 重置', acc.claude5h) : '',
      acc.claudeWeekly ? meterBlock('Claude 7d', 'Claude 7d 重置', acc.claudeWeekly) : ''
    ].join('');

    card.innerHTML = `
      <div class="pc-head">
        <span class="pc-brand">
          <span class="pc-orb" style="background:${planet.color};box-shadow:0 0 10px ${planet.color}"></span>
          ${escapeHtml(planet.label)}
        </span>
        <div class="pc-badges">
          ${planet.isActiveNow ? '<span class="pc-live">活跃</span>' : ''}
          <span class="pc-plan">${escapeHtml(acc.planLabel || '')}</span>
        </div>
      </div>
      <div class="pc-email">${escapeHtml(displayName)}</div>
      ${meterBlock(isAgy ? 'Gemini 5h' : '5h 额度', isAgy ? 'Gemini 5h 重置' : '5h 重置', acc.window5h)}
      ${meterBlock(isAgy ? 'Gemini 7d' : '7d 周额', isAgy ? 'Gemini 7d 重置' : '7d 重置', acc.windowWeekly)}
      ${claudeBlocks}
      <div class="pc-foot">
        <span>${escapeHtml(acc.statusText || '')}</span>
        <div class="pc-foot-actions">
          ${planet.provider === 'antigravity'
            ? `<button type="button" class="pc-sync-btn" data-sync-id="${escapeHtml(acc.id)}">同步 CLI</button>`
            : ''}
          <button type="button" class="pc-focus-btn" data-card-focus="${escapeHtml(isLocked ? 'all' : pid)}">${isLocked ? '☀ 全部' : '锁定此星'}</button>
        </div>
      </div>
    `;

    cardsLayer.appendChild(card);
    if (!instant) {
      setTimeout(() => { if (app.isOpen) card.classList.add('visible'); }, 260 + idx * 45);
    }
  });

  positionGalaxyCards();

  cardsLayer.querySelectorAll('.pc-focus-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setFocusTarget(btn.dataset.cardFocus);
    });
  });

  cardsLayer.querySelectorAll('.pc-sync-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      btn.textContent = '同步中...';
      try {
        const r = await fetch(`/api/accounts/${encodeURIComponent(btn.dataset.syncId)}/sync-cli?t=${Date.now()}`, { method: 'POST' });
        if (r.ok) {
          await fetchSummary(true);
          showToast('已同步当前 CLI 实时配额');
        } else {
          let errMsg = '同步失败';
          try {
            const payload = await r.json();
            if (payload?.error) errMsg = payload.error;
          } catch {}
          btn.textContent = '同步 CLI';
          showToast(errMsg);
        }
      } catch {
        btn.textContent = '同步 CLI';
        showToast('同步失败');
      }
    });
  });
}

function positionGalaxyCards() {
  if (!app.isOpen) return;
  const rect = stage.getBoundingClientRect();
  const geo = computeGalaxyGeometry();
  const cards = Array.from(cardsLayer.querySelectorAll('.planet-card'));
  if (cards.length === 0) return;

  if (geo.isMobile) {
    cards.forEach((c) => { c.style.left = ''; c.style.top = ''; });
    return;
  }

  const cw = cards[0].offsetWidth || 240;
  const cx = geo.centerX;
  const midY = clamp(geo.coreY + 56, 150, rect.height - 170);
  const sideOffset = Math.max(305, Math.min(355, rect.width * 0.28));
  const leftX = clamp(cx - sideOffset, cw * 0.5 + 14, rect.width - cw * 0.5 - 14);
  const rightX = clamp(cx + sideOffset, cw * 0.5 + 14, rect.width - cw * 0.5 - 14);

  if (cards.length === 1) {
    const ch = cards[0].offsetHeight || 220;
    cards[0].style.left = `${rightX}px`;
    cards[0].style.top = `${clamp(midY, ch * 0.5 + 16, rect.height - ch * 0.5 - 64)}px`;
    return;
  }

  if (cards.length === 2) {
    const xs = [leftX, rightX];
    cards.forEach((c, i) => {
      const ch = c.offsetHeight || 220;
      c.style.left = `${xs[i]}px`;
      c.style.top = `${clamp(midY, ch * 0.5 + 16, rect.height - ch * 0.5 - 64)}px`;
    });
    return;
  }

  // 3+ cards: balanced bin-packing into left & right columns by measured height (zero overlap!)
  const measured = cards.map((c) => ({ c, h: c.offsetHeight || 200 }));
  const sorted = [...measured].sort((a, b) => b.h - a.h);
  const leftCol = [];
  const rightCol = [];
  let leftSum = 0, rightSum = 0;
  for (const item of sorted) {
    if (rightSum <= leftSum) { rightCol.push(item); rightSum += item.h; }
    else { leftCol.push(item); leftSum += item.h; }
  }

  const placeCol = (col, x) => {
    const gap = 12;
    const totalH = col.reduce((s, it) => s + it.h, 0) + gap * Math.max(0, col.length - 1);
    const maxBottom = rect.height - 62;
    let curTop = clamp(midY - totalH * 0.5, 14, Math.max(14, maxBottom - totalH));
    for (const it of col) {
      it.c.style.left = `${x}px`;
      it.c.style.top = `${curTop + it.h * 0.5}px`;
      curTop += it.h + gap;
    }
  };
  placeCol(leftCol, leftX);
  placeCol(rightCol, rightX);
}

function drawHandHeart(x, y, size, color, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, size * 0.35);
  ctx.bezierCurveTo(-size * 0.75, -size * 0.25, -size * 0.65, -size * 0.95, 0, -size * 0.42);
  ctx.bezierCurveTo(size * 0.65, -size * 0.95, size * 0.75, -size * 0.25, 0, size * 0.35);
  ctx.fill();
  ctx.restore();
}

function drawFourStar(x, y, size, color, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? size : size * 0.32;
    const a = (i * Math.PI) / 4;
    if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawFiveStar(x, y, size, color, alpha = 1, rot = 0) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? size : size * 0.44;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawGhostSoul(x, y, size, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(232, 238, 255, 0.85)';
  ctx.beginPath();
  ctx.arc(0, -size * 0.2, size * 0.55, Math.PI, 0);
  ctx.lineTo(size * 0.55, size * 0.48);
  ctx.quadraticCurveTo(size * 0.28, size * 0.25, 0, size * 0.48);
  ctx.quadraticCurveTo(-size * 0.28, size * 0.25, -size * 0.55, size * 0.48);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#1B1E2B';
  ctx.beginPath();
  ctx.arc(-size * 0.18, -size * 0.22, size * 0.08, 0, Math.PI * 2);
  ctx.arc(size * 0.18, -size * 0.22, size * 0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawResetBubble(cx, topY, t) {
  const rb = app.resetBubble;
  if (!rb.active) return;
  const fadeIn = clamp(rb.t / 0.28, 0, 1);
  const fadeOut = rb.t > rb.maxT - 0.6 ? clamp((rb.maxT - rb.t) / 0.6, 0, 1) : 1;
  const alpha = fadeIn * fadeOut;
  const scale = easeOutBack(fadeIn);
  const bob = Math.sin(t * 3.4) * 3.5;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = '600 12px "Segoe UI", "PingFang SC", sans-serif';
  const textW = ctx.measureText(rb.text).width;
  const padX = 12;
  const bw = textW + padX * 2 + 12;
  const bh = 28;
  const rect = stage.getBoundingClientRect();
  const bx = clamp(cx, bw * 0.5 + 10, rect.width - bw * 0.5 - 10);
  const by = Math.max(24, topY + bob);

  ctx.translate(bx, by);
  ctx.scale(scale, scale);

  // Soft glow
  ctx.shadowColor = rb.color + '66';
  ctx.shadowBlur = 14;
  ctx.fillStyle = 'rgba(24, 27, 40, 0.92)';
  ctx.strokeStyle = rb.color + '99';
  ctx.lineWidth = 1.2;

  const r = 14;
  ctx.beginPath();
  ctx.roundRect(-bw / 2, -bh / 2, bw, bh, r);
  ctx.fill();
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Tiny speech tail
  ctx.fillStyle = 'rgba(24, 27, 40, 0.92)';
  ctx.beginPath();
  ctx.moveTo(-5, bh / 2 - 1);
  ctx.lineTo(0, bh / 2 + 6);
  ctx.lineTo(5, bh / 2 - 1);
  ctx.closePath();
  ctx.fill();

  // Status dot + text
  ctx.fillStyle = rb.color;
  ctx.beginPath();
  ctx.arc(-bw / 2 + 12, 0, 3.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#F5F5F7';
  ctx.textBaseline = 'middle';
  ctx.fillText(rb.text, -bw / 2 + 21, 0.5);
  ctx.restore();
}

function drawParticles(dt) {
  for (let i = app.particles.length - 1; i >= 0; i--) {
    const p = app.particles[i];
    p.life += dt;
    if (p.life >= p.maxLife) { app.particles.splice(i, 1); continue; }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.985;
    const t = p.life / p.maxLife;
    const alpha = t < 0.18 ? t / 0.18 : 1 - (t - 0.18) / 0.82;
    if (p.kind === 'heart') drawHandHeart(p.x, p.y, p.size, p.color, alpha);
    else if (p.kind === 'star') drawFourStar(p.x, p.y, p.size, p.color, alpha);
    else if (p.kind === 'soul') drawGhostSoul(p.x, p.y, p.size * 1.4, alpha * 0.85);
    else if (p.kind === 'zzz') {
      ctx.save(); ctx.globalAlpha = alpha * 0.85;
      ctx.font = `700 ${Math.round(p.size * 1.6)}px "Segoe UI", sans-serif`;
      ctx.fillStyle = '#C4B5FD'; ctx.fillText('Z', p.x, p.y); ctx.restore();
    } else if (p.kind === 'sweat') {
      ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = '#7DD3FC';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - p.size);
      ctx.quadraticCurveTo(p.x + p.size * 0.8, p.y + p.size * 0.3, p.x, p.y + p.size * 0.85);
      ctx.quadraticCurveTo(p.x - p.size * 0.8, p.y + p.size * 0.3, p.x, p.y - p.size);
      ctx.fill(); ctx.restore();
    }
  }
}

function render(nowMs) {
  const dt = Math.min(0.05, (nowMs - app.lastFrameMs) / 1000);
  app.lastFrameMs = nowMs;
  const t = nowMs / 1000;
  const rect = stage.getBoundingClientRect();
  ctx.clearRect(0, 0, rect.width, rect.height);

  if (!imagesReady) { requestAnimationFrame(render); return; }

  const mood = currentMood();

  // Edge peek & hover hand-wave smoothing
  const wantPeek = (app.dockEdge !== 'none' && (app.hoveringPet || app.isOpen || app.resetBubble.active)) ? 1 : 0;
  app.edgePeek += (wantPeek - app.edgePeek) * Math.min(1, dt * 10);
  const wantWave = (app.hoveringPet && !app.isOpen && !app.dragging && app.idleAct.name === 'none') ? 1 : 0;
  app.hoverWave += (wantWave - app.hoverWave) * Math.min(1, dt * 8);
  const center = effectivePetCenter();

  // Open/close timeline
  if (app.openTarget !== app.openProgress) {
    const dur = app.openTarget === 1 ? app.openDurationMs : app.closeDurationMs;
    const step = (dt * 1000) / dur;
    app.openProgress = app.openTarget === 1 ? Math.min(1, app.openProgress + step) : Math.max(0, app.openProgress - step);
  }
  const op = app.openProgress;
  const stage1 = op < 0.15 ? Math.sin((op / 0.15) * Math.PI) : 0;
  const stage2 = clamp((op - 0.12) / 0.30, 0, 1);
  const stage3 = clamp((op - 0.36) / 0.34, 0, 1);
  const partEase = easeOutBack(stage2);

  const isDocked = app.dockEdge !== 'none';

  // Idle action scheduler (lively 7-13s companion cadence; paused while docked or expanded)
  if (!isDocked && nowMs >= app.nextIdleActAt && app.idleAct.name === 'none' && !app.isOpen && !app.dragging) {
    startIdleAction();
    app.nextIdleActAt = nowMs + 7500 + Math.random() * 6000;
  }
  let actTilt = 0, actHop = 0, actScaleX = 1, actScaleY = 1, actShakeX = 0;
  let actHandL = 0, actHandR = 0, actHandLY = 0, actHandRY = 0, actScarfExtra = 0;
  let actYawn = false, actLidExtra = 0, actLookOverride = null;
  let fireflyPos = null, sleepBubbleR = 0, joltMarkAlpha = 0;

  if (app.idleAct.name !== 'none') {
    app.idleAct.t += dt;
    const u = clamp(app.idleAct.t / app.idleAct.dur, 0, 1);
    const nm = app.idleAct.name;
    if (nm === 'wave_hello') {
      const env = Math.sin(u * Math.PI);
      const lift = smoothstep(0, 0.22, u) * (1 - smoothstep(0.78, 1, u));
      actTilt = -0.10 * env;
      actHandR = (-1.95 + Math.sin(u * Math.PI * 7.5) * 0.36) * lift;
      actHandRY = -22 * lift;
      actHandL = 0.28 * env;
      actHop = Math.abs(Math.sin(u * Math.PI * 3)) * 5 * env;
    } else if (nm === 'curious_look') {
      const wave = Math.sin(u * Math.PI * 2);
      actTilt = wave * 0.22;
      actShakeX = wave * 6;
      actLookOverride = { x: wave * 18, y: -4 };
      actHandL = Math.max(0, -wave) * 0.65 + 0.18 * Math.sin(u * Math.PI);
      actHandR = -Math.max(0, wave) * 0.65 - 0.18 * Math.sin(u * Math.PI);
      actHandLY = -Math.max(0, -wave) * 12;
      actHandRY = -Math.max(0, wave) * 12;
    } else if (nm === 'fluff_shake') {
      const env = Math.sin(u * Math.PI);
      actShakeX = Math.sin(u * Math.PI * 10) * 6.5 * env;
      actScaleX = 1 + 0.08 * env;
      actScaleY = 1 + 0.05 * env;
      actHandL = (0.85 + Math.sin(u * Math.PI * 12) * 0.35) * env;
      actHandR = (-0.85 - Math.sin(u * Math.PI * 12) * 0.35) * env;
      actHandLY = -12 * env;
      actHandRY = -12 * env;
    } else if (nm === 'happy_hop') {
      if (u < 0.22) {
        const s = u / 0.22;
        actScaleX = 1 + 0.12 * s; actScaleY = 1 - 0.14 * s;
        actHandL = -0.25 * s; actHandR = 0.25 * s;
      } else if (u < 0.72) {
        const air = (u - 0.22) / 0.50;
        const lift = Math.sin(air * Math.PI);
        actHop = lift * 28;
        actScaleX = 0.93; actScaleY = 1.10;
        actScarfExtra = -lift * 0.18;
        actHandL = 1.85 * lift;
        actHandR = -1.85 * lift;
        actHandLY = -26 * lift;
        actHandRY = -26 * lift;
      } else {
        const land = (u - 0.72) / 0.28;
        const b = Math.sin(land * Math.PI);
        actScaleX = 1 + 0.10 * b; actScaleY = 1 - 0.10 * b;
        actHandL = 0.45 * (1 - land); actHandR = -0.45 * (1 - land);
      }
    } else if (nm === 'stretch_yawn') {
      const env = Math.sin(u * Math.PI);
      actScaleX = 1 - 0.08 * env; actScaleY = 1 + 0.15 * env;
      actHandL = 2.02 * env; actHandR = -2.02 * env;
      actHandLY = -30 * env; actHandRY = -30 * env;
      actLidExtra = 0.55 * env;
      if (u > 0.25 && u < 0.75) actYawn = true;
    } else if (nm === 'adjust_scarf') {
      const env = Math.sin(u * Math.PI);
      const tug = Math.sin(u * Math.PI * 4) * env;
      actTilt = tug * 0.10;
      actScaleY = 1 + Math.abs(tug) * 0.05;
      actHandL = -0.62 * env + tug * 0.20;
      actHandR = 0.62 * env - tug * 0.20;
      actHandLY = -16 * env; actHandRY = -16 * env;
      actScarfExtra = tug * 0.14;
    } else if (nm === 'chase_firefly') {
      const env = Math.sin(u * Math.PI);
      const fx = center.x + Math.sin(u * Math.PI * 2.5) * app.petSize * 0.76;
      const fy = center.y - app.petSize * 0.56 + Math.sin(u * Math.PI * 5) * 24;
      fireflyPos = { x: fx, y: fy, alpha: env };
      const dx = fx - center.x, dy = fy - center.y;
      const d = Math.hypot(dx, dy) || 1;
      actLookOverride = { x: (dx / d) * 18, y: (dy / d) * 16 };
      actTilt = clamp((dx / app.petSize) * 0.20, -0.18, 0.18);
      actShakeX = clamp(dx * 0.08, -10, 10);
      const reachR = clamp(dx / (app.petSize * 0.45), 0, 1);
      const reachL = clamp(-dx / (app.petSize * 0.45), 0, 1);
      const swat = Math.sin(u * Math.PI * 10) * 0.24;
      actHandL = (0.28 + reachL * 1.48 + swat * reachL) * env;
      actHandR = (-0.28 - reachR * 1.48 + swat * reachR) * env;
      actHandLY = -22 * reachL * env;
      actHandRY = -22 * reachR * env;
      if (u > 0.92 && !app.idleAct.firedMid) {
        app.idleAct.firedMid = true;
        spawnBurst(fx, fy, '#FEF08A', 5, 'star');
      }
    } else if (nm === 'doze_nod') {
      if (u < 0.70) {
        const p = u / 0.70;
        actTilt = p * 0.18;
        actLidExtra = p * 0.78;
        actHop = -p * 6;
        // Slowly lift hand to rub sleepy eyes
        const rub = Math.sin(p * Math.PI * 3) * 0.16;
        actHandL = 0.72 * p + rub;
        actHandR = -0.35 * p;
        actHandLY = -18 * p;
      } else {
        const jolt = Math.sin(((u - 0.70) / 0.30) * Math.PI);
        actScaleY = 1 + 0.13 * jolt;
        actHop = jolt * 14;
        joltMarkAlpha = jolt;
        // Both arms fling open in startled surprise!
        actHandL = 1.55 * jolt;
        actHandR = -1.55 * jolt;
        actHandLY = -20 * jolt;
        actHandRY = -20 * jolt;
      }
    } else if (nm === 'shy_peek') {
      const env = Math.sin(u * Math.PI);
      actTilt = Math.sin(u * Math.PI * 2) * 0.11 * env;
      actScaleX = 1 - 0.05 * env;
      actScaleY = 1 - 0.04 * env;
    } else if (nm === 'sleep_bubble') {
      if (u < 0.78) {
        sleepBubbleR = (4 + 13 * easeOutCubic(u / 0.78));
        actScaleY = 1 + 0.04 * Math.sin(u * Math.PI);
      } else if (!app.idleAct.firedMid) {
        app.idleAct.firedMid = true;
        spawnBurst(center.x + app.petSize * 0.16, center.y - app.petSize * 0.05, '#C4B5FD', 6, 'star');
      }
    }
    if (app.idleAct.t >= app.idleAct.dur) app.idleAct.name = 'none';
  }

  // Natural blinking with occasional cute double-blink!
  if (nowMs >= app.nextBlinkAt && (isDocked || mood !== 'depleted')) {
    app.blinkProgress = 1;
    if (app.doubleBlinkQueued) {
      app.doubleBlinkQueued = false;
      app.nextBlinkAt = nowMs + (mood === 'tired' ? 1600 : 2500) + Math.random() * 2400;
    } else if (Math.random() < 0.28) {
      app.doubleBlinkQueued = true;
      app.nextBlinkAt = nowMs + 220;
    } else {
      app.nextBlinkAt = nowMs + (mood === 'tired' ? 1600 : 2500) + Math.random() * 2400;
    }
  }
  if (app.blinkProgress > 0) app.blinkProgress = Math.max(0, app.blinkProgress - dt * 6.2);

  // Human-like saccadic glance targets when cursor is away
  if (nowMs >= app.nextSaccadeAt) {
    const r = Math.random();
    if (r < 0.32) { app.saccadeX = 0; app.saccadeY = 0; }
    else {
      app.saccadeX = (Math.random() - 0.5) * 18;
      app.saccadeY = (Math.random() - 0.5) * 11 - 1;
    }
    app.nextSaccadeAt = nowMs + 1100 + Math.random() * 1700;
  }
  app.pettingEnergy = Math.max(0, app.pettingEnergy - dt * 1.4);
  if (app.peekTimer > 0) app.peekTimer = Math.max(0, app.peekTimer - dt);
  if (app.resetBubble.active) {
    app.resetBubble.t += dt;
    if (app.resetBubble.t >= app.resetBubble.maxT) app.resetBubble.active = false;
  }

  // Ambient mood particles (disabled while docked or expanded to keep galaxy cards clean)
  if (!isDocked && !app.isOpen) {
    if ((mood === 'reading' || app.idleAct.name === 'read_book') && Math.random() < dt * 1.1)
      spawnParticle({ x: center.x + (Math.random() - 0.5) * app.petSize * 0.45, y: center.y - app.petSize * 0.25, vy: -22, size: 4.5, kind: 'star', color: Math.random() > 0.4 ? '#FDE047' : '#FFFFFF', maxLife: 1.3 });
    else if (mood === 'energetic' && Math.random() < dt * 1.0)
      spawnParticle({ x: center.x + (Math.random() - 0.5) * app.petSize * 0.55, y: center.y - app.petSize * 0.45, vy: -26, size: 5.5, kind: 'heart', color: Math.random() > 0.5 ? '#F472B6' : '#FFFFFF' });
    else if (mood === 'low' && Math.random() < dt * 0.55)
      spawnParticle({ x: center.x + app.petSize * 0.32, y: center.y - app.petSize * 0.25, vx: 6, vy: 18, size: 4.5, kind: 'sweat', maxLife: 0.9 });
    else if (mood === 'weak' && Math.random() < dt * 0.42)
      spawnParticle({ x: center.x + app.petSize * 0.12, y: center.y - app.petSize * 0.36, vx: 6, vy: -18, size: 7, kind: 'soul', maxLife: 2.0 });
    else if (mood === 'depleted' && Math.random() < dt * 0.72)
      spawnParticle({ x: center.x + app.petSize * 0.24, y: center.y - app.petSize * 0.18, vx: 10, vy: -20, size: 7, kind: 'zzz', maxLife: 1.9 });
  }

  // Recharge star
  let rechargeFlash = 0, rechargeMouth = false, rechargeHop = 0;
  if (app.recharge.active) {
    app.recharge.t += dt;
    const rt = app.recharge.t;
    if (rt < 0.75) {
      const p = easeInOutCubic(rt / 0.75);
      const sx = lerp(center.x + 80, center.x, p);
      const sy = lerp(center.y - app.petSize * 1.4, center.y - app.petSize * 0.02, p);
      drawFourStar(sx, sy, 12 * (1 - p * 0.3), app.recharge.color, 1);
      if (rt > 0.42) rechargeMouth = true;
    } else if (rt < 1.55) {
      const rk = (rt - 0.75) / 0.80;
      rechargeFlash = Math.sin(rk * Math.PI);
      rechargeHop = Math.sin(rk * Math.PI) * 20;
      if (rt < 0.82) {
        spawnBurst(center.x, center.y - app.petSize * 0.38, '#F472B6', 8, 'heart');
        spawnBurst(center.x, center.y - app.petSize * 0.38, app.recharge.color, 8, 'star');
      }
    } else app.recharge.active = false;
  }

  // Solar System Multi-Account Orbits & Clickable Sun/Planets (Stage 3+)
  const geo = computeGalaxyGeometry();
  app.solarHitNodes = [];
  const wantOrbitSpd = app.hoverSolarId ? 0 : 1;
  app.orbitSpeedScale += (wantOrbitSpd - app.orbitSpeedScale) * Math.min(1, dt * 8);
  app.orbitAngle += dt * 0.46 * app.orbitSpeedScale;
  app.orbitDashPhase = (app.orbitDashPhase || 0) + dt * (16 * (0.28 + 0.72 * app.orbitSpeedScale));

  if (stage3 > 0.01 && geo.planets.length > 0) {
    const gAlpha = easeOutCubic(stage3);
    const isDark = (document.documentElement.getAttribute('data-theme') || 'dark') === 'dark';
    const { focusMode, focusTarget } = currentFocusState();
    const sunSelected = focusMode === 'all' || focusMode === 'auto';
    const sunX = geo.coreX;
    const sunY = lerp(center.y - app.petSize * 0.16, geo.coreY, easeOutCubic(stage3));
    const tilt = -0.14;
    const multiOrbit = geo.planets.length >= 3;
    const orbits = multiOrbit
      ? [
          { rx: geo.isMobile ? Math.min(rect.width * 0.27, 94) : 118, ry: geo.isMobile ? 28 : 44, spd: 1.18, phase: 0.25, dashDir: -1 },
          { rx: geo.isMobile ? Math.min(rect.width * 0.40, 142) : 174, ry: geo.isMobile ? 42 : 66, spd: 0.72, phase: 1.85, dashDir: 1 }
        ]
      : [
          { rx: geo.isMobile ? Math.min(rect.width * 0.35, 124) : 150, ry: geo.isMobile ? 34 : 56, spd: 1.0, phase: 0.35, dashDir: -1 }
        ];

    // Dreamy volumetric nebula light plume rising softly from 墨团's opened head (layered radial mist — zero hard polygon edges!)
    const headMouthY = center.y - app.petSize * 0.14;
    ctx.save();
    const plumeSteps = [
      { fy: 0.04, rx: 38,  ry: 42,  c0: 'rgba(224, 242, 254, 0.44)', c1: 'rgba(196, 181, 253, 0.22)' },
      { fy: 0.34, rx: 74,  ry: 68,  c0: 'rgba(196, 181, 253, 0.34)', c1: 'rgba(147, 197, 253, 0.14)' },
      { fy: 0.68, rx: 112, ry: 88,  c0: 'rgba(167, 139, 250, 0.22)', c1: 'rgba(245, 194, 231, 0.09)' },
      { fy: 1.02, rx: 148, ry: 96,  c0: 'rgba(147, 197, 253, 0.14)', c1: 'rgba(245, 194, 231, 0.05)' }
    ];
    for (const pl of plumeSteps) {
      const py = lerp(headMouthY, sunY - 12, pl.fy);
      ctx.save();
      ctx.globalAlpha = gAlpha;
      ctx.translate(sunX, py);
      ctx.scale(1, pl.ry / pl.rx);
      const pg = ctx.createRadialGradient(0, 0, pl.rx * 0.05, 0, 0, pl.rx);
      pg.addColorStop(0, pl.c0);
      pg.addColorStop(0.52, pl.c1);
      pg.addColorStop(1, 'rgba(17, 19, 29, 0)');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(0, 0, pl.rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Cute warm cream 5-point stars, white hearts & 4-point sparkles gently drifting in the cosmos cone!
    const floatMotifs = [
      { ox: -54, oy: -56, kind: 'five', s: 7.5, ph: 0.4, col: '#FEF3C7' },
      { ox: 46,  oy: -68, kind: 'five', s: 5.5, ph: 1.8, col: '#FDE68A' },
      { ox: 26,  oy: -36, kind: 'five', s: 4.8, ph: 2.9, col: '#FEF9C3' },
      { ox: -36, oy: 24,  kind: 'heart', s: 5.0, ph: 1.1, col: '#FFF7ED' },
      { ox: 38,  oy: 18,  kind: 'heart', s: 5.0, ph: 2.4, col: '#FCE7F3' },
      { ox: 68,  oy: -24, kind: 'heart', s: 5.4, ph: 0.7, col: '#FFFFFF' },
      { ox: 82,  oy: 8,   kind: 'four', s: 5.5, ph: 3.5, col: '#FEF3C7' },
      { ox: -76, oy: -10, kind: 'four', s: 4.5, ph: 2.1, col: '#E0F2FE' }
    ];
    for (const m of floatMotifs) {
      const bob = Math.sin(t * 2.1 + m.ph) * 4.5;
      const tw = 0.58 + 0.42 * Math.sin(t * 2.8 + m.ph * 1.4);
      const mx = sunX + m.ox * (geo.isMobile ? 0.72 : 1);
      const my = sunY + m.oy * (geo.isMobile ? 0.72 : 1) + bob;
      if (m.kind === 'five') drawFiveStar(mx, my, m.s, m.col, gAlpha * tw, Math.sin(t + m.ph) * 0.18);
      else if (m.kind === 'heart') drawHandHeart(mx, my, m.s, m.col, gAlpha * tw);
      else drawFourStar(mx, my, m.s, m.col, gAlpha * tw);
    }
    ctx.restore();

    // Draw streaming animated dashed elliptical orbit rings + subtle orbiting stardust
    ctx.save();
    ctx.translate(sunX, sunY);
    ctx.rotate(tilt);
    orbits.forEach((ob, oi) => {
      // Soft faint base ring
      ctx.globalAlpha = gAlpha * (isDark ? (oi === 0 ? 0.22 : 0.15) : (oi === 0 ? 0.24 : 0.16));
      ctx.strokeStyle = isDark ? 'rgba(186, 206, 255, 0.78)' : 'rgba(99, 102, 241, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.ellipse(0, 0, ob.rx, ob.ry, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Animated flowing dashed orbital shimmer
      ctx.globalAlpha = gAlpha * (isDark ? (oi === 0 ? 0.46 : 0.34) : (oi === 0 ? 0.48 : 0.36));
      ctx.strokeStyle = isDark ? 'rgba(224, 231, 255, 0.78)' : 'rgba(71, 85, 105, 0.60)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 8]);
      ctx.lineDashOffset = app.orbitDashPhase * ob.dashDir * (oi === 0 ? 1.1 : 0.85);
      ctx.beginPath();
      ctx.ellipse(0, 0, ob.rx, ob.ry, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Two tiny stardust beads gliding along the orbit
      ctx.setLineDash([]);
      for (let d = 0; d < 2; d++) {
        const da = app.orbitAngle * ob.spd * (d === 0 ? 1.35 : -0.9) + ob.phase + d * Math.PI;
        const dx = Math.cos(da) * ob.rx;
        const dy = Math.sin(da) * ob.ry;
        ctx.globalAlpha = gAlpha * (0.45 + 0.35 * Math.sin(t * 3 + d * 2 + oi));
        ctx.fillStyle = oi === 0 ? '#E0F2FE' : '#F5D0FE';
        ctx.beginPath();
        ctx.arc(dx, dy, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    });
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    ctx.restore();

    // Group planets by orbit ring so planets on the same orbit stay evenly spaced
    const ringBuckets = orbits.map(() => []);
    geo.planets.forEach((p, idx) => {
      const oi = multiOrbit ? (p.orbitIndex ?? (idx % 2)) % orbits.length : 0;
      ringBuckets[oi].push(p);
    });

    const pEase = easeOutBack(stage3);
    const drawNodes = [{ kind: 'sun', x: sunX, y: sunY, depth: 0 }];
    ringBuckets.forEach((bucket, oi) => {
      const ob = orbits[oi];
      bucket.forEach((planet, bi) => {
        const ang = app.orbitAngle * ob.spd + ob.phase + (bi * Math.PI * 2) / Math.max(1, bucket.length);
        const lx = Math.cos(ang) * ob.rx;
        const ly = Math.sin(ang) * ob.ry;
        const wx = sunX + (lx * Math.cos(tilt) - ly * Math.sin(tilt)) * pEase;
        const wy = sunY + (lx * Math.sin(tilt) + ly * Math.cos(tilt)) * pEase;
        drawNodes.push({ kind: 'planet', planet, x: wx, y: wy, depth: Math.sin(ang), ob, ang, spinSeed: oi * 3.1 + bi * 2.3 });
      });
    });

    // Draw subtle fading comet trails behind moving planets along their ellipse
    for (const node of drawNodes) {
      if (node.kind !== 'planet') continue;
      const planet = node.planet;
      const pid = planet.id || planet.provider;
      const isDimmed = focusMode === 'planet' && focusTarget !== pid;
      const trailSteps = 10;
      ctx.save();
      ctx.lineCap = 'round';
      for (let s = 0; s < trailSteps; s++) {
        const a0 = node.ang - (s * 0.045);
        const a1 = node.ang - ((s + 1) * 0.045);
        const x0 = sunX + (Math.cos(a0) * node.ob.rx * Math.cos(tilt) - Math.sin(a0) * node.ob.ry * Math.sin(tilt)) * pEase;
        const y0 = sunY + (Math.cos(a0) * node.ob.rx * Math.sin(tilt) + Math.sin(a0) * node.ob.ry * Math.cos(tilt)) * pEase;
        const x1 = sunX + (Math.cos(a1) * node.ob.rx * Math.cos(tilt) - Math.sin(a1) * node.ob.ry * Math.sin(tilt)) * pEase;
        const y1 = sunY + (Math.cos(a1) * node.ob.rx * Math.sin(tilt) + Math.sin(a1) * node.ob.ry * Math.cos(tilt)) * pEase;
        const frac = 1 - s / trailSteps;
        ctx.globalAlpha = gAlpha * (isDimmed ? 0.14 : 0.42) * frac * frac;
        ctx.strokeStyle = planet.color;
        ctx.lineWidth = 2.6 * frac;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.restore();
    }

    drawNodes.sort((a, b) => a.depth - b.depth);
    const lowThresh = Number(app.summary?.lowQuotaThreshold ?? 20);

    for (const node of drawNodes) {
      if (node.kind === 'sun') {
        // Iridescent Opal Moonstone Crystal Core (matches dreamy reference art — harmonizes with BOTH orange & obsidian skins!)
        const isHover = app.hoverSolarId === 'sun';
        const sunR = (geo.isMobile ? 19 : 24) * (isHover ? 1.12 : 1) * pEase;
        ctx.save();
        ctx.globalAlpha = gAlpha;

        // Soft dreamy periwinkle-lavender-pink pearl halo
        const corona = ctx.createRadialGradient(sunX, sunY, sunR * 0.25, sunX, sunY, sunR * 2.9);
        corona.addColorStop(0, 'rgba(224, 242, 254, 0.82)');
        corona.addColorStop(0.36, 'rgba(196, 181, 253, 0.44)');
        corona.addColorStop(0.68, 'rgba(245, 194, 231, 0.16)');
        corona.addColorStop(1, 'rgba(147, 197, 253, 0)');
        ctx.fillStyle = corona;
        ctx.beginPath(); ctx.arc(sunX, sunY, sunR * 2.9, 0, Math.PI * 2); ctx.fill();

        // Delicate rotating pearl-lavender selection ring
        if (sunSelected || isHover) {
          ctx.save();
          ctx.translate(sunX, sunY);
          ctx.rotate(-t * 0.45);
          ctx.strokeStyle = sunSelected ? 'rgba(224, 242, 254, 0.88)' : 'rgba(255, 255, 255, 0.55)';
          ctx.lineWidth = sunSelected ? 1.8 : 1.2;
          ctx.setLineDash([7, 5]);
          ctx.beginPath();
          ctx.arc(0, 0, sunR + 6.5 + Math.sin(t * 2.8) * 1.1, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }

        // Translucent iridescent opal crystal orb
        const opalGrad = ctx.createRadialGradient(sunX - sunR * 0.34, sunY - sunR * 0.34, sunR * 0.08, sunX, sunY, sunR);
        opalGrad.addColorStop(0, '#FFFFFF');
        opalGrad.addColorStop(0.32, '#BAE6FD');
        opalGrad.addColorStop(0.68, '#C4B5FD');
        opalGrad.addColorStop(1, '#8B7AE8');
        ctx.fillStyle = opalGrad;
        ctx.beginPath(); ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2); ctx.fill();

        // Swirling aurora pink + sky-blue + pearl clouds inside the crystal core!
        ctx.save();
        ctx.beginPath(); ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2); ctx.clip();
        const opalSpin = (t * 0.42) % 1;
        const ox1 = sunX + lerp(-sunR * 1.3, sunR * 1.3, opalSpin);
        const ox2 = sunX + lerp(-sunR * 1.3, sunR * 1.3, (opalSpin + 0.52) % 1);
        ctx.fillStyle = 'rgba(249, 168, 212, 0.44)';
        ctx.beginPath(); ctx.ellipse(ox1, sunY + sunR * 0.16, sunR * 0.56, sunR * 0.28, -0.28, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(224, 242, 254, 0.52)';
        ctx.beginPath(); ctx.ellipse(ox2, sunY - sunR * 0.24, sunR * 0.48, sunR * 0.22, 0.22, 0, Math.PI * 2); ctx.fill();
        ctx.restore();

        // Crystal rim highlight & glossy upper-left specular dot
        ctx.strokeStyle = 'rgba(240, 249, 255, 0.86)';
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(sunX, sunY, sunR - 0.7, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.beginPath(); ctx.ellipse(sunX - sunR * 0.34, sunY - sunR * 0.36, sunR * 0.24, sunR * 0.13, -0.6, 0, Math.PI * 2); ctx.fill();

        const sunLbl = focusMode === 'auto' ? '自动总控' : '全部总览';
        ctx.font = `600 ${geo.isMobile ? 9.5 : 10.5}px "Segoe UI", "PingFang SC", sans-serif`;
        const stw = ctx.measureText(sunLbl).width;
        const sby = sunY + sunR + 15;
        ctx.fillStyle = isDark ? 'rgba(22, 24, 42, 0.84)' : 'rgba(245, 243, 255, 0.94)';
        ctx.beginPath();
        ctx.roundRect(sunX - stw * 0.5 - 7, sby - 8.5, stw + 14, 17, 8.5);
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isDark ? '#E0E7FF' : '#4338CA';
        ctx.fillText(sunLbl, sunX, sby);
        ctx.restore();

        app.solarHitNodes.push({ id: 'sun', kind: 'sun', x: sunX, y: sunY, r: sunR + 10 });
      } else {
        const planet = node.planet;
        const pid = planet.id || planet.provider;
        const isSelected = focusMode === 'planet' && focusTarget === pid;
        const isDimmed = focusMode === 'planet' && !isSelected;
        const isHover = app.hoverSolarId === pid;
        const depthScale = lerp(0.84, 1.14, (node.depth + 1) * 0.5);
        const pR = (geo.isMobile ? 12.5 : 15.2) * depthScale * (isSelected ? 1.18 : (isHover ? 1.12 : 1));
        const rem = planet.activeRemainingPercent;
        const isLow = rem !== null && rem !== undefined && rem <= lowThresh;
        const hasRing = planet.hasRing || planet.provider === 'antigravity';
        const ringTilt = -0.32 + Math.sin(t * 1.1 + node.spinSeed) * 0.07;

        ctx.save();
        ctx.globalAlpha = gAlpha * (isDimmed ? 0.40 : 1);

        if (isSelected) {
          ctx.strokeStyle = planet.color + '88';
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.moveTo(sunX, sunY); ctx.lineTo(node.x, node.y); ctx.stroke();
        }

        if (planet.isActiveNow) {
          const pulse = (t * 0.72) % 1;
          ctx.strokeStyle = planet.color;
          ctx.globalAlpha = gAlpha * (1 - pulse) * (isDimmed ? 0.25 : 0.62);
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(node.x, node.y, pR + 4 + pulse * 13, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = gAlpha * (isDimmed ? 0.40 : 1);
        }

        // Soft dreamy pastel glow (switches gently to warm rose-coral aura when low quota — no harsh red circle!)
        const haloCol = isLow ? '#FDA4AF' : planet.color;
        const halo = ctx.createRadialGradient(node.x, node.y, pR * 0.2, node.x, node.y, pR * 2.35);
        halo.addColorStop(0, haloCol + '99');
        halo.addColorStop(0.55, planet.color + '33');
        halo.addColorStop(1, planet.color + '00');
        ctx.fillStyle = halo;
        ctx.beginPath(); ctx.arc(node.x, node.y, pR * 2.35, 0, Math.PI * 2); ctx.fill();

        // Back half of airy Saturn ring (true 3D behind-sphere occlusion)
        if (hasRing) {
          ctx.strokeStyle = 'rgba(224, 231, 255, 0.44)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.ellipse(node.x, node.y, pR * 1.78, pR * 0.46, ringTilt, Math.PI, Math.PI * 2);
          ctx.stroke();
        }

        if (isSelected || isHover) {
          ctx.save();
          ctx.translate(node.x, node.y);
          ctx.rotate(t * 0.85);
          ctx.strokeStyle = 'rgba(240, 249, 255, 0.90)';
          ctx.lineWidth = isSelected ? 1.8 : 1.2;
          ctx.setLineDash(isSelected ? [6, 4] : []);
          ctx.beginPath(); ctx.arc(0, 0, pR + 6.5, 0, Math.PI * 2); ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }

        // Dreamy pastel marbled sphere + rotating watercolor cloud stripes!
        const orbGrad = ctx.createRadialGradient(node.x - pR * 0.35, node.y - pR * 0.35, pR * 0.08, node.x, node.y, pR);
        orbGrad.addColorStop(0, '#FFFFFF');
        orbGrad.addColorStop(0.32, planet.color);
        orbGrad.addColorStop(1, planet.accent || planet.color);
        ctx.fillStyle = orbGrad;
        ctx.beginPath(); ctx.arc(node.x, node.y, pR, 0, Math.PI * 2); ctx.fill();

        ctx.save();
        ctx.beginPath(); ctx.arc(node.x, node.y, pR, 0, Math.PI * 2); ctx.clip();
        const spin = (t * 0.44 + node.spinSeed) % 1;
        const bx1 = node.x + lerp(-pR * 1.45, pR * 1.45, spin);
        const bx2 = node.x + lerp(-pR * 1.45, pR * 1.45, (spin + 0.5) % 1);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.beginPath();
        ctx.ellipse(bx1, node.y - pR * 0.22, pR * 0.64, pR * 0.19, -0.26, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.beginPath();
        ctx.ellipse(bx2, node.y + pR * 0.28, pR * 0.72, pR * 0.20, -0.24, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Delicate luminous crystal rim on planet
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.lineWidth = 1.0;
        ctx.beginPath(); ctx.arc(node.x, node.y, pR - 0.5, 0, Math.PI * 2); ctx.stroke();

        // Front half of airy Saturn ring + tiny pearl moonlet
        if (hasRing) {
          ctx.strokeStyle = 'rgba(238, 242, 255, 0.88)';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.ellipse(node.x, node.y, pR * 1.78, pR * 0.46, ringTilt, 0, Math.PI);
          ctx.stroke();
          const ma = t * 2.0 + node.spinSeed;
          const mx = node.x + Math.cos(ma) * pR * 1.78 * Math.cos(ringTilt) - Math.sin(ma) * pR * 0.46 * Math.sin(ringTilt);
          const my = node.y + Math.cos(ma) * pR * 1.78 * Math.sin(ringTilt) + Math.sin(ma) * pR * 0.46 * Math.cos(ringTilt);
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath(); ctx.arc(mx, my, 1.9, 0, Math.PI * 2); ctx.fill();
        }

        const labelBase = planet.shortLabel || planet.label;
        const labelTxt = `${labelBase}${rem !== null && rem !== undefined ? ' ' + rem + '%' : ''}`;
        ctx.font = `600 ${geo.isMobile ? 9.5 : 10.5}px "Segoe UI", "PingFang SC", sans-serif`;
        const tw = ctx.measureText(labelTxt).width;
        const by = node.y + pR + 13;
        ctx.fillStyle = isDark ? 'rgba(15, 18, 29, 0.84)' : 'rgba(255, 255, 255, 0.92)';
        ctx.beginPath();
        ctx.roundRect(node.x - tw * 0.5 - 6.5, by - 8.5, tw + 13, 17, 8.5);
        ctx.fill();
        ctx.fillStyle = isLow ? '#FDA4AF' : (isDark ? '#F5F5F7' : '#121521');
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelTxt, node.x, by);
        ctx.restore();

        app.solarHitNodes.push({ id: pid, kind: 'planet', x: node.x, y: node.y, r: pR + 12 });
      }
    }
  }

  // Smooth spring live eye gaze (follows cursor, hovered planet, firefly, book pages, or galaxy core!)
  let wantLookX = 0, wantLookY = 0;
  const targetPosePreview = desiredPoseKey(mood, stage2);
  if (actLookOverride) {
    wantLookX = actLookOverride.x;
    wantLookY = actLookOverride.y;
  } else if (targetPosePreview === 'reading') {
    // Realistic line-by-line page-reading eye scan (steady left->right, crisp snap back!)
    const linePhase = (t * 0.42) % 1;
    wantLookX = lerp(-8.5, 8.5, easeInOutCubic(Math.min(1, linePhase / 0.86)));
    wantLookY = 8.2 + (Math.floor(t * 0.42) % 2 === 0 ? -1.0 : 1.5);
  } else if (targetPosePreview === 'brain') {
    const hovNode = app.hoverSolarId ? app.solarHitNodes.find((n) => n.id === app.hoverSolarId) : null;
    if (hovNode) {
      const dx = hovNode.x - center.x, dy = hovNode.y - center.y;
      const dist = Math.hypot(dx, dy) || 1;
      wantLookX = clamp((dx / dist) * 15, -15, 15);
      wantLookY = clamp((dy / dist) * 15, -16, 8);
    } else if (app.mouseInStage) {
      const dx = app.mouseX - center.x, dy = app.mouseY - center.y;
      const dist = Math.hypot(dx, dy) || 1;
      wantLookX = clamp((dx / dist) * 8, -9, 9);
      wantLookY = clamp(-13 + (dy / dist) * 5, -16, -5);
    } else {
      wantLookX = app.saccadeX * 0.45;
      wantLookY = -13.5 + app.saccadeY * 0.25;
    }
  } else if (app.mouseInStage) {
    const dx = app.mouseX - center.x, dy = app.mouseY - center.y;
    const dist = Math.hypot(dx, dy) || 1;
    const reach = clamp(dist / (app.petSize * 1.1), 0, 1);
    wantLookX = (dx / dist) * 13.5 * reach;
    wantLookY = (dy / dist) * 11.5 * reach;
  } else {
    // Organic saccadic glancing + tiny micro-drift (feels genuinely alive!)
    wantLookX = app.saccadeX + Math.sin(t * 1.3) * 1.2;
    wantLookY = app.saccadeY + Math.cos(t * 1.1) * 0.8;
  }
  const gazeLerp = Math.min(1, dt * 13);
  app.eyeLookX += (wantLookX - app.eyeLookX) * gazeLerp;
  app.eyeLookY += (wantLookY - app.eyeLookY) * gazeLerp;

  // Pet kinematics + Living Per-Mood Signature Physics (ALL 6 states genuinely alive!)
  const S = app.petSize;
  const targetPose = targetPosePreview;
  updatePoseMorph(targetPose, dt, center);
  const mc = morphSpringCurve(app.poseMorph.t, app.poseMorph.kind);
  const actWeight = app.poseMorph.t < 1 ? smoothstep(0.44, 0.92, app.poseMorph.t) : 1;
  actTilt *= actWeight;
  actHop *= actWeight;
  actShakeX *= actWeight;
  actScaleX = lerp(1, actScaleX, actWeight);
  actScaleY = lerp(1, actScaleY, actWeight);
  actHandL *= actWeight;
  actHandR *= actWeight;
  actHandLY *= actWeight;
  actHandRY *= actWeight;

  // Compute grounded organic living kinematics (Plan A: zero fake metronome sway, gaze-coupled subtle head lean!)
  let moodSx = 1, moodSy = 1, moodBobY = 0, moodShiftX = 0, moodTilt = 0;
  let tiredSighAlpha = 0, tiredSighProg = 0;
  let sleepBreathPhase = 0;
  let weakSoulLift = 0;
  const hw = app.hoverWave;
  const isAirDragging = app.dragging && app.dragMoved;
  const purrAmt = clamp(app.pettingEnergy * 1.4, 0, 1);
  const gazeLean = clamp(app.eyeLookX * 0.0032, -0.055, 0.055);

  if (!isDocked && app.idleAct.name === 'none') {
    if (isAirDragging) {
      moodSx = 0.94;
      moodSy = 1.07;
      moodBobY = -6;
      moodTilt = clamp((app.mouseX - center.x) * 0.003, -0.14, 0.14);
    } else if (targetPose === 'energetic') {
      const burst = Math.max(limbBurstEnv(t, 5.4, 0.45, 0.4), hw);
      const bCalm = Math.sin(t * 2.4);
      const hopRate = 1.65 + hw * 0.55;
      const cyc = (t * hopRate) % 1;
      const odd = Math.floor(t * hopRate) % 2 === 0 ? 1 : -1;
      let hSx = 1, hSy = 1, hBob = 0, hTilt = 0, hShiftX = 0;
      if (cyc < 0.22) {
        const sq = Math.sin((cyc / 0.22) * Math.PI);
        hSx = 1 + sq * (0.11 + hw * 0.04);
        hSy = 1 - sq * (0.12 + hw * 0.04);
        hBob = 0;
      } else {
        const air = (cyc - 0.22) / 0.78;
        const arc = Math.sin(air * Math.PI);
        hBob = -arc * (14.5 + hw * 7.0);
        hSx = 1 - arc * 0.06;
        hSy = 1 + arc * 0.08;
        hTilt = odd * arc * (0.055 + hw * 0.025);
        hShiftX = odd * arc * 1.8;
      }
      moodSx = lerp(1 + bCalm * 0.026, hSx, burst);
      moodSy = lerp(1 - bCalm * 0.026, hSy, burst);
      moodBobY = lerp(0, hBob, burst);
      moodTilt = lerp(0, hTilt, burst);
      moodShiftX = hShiftX * burst;
    } else if (targetPose === 'good' || targetPose === 'brain') {
      const asymB = Math.pow((Math.sin(t * 2.2) + 1) * 0.5, 1.45) * 2 - 1;
      const burst = limbBurstEnv(t, 6.4, 0.34, 0.8);
      moodSx = 1 + asymB * 0.026 + purrAmt * 0.045;
      moodSy = 1 - asymB * 0.024 - purrAmt * 0.042 + hw * 0.022;
      moodBobY = -Math.abs(Math.sin(t * 4.2)) * 2.6 * burst;
      moodTilt = gazeLean + (targetPose === 'good' ? hw * -0.045 : 0);
    } else if (targetPose === 'reading') {
      const b = Math.sin(t * 2.0);
      moodSx = 1 + b * 0.022 + purrAmt * 0.035;
      moodSy = 1 - b * 0.022 - purrAmt * 0.032;
      moodTilt = gazeLean * 0.65;
    } else if (targetPose === 'tired') {
      const nodCyc = (t % 3.2) / 3.2;
      let nodAmt = 0, jolt = 0;
      if (nodCyc < 0.66) {
        nodAmt = easeInOutCubic(nodCyc / 0.66);
      } else if (nodCyc < 0.84) {
        const jp = (nodCyc - 0.66) / 0.18;
        nodAmt = 1 - easeOutCubic(jp);
        jolt = Math.sin(jp * Math.PI);
      }
      const awakeFactor = 1 - hw * 0.85;
      const slowB = Math.sin(t * 1.9);
      moodSx = 1 + slowB * 0.028 + nodAmt * 0.055 * awakeFactor - jolt * 0.055;
      moodSy = 1 - slowB * 0.028 - nodAmt * 0.075 * awakeFactor + jolt * 0.09 + hw * 0.04;
      moodBobY = -jolt * 6.5;
      moodTilt = nodAmt * 0.17 * awakeFactor - jolt * 0.05;
      if (nodCyc > 0.16 && nodCyc < 0.64 && hw < 0.4) {
        tiredSighProg = (nodCyc - 0.16) / 0.48;
        tiredSighAlpha = Math.sin(tiredSighProg * Math.PI) * 0.88;
      }
    } else if (targetPose === 'low') {
      const shCyc = (t % 3.8) / 3.8;
      const shivering = shCyc < 0.22 ? Math.sin((shCyc / 0.22) * Math.PI) * (1 - hw) : 0;
      const b = Math.sin(t * 2.4);
      moodShiftX = Math.sin(t * 54) * 3.4 * shivering;
      moodSx = 1 + b * 0.022 - shivering * 0.04 + hw * 0.025;
      moodSy = 1 - b * 0.022 - shivering * 0.03 + hw * 0.025;
      moodTilt = Math.sin(t * 38) * 0.022 * shivering;
    } else if (targetPose === 'weak') {
      const wCyc = (t % 3.4) / 3.4;
      const exhale = wCyc < 0.42 ? easeInOutCubic(wCyc / 0.42) : (1 - easeInOutCubic((wCyc - 0.42) / 0.58));
      moodSx = 1 + (0.075 - exhale * 0.10);
      moodSy = 1 - (0.085 - exhale * 0.12);
      moodTilt = hw * Math.sin(t * 11) * 0.045;
      weakSoulLift = (1 - exhale) * 16 * (1 - hw * 0.78);
    } else if (targetPose === 'depleted') {
      const sCyc = (t % 4.2) / 4.2;
      if (sCyc < 0.36) sleepBreathPhase = easeInOutCubic(sCyc / 0.36);
      else if (sCyc < 0.46) sleepBreathPhase = 1;
      else sleepBreathPhase = 1 - easeInOutCubic((sCyc - 0.46) / 0.54);
      moodSx = 1 - sleepBreathPhase * 0.032;
      moodSy = 1 + sleepBreathPhase * 0.065;
      moodTilt = hw * Math.sin(t * 7.5) * 0.032;
    }
  } else {
    const b = Math.sin(t * 2.4);
    moodSx = 1 + b * 0.022;
    moodSy = 1 - b * 0.022;
  }

  const k = S / 512;
  let scaleX = (moodSx + stage1 * 0.09) * mc.sx * actScaleX;
  let scaleY = (moodSy - stage1 * 0.11) * mc.sy * actScaleY;
  let bobY = moodBobY - actHop - rechargeHop + mc.jumpY * (S / 148);
  let tilt = (isDocked ? 0 : (mood === 'confused' ? 0.10 + gazeLean * 0.6 : moodTilt)) + actTilt + mc.tilt;

  const clingAmt = app.dockEdge === 'none' ? 0 : (1 - (app.isOpen ? 1 : app.edgePeek * 0.65));
  if (app.dockEdge === 'left') tilt = lerp(tilt, 0.56, clingAmt);
  else if (app.dockEdge === 'right') tilt = lerp(tilt, -0.56, clingAmt);
  else if (app.dockEdge === 'top') tilt = lerp(tilt, Math.PI, clingAmt);

  // Dynamic ground shadow that responds physically to jump/drag height!
  if (app.dockEdge === 'none') {
    const airFactor = clamp(-bobY / 58 + (isAirDragging ? 0.28 : 0), 0, 0.52);
    ctx.save();
    ctx.fillStyle = `rgba(0, 0, 0, ${(0.34 * (1 - airFactor * 0.65)).toFixed(3)})`;
    ctx.beginPath();
    const shW = ((targetPose === 'weak' || targetPose === 'depleted') ? 0.44 : 0.34) * (1 - airFactor * 0.42);
    ctx.ellipse(center.x + actShakeX + moodShiftX, center.y + S * 0.43, S * shW, S * 0.062 * (1 - airFactor * 0.35), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Plan A: Grounded Foot-Pivot (y = 466 -> +210*k from center) so feet NEVER slide on the ground during breathing or leaning!
  const groundOffY = app.dockEdge === 'none' ? 210 * k : 0;
  ctx.save();
  ctx.translate(center.x + actShakeX + moodShiftX, center.y + bobY + groundOffY);
  ctx.rotate(tilt);
  ctx.scale(scaleX, scaleY);
  ctx.translate(0, -groundOffY);
  const drawSprite = (img, ox = 0, oy = 0, rot = 0, px = 256, py = 256, sx = 1, sy = 1) => {
    if (!img) return;
    ctx.save();
    ctx.translate((px - 256 + ox) * k, (py - 256 + oy) * k);
    ctx.rotate(rot);
    ctx.scale(sx, sy);
    ctx.drawImage(img, -px * k, -py * k, 512 * k, 512 * k);
    ctx.restore();
  };

  const drawLiveEyesAndMouth = (poseKey, layerAlpha) => {
    const specRoot = EYE_SPECS[app.skin] || EYE_SPECS.orange;
    const spec = poseKey === 'reading' ? specRoot.reading : (poseKey === 'good' || poseKey === 'brain' ? specRoot.good : null);
    if (!spec) return;

    const blinkSin = app.blinkProgress > 0 ? Math.sin(app.blinkProgress * Math.PI) : 0;
    const lidAmt = clamp(Math.max(blinkSin, actLidExtra), 0, 1);
    const happyJoy = (app.pettingEnergy > 0.16) || (app.idleAct.name === 'happy_hop' && app.idleAct.t / Math.max(0.1, app.idleAct.dur) > 0.18 && app.idleAct.t / Math.max(0.1, app.idleAct.dur) < 0.78);
    const pupilDilate = 1 + (app.hoverWave * 0.08) + (poseKey === 'brain' ? 0.06 : 0);

    for (const side of ['L', 'R']) {
      const e = spec[side];
      const ex = (e.cx - 256) * k;
      const ey = (e.cy - 256) * k;
      const rx = e.rx * k;
      const ry = e.ry * k;
      ctx.save();
      ctx.globalAlpha = layerAlpha;
      ctx.beginPath();
      ctx.ellipse(ex, ey, rx, ry, 0, 0, Math.PI * 2);
      ctx.clip();

      if (happyJoy) {
        // Joyful ^ ^ smiling eyes!
        ctx.fillStyle = spec.lid;
        ctx.fillRect(ex - rx - 3, ey - ry - 3, rx * 2 + 6, ry * 2 + 6);
        ctx.strokeStyle = spec.lash;
        ctx.lineWidth = Math.max(2, 5.2 * k);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ex - rx * 0.56, ey + ry * 0.14);
        ctx.quadraticCurveTo(ex, ey - ry * 0.42, ex + rx * 0.56, ey + ry * 0.14);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (lidAmt >= 0.86) {
        // Full natural blink
        ctx.fillStyle = spec.lid;
        ctx.fillRect(ex - rx - 3, ey - ry - 3, rx * 2 + 6, ry * 2 + 6);
        ctx.strokeStyle = spec.lash;
        ctx.lineWidth = Math.max(1.8, 4.4 * k);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ex - rx * 0.56, ey + ry * 0.05);
        ctx.quadraticCurveTo(ex, ey + ry * 0.30, ex + rx * 0.56, ey + ry * 0.05);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      // Clamp pupil cleanly inside eyeball ellipse!
      const pr = spec.pr * pupilDilate * k;
      const rawPx = (e.px - 256 + app.eyeLookX) * k;
      const rawPy = (e.py - 256 + app.eyeLookY) * k;
      const dxE = (rawPx - ex) / Math.max(1, rx - pr * 1.15);
      const dyE = (rawPy - ey) / Math.max(1, ry - pr * 1.15);
      const normD = Math.hypot(dxE, dyE);
      const px = normD > 1 ? ex + (rawPx - ex) / normD : rawPx;
      const py = normD > 1 ? ey + (rawPy - ey) / normD : rawPy;

      // Soft sclera contact shadow + 3D glossy obsidian bead + studio catchlights
      ctx.fillStyle = 'rgba(20, 18, 28, 0.22)';
      ctx.beginPath();
      ctx.ellipse(px, py + pr * 0.10, pr * 1.08, pr * 1.05, 0, 0, Math.PI * 2);
      ctx.fill();

      const pg = ctx.createRadialGradient(px - pr * 0.30, py - pr * 0.32, pr * 0.08, px, py, pr);
      pg.addColorStop(0, '#3C3D4E');
      pg.addColorStop(0.42, '#13141C');
      pg.addColorStop(1, '#06060A');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
      ctx.beginPath();
      ctx.ellipse(px - pr * 0.30, py - pr * 0.32, pr * 0.30, pr * 0.25, -0.45, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(224, 242, 254, 0.56)';
      ctx.beginPath();
      ctx.arc(px + pr * 0.30, py + pr * 0.30, pr * 0.12, 0, Math.PI * 2);
      ctx.fill();

      // Partial upper eyelid sweep (blink transition / sleepy doze droop)
      if (lidAmt > 0.02) {
        const lidBot = ey - ry + (ry * 2.08) * lidAmt;
        ctx.fillStyle = spec.lid;
        ctx.fillRect(ex - rx - 4, ey - ry - 4, rx * 2 + 8, Math.max(0, lidBot - (ey - ry - 4)));
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        ctx.lineWidth = Math.max(1.2, 2.6 * k);
        ctx.beginPath();
        ctx.moveTo(ex - rx, lidBot);
        ctx.quadraticCurveTo(ex, lidBot + 5 * k, ex + rx, lidBot);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Expressive animated mouth overlay (yawn / swallow star)
    if ((actYawn || rechargeMouth) && (poseKey === 'good' || poseKey === 'brain')) {
      const mx = (spec.mouth[0] - 256) * k;
      const my = (spec.mouth[1] - 256) * k;
      ctx.save();
      ctx.globalAlpha = layerAlpha;
      const rxM = (actYawn ? 11.5 : 8.5) * k;
      const ryM = (actYawn ? 15.5 : 10.5) * k;
      ctx.fillStyle = '#2B1520';
      ctx.beginPath();
      ctx.ellipse(mx, my + 2 * k, rxM, ryM, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#F472B6';
      ctx.beginPath();
      ctx.ellipse(mx, my + ryM * 0.45, rxM * 0.72, ryM * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = spec.lash;
      ctx.lineWidth = Math.max(1.2, 2.2 * k);
      ctx.beginPath();
      ctx.ellipse(mx, my + 2 * k, rxM, ryM, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  };

  const drawLiveFeet = (sk, poseKey) => {
    if (poseKey === 'good' || poseKey === 'brain') {
      let fLRot = 0, fRRot = 0, fLY = 0, fRY = 0;
      if (isAirDragging) {
        const dng = Math.sin(t * 14);
        fLRot = dng * 0.26; fLY = 5;
        fRRot = -dng * 0.26; fRY = 5;
      } else if (poseKey === 'brain') {
        // Gentle 动动停停 tiptoe bounce bursts (1.9s bounce every 6.8s; rests calmly in between!)
        const burst = limbBurstEnv(t, 6.8, 0.28, 1.0);
        const bL = Math.max(0, Math.sin(t * 4.6)) * burst;
        const bR = Math.max(0, Math.sin(t * 4.6 + Math.PI)) * burst;
        fLRot = -0.20 * bL; fLY = -5.0 * bL;
        fRRot = 0.20 * bR;  fRY = -5.0 * bR;
      } else if (app.idleAct.name !== 'none') {
        const nm = app.idleAct.name;
        const u = clamp(app.idleAct.t / Math.max(0.1, app.idleAct.dur), 0, 1);
        const env = Math.sin(u * Math.PI);
        if (nm === 'happy_hop') {
          const kick = Math.sin(u * Math.PI * 3) * env;
          fLRot = -0.40 * Math.abs(kick) - 0.14 * kick; fLY = -10 * env;
          fRRot = 0.40 * Math.abs(kick) - 0.14 * kick;  fRY = -10 * env;
        } else if (nm === 'wave_hello') {
          fLRot = -0.34 * env; fLY = -8 * env;
          fRRot = 0.08 * Math.sin(u * Math.PI * 6) * env;
        } else if (nm === 'stretch_yawn') {
          fLRot = 0.22 * env; fLY = 4 * env;
          fRRot = -0.22 * env; fRY = 4 * env;
        } else if (nm === 'chase_firefly') {
          const runL = Math.max(0, Math.sin(t * 16));
          const runR = Math.max(0, Math.sin(t * 16 + Math.PI));
          fLRot = -0.34 * runL * env; fLY = -9 * runL * env;
          fRRot = 0.34 * runR * env;  fRY = -9 * runR * env;
        } else if (nm === 'fluff_shake') {
          fLRot = Math.sin(t * 30) * 0.28 * env; fLY = -5 * env;
          fRRot = -Math.sin(t * 30) * 0.28 * env; fRY = -5 * env;
        } else if (nm === 'doze_nod') {
          const jolt = u > 0.70 ? Math.sin(((u - 0.70) / 0.30) * Math.PI) : 0;
          fLRot = -0.38 * jolt; fLY = -9 * jolt;
          fRRot = 0.38 * jolt;  fRY = -9 * jolt;
        } else {
          const tapL = Math.max(0, Math.sin(t * 7.5));
          const tapR = Math.max(0, Math.sin(t * 7.5 + Math.PI));
          fLRot = -0.24 * tapL * env; fLY = -6 * tapL * env;
          fRRot = 0.24 * tapR * env;  fRY = -6 * tapR * env;
        }
      } else {
        // Natural 动动停停 idle foot-tap (2.1s playful step burst -> 4.3s calm standing rest; hover kicks playfully!)
        const burst = limbBurstEnv(t, 6.4, 0.33, 0.8);
        const march = Math.sin(t * 4.2);
        const stepL = Math.max(0, march) * burst;
        const stepR = Math.max(0, -march) * burst;
        fLRot = -0.26 * stepL - hw * 0.18;
        fLY = -6.5 * stepL - hw * 3.8;
        fRRot = 0.26 * stepR + hw * Math.sin(t * 9.5) * 0.14;
        fRY = -6.5 * stepR;
      }
      drawSprite(sk.footLeft, 0, fLY, fLRot, 212, 444);
      drawSprite(sk.footRight, 0, fRY, fRRot, 300, 444);
    } else if (poseKey === 'energetic') {
      // 100% 充沛: natural 动动停停 cheering arms & kicking feet (2.4s burst -> 3.0s calm smile; hover wakes full cheer!)
      const burst = Math.max(limbBurstEnv(t, 5.4, 0.45, 0.4), hw);
      const spd = 7.6 + hw * 3.4;
      const kick = Math.sin(t * spd) * burst;
      const pumpL = (Math.sin(t * spd) * 0.26 - 0.12) * burst + Math.sin(t * 2.4) * 0.04;
      const pumpR = (Math.sin(t * spd + Math.PI * 0.85) * 0.26 + 0.12) * burst - Math.sin(t * 2.4) * 0.04;
      drawSprite(sk.energeticHandL, -4 * burst, -Math.abs(kick) * 5, pumpL, 168, 320);
      drawSprite(sk.energeticHandR, 4 * burst, -Math.abs(kick) * 5, pumpR, 346, 304);
      drawSprite(sk.energeticFootL, 0, -Math.max(0, kick) * 8, -0.30 * kick, 206, 408);
      drawSprite(sk.energeticFootR, 0, -Math.max(0, -kick) * 8, -0.30 * kick, 316, 396);
    } else if (poseKey === 'low') {
      // 20% 不足: quiet rest most of the time, then crisp cold pitter-patter foot shuffle during shiver bursts!
      const shCyc = (t % 3.8) / 3.8;
      const shiv = shCyc < 0.22 ? Math.sin((shCyc / 0.22) * Math.PI) * (1 - hw) : 0;
      const pL = Math.max(0, Math.sin(t * 24)) * shiv;
      const pR = Math.max(0, Math.sin(t * 24 + Math.PI)) * shiv;
      drawSprite(sk.lowFootL, 0, -6.5 * pL, -0.26 * pL, 212, 446);
      drawSprite(sk.lowFootR, 0, -6.5 * pR, 0.26 * pR, 300, 446);
    }
  };

  const drawLiveArms = (sk, poseKey) => {
    if (poseKey !== 'good' && poseKey !== 'brain') return;
    // Natural 动动停停 arm swing (playful swing during burst, relaxed soft breathing rest in between!)
    const burst = limbBurstEnv(t, 6.4, 0.33, 0.8);
    const idleSway = Math.sin(t * 4.2) * 0.22 * burst + Math.sin(t * 1.9) * 0.03;
    let armL = idleSway + actHandL;
    let armR = idleSway + actHandR;
    let ly = Math.abs(idleSway) * -7 + actHandLY;
    let ry = Math.abs(idleSway) * -7 + actHandRY;

    if (isAirDragging) {
      armL = 0.72 + Math.sin(t * 12) * 0.16;
      armR = -0.72 - Math.sin(t * 12) * 0.16;
      ly = -8; ry = -8;
    } else if (poseKey === 'brain') {
      // Arms raised gently in awe, with periodic gentle joy-sway bursts (no tiring constant waving!)
      const awe = partEase;
      const bSw = limbBurstEnv(t, 6.8, 0.28, 1.0);
      armL = 1.80 * awe + (Math.sin(t * 3.6) * 0.14 * bSw + Math.sin(t * 1.6) * 0.03) * awe;
      armR = -1.80 * awe - (Math.sin(t * 3.6 + 0.7) * 0.14 * bSw + Math.sin(t * 1.6) * 0.03) * awe;
      ly = -14 * awe;
      ry = -14 * awe;
    } else if (app.hoverWave > 0.02 && app.idleAct.name === 'none') {
      // Friendly right-hand wave when mouse hovers over pet!
      const hw = app.hoverWave;
      armR = (-2.08 + Math.sin(t * 12.5) * 0.36) * hw + armR * (1 - hw);
      ry = -18 * hw;
      armL = (0.28 + Math.sin(t * 5.0) * 0.10) * hw + armL * (1 - hw);
    }

    const liftL = clamp(armL / 1.75, 0, 1);
    const liftR = clamp(-armR / 1.75, 0, 1);
    drawSprite(sk.handLeft, -liftL * 8, ly * 0.45 - liftL * 10, armL, 160, 352);
    drawSprite(sk.handRight, liftR * 8, ry * 0.45 - liftR * 10, armR, 352, 352);
  };

  const drawSinglePoseKey = (poseKey, layerAlpha) => {
    if (layerAlpha <= 0.01) return;
    const sk = activeSkinSprites();
    ctx.save();
    ctx.globalAlpha = layerAlpha;

    if (rechargeFlash > 0.01) {
      const rg = ctx.createRadialGradient(0, 0, S * 0.05, 0, 0, S * 0.68);
      rg.addColorStop(0, app.recharge.color + 'CC');
      rg.addColorStop(1, app.recharge.color + '00');
      ctx.save(); ctx.globalAlpha = layerAlpha * rechargeFlash * 0.85; ctx.fillStyle = rg;
      ctx.beginPath(); ctx.arc(0, 0, S * 0.68, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }

    if (poseKey === 'brain') {
      // Seamless Pixar Brain-Open: deep lavender-blue nebula bloom behind heart-shaped parting crown!
      if (stage2 > 0.01) {
        ctx.save();
        ctx.globalAlpha = layerAlpha * easeOutCubic(stage2);
        const nebGrad = ctx.createRadialGradient(0, -104 * k, 4 * k, 0, -104 * k, 152 * k);
        nebGrad.addColorStop(0, 'rgba(224, 242, 254, 0.94)');
        nebGrad.addColorStop(0.32, 'rgba(196, 181, 253, 0.78)');
        nebGrad.addColorStop(0.68, 'rgba(129, 140, 248, 0.34)');
        nebGrad.addColorStop(1, 'rgba(17, 19, 29, 0)');
        ctx.fillStyle = nebGrad;
        ctx.beginPath(); ctx.arc(0, -104 * k, 152 * k, 0, Math.PI * 2); ctx.fill();
        app.ambientStars.slice(0, 14).forEach((st) => {
          const tw = 0.4 + 0.6 * Math.abs(Math.sin(t * 3 + st.phase));
          drawFourStar(Math.cos(st.ang) * st.dist * 72 * k, (-118 + Math.sin(st.ang) * st.dist * 54) * k, st.r * 2.2 * k * 2.2, st.color, tw * stage2 * layerAlpha);
        });
        ctx.restore();
      }
      const peelAngle = partEase * 0.23;
      const peelSpread = partEase * 5;
      const stage1Puff = 1 + stage1 * 0.04;
      drawLiveFeet(sk, 'brain');
      drawSprite(sk.brainTopLeft, -peelSpread, partEase * 2, -peelAngle, 182, 194, stage1Puff, stage1Puff);
      drawSprite(sk.brainTopRight, peelSpread, partEase * 2, peelAngle, 330, 194, stage1Puff, stage1Puff);
      drawSprite(sk.brainLower, 0, 0, 0, 256, 468);
      drawLiveEyesAndMouth('brain', layerAlpha);
      drawLiveArms(sk, 'brain');
    } else {
      const spriteMap = {
        energetic: sk.energetic,
        good: sk.good,
        reading: sk.reading,
        tired: sk.tired,
        low: sk.low,
        weak: sk.weak,
        depleted: sk.depleted
      };
      const img = spriteMap[poseKey] || sk.good;
      drawLiveFeet(sk, poseKey);
      drawSprite(img, 0, 0, 0, 256, 468);
      if (poseKey === 'good' || poseKey === 'reading') {
        drawLiveEyesAndMouth(poseKey, layerAlpha);
      }
      if (poseKey === 'good') {
        drawLiveArms(sk, 'good');
      }

      // Cozy rosy cheek blush on petting, energetic joy, or warm hover comfort on low/shy_peek
      if (purrAmt > 0.12 || poseKey === 'energetic' || (poseKey === 'low' && (app.idleAct.name === 'shy_peek' || hw > 0.15))) {
        const blushA = Math.max(
          purrAmt * 0.44,
          poseKey === 'energetic' ? (0.18 + 0.12 * Math.sin(t * 5.2)) : 0,
          poseKey === 'low' ? Math.max(app.idleAct.name === 'shy_peek' ? 0.36 : 0, hw * 0.38) : 0
        );
        ctx.fillStyle = `rgba(244, 114, 182, ${blushA.toFixed(3)})`;
        ctx.beginPath(); ctx.ellipse(-78 * k, -16 * k, 20 * k, 11 * k, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(78 * k, -16 * k, 20 * k, 11 * k, 0, 0, Math.PI * 2); ctx.fill();
      }

      // 40% 疲惫: animated wave dots + drifting warm sigh cloud!
      if (poseKey === 'tired' && app.idleAct.name === 'none') {
        ctx.save(); ctx.fillStyle = 'rgba(245, 245, 247, 0.86)';
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.arc((102 + i * 24) * k, (-198 + Math.sin(t * 3.2 - i * 0.7) * 5) * k, 5.2 * k, 0, Math.PI * 2);
          ctx.fill();
        }
        if (tiredSighAlpha > 0.02) {
          const sx = (58 + tiredSighProg * 76) * k;
          const sy = (8 - tiredSighProg * 36) * k;
          const sr = (18 + tiredSighProg * 18) * k;
          ctx.globalAlpha = layerAlpha * tiredSighAlpha;
          ctx.fillStyle = 'rgba(241, 245, 249, 0.78)';
          ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(sx + sr * 0.72, sy - sr * 0.28, sr * 0.74, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(sx - sr * 0.52, sy + sr * 0.22, sr * 0.58, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }

      // 20% 不足: shimmering watery eye glints when shivering!
      if (poseKey === 'low' && app.idleAct.name === 'none') {
        const gl = 0.45 + 0.55 * Math.abs(Math.sin(t * 5.8));
        ctx.save();
        ctx.globalAlpha = layerAlpha * gl * (1 - hw * 0.6);
        drawFourStar(-32 * k, -26 * k, 11.5 * k, '#E0F2FE', gl);
        drawFourStar(32 * k, -28 * k, 11.5 * k, '#E0F2FE', gl);
        ctx.restore();
      }

      // 5% 虚弱: live tethered little Pixar ghost soul + 3 crisp orbiting dizzy stars!
      if (poseKey === 'weak' && app.idleAct.name === 'none') {
        ctx.save();
        const soulX = (78 + Math.sin(t * 2.1) * 14) * k;
        const soulY = (-138 - weakSoulLift * 2.6 + Math.cos(t * 1.9) * 8) * k;
        // Wavy translucent ectoplasm tether ribbon
        ctx.strokeStyle = 'rgba(224, 231, 255, 0.48)';
        ctx.lineWidth = 4.5 * k;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(28 * k, -34 * k);
        ctx.quadraticCurveTo((52 + Math.sin(t * 3.5) * 14) * k, (-86 - weakSoulLift) * k, soulX, soulY + 18 * k);
        ctx.stroke();
        // Cute glowing ghost body + tiny eyes
        const sg = ctx.createRadialGradient(soulX, soulY, 4 * k, soulX, soulY, 44 * k);
        sg.addColorStop(0, 'rgba(241, 245, 255, 0.94)');
        sg.addColorStop(0.55, 'rgba(196, 181, 253, 0.48)');
        sg.addColorStop(1, 'rgba(196, 181, 253, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath(); ctx.arc(soulX, soulY, 44 * k, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(244, 247, 255, 0.94)';
        ctx.beginPath(); ctx.ellipse(soulX, soulY, 22 * k, 27 * k, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1E2233';
        ctx.beginPath(); ctx.arc(soulX - 7 * k, soulY - 4 * k, 3.3 * k, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(soulX + 7 * k, soulY - 4 * k, 3.3 * k, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(soulX, soulY + 6 * k, 3.2 * k, 4.2 * k, 0, 0, Math.PI * 2); ctx.fill();
        // Tilted faint dizzy orbit ring + 3 crisp golden/lilac orbiting dizzy stars above head!
        ctx.strokeStyle = 'rgba(254, 240, 138, 0.32)';
        ctx.lineWidth = Math.max(1.0, 2.2 * k);
        ctx.beginPath();
        ctx.ellipse(-28 * k, -104 * k, 88 * k, 22 * k, -0.08, 0, Math.PI * 2);
        ctx.stroke();
        for (let di = 0; di < 3; di++) {
          const da = t * 2.6 + (di * Math.PI * 2) / 3;
          const dx = (-28 + Math.cos(da) * 88) * k;
          const dy = (-104 + Math.sin(da) * 22) * k;
          drawFiveStar(dx, dy, (15.5 + Math.sin(da) * 3.5) * k, di === 0 ? '#FEF08A' : (di === 1 ? '#FDE68A' : '#E9D5FF'), 0.96 * layerAlpha, t * 2 + di);
        }
        ctx.restore();
      }

      // 0% 耗尽: live breath-synced translucent dream/snot bubble inflating on exhale!
      if (poseKey === 'depleted' && app.idleAct.name === 'none') {
        const br = (14 + (1 - sleepBreathPhase) * 24) * k;
        const bx = 56 * k + br * 0.45;
        const by = 48 * k - br * 0.35;
        ctx.save();
        ctx.globalAlpha = layerAlpha * 0.90;
        const bg = ctx.createRadialGradient(bx - br * 0.25, by - br * 0.25, br * 0.1, bx, by, br);
        bg.addColorStop(0, 'rgba(255, 255, 255, 0.68)');
        bg.addColorStop(0.55, 'rgba(196, 181, 253, 0.34)');
        bg.addColorStop(1, 'rgba(221, 214, 254, 0.65)');
        ctx.fillStyle = bg;
        ctx.strokeStyle = 'rgba(238, 242, 255, 0.82)';
        ctx.lineWidth = Math.max(1.2, 2.4 * k);
        ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.beginPath(); ctx.ellipse(bx - br * 0.32, by - br * 0.32, br * 0.24, br * 0.15, -0.5, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
    }

    // Scarf secondary alert / low-quota glow indicator
    const secAlerts = app.summary?.petState?.secondaryAlerts || [];
    let dotColor = null;
    if (isDocked && (mood === 'depleted' || mood === 'weak')) dotColor = '#FF7979';
    else if (isDocked && (mood === 'low' || mood === 'tired')) dotColor = '#F8D778';
    else if ((poseKey === 'low' || poseKey === 'weak') && app.idleAct.name === 'none') dotColor = poseKey === 'weak' ? '#FF7979' : '#F8D778';
    else if (secAlerts.length > 0 && poseKey !== 'depleted') dotColor = secAlerts[0].color;
    if (dotColor) {
      const pulse = 0.55 + 0.45 * Math.sin(t * 4.2);
      const dy = poseKey === 'weak' ? 142 * k : 82 * k;
      ctx.save();
      const dg = ctx.createRadialGradient(0, dy, 2 * k, 0, dy, 20 * k);
      dg.addColorStop(0, dotColor); dg.addColorStop(1, dotColor + '00');
      ctx.globalAlpha = layerAlpha * pulse; ctx.fillStyle = dg;
      ctx.beginPath(); ctx.arc(0, dy, 20 * k, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(0, dy, 3.8 * k, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    if (stage2 < 0.15 && mood === 'confused') {
      ctx.save(); ctx.font = `700 ${Math.round(50 * k)}px "Segoe UI", sans-serif`; ctx.fillStyle = '#F8D778'; ctx.textAlign = 'center';
      ctx.fillText('?', 0, (-216 + Math.sin(t * 2.8) * 6) * k); ctx.restore();
    }
    ctx.restore();
  };

  if (app.poseMorph.t < 1 && app.poseMorph.prev !== app.poseMorph.current) {
    if (mc.prevAlpha > 0.01) drawSinglePoseKey(app.poseMorph.prev, mc.prevAlpha);
    if (mc.curAlpha > 0.01) drawSinglePoseKey(app.poseMorph.current, mc.curAlpha);
  } else {
    drawSinglePoseKey(app.poseMorph.current, 1);
  }
  ctx.restore();

  // Draw un-squashed 3D Spin-Hop stardust ribbons & landing shockwave around the pet!
  if (app.poseMorph.t < 1 && app.poseMorph.kind === 'spin') {
    ctx.save();
    ctx.translate(center.x + actShakeX + moodShiftX, center.y + bobY);
    drawMagicSpinRibbon(k, app.poseMorph.t, mc.ribbonAlpha, mc.landPulse, t);
    ctx.restore();
  }

  // Action visual overlays (work across ALL 6 mood states!)
  if (joltMarkAlpha > 0.05) {
    ctx.save();
    ctx.globalAlpha = joltMarkAlpha;
    ctx.font = `800 ${Math.round(S * 0.16)}px "Segoe UI", sans-serif`;
    ctx.fillStyle = '#F8D778';
    ctx.textAlign = 'center';
    ctx.fillText('!', center.x + S * 0.24, center.y - S * 0.48);
    ctx.restore();
  }

  if (sleepBubbleR > 0.5) {
    const bx = center.x + S * 0.16;
    const by = center.y + S * 0.02 - sleepBubbleR * 0.4;
    ctx.save();
    ctx.fillStyle = 'rgba(196, 181, 253, 0.28)';
    ctx.strokeStyle = 'rgba(221, 214, 254, 0.78)';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(bx, by, sleepBubbleR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.beginPath(); ctx.arc(bx - sleepBubbleR * 0.3, by - sleepBubbleR * 0.3, Math.max(1.5, sleepBubbleR * 0.22), 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // Firefly from chase_firefly action!
  if (fireflyPos) {
    ctx.save();
    ctx.globalAlpha = fireflyPos.alpha;
    const fg = ctx.createRadialGradient(fireflyPos.x, fireflyPos.y, 1, fireflyPos.x, fireflyPos.y, 16);
    fg.addColorStop(0, '#FEF08A');
    fg.addColorStop(0.45, 'rgba(101, 230, 181, 0.55)');
    fg.addColorStop(1, 'rgba(101, 230, 181, 0)');
    ctx.fillStyle = fg;
    ctx.beginPath(); ctx.arc(fireflyPos.x, fireflyPos.y, 16, 0, Math.PI * 2); ctx.fill();
    drawFourStar(fireflyPos.x, fireflyPos.y, 5, '#FFFFFF', fireflyPos.alpha);
    ctx.restore();
  }

  // Head-top Reset Toast Bubble
  if (app.resetBubble.active && !app.isOpen) {
    drawResetBubble(center.x, center.y - S * 0.62, t);
  }

  drawParticles(dt);
  requestAnimationFrame(render);
}

function hitPet(x, y) {
  const c = effectivePetCenter();
  return Math.hypot(x - c.x, y - c.y) <= app.petSize * 0.56;
}

function hitBubble(x, y) {
  if (!app.resetBubble.active || app.isOpen) return false;
  const c = effectivePetCenter();
  return Math.abs(x - c.x) < 110 && Math.abs(y - (c.y - app.petSize * 0.62)) < 24;
}

function hitSolarNode(x, y) {
  if (!app.isOpen) return null;
  for (let i = app.solarHitNodes.length - 1; i >= 0; i--) {
    const n = app.solarHitNodes[i];
    if (Math.hypot(x - n.x, y - n.y) <= n.r) return n;
  }
  return null;
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button === 2) return;
  closeAppleCtxMenu();
  const r = stage.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  if (hitBubble(x, y)) {
    app.resetBubble.active = false;
    setOpenState(true);
    return;
  }
  const solarHit = hitSolarNode(x, y);
  if (solarHit) {
    if (solarHit.kind === 'sun') setFocusTarget('all');
    else setFocusTarget(solarHit.id);
    return;
  }
  if (hitPet(x, y)) {
    const c = effectivePetCenter();
    app.dragging = true;
    app.dragMoved = false;
    app.dragOffsetX = x - c.x;
    app.dragOffsetY = y - c.y;
    canvas.setPointerCapture(e.pointerId);
  } else if (app.isOpen) {
    setOpenState(false);
  }
});

canvas.addEventListener('pointermove', (e) => {
  const r = stage.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  app.mouseX = x; app.mouseY = y; app.mouseInStage = true;

  if (app.dragging) {
    const nx = clamp(x - app.dragOffsetX, app.petSize * 0.20, r.width - app.petSize * 0.20);
    const ny = clamp(y - app.dragOffsetY, app.petSize * 0.20, r.height - app.petSize * 0.50);
    if (Math.hypot(nx - app.petX, ny - app.petY) > 4) {
      app.dragMoved = true;
      app.dockEdge = 'none';
      app.idleAct.name = 'none';
    }
    app.petX = nx; app.petY = ny;
    app.petRelX = r.width > 0 ? nx / r.width : 0.5;
    app.petRelY = r.height > 0 ? ny / r.height : 0.72;
    if (app.isOpen) positionGalaxyCards();
    return;
  }

  const solarHit = hitSolarNode(x, y);
  app.hoverSolarId = solarHit ? solarHit.id : null;
  const over = Boolean(solarHit) || hitPet(x, y) || hitBubble(x, y);
  app.hoveringPet = !solarHit && hitPet(x, y);
  canvas.style.cursor = over ? 'pointer' : 'default';

  const c = effectivePetCenter();
  const inCrown = !app.isOpen && Math.abs(x - c.x) < app.petSize * 0.36 && y < c.y - app.petSize * 0.14 && y > c.y - app.petSize * 0.56;
  if (inCrown) {
    if (app.lastCrownX !== null) {
      const dx = x - app.lastCrownX;
      if (Math.abs(dx) > 5) {
        const dir = Math.sign(dx);
        if (dir !== app.lastCrownDir && app.lastCrownDir !== 0) {
          app.pettingEnergy = Math.min(1.6, app.pettingEnergy + 0.55);
          spawnParticle({ x, y: c.y - app.petSize * 0.48, vy: -30, size: 6, kind: 'heart', color: '#F472B6' });
        }
        app.lastCrownDir = dir; app.lastCrownX = x;
      }
    } else app.lastCrownX = x;
  } else { app.lastCrownX = null; app.lastCrownDir = 0; }
});

canvas.addEventListener('pointerup', () => {
  if (!app.dragging) return;
  app.dragging = false;
  if (!app.dragMoved) {
    if (currentMood() === 'depleted') app.peekTimer = 1.4;
    setOpenState(!app.isOpen);
    return;
  }
  // Check screen edge cling on drag release!
  const r = stage.getBoundingClientRect();
  const edgeZone = app.petSize * 0.46;
  if (app.petX <= edgeZone) {
    app.dockEdge = 'left'; app.idleAct.name = 'none'; app.petX = app.petSize * 0.24; showToast('墨团扒住了左边缘');
  } else if (app.petX >= r.width - edgeZone) {
    app.dockEdge = 'right'; app.idleAct.name = 'none'; app.petX = r.width - app.petSize * 0.24; showToast('墨团扒住了右边缘');
  } else if (app.petY <= edgeZone) {
    app.dockEdge = 'top'; app.idleAct.name = 'none'; app.petY = app.petSize * 0.24; showToast('墨团扒住了上边缘');
  } else {
    app.dockEdge = 'none';
  }
});

canvas.addEventListener('pointerleave', () => { app.mouseInStage = false; app.hoveringPet = false; app.hoverSolarId = null; });

// Apple-style Frosted Glass Right-Click Popover Menu
const appleCtxMenu = el('appleCtxMenu');
function closeAppleCtxMenu() {
  app.ctxMenuOpen = false;
  if (appleCtxMenu) appleCtxMenu.classList.add('hidden');
}

const ACTION_SHORT_LABELS = {
  read_book: '📖 捧书阅读',
  wave_hello: '欢呼招呼',
  curious_look: '左右张望',
  fluff_shake: '抖抖毛发',
  happy_hop: '原地小跳',
  stretch_yawn: '伸腰哈欠',
  adjust_scarf: '整理围巾',
  chase_firefly: '追逐萤火',
  doze_nod: '打盹惊醒',
  shy_peek: '害羞偷瞄',
  sleep_bubble: '梦境泡泡'
};

function clampAppleCtxPos() {
  if (!appleCtxMenu || appleCtxMenu.classList.contains('hidden')) return;
  const r = stage.getBoundingClientRect();
  const curL = parseFloat(appleCtxMenu.style.left) || 12;
  const curT = parseFloat(appleCtxMenu.style.top) || 12;
  const mw = appleCtxMenu.offsetWidth || 274;
  const mh = appleCtxMenu.offsetHeight || 340;
  appleCtxMenu.style.left = `${clamp(curL, 10, Math.max(10, r.width - mw - 10))}px`;
  appleCtxMenu.style.top = `${clamp(curT, 10, Math.max(10, r.height - mh - 10))}px`;
}

function renderAppleCtxMenu() {
  if (!appleCtxMenu) return;
  const m = currentMood();
  const ps = app.summary?.petState;
  const statusTxt = app.overrideMood === 'live' && ps
    ? `${MOOD_LABELS[m] || m}${ps.effectivePercent != null ? ' ' + ps.effectivePercent + '%' : ''}`
    : `预览 · ${MOOD_LABELS[m] || m}`;
  const curFocus = el('focusSelect')?.value || 'auto';

  appleCtxMenu.innerHTML = `
    <div class="ap-head">
      <div class="ap-brand"><span class="ap-dot"></span><span>墨团 Token Pet</span></div>
      <span class="ap-status">${statusTxt}</span>
    </div>
    <div class="ap-tiles">
      <button class="ap-tile ${app.isOpen ? 'active' : ''}" data-act="toggle-open" type="button">✦ ${app.isOpen ? '收起星系' : '脑内星系'}</button>
      <button class="ap-tile" data-act="refresh" type="button">↻ 刷新配额</button>
      <button class="ap-tile" data-act="rand-act" type="button">🎲 随机动作</button>
      <button class="ap-tile ${app.revealFull ? 'active' : ''}" data-act="reveal" type="button">${app.revealFull ? '👁 隐藏邮箱' : '🙈 完整邮箱'}</button>
    </div>
    <div class="ap-section">
      <div class="ap-label">毛色外观</div>
      <div class="ap-seg">
        <button class="ap-seg-btn ${app.skin === 'orange' ? 'active' : ''}" data-skin="orange" type="button">🍊 活力橘</button>
        <button class="ap-seg-btn ${app.skin === 'obsidian' ? 'active' : ''}" data-skin="obsidian" type="button">🖤 曜石黑</button>
      </div>
    </div>
    <div class="ap-section">
      <div class="ap-label">边缘扒屏</div>
      <div class="ap-seg">
        ${[['none', '自由'], ['left', '左'], ['right', '右'], ['top', '顶']].map(([k, lbl]) =>
          `<button class="ap-seg-btn ${app.dockEdge === k ? 'active' : ''}" data-edge="${k}" type="button">${lbl}</button>`
        ).join('')}
      </div>
    </div>
    <div class="ap-section">
      <div class="ap-label">萌宠尺寸</div>
      <div class="ap-seg">
        ${[96, 128, 148, 184].map((sz) =>
          `<button class="ap-seg-btn ${Math.abs(app.petSize - sz) < 10 ? 'active' : ''}" data-size="${sz}" type="button">${sz}px</button>`
        ).join('')}
      </div>
    </div>
    <div class="ap-section">
      <div class="ap-label">关注星体（太阳 / 账号行星）</div>
      <div class="ap-seg">
        <button class="ap-seg-btn ${currentFocusState().focusTarget === 'auto' ? 'active' : ''}" data-focus="auto" type="button">自动</button>
        <button class="ap-seg-btn ${currentFocusState().focusTarget === 'all' ? 'active' : ''}" data-focus="all" type="button">☀ 全部</button>
      </div>
      <div class="ap-pill-grid" style="margin-top:5px">
        ${currentPlanets().map((p) => {
          const pid = p.id || p.provider;
          const active = currentFocusState().focusTarget === pid;
          return `<button class="ap-mini-btn ${active ? 'active' : ''}" data-focus="${escapeHtml(pid)}" type="button">${escapeHtml(p.shortLabel || p.label)}</button>`;
        }).join('')}
      </div>
    </div>
    <div class="ap-section">
      <button class="ap-acc-head" data-acc="actions" type="button">
        <span>趣味动作与提醒（10）</span><span>${app.ctxAccOpen.actions ? '▾' : '▸'}</span>
      </button>
      <div class="ap-pill-grid cols-3 ${app.ctxAccOpen.actions ? '' : 'hidden'}">
        ${Object.entries(ACTION_SHORT_LABELS).map(([k, lbl]) =>
          `<button class="ap-mini-btn" data-play="${k}" type="button">${lbl}</button>`
        ).join('')}
        <button class="ap-mini-btn" data-act="reset-tip" type="button">🔔 重置</button>
        <button class="ap-mini-btn" data-act="recharge" type="button">✦ 吞星</button>
      </div>
      <button class="ap-acc-head" data-acc="moods" type="button">
        <span>状态情绪预览</span><span>${app.ctxAccOpen.moods ? '▾' : '▸'}</span>
      </button>
      <div class="ap-pill-grid ${app.ctxAccOpen.moods ? '' : 'hidden'}">
        ${[['live', '实时数据'], ['reading', '📖 专注阅读'], ['energetic', '100% 充沛'], ['good', '65% 良好'], ['tired', '40% 疲惫'], ['low', '20% 不足'], ['weak', '5% 虚弱'], ['depleted', '0% 耗尽'], ['confused', '疑惑']].map(([k, lbl]) =>
          `<button class="ap-mini-btn ${app.overrideMood === k ? 'active' : ''}" data-mood="${k}" type="button">${lbl}</button>`
        ).join('')}
      </div>
    </div>
    <div class="ap-foot">
      <a class="ap-foot-link" href="/">打开完整配额控制台</a>
    </div>
  `;
  requestAnimationFrame(clampAppleCtxPos);
}

if (appleCtxMenu) {
  appleCtxMenu.addEventListener('click', async (e) => {
    e.stopPropagation();
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.acc) {
      const key = btn.dataset.acc;
      const nextOpen = !app.ctxAccOpen[key];
      app.ctxAccOpen.actions = false;
      app.ctxAccOpen.moods = false;
      app.ctxAccOpen[key] = nextOpen;
      renderAppleCtxMenu();
      return;
    }
    if (btn.dataset.act === 'toggle-open') { setOpenState(!app.isOpen); closeAppleCtxMenu(); }
    else if (btn.dataset.act === 'refresh') { fetchSummary(false); closeAppleCtxMenu(); }
    else if (btn.dataset.act === 'rand-act') {
      if (app.isOpen) setOpenState(false);
      const keys = Object.keys(ACTION_NAMES);
      const pick = keys[Math.floor(Math.random() * keys.length)];
      startIdleAction(pick);
      showToast(`动作：${ACTION_NAMES[pick]}`);
      closeAppleCtxMenu();
    } else if (btn.dataset.act === 'reveal') {
      app.revealFull = !app.revealFull;
      el('petRevealBtn').textContent = app.revealFull ? '👁' : '🙈';
      if (app.isOpen) renderGalaxyCards(true);
      renderAppleCtxMenu();
    } else if (btn.dataset.act === 'reset-tip') {
      if (app.isOpen) setOpenState(false);
      triggerResetBubble('✦ Codex 5h 额度已重置', '#65E6B5');
      closeAppleCtxMenu();
    } else if (btn.dataset.act === 'recharge') {
      triggerRecharge('#65E6B5');
      closeAppleCtxMenu();
    } else if (btn.dataset.skin) {
      await setPetSkin(btn.dataset.skin);
      renderAppleCtxMenu();
    } else if (btn.dataset.edge) {
      app.dockEdge = btn.dataset.edge;
      if (app.dockEdge !== 'none') app.idleAct.name = 'none';
      resizeCanvas();
      renderAppleCtxMenu();
    } else if (btn.dataset.size) {
      app.petSize = Number(btn.dataset.size);
      el('sizeRange').value = String(app.petSize);
      el('sizeVal').textContent = `${app.petSize}px`;
      if (app.isOpen) positionGalaxyCards();
      renderAppleCtxMenu();
    } else if (btn.dataset.focus) {
      await setFocusTarget(btn.dataset.focus);
      renderAppleCtxMenu();
    } else if (btn.dataset.play) {
      if (app.isOpen) setOpenState(false);
      startIdleAction(btn.dataset.play);
      showToast(`动作：${ACTION_NAMES[btn.dataset.play]}`);
      closeAppleCtxMenu();
    } else if (btn.dataset.mood) {
      app.overrideMood = btn.dataset.mood;
      document.querySelectorAll('#moodPills .pill').forEach((b) => b.classList.toggle('active', b.dataset.mood === btn.dataset.mood));
      updateMoodBadge();
      renderAppleCtxMenu();
    }
  });
}

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const r = stage.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  renderAppleCtxMenu();
  appleCtxMenu.classList.remove('hidden');
  const mw = appleCtxMenu.offsetWidth || 268;
  const mh = appleCtxMenu.offsetHeight || 360;
  const px = clamp(x + 8, 10, Math.max(10, r.width - mw - 10));
  const py = clamp(y + 8, 10, Math.max(10, r.height - mh - 10));
  appleCtxMenu.style.left = `${px}px`;
  appleCtxMenu.style.top = `${py}px`;
  app.ctxMenuOpen = true;
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAppleCtxMenu();
});

// UI Controls
el('petInfoBtn').addEventListener('click', (e) => { e.stopPropagation(); el('petInfoPop').classList.toggle('hidden'); });
el('petInfoClose').addEventListener('click', () => el('petInfoPop').classList.add('hidden'));
document.addEventListener('click', (e) => {
  if (!el('petInfoPop').contains(e.target) && e.target !== el('petInfoBtn')) el('petInfoPop').classList.add('hidden');
  if (app.ctxMenuOpen && appleCtxMenu && !appleCtxMenu.contains(e.target)) closeAppleCtxMenu();
});

el('petRevealBtn').addEventListener('click', () => {
  app.revealFull = !app.revealFull;
  el('petRevealBtn').textContent = app.revealFull ? '👁' : '🙈';
  if (app.isOpen) renderGalaxyCards(true);
});

el('petThemeBtn').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  el('petThemeBtn').textContent = next === 'dark' ? '☀' : '☾';
});

el('petActionBtn').addEventListener('click', () => {
  if (app.isOpen) setOpenState(false);
  const allActs = Object.keys(ACTION_NAMES);
  const pick = allActs[Math.floor(Math.random() * allActs.length)];
  startIdleAction(pick);
  showToast(`动作：${ACTION_NAMES[pick]}`);
});

el('petResetTipBtn').addEventListener('click', () => {
  if (app.isOpen) setOpenState(false);
  triggerResetBubble('✦ Codex 5h 额度已重置', '#65E6B5');
});

el('petRechargeBtn').addEventListener('click', () => triggerRecharge('#65E6B5'));
el('petRefreshBtn').addEventListener('click', () => fetchSummary(false));

document.querySelectorAll('#moodPills .pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    app.idleAct.name = 'none';
    app.nextIdleActAt = performance.now() + 10000;
    if (app.isOpen) setOpenState(false);
    app.overrideMood = btn.dataset.mood;
    document.querySelectorAll('#moodPills .pill').forEach((b) => b.classList.toggle('active', b === btn));
    updateMoodBadge();
  });
});

document.querySelectorAll('#skinPills .pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    setPetSkin(btn.dataset.skin);
  });
});

el('focusSelect').addEventListener('change', async (e) => {
  await setFocusTarget(e.target.value);
});

el('sizeRange').addEventListener('input', (e) => {
  app.petSize = Number(e.target.value);
  el('sizeVal').textContent = `${app.petSize}px`;
  if (app.isOpen) {
    const isMob = rect.width < 768;
    if (app.lastIsMobile !== undefined && app.lastIsMobile !== isMob) renderGalaxyCards(true);
    else positionGalaxyCards();
    app.lastIsMobile = isMob;
  } else {
    app.lastIsMobile = rect.width < 768;
  }
});

el('stripCollapseBtn').addEventListener('click', () => { el('petControlBar').classList.add('hidden'); el('stripRestoreBtn').classList.remove('hidden'); });
el('stripRestoreBtn').addEventListener('click', () => { el('petControlBar').classList.remove('hidden'); el('stripRestoreBtn').classList.add('hidden'); });

window.addEventListener('resize', resizeCanvas);

initAmbientStars();
loadImages();
resizeCanvas();
fetchSummary(true);
setInterval(() => fetchSummary(true), 30000);
requestAnimationFrame(render);
