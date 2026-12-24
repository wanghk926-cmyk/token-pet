/* 墨团 Token Pet — 60FPS Layered Physics, Edge Cling, 7 Idle Actions, Dual Reset Timers & Reset Bubble */

const LAYER_URLS = {
  furBack: '/assets/pet/fur-back.png',
  furLower: '/assets/pet/fur-lower.png',
  furTopLeft: '/assets/pet/fur-top-left.png',
  furTopRight: '/assets/pet/fur-top-right.png',
  scarf: '/assets/pet/scarf.png',
  body: '/assets/pet/body.png',
  handLeft: '/assets/pet/hand-left.png',
  handRight: '/assets/pet/hand-right.png',
  footLeft: '/assets/pet/foot-left.png',
  footRight: '/assets/pet/foot-right.png',
  poseTired: '/assets/pet/pose-tired.png',
  poseTiredBody: '/assets/pet/pose-tired-body.png',
  poseTiredHandL: '/assets/pet/pose-tired-hand-l.png',
  poseTiredHandR: '/assets/pet/pose-tired-hand-r.png',
  poseLow: '/assets/pet/pose-low.png',
  poseLowBody: '/assets/pet/pose-low-body.png',
  poseLowHandL: '/assets/pet/pose-low-hand-l.png',
  poseLowHandR: '/assets/pet/pose-low-hand-r.png',
  poseWeak: '/assets/pet/pose-weak.png',
  poseDepleted: '/assets/pet/pose-depleted.png'
};

const MOOD_LABELS = {
  energetic: '能量充沛',
  good: '状态良好',
  tired: '开始疲惫',
  low: '能量不足',
  weak: '极度虚弱',
  depleted: '能量耗尽',
  confused: '疑惑待同步'
};

const ACTION_NAMES = {
  wave_hello: '挥手打招呼',
  curious_look: '好奇左右张望',
  fluff_shake: '抖抖蓬松毛发',
  happy_hop: '开心原地小跳',
  stretch_yawn: '伸懒腰打哈欠',
  adjust_scarf: '整理绿围巾',
  chase_firefly: '追逐发光小萤火',
  doze_nod: '打盹点头惊醒',
  shy_peek: '害羞抱围巾偷瞄',
  sleep_bubble: '熟睡吹梦境泡泡'
};

// Each expression action chooses its own ideal performance pose independently from quota mood!
const ACTION_POSE_MAP = {
  wave_hello: 'rig',
  curious_look: 'rig',
  fluff_shake: 'rig',
  happy_hop: 'rig',
  stretch_yawn: 'rig',
  adjust_scarf: 'rig',
  chase_firefly: 'rig',
  doze_nod: 'rig',
  shy_peek: 'tired',       // cute wide-eyed scarf-hugging pose (with articulated fidgeting hands!)
  sleep_bubble: 'depleted' // cozy tucked-under-blanket pose
};

const images = {};
let imagesReady = false;

const canvas = document.getElementById('petCanvas');
const ctx = canvas.getContext('2d');
const stage = document.getElementById('desktopStage');
const cardsLayer = document.getElementById('galaxyCardsLayer');

const app = {
  summary: null,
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
  // Autonomous idle behavior scheduler (decoupled from quota mood, calm 18-34s cadence!)
  idleAct: { name: 'none', t: 0, dur: 0, seed: 0, firedMid: false },
  nextIdleActAt: performance.now() + 9000,
  // Organic Fluff-Poof Spring Morph (zero double-exposure ghosting!)
  poseMorph: { current: 'rig', prev: 'rig', t: 1, dur: 0.58 },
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
  const entries = Object.entries(LAYER_URLS);
  let loaded = 0;
  entries.forEach(([k, url]) => {
    const img = new Image();
    img.onload = () => {
      images[k] = img;
      loaded++;
      if (loaded === entries.length) imagesReady = true;
    };
    img.src = url + '?t=' + Date.now();
  });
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
  if (app.isOpen) positionGalaxyCards();
}

function currentMood() {
  if (app.overrideMood !== 'live') return app.overrideMood;
  return app.summary?.petState?.mood || 'confused';
}

function currentPlanets() {
  const real = app.summary?.petState?.planets;
  return Array.isArray(real) && real.length > 0 ? real : [];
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
  if (mood === 'tired') return 'tired';
  if (mood === 'low') return 'low';
  if (mood === 'weak') return 'weak';
  if (mood === 'depleted') return 'depleted';
  return 'rig';
}

