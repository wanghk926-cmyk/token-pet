import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(PROJECT_ROOT, 'data');
export const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

export function maskEmailInText(text) {
  return String(text || '').replace(
    /([A-Za-z0-9._%*+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
    (_, local, domain) => {
      if (local.includes('*')) return `${local}@${domain}`;
      if (local.length <= 2) return `${local[0]}***@${domain}`;
      if (local.length <= 4) return `${local[0]}***${local.slice(-1)}@${domain}`;
      return `${local.slice(0, 2)}***${local.slice(-2)}@${domain}`;
    }
  );
}

export function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function defaultConfig() {
  const defaultCodexHome = path.join(os.homedir(), '.codex');
  return {
    version: 1,
    refreshIntervalSec: 30,
    lowQuotaThreshold: 20,
    agyCliPath: '',
    widget: {
      theme: 'dark',
      opacity: 0.92,
      alwaysOnTop: true,
      compact: false
    },
    pet: {
      size: 128,
      opacity: 1.0,
      alwaysOnTop: true,
      clickThrough: false,
      focusProvider: 'auto',
      skin: 'orange',
      lowDisturb: false
    },
    accounts: [
      {
        id: 'codex-default',
        provider: 'codex',
        name: 'Codex 主账号',
        planLabel: 'Plus',
        codexHome: defaultCodexHome,
        enabled: true,
        sourceMode: 'sessions_log'
      },
      {
        id: 'agy-default',
        provider: 'antigravity',
        name: 'Antigravity 主账号',
        planLabel: 'AI Pro',
        enabled: true,
        sourceMode: 'cli_or_snapshot',
        snapshot: {
          remaining5h: null,
          resetsAt5h: null,
          remainingWeekly: null,
          resetsAtWeekly: null,
          aiCredits: null,
          updatedAt: null
        }
      }
    ]
  };
}

export function loadConfig() {
  ensureDataDir();
  if (!fs.existsSync(CONFIG_PATH)) {
    const cfg = defaultConfig();
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
    return cfg;
  }
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...defaultConfig(),
      ...parsed,
      widget: {
        ...defaultConfig().widget,
        ...(parsed.widget || {})
      },
      pet: {
        ...defaultConfig().pet,
        ...(parsed.pet || {})
      },
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : defaultConfig().accounts
    };
  } catch {
    const cfg = defaultConfig();
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
    return cfg;
  }
}

export function saveConfig(cfg) {
  ensureDataDir();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  return cfg;
}

function listJsonlFiles(dir, out = []) {
  if (!dir || !fs.existsSync(dir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      listJsonlFiles(full, out);
    } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
      try {
        const st = fs.statSync(full);
        out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // ignore transient file errors
      }
    }
  }
  return out;
}

function computeWindowState(windowObj, nowMs) {
  if (!windowObj || typeof windowObj.used_percent !== 'number') return null;
  const resetsAtMs = typeof windowObj.resets_at === 'number'
    ? (windowObj.resets_at > 1e12 ? windowObj.resets_at : windowObj.resets_at * 1000)
    : null;
  const expired = resetsAtMs !== null && resetsAtMs <= nowMs;
  const rawRemaining = Math.max(0, Math.min(100, Math.round(100 - windowObj.used_percent)));
  return {
    usedPercent: expired ? 0 : Math.max(0, Math.min(100, Math.round(windowObj.used_percent))),
    remainingPercent: expired ? 100 : rawRemaining,
    windowMinutes: windowObj.window_minutes || null,
    resetsAt: resetsAtMs ? new Date(resetsAtMs).toISOString() : null,
    resetsInSec: resetsAtMs ? Math.max(0, Math.floor((resetsAtMs - nowMs) / 1000)) : null,
    resetElapsed: expired,
    rawUsedPercent: Math.round(windowObj.used_percent)
  };
}

const TOKEN_COUNT_NEEDLE = Buffer.from('token_count', 'utf8');
const SESSION_CHUNK_SIZE = 512 * 1024;
const MAX_SESSION_LINE_BYTES = 2 * 1024 * 1024;

export function parseCodexSessionFile(filePath, options = {}) {
  const chunkSize = options.chunkSize || SESSION_CHUNK_SIZE;
  const maxLineBytes = options.maxLineBytes || MAX_SESSION_LINE_BYTES;
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return null;
  }

  let latestRateLimit = null;
  let latestNonNullRateLimit = null;
  let quotaTime = 0;
  let latestTokenUsage = null;
  let latestTimestamp = null;
  let modelContextWindow = null;

  const inspectLine = (lineBuf) => {
    if (!lineBuf || lineBuf.length === 0) return false;
    if (lineBuf.indexOf(TOKEN_COUNT_NEEDLE) === -1) return false;
    try {
      const obj = JSON.parse(lineBuf.toString('utf8'));
      if (obj.type !== 'event_msg' || !obj.payload || obj.payload.type !== 'token_count') return false;
      if (!latestTimestamp && obj.timestamp) latestTimestamp = obj.timestamp;
      if (obj.payload.info) {
        if (!latestTokenUsage && obj.payload.info.total_token_usage) {
          latestTokenUsage = obj.payload.info.total_token_usage;
        }
        if (!modelContextWindow && obj.payload.info.model_context_window) {
          modelContextWindow = obj.payload.info.model_context_window;
        }
      }
      const rl = obj.payload.rate_limits;
      if (rl) {
        if (!latestRateLimit) latestRateLimit = rl;
        if (!latestNonNullRateLimit && (rl.primary || rl.secondary)) {
          latestNonNullRateLimit = rl;
          quotaTime = Date.parse(obj.timestamp) || 0;
        }
      }
      return Boolean(latestNonNullRateLimit && latestTokenUsage);
    } catch {
      return false;
    }
  };

  try {
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize === 0) {
      return {
        rateLimits: null,
        quotaTime: 0,
        tokenUsage: null,
        modelContextWindow: null,
        timestamp: null
      };
    }

    const readBuf = Buffer.allocUnsafe(Math.min(chunkSize, fileSize));
    let pos = fileSize;
    let carryParts = [];
    let carryBytes = 0;
    let dropCarry = false;
    let done = false;

    const finalizeLine = (prefixSlice) => {
      if (dropCarry) {
        carryParts = [];
        carryBytes = 0;
        dropCarry = false;
        return false;
      }
      const totalLen = prefixSlice.length + carryBytes;
      if (totalLen === 0) return false;
      if (totalLen > maxLineBytes) {
        carryParts = [];
        carryBytes = 0;
        return false;
      }
      let lineBuf;
      if (carryParts.length === 0) {
        lineBuf = prefixSlice;
      } else {
        const parts = prefixSlice.length > 0 ? [prefixSlice] : [];
        for (let i = carryParts.length - 1; i >= 0; i--) {
          parts.push(carryParts[i]);
        }
        lineBuf = Buffer.concat(parts, totalLen);
        carryParts = [];
        carryBytes = 0;
      }
      if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
        lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      }
      return inspectLine(lineBuf);
    };

    while (pos > 0 && !done) {
      const len = Math.min(chunkSize, pos);
      pos -= len;
      const bytesRead = fs.readSync(fd, readBuf, 0, len, pos);
      if (bytesRead <= 0) break;

      let end = bytesRead;
      while (end > 0) {
        const nl = readBuf.lastIndexOf(0x0a, end - 1);
        if (nl === -1) {
          if (!dropCarry) {
            if (carryBytes + end > maxLineBytes) {
              carryParts = [];
              carryBytes = 0;
              dropCarry = true;
            } else {
              carryParts.push(Buffer.from(readBuf.subarray(0, end)));
              carryBytes += end;
            }
          }
          break;
        }
        const slice = readBuf.subarray(nl + 1, end);
        if (finalizeLine(slice)) {
          done = true;
          break;
        }
        end = nl;
      }
    }

    if (!done) {
      finalizeLine(Buffer.alloc(0));
    }
  } catch {
    return null;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore close errors
    }
  }

  return {
    rateLimits: latestNonNullRateLimit || latestRateLimit,
    quotaTime,
    tokenUsage: latestTokenUsage,
    modelContextWindow,
    timestamp: latestTimestamp
  };
}

