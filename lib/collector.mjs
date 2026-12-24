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

function parseCodexSessionFile(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  const lines = content.split(/\r?\n/);
  let latestRateLimit = null;
  let latestNonNullRateLimit = null;
  let latestTokenUsage = null;
  let latestTimestamp = null;
  let modelContextWindow = null;

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.includes('token_count')) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.type !== 'event_msg' || !obj.payload || obj.payload.type !== 'token_count') continue;
      if (!latestTimestamp && obj.timestamp) latestTimestamp = obj.timestamp;
      if (!latestTokenUsage && obj.payload.info && obj.payload.info.total_token_usage) {
        latestTokenUsage = obj.payload.info.total_token_usage;
        modelContextWindow = obj.payload.info.model_context_window || null;
      }
      const rl = obj.payload.rate_limits;
      if (rl) {
        if (!latestRateLimit) latestRateLimit = rl;
        if (!latestNonNullRateLimit && (rl.primary || rl.secondary)) {
          latestNonNullRateLimit = rl;
        }
      }
      if (latestNonNullRateLimit && latestTokenUsage) break;
    } catch {
      // ignore malformed lines
    }
  }

  return {
    rateLimits: latestNonNullRateLimit || latestRateLimit,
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

    if (!chosenRateLimit && parsed.rateLimits && (parsed.rateLimits.primary || parsed.rateLimits.secondary)) {
      chosenRateLimit = parsed.rateLimits;
      chosenEventAt = parsed.timestamp || new Date(f.mtimeMs).toISOString();
    } else if (!chosenEventAt && parsed.timestamp) {
      chosenEventAt = parsed.timestamp;
    }
  }

  if (!chosenRateLimit) {
    const fallback = parseCodexSessionFile(files[0].path);
    chosenRateLimit = fallback ? fallback.rateLimits : null;
    chosenEventAt = (fallback && fallback.timestamp) || new Date(files[0].mtimeMs).toISOString();
  }

  base.lastEventAt = chosenEventAt;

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

function parseAgyUsageJson(rawText, nowMs) {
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
    const rem = pickPct(b);
    if (rem === null) return null;
    const resetMs = pickReset(b);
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
      return { parsed: agyCache.parsed, agyCli, nowMs };
    }
    // Stale-while-revalidate: trigger background refresh and return cached immediately so UI never stalls!
    if (!agyRefreshing) {
      agyRefreshing = execFileAsync(agyCli.path, ['usage', '--json'], { timeout: 15000, windowsHide: true })
        .then(({ stdout }) => {
          const fresh = parseAgyUsageJson(stdout, Date.now());
          agyCache = { fetchedAt: Date.now(), path: agyCli.path, parsed: fresh };
          saveDiskAgyCache(agyCache);
        })
        .catch(() => {})
        .finally(() => { agyRefreshing = null; });
    }
    return { parsed: agyCache.parsed, agyCli, nowMs };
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