function desiredPoseKey(mood, stage2) {
  // When docked to screen edge, lock to the fixed edge-cling rig template across all quota states
  if (app.dockEdge !== 'none') return 'rig';
  if (stage2 >= 0.06 || app.recharge.active || app.pettingEnergy > 0.35) return 'rig';
  if (app.idleAct.name !== 'none') return ACTION_POSE_MAP[app.idleAct.name] || 'rig';
  return basePoseForMood(mood);
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Critically-damped organic spring for posture morph unfold
function morphSpringCurve(m) {
  if (m >= 1) return { sx: 1, sy: 1, tuckY: 0, tilt: 0, prevAlpha: 0, curAlpha: 1, puffAlpha: 0, puffExpand: 1 };
  // Phase 1 (0.00 -> 0.46): gentle anticipation squash -> cozy tucked charcoal furball
  // Phase 2 (0.42 -> 0.54): velvety soot-fluff puff covers rapid handoff (ZERO 4-eye ghosting!)
  // Phase 3 (0.46 -> 1.00): damped elastic spring unfold into destination posture
  let sx = 1, sy = 1, tuckY = 0, tilt = 0;
  if (m < 0.46) {
    const p = m / 0.46;
    const ease = easeInOutCubic(p);
    const squash = Math.sin(p * Math.PI);
    sx = lerp(1.0, 0.80, ease) + squash * 0.11;
    sy = lerp(1.0, 0.75, ease) - squash * 0.13;
    tuckY = Math.sin(p * Math.PI * 0.5) * 14;
    tilt = Math.sin(p * Math.PI) * 0.08;
  } else {
    const q = (m - 0.46) / 0.54;
    const spring = 1 - Math.exp(-5.6 * q) * Math.cos(q * Math.PI * 2.1);
    sx = lerp(0.80, 1.0, spring);
    sy = lerp(0.75, 1.0, spring);
    tuckY = lerp(14, 0, easeOutCubic(q));
    tilt = -Math.sin(q * Math.PI) * 0.05 * (1 - q);
  }
  const prevAlpha = 1 - smoothstep(0.40, 0.49, m);
  const curAlpha = smoothstep(0.45, 0.54, m);
  // Soft velvety charcoal fluff cloud peaks right over the 0.42..0.52 swap
  const puffIn = smoothstep(0.18, 0.46, m);
  const puffOut = 1 - smoothstep(0.48, 0.84, m);
  const puffAlpha = Math.min(puffIn, puffOut);
  const puffExpand = lerp(0.72, 1.24, easeOutCubic(clamp((m - 0.18) / 0.66, 0, 1)));
  return { sx, sy, tuckY, tilt, prevAlpha, curAlpha, puffAlpha, puffExpand };
}

function drawFluffPuffCloud(k, puffAlpha, puffExpand, t) {
  if (puffAlpha <= 0.01) return;
  const lobes = [
    { x: 0, y: 12, r: 126 },
    { x: -78, y: 24, r: 82 },
    { x: 78, y: 22, r: 84 },
    { x: -54, y: -54, r: 78 },
    { x: 56, y: -52, r: 76 },
    { x: 0, y: -74, r: 74 },
    { x: -42, y: 66, r: 66 },
    { x: 44, y: 64, r: 66 }
  ];
  ctx.save();
  for (let i = 0; i < lobes.length; i++) {
    const lb = lobes[i];
    const jitter = Math.sin(t * 9 + i * 1.7) * 5;
    const cx = (lb.x * puffExpand + jitter) * k;
    const cy = (lb.y * puffExpand) * k;
    const r = lb.r * lerp(0.84, 1.10, puffExpand) * k;
    const g = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
    g.addColorStop(0, `rgba(13, 11, 16, ${(puffAlpha * 0.94).toFixed(3)})`);
    g.addColorStop(0.62, `rgba(13, 11, 16, ${(puffAlpha * 0.72).toFixed(3)})`);
    g.addColorStop(1, 'rgba(13, 11, 16, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function updatePoseMorph(targetPose, dt, center) {
  const pm = app.poseMorph;
  if (pm.current !== targetPose) {
    pm.prev = pm.current;
    pm.current = targetPose;
    pm.t = 0;
    // Silky anticipation + puff-swap + elastic spring settle
    pm.dur = app.idleAct.name === 'none' ? 0.64 : 0.54;
    // Tiny drifting charcoal-lavender sparkle motes during posture shift
    for (let i = 0; i < 3; i++) {
      spawnParticle({
        x: center.x + (Math.random() - 0.5) * app.petSize * 0.48,
        y: center.y + (Math.random() - 0.5) * app.petSize * 0.30,
        vx: (Math.random() - 0.5) * 32,
        vy: -16 - Math.random() * 18,
        size: 3.6 + Math.random() * 2,
        kind: 'star',
        color: i === 0 ? '#F5F5F7' : '#C4B5FD',
        maxLife: 0.65
      });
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
    pool = ['sleep_bubble', 'wave_hello', 'curious_look', 'shy_peek', 'doze_nod', 'stretch_yawn'];
  } else if (mood === 'energetic' || mood === 'good') {
    pool = ['wave_hello', 'curious_look', 'fluff_shake', 'happy_hop', 'adjust_scarf', 'chase_firefly', 'shy_peek', 'stretch_yawn'];
  } else {
    pool = ['wave_hello', 'curious_look', 'fluff_shake', 'happy_hop', 'stretch_yawn', 'adjust_scarf', 'chase_firefly', 'doze_nod', 'shy_peek', 'sleep_bubble'];
  }
  const name = pool[Math.floor(Math.random() * pool.length)];
  const durs = {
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
      const prev = app.lastKnownMinByProvider[p.provider];
      const cur = p.activeRemainingPercent;
      if (prev !== undefined && prev !== null && cur !== null && cur - prev >= 15) {
        triggerRecharge(p.color || '#65E6B5');
        triggerResetBubble(`✦ ${p.label} 额度已回满`, p.color || '#65E6B5');
      }
      if (cur !== null) app.lastKnownMinByProvider[p.provider] = cur;

      for (const acc of (p.accounts || [])) {
        for (const [wKey, wLabel, win] of [
          ['5h', '5h', acc.window5h],
          ['7d', '7d 周额度', acc.windowWeekly],
          ['cl5h', 'Claude 5h', acc.claude5h],
          ['cl7d', 'Claude 7d', acc.claudeWeekly]
        ]) {
          if (!win) continue;
          const stateKey = `${acc.id}:${wKey}`;
          const prevSec = app.prevWindowState[stateKey];
          const curSec = win.resetsInSec;
          const reached = win.resetElapsed || (curSec !== null && curSec <= 0);
          const dedupKey = `${stateKey}:${win.resetsAt || 'now'}`;
          if (prevSec !== undefined && prevSec > 0 && reached && !app.notifiedResets.has(dedupKey)) {
            app.notifiedResets.add(dedupKey);
            triggerResetBubble(`✦ ${p.label} ${wLabel}已重置`, p.color || '#65E6B5');
            triggerRecharge(p.color || '#65E6B5');
          }
          if (curSec !== null && curSec !== undefined) {
            app.prevWindowState[stateKey] = curSec;
          }
        }
      }
    }

    app.summary = next;
    if (next.pet?.focusProvider) el('focusSelect').value = next.pet.focusProvider;
    updateMoodBadge();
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
    renderGalaxyCards(false);
  } else {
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
  // When opening near top/left/right, glide down/inward just enough so the brain always blooms upward!
  if (app.openProgress > 0.001) {
    const moveEase = easeOutCubic(app.openProgress);
    const isMobile = rect.width < 680;
    const minOpenY = isMobile ? Math.max(S * 0.85, rect.height - S * 0.68) : Math.max(S * 1.45, 224);
    const targetY = Math.max(y, Math.min(minOpenY, rect.height - S * 0.58));
    y = lerp(y, targetY, moveEase);
    if (!isMobile) {
      const minOpenX = Math.min(rect.width * 0.5, 340);
      const targetX = clamp(x, minOpenX, rect.width - minOpenX);
      x = lerp(x, targetX, moveEase);
    }
  }
  return { x, y };
}

function computeGalaxyGeometry() {
  const rect = stage.getBoundingClientRect();
  const planets = currentPlanets();
  const count = Math.max(1, planets.length);
  const S = app.petSize;
  const isMobile = rect.width < 680;

  // Target settled center when fully opened (always blooms upward out of the head)
  let baseCenterX = app.petX;
  let baseCenterY = app.petY;
  if (app.dockEdge === 'left') baseCenterX = S * 0.62;
  else if (app.dockEdge === 'right') baseCenterX = rect.width - S * 0.62;
  else if (app.dockEdge === 'top') baseCenterY = S * 0.62;

  const minOpenY = isMobile ? Math.max(S * 0.85, rect.height - S * 0.68) : Math.max(S * 1.45, 224);
  const centerY = Math.max(baseCenterY, Math.min(minOpenY, rect.height - S * 0.58));
  const minOpenX = Math.min(rect.width * 0.5, 340);
  const centerX = isMobile ? baseCenterX : clamp(baseCenterX, minOpenX, rect.width - minOpenX);

  const dirY = -1;
  const radius = Math.min(Math.max(S * 0.96, 124), Math.min(rect.width * 0.30, 195));
  const coreX = centerX;
  const coreY = centerY - S * 0.60;
  const flankOffset = Math.max(264, radius + 132);

  const items = planets.map((p, idx) => {
    const spread = count === 1 ? 0 : (idx / (count - 1) - 0.5);
    const angle = -Math.PI / 2 + spread * Math.min(1.45, 0.72 * count);
    const px = clamp(centerX + Math.cos(angle) * radius, 44, rect.width - 44);
    const py = clamp(centerY + Math.sin(angle) * (radius * 0.84), 46, rect.height - 46);

    let cx, cy;
    if (isMobile) {
      cx = rect.width * 0.5;
      cy = 120;
    } else if (count === 2) {
      cx = idx === 0
        ? clamp(centerX - flankOffset, 136, rect.width - 136)
        : clamp(centerX + flankOffset, 136, rect.width - 136);
      cy = centerY - 172;
    } else {
      const side = spread < 0 ? -1 : (spread > 0 ? 1 : (centerX > rect.width * 0.5 ? -1 : 1));
      cx = clamp(px + side * 158, 138, rect.width - 138);
      cy = centerY - 172;
    }
    return { planet: p, px, py, cx, cy, angle };
  });

  return { coreX, coreY, dirY, isMobile, centerX, centerY, items };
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
  const geo = computeGalaxyGeometry();
  cardsLayer.innerHTML = '';

  geo.items.forEach(({ planet, cx, cy }, idx) => {
    const accounts = planet.accounts || [];
    if (accounts.length === 0) return;
    const activeId = app.selectedAccountByProvider[planet.provider] || planet.activeAccountId || accounts[0].id;
    const acc = accounts.find((a) => a.id === activeId) || accounts[0];
    const displayName = app.revealFull ? (acc.fullName || acc.name) : acc.name;

    const card = document.createElement('div');
    card.className = instant ? 'planet-card visible' : 'planet-card';
    card.style.left = `${cx}px`;
    card.style.top = `${cy}px`;

    const tabsHtml = accounts.length > 1
      ? `<div class="pc-acc-tabs">${accounts.map((a) => {
          const nm = app.revealFull ? (a.fullName || a.name) : a.name;
          return `<button type="button" class="pc-acc-tab ${a.id === acc.id ? 'active' : ''}" data-p="${planet.provider}" data-a="${a.id}">${escapeHtml(nm)}</button>`;
        }).join('')}</div>`
      : '';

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
        <span class="pc-plan">${escapeHtml(acc.planLabel || '')}</span>
      </div>
      <div class="pc-email">${escapeHtml(displayName)}</div>
      ${tabsHtml}
      ${meterBlock(isAgy ? 'Gemini 5h' : '5h 额度', isAgy ? 'Gemini 5h 重置' : '5h 重置', acc.window5h)}
      ${meterBlock(isAgy ? 'Gemini 7d' : '7d 周额', isAgy ? 'Gemini 7d 重置' : '7d 重置', acc.windowWeekly)}
      ${claudeBlocks}
      <div class="pc-foot">
        <span>${escapeHtml(acc.statusText || '')}</span>
        ${planet.provider === 'antigravity'
          ? `<button type="button" class="pc-sync-btn" data-sync-id="${escapeHtml(acc.id)}">同步 CLI</button>`
          : `<span>${escapeHtml(acc.dataSource || '')}</span>`}
      </div>
    `;

    cardsLayer.appendChild(card);
    if (!instant) {
      setTimeout(() => { if (app.isOpen) card.classList.add('visible'); }, 320 + idx * 45);
    }
  });

  positionGalaxyCards();

  cardsLayer.querySelectorAll('.pc-acc-tab').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      app.selectedAccountByProvider[btn.dataset.p] = btn.dataset.a;
      renderGalaxyCards(true);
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
        }
      } catch { showToast('同步失败'); }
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

  const heights = cards.map((c) => c.offsetHeight || 220);
  const maxCh = Math.max(...heights, 180);
  const rowTop = clamp(geo.centerY - 172, 14, Math.max(14, rect.height - maxCh - 14));

  geo.items.forEach((item, idx) => {
    const card = cards[idx];
    if (!card) return;
    const cw = card.offsetWidth || 248;
    const ch = heights[idx];
    const left = clamp(item.cx, cw * 0.5 + 12, Math.max(cw * 0.5 + 12, rect.width - cw * 0.5 - 12));
    const top = clamp(rowTop + ch * 0.5, ch * 0.5 + 12, Math.max(ch * 0.5 + 12, rect.height - ch * 0.5 - 12));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  });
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

  // Idle action scheduler (calm 18-34s autonomous companion cadence; paused while docked to keep fixed template)
  if (!isDocked && nowMs >= app.nextIdleActAt && app.idleAct.name === 'none' && !app.isOpen && !app.dragging) {
    startIdleAction();
    app.nextIdleActAt = nowMs + 18000 + Math.random() * 16000;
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

  // Blink & mood spawners
  if (nowMs >= app.nextBlinkAt && (isDocked || mood !== 'depleted')) {
    app.blinkProgress = 1;
    app.nextBlinkAt = nowMs + (mood === 'tired' ? 1800 : 2800) + Math.random() * 2800;
  }
  if (app.blinkProgress > 0) app.blinkProgress = Math.max(0, app.blinkProgress - dt * 5.6);
  app.pettingEnergy = Math.max(0, app.pettingEnergy - dt * 1.4);
  if (app.peekTimer > 0) app.peekTimer = Math.max(0, app.peekTimer - dt);
  if (app.resetBubble.active) {
    app.resetBubble.t += dt;
    if (app.resetBubble.t >= app.resetBubble.maxT) app.resetBubble.active = false;
  }

  // Ambient mood particles (disabled while docked or expanded to keep galaxy cards clean)
  if (!isDocked && !app.isOpen) {
    if (mood === 'energetic' && Math.random() < dt * 1.0)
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

  // Galaxy orbits & planets (Stage 3+)
  const geo = computeGalaxyGeometry();
  if (stage3 > 0.01) {
    const gAlpha = easeOutCubic(stage3);
    geo.items.forEach(({ planet, px, py }, i) => {
      const pProg = clamp((stage3 - i * 0.12) / 0.75, 0, 1);
      const pEase = easeOutBack(pProg);
      const curX = lerp(geo.coreX, px, pEase);
      const curY = lerp(geo.coreY, py, pEase);

      ctx.save();
      ctx.globalAlpha = 0.34 * gAlpha * pProg;
      ctx.strokeStyle = planet.color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(geo.coreX, geo.coreY);
      ctx.quadraticCurveTo((geo.coreX + curX) * 0.5, (geo.coreY + curY) * 0.5 + geo.dirY * 18, curX, curY);
      ctx.stroke();
      ctx.restore();

      const rem = planet.activeRemainingPercent ?? 50;
      const glowFactor = 0.4 + (rem / 100) * 0.6;
      const pR = 14 * clamp(pEase, 0, 1.08);
      ctx.save();
      ctx.globalAlpha = gAlpha;
      const halo = ctx.createRadialGradient(curX, curY, pR * 0.2, curX, curY, pR * 2.3);
      halo.addColorStop(0, planet.color + 'AA');
      halo.addColorStop(1, planet.color + '00');
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(curX, curY, pR * 2.3, 0, Math.PI * 2); ctx.fill();

      const orbGrad = ctx.createRadialGradient(curX - pR * 0.35, curY - pR * 0.35, pR * 0.1, curX, curY, pR);
      orbGrad.addColorStop(0, '#FFFFFF');
      orbGrad.addColorStop(0.35, planet.color);
      orbGrad.addColorStop(1, planet.accent || planet.color);
      ctx.globalAlpha = gAlpha * glowFactor;
      ctx.fillStyle = orbGrad;
      ctx.beginPath(); ctx.arc(curX, curY, pR, 0, Math.PI * 2); ctx.fill();

      if (planet.provider === 'antigravity') {
        ctx.strokeStyle = 'rgba(221, 214, 254, 0.72)';
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.ellipse(curX, curY, pR * 1.65, pR * 0.45, -0.32, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    });

    const coreR = (17 + Math.sin(t * 3.2) * 1.4) * easeOutBack(stage3);
    const curCoreY = lerp(center.y - app.petSize * 0.16, geo.coreY, easeOutCubic(stage3));
    ctx.save();
    ctx.globalAlpha = gAlpha;
    const coreHalo = ctx.createRadialGradient(geo.coreX, curCoreY, 2, geo.coreX, curCoreY, coreR * 2.8);
    coreHalo.addColorStop(0, 'rgba(167, 139, 250, 0.75)');
    coreHalo.addColorStop(0.55, 'rgba(101, 230, 181, 0.22)');
    coreHalo.addColorStop(1, 'rgba(17, 19, 29, 0)');
    ctx.fillStyle = coreHalo;
    ctx.beginPath(); ctx.arc(geo.coreX, curCoreY, coreR * 2.8, 0, Math.PI * 2); ctx.fill();

    const coreBody = ctx.createRadialGradient(geo.coreX - coreR * 0.3, curCoreY - coreR * 0.35, 1, geo.coreX, curCoreY, coreR);
    coreBody.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
    coreBody.addColorStop(0.45, 'rgba(196, 181, 253, 0.85)');
    coreBody.addColorStop(1, 'rgba(99, 102, 241, 0.55)');
    ctx.fillStyle = coreBody;
    ctx.beginPath(); ctx.arc(geo.coreX, curCoreY, coreR, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // Pet kinematics + Edge Cling tilt
  const S = app.petSize;
  const breathRate = mood === 'energetic' ? 3.4 : (mood === 'depleted' ? 1.1 : (mood === 'weak' ? 1.5 : (mood === 'tired' ? 1.8 : 2.3)));
  const breathAmp = mood === 'energetic' ? 0.036 : (mood === 'depleted' ? 0.018 : 0.024);
  const breath = Math.sin(t * breathRate);

  // Organic Fluff-Poof Spring Morph between base mood pose & independent expression action pose!
  const targetPose = desiredPoseKey(mood, stage2);
  updatePoseMorph(targetPose, dt, center);
  const mc = morphSpringCurve(app.poseMorph.t);
  const actWeight = app.poseMorph.t < 1 ? smoothstep(0.44, 0.92, app.poseMorph.t) : 1;
  actTilt *= actWeight;
  actHop *= actWeight;
  actShakeX *= actWeight;
  actScaleX = lerp(1, actScaleX, actWeight);
  actScaleY = lerp(1, actScaleY, actWeight);
  const isPerformingOnRig = app.idleAct.name !== 'none' && targetPose === 'rig';
  const rigMood = isDocked ? 'good' : (isPerformingOnRig ? (app.idleAct.name === 'happy_hop' ? 'energetic' : 'good') : mood);

  const k = S / 512;
  let scaleX = (1 + breath * breathAmp + stage1 * 0.09) * mc.sx * actScaleX;
  let scaleY = (1 - breath * breathAmp - stage1 * 0.11) * mc.sy * actScaleY;
  let bobY = (isDocked ? 0 : (rigMood === 'energetic' ? -Math.abs(Math.sin(t * 3.1)) * 7 : (targetPose !== 'rig' ? 0 : Math.sin(t * 2.0) * 2.2))) - actHop - rechargeHop + mc.tuckY * k;
  let tilt = (isDocked ? 0 : (rigMood === 'confused' ? 0.11 + Math.sin(t * 1.4) * 0.03 : (targetPose !== 'rig' ? 0 : Math.sin(t * 1.3) * 0.025))) + actTilt + mc.tilt;

  const clingAmt = app.dockEdge === 'none' ? 0 : (1 - (app.isOpen ? 1 : app.edgePeek * 0.65));
  if (app.dockEdge === 'left') tilt = lerp(tilt, 0.56, clingAmt);
  else if (app.dockEdge === 'right') tilt = lerp(tilt, -0.56, clingAmt);
  else if (app.dockEdge === 'top') tilt = lerp(tilt, Math.PI, clingAmt);

  // Shadow (only when not clinging to screen edge)
  if (app.dockEdge === 'none') {
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
    ctx.beginPath();
    const shW = (targetPose === 'weak' || targetPose === 'depleted') ? 0.44 : 0.34;
    ctx.ellipse(center.x, center.y + S * 0.43, S * shW, S * 0.062, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  ctx.translate(center.x + actShakeX, center.y + bobY);
  ctx.rotate(tilt);
  ctx.scale(scaleX, scaleY);
  const drawSprite = (img, ox = 0, oy = 0, rot = 0, px = 256, py = 256, sx = 1, sy = 1) => {
    if (!img) return;
    ctx.save();
    ctx.translate((px - 256 + ox) * k, (py - 256 + oy) * k);
    ctx.rotate(rot);
    ctx.scale(sx, sy);
    ctx.drawImage(img, -px * k, -py * k, 512 * k, 512 * k);
    ctx.restore();
  };

  const drawSinglePoseKey = (poseKey, layerAlpha) => {
    if (layerAlpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = layerAlpha;

    if (poseKey !== 'rig') {
      if (poseKey === 'tired' && images.poseTiredBody && images.poseTiredHandL && images.poseTiredHandR) {
        drawSprite(images.poseTiredBody, 0, 0, 0, 256, 468);
        const isShy = app.idleAct.name === 'shy_peek';
        const fidget = Math.sin(t * (isShy ? 4.8 : 2.3));
        const lRot = (isShy ? -0.14 : 0) + fidget * (isShy ? 0.08 : 0.075);
        const rWave = app.hoverWave * (0.22 + Math.sin(t * 7.8) * 0.13);
        const rRot = (isShy ? 0.14 : 0) - fidget * (isShy ? 0.08 : 0.075) + rWave;
        drawSprite(images.poseTiredHandL, 0, Math.sin(t * 2.3) * 2.5, lRot, 164, 358);
        drawSprite(images.poseTiredHandR, 0, Math.cos(t * 2.3) * 2.5 - app.hoverWave * 5, rRot, 356, 358);
      } else if (poseKey === 'low' && images.poseLowBody && images.poseLowHandL && images.poseLowHandR) {
        drawSprite(images.poseLowBody, 0, 0, 0, 256, 468);
        const swayL = Math.sin(t * 2.1) * 0.18 + Math.max(0, Math.sin(t * 0.9)) * 0.08;
        const swayR = -Math.sin(t * 2.1 + 0.7) * 0.18;
        const rWave = app.hoverWave * (-0.64 + Math.sin(t * 7.6) * 0.22);
        drawSprite(images.poseLowHandL, 0, 0, swayL, 176, 376);
        drawSprite(images.poseLowHandR, 0, -app.hoverWave * 4, swayR + rWave, 342, 376);
      } else {
        const poseImg = poseKey === 'tired' ? images.poseTired
          : (poseKey === 'low' ? images.poseLow
          : (poseKey === 'weak' ? images.poseWeak : images.poseDepleted));
        drawSprite(poseImg, 0, 0, 0, 256, 468);
      }

      // Subtle blush on shy_peek
      if (app.idleAct.name === 'shy_peek' && poseKey === 'tired') {
        ctx.fillStyle = 'rgba(244, 114, 182, 0.35)';
        ctx.beginPath(); ctx.ellipse(-78 * k, -6 * k, 20 * k, 11 * k, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(78 * k, -6 * k, 20 * k, 11 * k, 0, 0, Math.PI * 2); ctx.fill();
      }

      if ((poseKey === 'low' || poseKey === 'weak') && app.idleAct.name === 'none') {
        const dotColor = poseKey === 'weak' ? '#FF7979' : '#F8D778';
        const pulse = 0.55 + 0.45 * Math.sin(t * 4.2);
        const dy = poseKey === 'weak' ? 148 * k : 118 * k;
        ctx.save();
        const dg = ctx.createRadialGradient(0, dy, 2 * k, 0, dy, 20 * k);
        dg.addColorStop(0, dotColor); dg.addColorStop(1, dotColor + '00');
        ctx.globalAlpha = layerAlpha * pulse; ctx.fillStyle = dg;
        ctx.beginPath(); ctx.arc(0, dy, 20 * k, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath(); ctx.arc(0, dy, 3.8 * k, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      } else if (poseKey === 'tired' && app.idleAct.name === 'none') {
        ctx.save(); ctx.fillStyle = 'rgba(245, 245, 247, 0.80)';
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.arc((95 + i * 24) * k, (-215 + Math.sin(t * 3 - i * 0.7) * 4) * k, 5.5 * k, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.restore();
      return;
    }

    // Articulated 10-layer charcoal rig
    if (rechargeFlash > 0.01) {
      const rg = ctx.createRadialGradient(0, 0, S * 0.05, 0, 0, S * 0.68);
      rg.addColorStop(0, app.recharge.color + 'CC');
      rg.addColorStop(1, app.recharge.color + '00');
      ctx.save(); ctx.globalAlpha = layerAlpha * rechargeFlash * 0.85; ctx.fillStyle = rg;
      ctx.beginPath(); ctx.arc(0, 0, S * 0.68, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }

    const footWiggle = (rigMood === 'energetic' || app.idleAct.name === 'happy_hop') ? Math.sin(t * 7.5) * 0.11 : 0;
    drawSprite(images.footLeft, 0, 0, footWiggle, 200, 470);
    drawSprite(images.footRight, 0, 0, -footWiggle, 315, 470);
    drawSprite(images.body);

    const furPuff = rigMood === 'energetic' ? 1.04 : 1.0;
    drawSprite(images.furBack, 0, 0, 0, 256, 220, furPuff, furPuff);

    if (stage2 > 0.01) {
      ctx.save();
      ctx.globalAlpha = layerAlpha * easeOutCubic(stage2);
      const nebGrad = ctx.createRadialGradient(0, -108 * k, 4 * k, 0, -108 * k, 132 * k);
      nebGrad.addColorStop(0, 'rgba(221, 214, 254, 0.95)');
      nebGrad.addColorStop(0.38, 'rgba(167, 139, 250, 0.72)');
      nebGrad.addColorStop(0.75, 'rgba(49, 46, 129, 0.38)');
      nebGrad.addColorStop(1, 'rgba(17, 19, 29, 0)');
      ctx.fillStyle = nebGrad;
      ctx.beginPath(); ctx.arc(0, -108 * k, 132 * k, 0, Math.PI * 2); ctx.fill();
      app.ambientStars.slice(0, 14).forEach((st) => {
        const tw = 0.4 + 0.6 * Math.abs(Math.sin(t * 3 + st.phase));
        drawFourStar(Math.cos(st.ang) * st.dist * 70 * k, (-118 + Math.sin(st.ang) * st.dist * 52) * k, st.r * 2.2 * k * 2.2, st.color, tw * stage2 * layerAlpha);
      });
      ctx.restore();
    }

    drawSprite(images.furLower, 0, 0, 0, 256, 230, furPuff, furPuff);

    const peelAngle = partEase * 0.50;
    const peelSpread = partEase * 18;
    const stage1Puff = 1 + stage1 * 0.06;
    drawSprite(images.furTopLeft, -peelSpread, 0, -peelAngle, 168, 196, stage1Puff, stage1Puff);
    drawSprite(images.furTopRight, peelSpread, 0, peelAngle, 344, 196, stage1Puff, stage1Puff);

    const baseHandAmp = rigMood === 'energetic' ? 0.36 : 0.17;
    const baseHandSpd = rigMood === 'energetic' ? 5.2 : 2.4;
    let lHandRot = Math.sin(t * baseHandSpd) * baseHandAmp + actHandL;
    let rHandRot = -Math.sin(t * baseHandSpd + 0.5) * baseHandAmp + actHandR;
    let lHandY = actHandLY, rHandY = actHandRY;

    if (rigMood === 'confused' && app.idleAct.name === 'none') {
      lHandRot = 0.52 + Math.sin(t * 2.6) * 0.10;
      lHandY = -10;
    }
    if (app.hoverWave > 0.01 && stage2 < 0.05) {
      const waveAngle = -1.92 + Math.sin(t * 9.2) * 0.34;
      rHandRot = lerp(rHandRot, waveAngle, app.hoverWave);
      rHandY = lerp(rHandY, -20, app.hoverWave);
      lHandRot = lerp(lHandRot, 0.22 + Math.sin(t * 3.0) * 0.08, app.hoverWave);
    }
    if (app.pettingEnergy > 0.25 && stage2 < 0.05) {
      const pe = clamp(app.pettingEnergy, 0, 1);
      lHandRot = lerp(lHandRot, 0.78 + Math.sin(t * 8) * 0.16, pe);
      rHandRot = lerp(rHandRot, -0.78 - Math.sin(t * 8) * 0.16, pe);
      lHandY = lerp(lHandY, -14, pe);
      rHandY = lerp(rHandY, -14, pe);
    }
    if (stage2 > 0.1) {
      lHandRot = lerp(lHandRot, 1.55, partEase);
      rHandRot = lerp(rHandRot, -1.55, partEase);
      lHandY = -partEase * 46; rHandY = -partEase * 46;
    } else if (clingAmt > 0.25) {
      lHandRot = 1.15 * clingAmt; rHandRot = -1.15 * clingAmt;
      lHandY = -28 * clingAmt; rHandY = -28 * clingAmt;
    }
    drawSprite(images.handLeft, 0, lHandY, lHandRot, 166, 392);
    drawSprite(images.handRight, 0, rHandY, rHandRot, 348, 392);

    const scarfSway = Math.sin(t * 2.1 - 0.5) * 0.04 + actScarfExtra;
    drawSprite(images.scarf, 0, 0, scarfSway, 256, 370);

    // Low-quota / secondary alert dot on scarf
    const secAlerts = app.summary?.petState?.secondaryAlerts || [];
    let dotColor = null;
    if (isDocked && (mood === 'depleted' || mood === 'weak')) dotColor = '#FF7979';
    else if (isDocked && (mood === 'low' || mood === 'tired')) dotColor = '#F8D778';
    else if (secAlerts.length > 0) dotColor = secAlerts[0].color;
    if (dotColor) {
      const pulse = 0.55 + 0.45 * Math.sin(t * 4.2);
      ctx.save();
      const dg = ctx.createRadialGradient(0, 128 * k, 2 * k, 0, 128 * k, 22 * k);
      dg.addColorStop(0, dotColor); dg.addColorStop(1, dotColor + '00');
      ctx.globalAlpha = layerAlpha * pulse; ctx.fillStyle = dg;
      ctx.beginPath(); ctx.arc(0, 128 * k, 22 * k, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(0, 128 * k, 4.5 * k, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // Eyes
    const eyeScale = 1 + stage1 * 0.14 + (joltMarkAlpha * 0.12);
    const lEx = (199 - 256) * k, lEy = (230 - 256) * k, lRx = 52 * k * eyeScale, lRy = 57 * k * eyeScale;
    const rEx = (314 - 256) * k, rEy = (233 - 256) * k, rRx = 53 * k * eyeScale, rRy = 54 * k * eyeScale;

    let lookX = 0, lookY = 0;
    if (app.recharge.active && app.recharge.t < 0.75) {
      lookX = 4 * k; lookY = -18 * k;
    } else if (stage1 > 0.1 || stage2 > 0.05) {
      lookX = 0; lookY = -20 * k * Math.max(stage1, stage2);
    } else if (actLookOverride) {
      lookX = actLookOverride.x * k; lookY = actLookOverride.y * k;
    } else if (app.mouseInStage) {
      const dx = app.mouseX - center.x, dy = app.mouseY - center.y;
      const dist = Math.hypot(dx, dy) || 1;
      const mag = Math.min(1, dist / 220);
      lookX = (dx / dist) * 16 * k * mag;
      lookY = (dy / dist) * 15 * k * mag;
    }

    const isPettingHappy = app.pettingEnergy > 0.35 || app.idleAct.name === 'happy_hop';
    if (isPettingHappy) {
      ctx.save(); ctx.strokeStyle = '#FBF9F1'; ctx.lineWidth = Math.max(2.2, 7.5 * k); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(lEx, lEy + 14 * k, 32 * k, 1.15 * Math.PI, 1.85 * Math.PI); ctx.stroke();
      ctx.beginPath(); ctx.arc(rEx, rEy + 14 * k, 32 * k, 1.15 * Math.PI, 1.85 * Math.PI); ctx.stroke();
      ctx.restore();
    } else {
      const drawEye = (ex, ey, rx, ry) => {
        const lidFrac = Math.max(actLidExtra, app.blinkProgress > 0 ? Math.sin(app.blinkProgress * Math.PI) : 0);
        if (lidFrac >= 0.82) {
          ctx.save();
          ctx.strokeStyle = '#FBF9F1';
          ctx.lineWidth = Math.max(2.0, 6.2 * k);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(ex - rx * 0.52, ey + ry * 0.04);
          ctx.quadraticCurveTo(ex, ey + ry * 0.28, ex + rx * 0.52, ey + ry * 0.04);
          ctx.stroke();
          ctx.restore();
          return;
        }
        ctx.save();
        ctx.beginPath(); ctx.ellipse(ex, ey, rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#FBF9F1'; ctx.fill(); ctx.clip();
        const pr = (rigMood === 'energetic' ? 12.5 : 11) * k;
        ctx.fillStyle = '#0F0E14';
        ctx.beginPath(); ctx.arc(ex + lookX, ey + lookY, pr, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        const hr = (rigMood === 'energetic' || stage2 > 0.2 ? 4.4 : 3.2) * k;
        ctx.beginPath(); ctx.arc(ex + lookX - pr * 0.34, ey + lookY - pr * 0.34, hr, 0, Math.PI * 2); ctx.fill();

        if (lidFrac > 0.01) {
          ctx.fillStyle = '#0D0B10';
          ctx.fillRect(ex - rx - 4, ey - ry - 4, rx * 2 + 8, (ry * 2 + 8) * lidFrac);
        }
        ctx.restore();
      };
      drawEye(lEx, lEy, lRx, lRy);
      drawEye(rEx, rEy, rRx, rRy);
    }

    // Mouth
    const my = (264 - 256) * k;
    ctx.save();
    ctx.strokeStyle = '#FBF9F1'; ctx.lineWidth = Math.max(1.6, 3.6 * k); ctx.lineCap = 'round';
    if (rechargeMouth || stage1 > 0.25 || actYawn) {
      if (actYawn) {
        ctx.fillStyle = 'rgba(244, 152, 168, 0.90)';
        ctx.beginPath(); ctx.ellipse(0, my + 6 * k, 13 * k, 17 * k, 0, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.beginPath(); ctx.ellipse(0, my + 4 * k, 9 * k, 12 * k, 0, 0, Math.PI * 2); ctx.stroke();
      }
    } else if (rigMood === 'energetic' || isPettingHappy) {
      ctx.beginPath(); ctx.arc(0, my - 2 * k, 13 * k, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
    } else {
      ctx.beginPath(); ctx.moveTo(-11 * k, my + 16 * k); ctx.quadraticCurveTo(0, my - 12 * k, 11 * k, my + 16 * k); ctx.stroke();
    }
    ctx.restore();

    if (stage2 < 0.15 && rigMood === 'confused') {
      ctx.save(); ctx.font = `700 ${Math.round(52 * k)}px "Segoe UI", sans-serif`; ctx.fillStyle = '#F8D778'; ctx.textAlign = 'center';
      ctx.fillText('?', 0, (-238 + Math.sin(t * 2.8) * 6) * k); ctx.restore();
    }
    ctx.restore();
  };

  if (app.poseMorph.t < 1 && app.poseMorph.prev !== app.poseMorph.current) {
    if (mc.prevAlpha > 0.01) drawSinglePoseKey(app.poseMorph.prev, mc.prevAlpha);
    if (mc.curAlpha > 0.01) drawSinglePoseKey(app.poseMorph.current, mc.curAlpha);
    drawFluffPuffCloud(k, mc.puffAlpha, mc.puffExpand, t);
  } else {
    drawSinglePoseKey(app.poseMorph.current, 1);
  }
  ctx.restore();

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

  const over = hitPet(x, y) || hitBubble(x, y);
  app.hoveringPet = hitPet(x, y);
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

canvas.addEventListener('pointerleave', () => { app.mouseInStage = false; app.hoveringPet = false; });

// Apple-style Frosted Glass Right-Click Popover Menu
const appleCtxMenu = el('appleCtxMenu');
function closeAppleCtxMenu() {
  app.ctxMenuOpen = false;
  if (appleCtxMenu) appleCtxMenu.classList.add('hidden');
}

const ACTION_SHORT_LABELS = {
  wave_hello: '挥手招呼',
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
      <div class="ap-label">重点关注平台</div>
      <div class="ap-seg">
        ${[['auto', '自动'], ['codex', 'Codex'], ['antigravity', 'Agy'], ['lowest', '最低']].map(([k, lbl]) =>
          `<button class="ap-seg-btn ${curFocus === k ? 'active' : ''}" data-focus="${k}" type="button">${lbl}</button>`
        ).join('')}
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
        ${[['live', '实时数据'], ['energetic', '100% 充沛'], ['good', '65% 良好'], ['tired', '40% 疲惫'], ['low', '20% 不足'], ['weak', '5% 虚弱'], ['depleted', '0% 耗尽'], ['confused', '疑惑']].map(([k, lbl]) =>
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
      el('focusSelect').value = btn.dataset.focus;
      await fetch(`/api/config?t=${Date.now()}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pet: { focusProvider: btn.dataset.focus } })
      });
      await fetchSummary(true);
      showToast('已切换重点关注平台');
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
    app.overrideMood = btn.dataset.mood;
    document.querySelectorAll('#moodPills .pill').forEach((b) => b.classList.toggle('active', b === btn));
    updateMoodBadge();
  });
});

el('focusSelect').addEventListener('change', async (e) => {
  await fetch(`/api/config?t=${Date.now()}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pet: { focusProvider: e.target.value } })
  });
  await fetchSummary(true);
  showToast('已切换重点关注平台');
});

el('sizeRange').addEventListener('input', (e) => {
  app.petSize = Number(e.target.value);
  el('sizeVal').textContent = `${app.petSize}px`;
  if (app.isOpen) positionGalaxyCards();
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