export function collectCodexAccount(account, nowMs = Date.now()) {
  const codexHome = account.codexHome || '';
  const sessionsDir = codexHome ? path.join(codexHome, 'sessions') : '';
  const rawName = account.rawName || account.name || 'Codex 账号';
  const base = {
    id: account.id,
    provider: 'codex',
    name: maskEmailInText(rawName),
    fullName: rawName,
    planLabel: account.planLabel || 'Codex',
    codexHome,
    enabled: account.enabled !== false,
    status: 'ok',
    statusText: '已连接',
    dataSource: '本地会话日志',
    window5h: null,
    windowWeekly: null,
    credits: null,
    usageStats: {
      todayTokens: 0,
      weekTokens: 0,
      latestSessionTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      cacheHitRate: 0,
      sessionCount7d: 0,
      modelContextWindow: null
    },
    lastEventAt: null,
    warning: null
  };

  if (!codexHome || !fs.existsSync(codexHome)) {
    base.status = 'missing_dir';
    base.statusText = '目录未就绪';
    base.warning = '未找到 CODEX_HOME 目录，请先执行登录或核对路径';
    return base;
  }

  const files = listJsonlFiles(sessionsDir).sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (files.length === 0) {
    base.status = 'no_sessions';
    base.statusText = '暂无记录';
    base.warning = '目录下尚未生成会话日志，使用一次 Codex 后自动出现配额';
    return base;
  }

  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const weekMs = nowMs - 7 * 24 * 60 * 60 * 1000;

  let chosenRateLimit = null;
  let chosenEventAt = null;
  let newestQuotaTime = 0;
  let latestSessionStatsSet = false;

  for (const f of files.slice(0, 40)) {
    const parsed = parseCodexSessionFile(f.path);
    if (!parsed) continue;

    if (!latestSessionStatsSet && parsed.tokenUsage) {
      latestSessionStatsSet = true;
      const u = parsed.tokenUsage;
      base.usageStats.latestSessionTokens = u.total_tokens || 0;
      base.usageStats.cachedTokens = u.cached_input_tokens || 0;
      base.usageStats.outputTokens = u.output_tokens || 0;
      base.usageStats.modelContextWindow = parsed.modelContextWindow || null;
      if (u.input_tokens > 0) {
        base.usageStats.cacheHitRate = Math.round(((u.cached_input_tokens || 0) / u.input_tokens) * 100);
      }
    }

    if (parsed.tokenUsage && f.mtimeMs >= weekMs) {
      const total = parsed.tokenUsage.total_tokens || 0;
      base.usageStats.weekTokens += total;
      base.usageStats.sessionCount7d += 1;
      if (f.mtimeMs >= todayMs) {
        base.usageStats.todayTokens += total;
      }
    }

    // 长期开启的会话可能没有更新文件修改时间，按实际携带额度的事件时间选择。
    if ((parsed.rateLimits?.primary || parsed.rateLimits?.secondary) &&
        (!chosenRateLimit || parsed.quotaTime > newestQuotaTime)) {
      chosenRateLimit = parsed.rateLimits;
      newestQuotaTime = parsed.quotaTime;
    }
    if (parsed.timestamp && (!chosenEventAt || Date.parse(parsed.timestamp) > Date.parse(chosenEventAt))) {
      chosenEventAt = parsed.timestamp;
    }
  }

  if (!chosenRateLimit) {
    const fallback = parseCodexSessionFile(files[0].path);
    chosenRateLimit = fallback ? fallback.rateLimits : null;
    chosenEventAt = (fallback && fallback.timestamp) || new Date(files[0].mtimeMs).toISOString();
  }

  let latestFileMtimeMs = files[0]?.mtimeMs || 0;
  let chosenEventMs = chosenEventAt ? Date.parse(chosenEventAt) : 0;
  if (!Number.isFinite(chosenEventMs)) chosenEventMs = 0;
  const bestEventMs = Math.max(chosenEventMs, latestFileMtimeMs);
  base.lastEventAt = bestEventMs > 0 ? new Date(bestEventMs).toISOString() : chosenEventAt;

  if (chosenRateLimit) {
    if (chosenRateLimit.plan_type) {
      base.planLabel = String(chosenRateLimit.plan_type).toUpperCase();
    }
    base.window5h = computeWindowState(chosenRateLimit.primary, nowMs);
    base.windowWeekly = computeWindowState(chosenRateLimit.secondary, nowMs);
    if (chosenRateLimit.credits) {
      base.credits = {
        hasCredits: Boolean(chosenRateLimit.credits.has_credits),
        unlimited: Boolean(chosenRateLimit.credits.unlimited),
        balance: chosenRateLimit.credits.balance ?? '0'
      };
    }
  }

  if (!base.window5h && !base.windowWeekly) {
    base.status = 'partial';
    base.statusText = '仅用量统计';
    base.warning = '近期会话日志未写入配额窗口，已展示本地 Token 消耗';
  } else if (base.window5h?.resetElapsed && base.windowWeekly?.resetElapsed) {
    base.statusText = '窗口已重置';
  } else if (base.window5h?.resetElapsed) {
    base.statusText = '5h 窗口已重置';
  }

  return base;
}