export async function collectAntigravityAccount(account, agyCli, nowMs = Date.now()) {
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

  if (account.useAgyCli !== false && agyCli.available) {
    try {
      const { parsed } = await fetchLiveAgyUsage({ agyCliPath: agyCli.path }, false);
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
      base.lastEventAt = new Date(nowMs).toISOString();
      return base;
    } catch {
      base.warning = 'agy CLI 查询失败，已回退至最近快照';
    }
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

  const results = [];
  for (const acc of enabledAccounts) {
    if (acc.provider === 'codex') {
      results.push(collectCodexAccount(acc, nowMs));
    } else if (acc.provider === 'antigravity') {
      results.push(await collectAntigravityAccount(acc, agyCli, nowMs));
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
      item.windowWeekly ? { label: '7d', pct: item.windowWeekly.remainingPercent } : null,
      item.claude5h ? { label: 'Claude 5h', pct: item.claude5h.remainingPercent } : null,
      item.claudeWeekly ? { label: 'Claude 7d', pct: item.claudeWeekly.remainingPercent } : null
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

  const PROVIDER_META = {
    codex: { label: 'Codex', color: '#65E6B5', accent: '#10B981' },
    antigravity: { label: 'Antigravity', color: '#A78BFA', accent: '#60A5FA' },
    claude_code: { label: 'Claude Code', color: '#FF8A65', accent: '#FF7043' },
    gemini: { label: 'Gemini', color: '#818CF8', accent: '#C084FC' },
    cursor: { label: 'Cursor', color: '#E2E8F0', accent: '#94A3B8' }
  };

  function accountEffectiveMin(item) {
    const primaryVals = [];
    if (item.window5h && typeof item.window5h.remainingPercent === 'number') primaryVals.push(item.window5h.remainingPercent);
    if (item.windowWeekly && typeof item.windowWeekly.remainingPercent === 'number') primaryVals.push(item.windowWeekly.remainingPercent);

    const claudeVals = [];
    if (item.claude5h && typeof item.claude5h.remainingPercent === 'number') claudeVals.push(item.claude5h.remainingPercent);
    if (item.claudeWeekly && typeof item.claudeWeekly.remainingPercent === 'number') claudeVals.push(item.claudeWeekly.remainingPercent);

    // Independent model pools (e.g. Gemini vs Claude/GPT on Antigravity) do not block each other:
    // within a pool take the stricter window (min), across independent pools take the healthiest usable pool (max).
    const poolMins = [];
    if (primaryVals.length > 0) poolMins.push(Math.min(...primaryVals));
    if (claudeVals.length > 0) poolMins.push(Math.min(...claudeVals));
    return poolMins.length > 0 ? Math.max(...poolMins) : null;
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

  // Group accounts into provider planets (no cross-platform averaging!)
  const planetMap = new Map();
  for (const item of results) {
    const key = item.provider || 'codex';
    if (!planetMap.has(key)) {
      const meta = PROVIDER_META[key] || { label: key, color: '#94A3B8', accent: '#64748B' };
      planetMap.set(key, {
        provider: key,
        label: meta.label,
        color: meta.color,
        accent: meta.accent,
        accounts: [],
        minRemainingPercent: null,
        activeRemainingPercent: null,
        lastEventMs: 0
      });
    }
    const p = planetMap.get(key);
    p.accounts.push(item);
    const minP = accountEffectiveMin(item);
    if (minP !== null && (p.minRemainingPercent === null || minP < p.minRemainingPercent)) {
      p.minRemainingPercent = minP;
    }
    const evMs = item.lastEventAt ? Date.parse(item.lastEventAt) : 0;
    if (Number.isFinite(evMs) && evMs > p.lastEventMs) p.lastEventMs = evMs;
  }

  // Determine each planet's active account effective percent (prefer live CLI or newest synced account)
  const planets = Array.from(planetMap.values()).map((p) => {
    const liveAcc = p.accounts.find((a) => a.status === 'ok' && accountEffectiveMin(a) !== null)
      || p.accounts.find((a) => accountEffectiveMin(a) !== null)
      || p.accounts[0];
    p.activeRemainingPercent = liveAcc ? accountEffectiveMin(liveAcc) : null;
    p.activeAccountId = liveAcc ? liveAcc.id : null;
    p.activeAccountName = liveAcc ? liveAcc.name : '';
    return p;
  });

  const petCfg = config.pet || defaultConfig().pet;
  const focusPref = petCfg.focusProvider || 'auto';
  let primaryPlanet = null;
  if (focusPref !== 'auto' && focusPref !== 'lowest') {
    primaryPlanet = planets.find((p) => p.provider === focusPref) || null;
  }
  if (!primaryPlanet && focusPref === 'lowest') {
    const synced = planets.filter((p) => p.activeRemainingPercent !== null);
    synced.sort((a, b) => a.activeRemainingPercent - b.activeRemainingPercent);
    primaryPlanet = synced[0] || planets[0] || null;
  }
  if (!primaryPlanet) {
    // Auto: prefer most recently active synced provider
    const synced = planets.filter((p) => p.activeRemainingPercent !== null);
    synced.sort((a, b) => b.lastEventMs - a.lastEventMs);
    primaryPlanet = synced[0] || planets[0] || null;
  }

  const effectivePercent = primaryPlanet ? primaryPlanet.activeRemainingPercent : null;
  const moodObj = mapMood(effectivePercent);
  const secondaryAlerts = planets
    .filter((p) => (!primaryPlanet || p.provider !== primaryPlanet.provider) && p.minRemainingPercent !== null && p.minRemainingPercent <= threshold)
    .map((p) => ({
      provider: p.provider,
      label: p.label,
      color: p.color,
      remainingPercent: p.minRemainingPercent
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
      sourceProvider: primaryPlanet ? primaryPlanet.provider : null,
      sourceLabel: primaryPlanet ? primaryPlanet.label : '未连接',
      sourceAccountName: primaryPlanet ? primaryPlanet.activeAccountName : '',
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