export function parseAgyUsageJson(rawText, nowMs = Date.now()) {
  const data = JSON.parse(rawText);
  const pickPct = (obj) => {
    if (!obj || typeof obj !== 'object') return null;
    if (typeof obj.remaining_fraction === 'number') return Math.round(obj.remaining_fraction * 100);
    if (typeof obj.remainingFraction === 'number') return Math.round(obj.remainingFraction * 100);
    if (typeof obj.remainingPercent === 'number') return Math.round(obj.remainingPercent);
    if (typeof obj.remaining_percent === 'number') return Math.round(obj.remaining_percent);
    if (typeof obj.usedPercent === 'number') return Math.round(100 - obj.usedPercent);
    if (typeof obj.used_percent === 'number') return Math.round(100 - obj.used_percent);
    return null;
  };
  const pickReset = (obj) => {
    if (!obj || typeof obj !== 'object') return null;
    const val = obj.reset_time || obj.resetTime || obj.resetsAt || obj.resets_at || null;
    if (!val) return null;
    const ms = typeof val === 'number' ? (val > 1e12 ? val : val * 1000) : Date.parse(val);
    return Number.isFinite(ms) ? ms : null;
  };
  const toWindow = (b) => {
    let rem = pickPct(b);
    const resetMs = pickReset(b);
    // Protobuf3 JSON omits zero-valued floats (remaining_fraction === 0); when a bucket has an explicit reset_time
    // but no remaining/used field, treat remaining as 0% (or 100% if reset_time already elapsed).
    if (rem === null && resetMs !== null) {
      rem = 0;
    }
    if (rem === null) return null;
    const expired = resetMs !== null && resetMs <= nowMs;
    const clamped = expired ? 100 : Math.max(0, Math.min(100, rem));
    return {
      usedPercent: 100 - clamped,
      remainingPercent: clamped,
      resetsAt: resetMs ? new Date(resetMs).toISOString() : null,
      resetsInSec: resetMs ? Math.max(0, Math.floor((resetMs - nowMs) / 1000)) : null,
      resetElapsed: expired
    };
  };

  // Official agy v1.6+ schema: { status: "SUCCESS", command: { name: "usage", data: { groups: [...] } } }
  const groups = data?.command?.data?.groups;
  if (Array.isArray(groups) && groups.length > 0) {
    let w5h = null;
    let wWeek = null;
    const groupSummaries = [];

    for (const grp of groups) {
      const gName = String(grp.name || '');
      const gBuckets = Array.isArray(grp.buckets) ? grp.buckets : [];
      let g5h = null;
      let gWeek = null;
      for (const b of gBuckets) {
        const w = String(b.window || b.id || b.name || '').toLowerCase();
        const parsed = toWindow(b);
        if (!parsed) continue;
        if (!g5h && (w.includes('5h') || w.includes('five') || w.includes('hour'))) g5h = parsed;
        else if (!gWeek && (w.includes('week') || w.includes('7d'))) gWeek = parsed;
      }
      groupSummaries.push({
        name: gName,
        window5h: g5h,
        windowWeekly: gWeek
      });
      if (/gemini/i.test(gName) || (!w5h && !wWeek)) {
        if (g5h) w5h = g5h;
        if (gWeek) wWeek = gWeek;
      }
    }

    return {
      planLabel: data?.command?.data?.plan || data.plan || null,
      window5h: w5h,
      windowWeekly: wWeek,
      groups: groupSummaries,
      aiCredits: data?.command?.data?.ai_credits?.balance ?? data.aiCredits?.balance ?? null
    };
  }

  const buckets = Array.isArray(data.buckets)
    ? data.buckets
    : Array.isArray(data.quotas)
      ? data.quotas
      : Array.isArray(data.pools)
        ? data.pools
        : [];

  let w5h = null;
  let wWeek = null;
  for (const b of buckets) {
    const label = String(b.name || b.id || b.window || '').toLowerCase();
    const item = toWindow(b);
    if (!item) continue;
    if (!w5h && (label.includes('5') || label.includes('hour') || label.includes('short'))) {
      w5h = item;
    } else if (!wWeek && (label.includes('week') || label.includes('7d'))) {
      wWeek = item;
    } else if (!w5h) {
      w5h = item;
    } else if (!wWeek) {
      wWeek = item;
    }
  }

  return {
    planLabel: data.plan || data.tier || data.planName || null,
    window5h: w5h,
    windowWeekly: wWeek,
    groups: [],
    aiCredits: data.aiCredits?.balance ?? data.credits?.balance ?? null
  };
}

function buildSnapshotWindow(remaining, resetsAtIso, nowMs) {
  if (remaining === null || remaining === undefined || remaining === '') return null;
  const num = Number(remaining);
  if (!Number.isFinite(num)) return null;
  const resetsMs = resetsAtIso ? Date.parse(resetsAtIso) : NaN;
  const hasReset = Number.isFinite(resetsMs);
  const expired = hasReset && resetsMs <= nowMs;
  const clamped = Math.max(0, Math.min(100, Math.round(num)));
  return {
    usedPercent: expired ? 0 : 100 - clamped,
    remainingPercent: expired ? 100 : clamped,
    resetsAt: hasReset ? new Date(resetsMs).toISOString() : null,
    resetsInSec: hasReset ? Math.max(0, Math.floor((resetsMs - nowMs) / 1000)) : null,
    resetElapsed: expired
  };
}

export async function detectAgyCli(configuredPath = '') {
  if (configuredPath && fs.existsSync(configuredPath)) {
    return { available: true, path: configuredPath };
  }
  const envPath = process.env.AGY_CLI_PATH || '';
  if (envPath && fs.existsSync(envPath)) {
    return { available: true, path: envPath };
  }
  const bundledPath = path.join(PROJECT_ROOT, 'tools', 'agy', 'agy.exe');
  if (fs.existsSync(bundledPath)) {
    return { available: true, path: bundledPath };
  }
  const pathEnv = (process.env.PATH || '').split(path.delimiter);
  for (const dir of pathEnv) {
    for (const name of ['agy.exe', 'agy.cmd', 'agy']) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) {
        return { available: true, path: candidate };
      }
    }
  }
  return { available: false, path: null };
}

let agyCache = { fetchedAt: 0, path: '', parsed: null };
const AGY_CACHE_FILE = path.join(DATA_DIR, 'agy-cache.json');
let agyRefreshing = null;
let agyLastFingerprint = '';
let agyLastDeltaMs = 0;

function detectAntigravityLocalActivityMs() {
  const roots = [
    path.join(os.homedir(), '.gemini', 'antigravity', 'conversations'),
    path.join(os.homedir(), '.gemini', 'antigravity', 'brain')
  ];
  let latest = 0;
  for (const dir of roots) {
    if (!fs.existsSync(dir)) continue;
    try {
      const stDir = fs.statSync(dir);
      if (stDir.mtimeMs > latest) latest = stDir.mtimeMs;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const ent of entries) {
        try {
          const st = fs.statSync(path.join(dir, ent.name));
          if (st.mtimeMs > latest) latest = st.mtimeMs;
        } catch {}
      }
    } catch {}
  }
  return latest;
}

function trackAgyQuotaDelta(parsed, nowMs) {
  if (!parsed) return;
  const fp = JSON.stringify([
    parsed.window5h?.usedPercent ?? null,
    parsed.window5h?.resetsAt ?? null,
    parsed.windowWeekly?.usedPercent ?? null,
    parsed.windowWeekly?.resetsAt ?? null
  ]);
  if (agyLastFingerprint && fp !== agyLastFingerprint) {
    agyLastDeltaMs = nowMs;
  }
  agyLastFingerprint = fp;
}

function loadDiskAgyCache() {
  try {
    if (fs.existsSync(AGY_CACHE_FILE)) {
      const obj = JSON.parse(fs.readFileSync(AGY_CACHE_FILE, 'utf8'));
      if (obj && obj.parsed && obj.fetchedAt) return obj;
    }
  } catch {}
  return null;
}

function saveDiskAgyCache(entry) {
  try {
    ensureDataDir();
    fs.writeFileSync(AGY_CACHE_FILE, JSON.stringify(entry), 'utf8');
  } catch {}
}

const AGY_WEEKLY_FINGERPRINT_TOLERANCE_MS = 120 * 1000;

function parseIsoMs(iso) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function refreshWindowForNow(win, nowMs) {
  if (!win) return null;
  const resetMs = parseIsoMs(win.resetsAt);
  const expired = resetMs !== null && resetMs <= nowMs;
  const rem = expired ? 100 : Math.max(0, Math.min(100, Math.round(win.remainingPercent)));
  return {
    ...win,
    usedPercent: 100 - rem,
    remainingPercent: rem,
    resetsAt: resetMs !== null ? new Date(resetMs).toISOString() : null,
    resetsInSec: resetMs !== null ? Math.max(0, Math.floor((resetMs - nowMs) / 1000)) : null,
    resetElapsed: expired
  };
}

export function refreshParsedAgyForNow(parsed, nowMs = Date.now()) {
  if (!parsed) return null;
  return {
    ...parsed,
    window5h: refreshWindowForNow(parsed.window5h, nowMs),
    windowWeekly: refreshWindowForNow(parsed.windowWeekly, nowMs),
    groups: Array.isArray(parsed.groups)
      ? parsed.groups.map((g) => ({
          ...g,
          window5h: refreshWindowForNow(g.window5h, nowMs),
          windowWeekly: refreshWindowForNow(g.windowWeekly, nowMs)
        }))
      : []
  };
}

function getClaudeGroupFromParsed(parsed) {
  if (!parsed || !Array.isArray(parsed.groups)) return null;
  return parsed.groups.find((g) => /claude|gpt|3p/i.test(g.name)) || null;
}

export function extractSnapshotFromAgyParsed(parsed, prevSnap = {}, nowMs = Date.now()) {
  const prev = prevSnap || {};
  const claudeGrp = getClaudeGroupFromParsed(parsed);
  const has5h = Boolean(parsed?.window5h);
  const hasWeekly = Boolean(parsed?.windowWeekly);
  const hasClaude5h = Boolean(claudeGrp?.window5h);
  const hasClaudeWeekly = Boolean(claudeGrp?.windowWeekly);

  return {
    ...prev,
    remaining5h: has5h ? parsed.window5h.remainingPercent : (prev.remaining5h ?? null),
    resetsAt5h: has5h ? (parsed.window5h.resetsAt ?? null) : (prev.resetsAt5h ?? null),
    remainingWeekly: hasWeekly ? parsed.windowWeekly.remainingPercent : (prev.remainingWeekly ?? null),
    resetsAtWeekly: hasWeekly ? (parsed.windowWeekly.resetsAt ?? null) : (prev.resetsAtWeekly ?? null),
    claudeRemaining5h: hasClaude5h ? claudeGrp.window5h.remainingPercent : (prev.claudeRemaining5h ?? null),
    claudeResetsAt5h: hasClaude5h ? (claudeGrp.window5h.resetsAt ?? null) : (prev.claudeResetsAt5h ?? null),
    claudeRemainingWeekly: hasClaudeWeekly ? claudeGrp.windowWeekly.remainingPercent : (prev.claudeRemainingWeekly ?? null),
    claudeResetsAtWeekly: hasClaudeWeekly ? (claudeGrp.windowWeekly.resetsAt ?? null) : (prev.claudeResetsAtWeekly ?? null),
    aiCredits: parsed?.aiCredits !== null && parsed?.aiCredits !== undefined
      ? String(parsed.aiCredits)
      : (prev.aiCredits ?? null),
    updatedAt: new Date(nowMs).toISOString()
  };
}

export function isAgySnapshotMateriallyEqual(a, b) {
  if (!a || !b) return false;
  const keys = [
    'remaining5h',
    'resetsAt5h',
    'remainingWeekly',
    'resetsAtWeekly',
    'claudeRemaining5h',
    'claudeResetsAt5h',
    'claudeRemainingWeekly',
    'claudeResetsAtWeekly',
    'aiCredits'
  ];
  return keys.every((k) => (a[k] ?? null) === (b[k] ?? null));
}

function evaluateAgyFingerprint(account, parsed, nowMs) {
  const snap = account?.snapshot || {};
  const claudeGrp = getClaudeGroupFromParsed(parsed);

  const checkPair = (liveWin, snapIso, snapRem) => {
    const liveMs = parseIsoMs(liveWin?.resetsAt);
    const snapMs = parseIsoMs(snapIso);
    const matched = liveMs !== null && snapMs !== null
      && Math.abs(liveMs - snapMs) <= AGY_WEEKLY_FINGERPRINT_TOLERANCE_MS;
    const snapStillActive = snapMs !== null && snapMs > (nowMs + AGY_WEEKLY_FINGERPRINT_TOLERANCE_MS);
    let activeMismatch = false;
    if (snapStillActive) {
      if (liveMs !== null && Math.abs(liveMs - snapMs) > AGY_WEEKLY_FINGERPRINT_TOLERANCE_MS) {
        activeMismatch = true;
      } else if (liveWin && liveMs === null && typeof snapRem === 'number' && snapRem < 100) {
        // Active partially-used weekly window cannot disappear into untouched null before expiring
        activeMismatch = true;
      }
    }
    return { matched, activeMismatch };
  };

  const gem = checkPair(parsed?.windowWeekly, snap.resetsAtWeekly, snap.remainingWeekly);
  const cla = checkPair(claudeGrp?.windowWeekly, snap.claudeResetsAtWeekly, snap.claudeRemainingWeekly);
  const mismatch = gem.activeMismatch || cla.activeMismatch;
  const score = (!mismatch ? ((gem.matched ? 2 : 0) + (cla.matched ? 1 : 0)) : 0);
  return {
    account,
    gemMatched: gem.matched,
    claMatched: cla.matched,
    mismatch,
    strongMatch: !mismatch && (gem.matched || cla.matched),
    score
  };
}

function findBestStrongFingerprintMatch(evaluations, excludeId = null) {
  const candidates = evaluations
    .filter((e) => e.strongMatch && (!excludeId || e.account.id !== excludeId))
    .sort((a, b) => b.score - a.score);
  if (candidates.length === 0) return null;
  if (candidates.length > 1 && candidates[0].score === candidates[1].score) return null;
  return candidates[0];
}

function persistAgyAccountPatch(targetId, nextSnapshot, planLabel, switchBinding) {
  const diskCfg = loadConfig();
  const target = (diskCfg.accounts || []).find((a) => a.id === targetId && a.provider === 'antigravity');
  if (!target) return false;
  target.snapshot = nextSnapshot;
  if (planLabel) target.planLabel = planLabel;
  if (switchBinding) {
    for (const acc of diskCfg.accounts) {
      if (acc.provider === 'antigravity') {
        acc.useAgyCli = acc.id === targetId;
      }
    }
  }
  saveConfig(diskCfg);
  return true;
}

export function reconcileLiveAgyUsage(config, parsed, nowMs = Date.now(), options = {}) {
  const { persist = true } = options;
  const agyAccounts = (config?.accounts || []).filter(
    (a) => a.provider === 'antigravity' && a.enabled !== false
  );
  if (!parsed || agyAccounts.length === 0) {
    return { status: 'no_account', activeAccountId: null, switched: false, saved: false, warning: null };
  }

  const evaluations = agyAccounts.map((acc) => evaluateAgyFingerprint(acc, parsed, nowMs));
  const boundEval = evaluations.find((e) => e.account.useAgyCli !== false) || null;
  const bestOverall = findBestStrongFingerprintMatch(evaluations);
  const bestOther = boundEval
    ? findBestStrongFingerprintMatch(evaluations, boundEval.account.id)
    : bestOverall;

  let chosenEval = null;
  let switched = false;

  if (boundEval) {
    if (boundEval.strongMatch) {
      chosenEval = boundEval;
    } else if (boundEval.mismatch) {
      if (bestOther) {
        chosenEval = bestOther;
        switched = true;
      } else {
        return {
          status: 'mismatch',
          activeAccountId: null,
          boundAccountId: boundEval.account.id,
          switched: false,
          saved: false,
          warning: '检测到 agy CLI 的 7d 重置时间与当前绑定账号不符（疑似已切换登录账号），已保留旧快照不覆写，请在对应账号卡片点击「同步 CLI」'
        };
      }
    } else if (bestOther) {
      // Bound account has no active weekly fingerprint yet (or expired), while another account uniquely matches
      chosenEval = bestOther;
      switched = true;
    } else {
      chosenEval = boundEval;
    }
  } else if (bestOverall) {
    chosenEval = bestOverall;
    switched = true;
  } else {
    return { status: 'unbound', activeAccountId: null, switched: false, saved: false, warning: null };
  }

  const target = chosenEval.account;
  const prevSnap = target.snapshot || {};
  const nextSnap = extractSnapshotFromAgyParsed(parsed, prevSnap, nowMs);
  const planChanged = Boolean(parsed.planLabel && parsed.planLabel !== target.planLabel);
  const snapChanged = !isAgySnapshotMateriallyEqual(prevSnap, nextSnap) || !prevSnap.updatedAt;
  const shouldSave = switched || snapChanged || planChanged;

  // Mirror onto in-memory config so the current collectSummary() immediately reflects the new state
  target.snapshot = nextSnap;
  if (parsed.planLabel) target.planLabel = parsed.planLabel;
  if (switched) {
    for (const acc of config.accounts) {
      if (acc.provider === 'antigravity') {
        acc.useAgyCli = acc.id === target.id;
      }
    }
    agyLastFingerprint = '';
  }

  let saved = false;
  if (persist && shouldSave) {
    saved = persistAgyAccountPatch(target.id, nextSnap, parsed.planLabel || null, switched);
  }

  return {
    status: switched ? 'switched' : 'matched',
    activeAccountId: target.id,
    switched,
    saved,
    warning: null
  };
}

export function checkSyncCliConflict(config, targetId, parsed, nowMs = Date.now()) {
  const agyAccounts = (config?.accounts || []).filter(
    (a) => a.provider === 'antigravity' && a.enabled !== false
  );
  if (!parsed || agyAccounts.length <= 1) return { conflict: false, matchedAccount: null };
  const evaluations = agyAccounts.map((acc) => evaluateAgyFingerprint(acc, parsed, nowMs));
  const targetEval = evaluations.find((e) => e.account.id === targetId);
  if (!targetEval || targetEval.strongMatch) return { conflict: false, matchedAccount: null };
  const otherMatch = findBestStrongFingerprintMatch(evaluations, targetId);
  if (otherMatch && targetEval.mismatch) {
    return {
      conflict: true,
      matchedAccount: otherMatch.account
    };
  }
  return { conflict: false, matchedAccount: null };
}

export function flushCachedAgyToBoundAccount(config, nowMs = Date.now()) {
  let cached = agyCache.parsed;
  if (!cached) {
    const disk = loadDiskAgyCache();
    if (disk?.parsed) cached = disk.parsed;
  }
  if (!cached) return false;
  const bound = (config?.accounts || []).find(
    (a) => a.provider === 'antigravity' && a.enabled !== false && a.useAgyCli !== false
  );
  if (!bound) return false;
  const evalRes = evaluateAgyFingerprint(bound, cached, nowMs);
  if (evalRes.mismatch) return false;
  const refreshed = refreshParsedAgyForNow(cached, nowMs);
  const nextSnap = extractSnapshotFromAgyParsed(refreshed, bound.snapshot || {}, nowMs);
  if (!isAgySnapshotMateriallyEqual(bound.snapshot || {}, nextSnap) || !bound.snapshot?.updatedAt) {
    bound.snapshot = nextSnap;
    return true;
  }
  return false;
}

export async function fetchLiveAgyUsage(config = loadConfig(), bypassCache = false) {
  const nowMs = Date.now();
  const agyCli = await detectAgyCli(config.agyCliPath);
  if (!agyCli.available) {
    throw new Error('未检测到 agy CLI，请检查路径配置');
  }
  if (!bypassCache && !agyCache.parsed) {
    const disk = loadDiskAgyCache();
    if (disk && disk.path === agyCli.path) agyCache = disk;
  }
  if (!bypassCache && agyCache.parsed && agyCache.path === agyCli.path) {
    const age = nowMs - agyCache.fetchedAt;
    if (age < 25000) {
      return { parsed: refreshParsedAgyForNow(agyCache.parsed, nowMs), agyCli, nowMs };
    }
    // Stale-while-revalidate: trigger background refresh and return cached immediately so UI never stalls!
    if (!agyRefreshing) {
      agyRefreshing = execFileAsync(agyCli.path, ['usage', '--json'], { timeout: 15000, windowsHide: true })
        .then(({ stdout }) => {
          const freshNowMs = Date.now();
          const fresh = parseAgyUsageJson(stdout, freshNowMs);
          agyCache = { fetchedAt: freshNowMs, path: agyCli.path, parsed: fresh };
          saveDiskAgyCache(agyCache);
          try {
            reconcileLiveAgyUsage(loadConfig(), fresh, freshNowMs, { persist: true });
          } catch {}
        })
        .catch(() => {})
        .finally(() => { agyRefreshing = null; });
    }
    return { parsed: refreshParsedAgyForNow(agyCache.parsed, nowMs), agyCli, nowMs };
  }
  const { stdout } = await execFileAsync(agyCli.path, ['usage', '--json'], {
    timeout: 15000,
    windowsHide: true
  });
  const parsed = parseAgyUsageJson(stdout, nowMs);
  agyCache = { fetchedAt: nowMs, path: agyCli.path, parsed };
  saveDiskAgyCache(agyCache);
  return { parsed, agyCli, nowMs };
}

export async function collectAntigravityAccount(account, agyCli, nowMs = Date.now(), liveAgy = null) {
  const snap = account.snapshot || {};
  const rawName = account.rawName || account.name || 'Antigravity 账号';
  const base = {
    id: account.id,
    provider: 'antigravity',
    name: maskEmailInText(rawName),
    fullName: rawName,
    planLabel: account.planLabel || 'AI Pro',
    enabled: account.enabled !== false,
    status: 'snapshot',
    statusText: '快照同步',
    dataSource: '手动快照',
    window5h: buildSnapshotWindow(snap.remaining5h, snap.resetsAt5h, nowMs),
    windowWeekly: buildSnapshotWindow(snap.remainingWeekly, snap.resetsAtWeekly, nowMs),
    claude5h: buildSnapshotWindow(snap.claudeRemaining5h, snap.claudeResetsAt5h, nowMs),
    claudeWeekly: buildSnapshotWindow(snap.claudeRemainingWeekly, snap.claudeResetsAtWeekly, nowMs),
    extraPools: [],
    credits: snap.aiCredits !== null && snap.aiCredits !== undefined && snap.aiCredits !== ''
      ? { hasCredits: true, unlimited: false, balance: String(snap.aiCredits) }
      : null,
    usageStats: null,
    lastEventAt: snap.updatedAt || null,
    warning: null
  };

  if (liveAgy && liveAgy.status === 'mismatch' && liveAgy.boundAccountId === account.id) {
    base.status = 'mismatch';
    base.statusText = '疑似已切号';
    base.dataSource = '保留上次快照';
    base.warning = liveAgy.warning;
    return base;
  }

  const shouldUseLive = liveAgy
    ? (liveAgy.parsed && liveAgy.activeAccountId === account.id)
    : (account.useAgyCli !== false && agyCli.available);

  if (shouldUseLive) {
    try {
      const parsed = liveAgy?.parsed
        ? liveAgy.parsed
        : (await fetchLiveAgyUsage({ agyCliPath: agyCli.path }, false)).parsed;
      if (parsed.planLabel) base.planLabel = parsed.planLabel;
      if (parsed.window5h) base.window5h = parsed.window5h;
      if (parsed.windowWeekly) base.windowWeekly = parsed.windowWeekly;
      if (Array.isArray(parsed.groups)) {
        const claudeGrp = parsed.groups.find((g) => /claude|gpt|3p/i.test(g.name));
        if (claudeGrp) {
          if (claudeGrp.window5h) base.claude5h = claudeGrp.window5h;
          if (claudeGrp.windowWeekly) base.claudeWeekly = claudeGrp.windowWeekly;
        }
        base.extraPools = parsed.groups
          .filter((g) => !/gemini/i.test(g.name))
          .map((g) => ({
            name: g.name,
            remaining5h: g.window5h?.remainingPercent ?? null,
            remainingWeekly: g.windowWeekly?.remainingPercent ?? null,
            resetsInSec5h: g.window5h?.resetsInSec ?? null,
            resetsInSecWeekly: g.windowWeekly?.resetsInSec ?? null
          }));
      }
      if (parsed.aiCredits !== null) {
        base.credits = { hasCredits: true, unlimited: false, balance: String(parsed.aiCredits) };
      }
      base.status = 'ok';
      base.statusText = 'CLI 实时';
      base.dataSource = 'agy usage --json';
      trackAgyQuotaDelta(parsed, nowMs);
      const localActMs = detectAntigravityLocalActivityMs();
      const realActMs = Math.max(localActMs, agyLastDeltaMs);
      if (realActMs > 0) {
        base.lastEventAt = new Date(realActMs).toISOString();
      }
      return base;
    } catch {
      base.warning = 'agy CLI 查询失败，已回退至最近快照';
    }
  } else if (liveAgy && liveAgy.error && account.useAgyCli !== false) {
    base.warning = 'agy CLI 查询失败，已回退至最近快照';
  }

  if (!base.window5h && !base.windowWeekly) {
    base.status = 'needs_sync';
    base.statusText = '待同步';
    base.warning = agyCli.available
      ? '尚未获取到配额快照，可点击右侧按钮手动校准'
      : '本机未检测到 agy CLI，点击账号卡片即可 3 秒录入当前配额与重置倒计时';
  } else if (base.window5h?.resetElapsed && base.windowWeekly?.resetElapsed) {
    base.statusText = '窗口已重置';
  }

  return base;
}

export async function collectSummary(config = loadConfig()) {
  const nowMs = Date.now();
  const agyCli = await detectAgyCli(config.agyCliPath);
  const enabledAccounts = (config.accounts || []).filter((a) => a.enabled !== false);
  const hasEnabledAgy = enabledAccounts.some((a) => a.provider === 'antigravity');

  let liveAgy = null;
  if (hasEnabledAgy && agyCli.available) {
    try {
      const { parsed } = await fetchLiveAgyUsage(config, false);
      const reconciled = reconcileLiveAgyUsage(config, parsed, nowMs, { persist: true });
      liveAgy = { ...reconciled, parsed, error: null };
    } catch (err) {
      liveAgy = { status: 'error', activeAccountId: null, parsed: null, error: err?.message || 'agy query failed' };
    }
  }

  const results = [];
  for (const acc of enabledAccounts) {
    if (acc.provider === 'codex') {
      results.push(collectCodexAccount(acc, nowMs));
    } else if (acc.provider === 'antigravity') {
      results.push(await collectAntigravityAccount(acc, agyCli, nowMs, liveAgy));
    }
  }

  const threshold = Number(config.lowQuotaThreshold ?? 20);
  const lowAlerts = [];
  let minRemaining = null;
  let totalTodayTokens = 0;
  let totalWeekTokens = 0;

  for (const item of results) {
    if (item.usageStats) {
      totalTodayTokens += item.usageStats.todayTokens || 0;
      totalWeekTokens += item.usageStats.weekTokens || 0;
    }
    const candidates = [
      item.window5h ? { label: '5h', pct: item.window5h.remainingPercent } : null,
      item.windowWeekly ? { label: '7d', pct: item.windowWeekly.remainingPercent } : null
    ].filter(Boolean);

    for (const c of candidates) {
      if (minRemaining === null || c.pct < minRemaining) minRemaining = c.pct;
      if (c.pct <= threshold) {
        lowAlerts.push({
          accountId: item.id,
          accountName: item.name,
          provider: item.provider,
          window: c.label,
          remainingPercent: c.pct
        });
      }
    }
  }

  const PROVIDER_PALETTES = {
    codex: {
      label: 'Codex',
      shortPrefix: 'Codex',
      swatches: [
        { color: '#6EE7B7', accent: '#38BDF8' },
        { color: '#7DD3FC', accent: '#34D399' },
        { color: '#5EEAD4', accent: '#2DD4BF' }
      ]
    },
    antigravity: {
      label: 'Antigravity',
      shortPrefix: 'Agy',
      swatches: [
        { color: '#93C5FD', accent: '#8B5CF6' },
        { color: '#E9D5FF', accent: '#A855F7' },
        { color: '#A5B4FC', accent: '#6366F1' }
      ]
    },
    claude_code: {
      label: 'Claude Code',
      shortPrefix: 'Claude',
      swatches: [
        { color: '#FDBA74', accent: '#FB7185' },
        { color: '#FDE68A', accent: '#F59E0B' }
      ]
    },
    gemini: {
      label: 'Gemini',
      shortPrefix: 'Gemini',
      swatches: [
        { color: '#93C5FD', accent: '#818CF8' },
        { color: '#C4B5FD', accent: '#60A5FA' },
        { color: '#DDD6FE', accent: '#A855F7' }
      ]
    },
    cursor: {
      label: 'Cursor',
      shortPrefix: 'Cursor',
      swatches: [
        { color: '#E2E8F0', accent: '#94A3B8' },
        { color: '#CBD5E1', accent: '#64748B' }
      ]
    }
  };

  // 规则（已确认 A）：
  // 1) Antigravity 仅统计 Gemini 窗口（window5h / windowWeekly），不计入 Claude 池；
  // 2) 带 5h 额度则优先统计 5h，不带 5h 直接统计 7d 周额；
  // 3) 硬拦截兜底：当 7d 周额彻底归零 (0%) 时，无论 5h 是否重置一律判 0%。
  function accountEffectivePercent(item) {
    const w5 = item.window5h && typeof item.window5h.remainingPercent === 'number'
      ? item.window5h.remainingPercent : null;
    const w7 = item.windowWeekly && typeof item.windowWeekly.remainingPercent === 'number'
      ? item.windowWeekly.remainingPercent : null;
    if (w7 === 0) return 0;
    if (w5 !== null) return w5;
    if (w7 !== null) return w7;
    return null;
  }

  function mapMood(pct) {
    if (pct === null || pct === undefined) return { id: 'confused', label: '数据待同步' };
    if (pct === 0) return { id: 'depleted', label: '能量耗尽' };
    if (pct < 10) return { id: 'weak', label: '极度虚弱' };
    if (pct < 30) return { id: 'low', label: '能量不足' };
    if (pct < 50) return { id: 'tired', label: '开始疲惫' };
    if (pct < 80) return { id: 'good', label: '状态良好' };
    return { id: 'energetic', label: '能量充沛' };
  }

  function compactAccountTag(name) {
    const clean = String(name || '').trim();
    const atIdx = clean.indexOf('@');
    const base = atIdx > 0 ? clean.slice(0, atIdx) : clean;
    return base.length > 10 ? base.slice(0, 9) + '…' : base;
  }

  // Split every enabled account into its own orbiting planet (1 Account = 1 Planet)!
  const ACTIVE_WINDOW_MS = 5 * 60 * 1000;
  const providerCounts = {};
  for (const item of results) {
    const k = item.provider || 'codex';
    providerCounts[k] = (providerCounts[k] || 0) + 1;
  }
  const providerSeq = {};
  const planets = results.map((item, idx) => {
    const key = item.provider || 'codex';
    const seq = providerSeq[key] || 0;
    providerSeq[key] = seq + 1;
    const meta = PROVIDER_PALETTES[key] || {
      label: key,
      shortPrefix: key,
      swatches: [{ color: '#94A3B8', accent: '#64748B' }]
    };
    const swatch = meta.swatches[seq % meta.swatches.length];
    const eff = accountEffectivePercent(item);
    const evMs = item.lastEventAt ? Date.parse(item.lastEventAt) : 0;
    const validEvMs = Number.isFinite(evMs) ? evMs : 0;
    // Snapshot-only accounts should not claim "live active right now" from an old manual edit
    const canBeLiveActive = key === 'codex' || item.status === 'ok';
    const isActiveNow = canBeLiveActive && validEvMs > 0 && (nowMs - validEvMs) <= ACTIVE_WINDOW_MS;
    const isMulti = (providerCounts[key] || 1) > 1;
    const shortLabel = isMulti
      ? `${meta.shortPrefix}·${compactAccountTag(item.name)}`
      : meta.label;

    return {
      id: item.id,
      accountId: item.id,
      provider: key,
      label: meta.label,
      shortLabel,
      accountName: item.name,
      fullAccountName: item.fullName,
      color: swatch.color,
      accent: swatch.accent,
      hasRing: key === 'antigravity',
      orbitIndex: results.length >= 3 ? (idx % 2) : 0,
      accounts: [item],
      minRemainingPercent: eff,
      activeRemainingPercent: eff,
      activeAccountId: item.id,
      activeAccountName: item.name,
      isActiveNow,
      lastEventMs: validEvMs
    };
  });

  const petCfg = config.pet || defaultConfig().pet;
  const rawFocus = String(petCfg.focusProvider || 'auto').trim();
  const focusPref = rawFocus === 'lowest' ? 'all' : rawFocus;

  const syncedPlanets = planets.filter((p) => p.activeRemainingPercent !== null);
  const activeSynced = syncedPlanets.filter((p) => p.isActiveNow);
  const activePlanetIds = planets.filter((p) => p.isActiveNow).map((p) => p.id);

  let focusMode = 'auto'; // 'auto' | 'all' | 'planet'
  let focusTarget = 'auto';
  let driverPlanet = null;
  let sourceLabel = '未连接';
  let modeReason = '';

  // 1) Check single-planet lock (matches planet id, or legacy provider name)
  if (focusPref !== 'auto' && focusPref !== 'all') {
    const locked = planets.find((p) => p.id === focusPref)
      || planets.find((p) => p.provider === focusPref && p.accounts?.[0]?.status === 'ok')
      || planets.find((p) => p.provider === focusPref)
      || null;
    if (locked) {
      focusMode = 'planet';
      focusTarget = locked.id;
      driverPlanet = locked;
      sourceLabel = locked.shortLabel;
      modeReason = locked.activeRemainingPercent !== null
        ? `${locked.shortLabel} 剩余 ${locked.activeRemainingPercent}%`
        : `${locked.shortLabel} 待同步`;
    }
  }

  // 2) Sun Overview ('all') — shortest plank across ALL synced accounts
  if (focusMode !== 'planet' && focusPref === 'all') {
    focusMode = 'all';
    focusTarget = 'all';
    if (syncedPlanets.length > 0) {
      const byMin = [...syncedPlanets].sort((a, b) =>
        a.activeRemainingPercent - b.activeRemainingPercent || b.lastEventMs - a.lastEventMs
      );
      driverPlanet = byMin[0];
      sourceLabel = `全部 (${syncedPlanets.length})`;
      modeReason = `短板来自 ${driverPlanet.shortLabel} (${driverPlanet.activeRemainingPercent}%)`;
    } else {
      sourceLabel = '全部待同步';
      modeReason = '等待同步';
    }
  }

  // 3) Auto ('auto') — real active planets (5min window), shortest plank when >= 2 active simultaneously
  if (focusMode !== 'planet' && focusMode !== 'all') {
    focusMode = 'auto';
    focusTarget = 'auto';
    if (activeSynced.length > 0) {
      const byMin = [...activeSynced].sort((a, b) =>
        a.activeRemainingPercent - b.activeRemainingPercent || b.lastEventMs - a.lastEventMs
      );
      driverPlanet = byMin[0];
      sourceLabel = activeSynced.length > 1
        ? `活跃 ${activeSynced.length} 项 · ${driverPlanet.shortLabel}`
        : driverPlanet.shortLabel;
      modeReason = activeSynced.length > 1
        ? `多账号并发 · 短板 ${driverPlanet.shortLabel} (${driverPlanet.activeRemainingPercent}%)`
        : `正在使用 ${driverPlanet.shortLabel} (${driverPlanet.activeRemainingPercent}%)`;
    } else if (syncedPlanets.length > 0) {
      const byRecent = [...syncedPlanets].sort((a, b) => b.lastEventMs - a.lastEventMs);
      driverPlanet = byRecent[0];
      sourceLabel = driverPlanet.shortLabel;
      modeReason = `最近活跃 ${driverPlanet.shortLabel} (${driverPlanet.activeRemainingPercent}%)`;
    } else {
      driverPlanet = planets[0] || null;
      sourceLabel = driverPlanet ? driverPlanet.shortLabel : '未连接';
      modeReason = '待同步';
    }
  }

  const effectivePercent = driverPlanet ? driverPlanet.activeRemainingPercent : null;
  const moodObj = mapMood(effectivePercent);
  const secondaryAlerts = planets
    .filter((p) => (!driverPlanet || p.id !== driverPlanet.id) && p.activeRemainingPercent !== null && p.activeRemainingPercent <= threshold)
    .map((p) => ({
      id: p.id,
      provider: p.provider,
      label: p.shortLabel,
      color: p.color,
      remainingPercent: p.activeRemainingPercent
    }));

  return {
    generatedAt: new Date(nowMs).toISOString(),
    refreshIntervalSec: config.refreshIntervalSec || 30,
    lowQuotaThreshold: threshold,
    runtime: {
      agyCliAvailable: agyCli.available,
      agyCliPath: agyCli.path || '',
      configPath: CONFIG_PATH
    },
    widget: config.widget,
    pet: petCfg,
    petState: {
      mood: moodObj.id,
      moodLabel: moodObj.label,
      effectivePercent,
      focusProvider: focusPref,
      focusMode,
      focusTarget,
      modeReason,
      sourceProvider: driverPlanet ? driverPlanet.provider : null,
      sourcePlanetId: driverPlanet ? driverPlanet.id : null,
      sourceLabel,
      sourceAccountName: driverPlanet ? driverPlanet.activeAccountName : '',
      driverPlanetId: driverPlanet ? driverPlanet.id : null,
      driverLabel: driverPlanet ? driverPlanet.shortLabel : '',
      driverColor: driverPlanet ? driverPlanet.color : '#f6c453',
      activePlanetIds,
      secondaryAlerts,
      planets
    },
    totals: {
      accountCount: results.length,
      codexCount: results.filter((r) => r.provider === 'codex').length,
      antigravityCount: results.filter((r) => r.provider === 'antigravity').length,
      minRemainingPercent: minRemaining,
      lowAlertCount: lowAlerts.length,
      todayTokens: totalTodayTokens,
      weekTokens: totalWeekTokens
    },
    lowAlerts,
    accounts: results
  };
}
