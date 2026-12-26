import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  collectSummary,
  loadConfig,
  saveConfig,
  maskEmailInText,
  fetchLiveAgyUsage,
  extractSnapshotFromAgyParsed,
  checkSyncCliConflict,
  flushCachedAgyToBoundAccount,
  PROJECT_ROOT
} from './lib/collector.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, 'web');
const ASSETS_DIR = path.join(__dirname, 'assets');
const PORT = Number(process.env.PORT || 18421);
const HOST = '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function setNoCacheHeaders(res, contentType) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:' + PORT);
}

function sendJson(res, status, data) {
  setNoCacheHeaders(res, 'application/json; charset=utf-8');
  res.writeHead(status);
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sanitizeAccountPayload(body, existing = null) {
  const provider = body.provider === 'antigravity' ? 'antigravity' : 'codex';
  const rawInput = String(body.name ?? existing?.rawName ?? existing?.name ?? '').trim() || (provider === 'codex' ? 'Codex 账号' : 'Antigravity 账号');
  const preserveRaw = existing?.rawName && rawInput === maskEmailInText(existing.rawName);
  const rawName = preserveRaw ? existing.rawName : rawInput;
  const name = maskEmailInText(rawName);
  const planLabel = String(body.planLabel ?? existing?.planLabel ?? (provider === 'codex' ? 'Plus' : 'AI Pro')).trim();
  const base = {
    id: existing?.id || `${provider}-${crypto.randomBytes(4).toString('hex')}`,
    provider,
    name,
    rawName,
    planLabel,
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : (existing?.enabled !== false)
  };

  if (provider === 'codex') {
    base.codexHome = String(body.codexHome ?? existing?.codexHome ?? '').trim().replace(/^["']|["']$/g, '');
    base.sourceMode = 'sessions_log';
  } else {
    base.sourceMode = 'cli_or_snapshot';
    base.useAgyCli = body.useAgyCli !== undefined ? Boolean(body.useAgyCli) : (existing?.useAgyCli !== false);
    const snapIn = body.snapshot || {};
    const prevSnap = existing?.snapshot || {};
    const parseOptNum = (v, fallback) => {
      if (v === '' || v === null) return null;
      if (v === undefined) return fallback ?? null;
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : (fallback ?? null);
    };
    const computeResetIso = (hoursVal, explicitIso, fallbackIso) => {
      if (hoursVal !== undefined && hoursVal !== '' && hoursVal !== null) {
        const hrs = Number(hoursVal);
        if (Number.isFinite(hrs) && hrs >= 0) {
          return new Date(Date.now() + hrs * 3600 * 1000).toISOString();
        }
      }
      if (explicitIso === '' || explicitIso === null) return null;
      if (explicitIso !== undefined) return explicitIso;
      return fallbackIso ?? null;
    };

    const hasSnapPatch = body.snapshot !== undefined;
    base.snapshot = {
      remaining5h: parseOptNum(snapIn.remaining5h, prevSnap.remaining5h),
      resetsAt5h: computeResetIso(snapIn.resetHours5h, snapIn.resetsAt5h, prevSnap.resetsAt5h),
      remainingWeekly: parseOptNum(snapIn.remainingWeekly, prevSnap.remainingWeekly),
      resetsAtWeekly: computeResetIso(snapIn.resetHoursWeekly, snapIn.resetsAtWeekly, prevSnap.resetsAtWeekly),
      claudeRemaining5h: parseOptNum(snapIn.claudeRemaining5h, prevSnap.claudeRemaining5h),
      claudeResetsAt5h: prevSnap.claudeResetsAt5h ?? null,
      claudeRemainingWeekly: parseOptNum(snapIn.claudeRemainingWeekly, prevSnap.claudeRemainingWeekly),
      claudeResetsAtWeekly: prevSnap.claudeResetsAtWeekly ?? null,
      aiCredits: snapIn.aiCredits !== undefined
        ? (snapIn.aiCredits === '' || snapIn.aiCredits === null ? null : String(snapIn.aiCredits).trim())
        : (prevSnap.aiCredits ?? null),
      updatedAt: hasSnapPatch ? new Date().toISOString() : (prevSnap.updatedAt ?? null)
    };
  }
  return base;
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const pathname = urlObj.pathname;

  try {
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, pid: process.pid, root: PROJECT_ROOT });
    }

    if (pathname === '/api/summary' && req.method === 'GET') {
      const summary = await collectSummary();
      return sendJson(res, 200, summary);
    }

    if (pathname === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, loadConfig());
    }

    if (pathname === '/api/config' && req.method === 'PUT') {
      const body = await readJsonBody(req);
      const current = loadConfig();
      const updated = {
        ...current,
        refreshIntervalSec: Math.max(10, Math.min(600, Number(body.refreshIntervalSec ?? current.refreshIntervalSec))),
        lowQuotaThreshold: Math.max(5, Math.min(80, Number(body.lowQuotaThreshold ?? current.lowQuotaThreshold))),
        agyCliPath: body.agyCliPath !== undefined
          ? String(body.agyCliPath).trim().replace(/^["']|["']$/g, '')
          : current.agyCliPath,
        widget: {
          ...current.widget,
          ...(body.widget || {})
        },
        pet: {
          ...current.pet,
          ...(body.pet || {})
        }
      };
      saveConfig(updated);
      return sendJson(res, 200, updated);
    }

    if (pathname === '/api/accounts' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = loadConfig();
      const hasCliAgy = cfg.accounts.some((a) => a.provider === 'antigravity' && a.useAgyCli !== false);
      const normalizedBody = body.provider === 'antigravity' && body.useAgyCli === undefined
        ? { ...body, useAgyCli: !hasCliAgy }
        : body;
      const created = sanitizeAccountPayload(normalizedBody, null);
      cfg.accounts.push(created);
      saveConfig(cfg);
      const summary = await collectSummary(cfg);
      return sendJson(res, 201, { account: created, summary });
    }

    const syncCliMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/sync-cli$/);
    if (syncCliMatch && req.method === 'POST') {
      const id = decodeURIComponent(syncCliMatch[1]);
      const force = urlObj.searchParams.get('force') === '1' || urlObj.searchParams.get('force') === 'true';
      const initialCfg = loadConfig();
      const initialTarget = initialCfg.accounts.find((a) => a.id === id && a.provider === 'antigravity');
      if (!initialTarget) return sendJson(res, 404, { error: 'Antigravity account not found' });

      // Flush last live cached quota into the previously bound account before switching away
      if (initialTarget.useAgyCli === false && flushCachedAgyToBoundAccount(initialCfg, Date.now())) {
        saveConfig(initialCfg);
      }

      const { parsed, nowMs } = await fetchLiveAgyUsage(initialCfg, true);

      // Reload atomically after async CLI call so concurrent config edits are never clobbered
      const cfg = loadConfig();
      const target = cfg.accounts.find((a) => a.id === id && a.provider === 'antigravity');
      if (!target) return sendJson(res, 404, { error: 'Antigravity account not found' });

      if (!force) {
        const conflictCheck = checkSyncCliConflict(cfg, id, parsed, nowMs);
        if (conflictCheck.conflict && conflictCheck.matchedAccount) {
          return sendJson(res, 409, {
            error: `检测到当前 agy CLI 仍对应 ${conflictCheck.matchedAccount.name}（7d 重置时间一致），未覆盖 ${target.name}。请先在 agy 切换登录账号后再同步。`,
            matchedAccountId: conflictCheck.matchedAccount.id,
            matchedAccountName: conflictCheck.matchedAccount.name
          });
        }
      }

      target.snapshot = extractSnapshotFromAgyParsed(parsed, target.snapshot, nowMs);
      if (parsed.planLabel) target.planLabel = parsed.planLabel;
      // Bind CLI live polling to this account; other Antigravity accounts keep their preserved snapshots
      for (const acc of cfg.accounts) {
        if (acc.provider === 'antigravity') {
          acc.useAgyCli = acc.id === id;
        }
      }
      saveConfig(cfg);
      const summary = await collectSummary(cfg);
      return sendJson(res, 200, { account: target, summary });
    }

    const accountMatch = pathname.match(/^\/api\/accounts\/([^/]+)$/);
    if (accountMatch) {
      const id = decodeURIComponent(accountMatch[1]);
      const cfg = loadConfig();
      const idx = cfg.accounts.findIndex((a) => a.id === id);

      if (req.method === 'PUT') {
        if (idx === -1) return sendJson(res, 404, { error: 'Account not found' });
        const body = await readJsonBody(req);
        cfg.accounts[idx] = sanitizeAccountPayload({ ...body, provider: cfg.accounts[idx].provider }, cfg.accounts[idx]);
        saveConfig(cfg);
        const summary = await collectSummary(cfg);
        return sendJson(res, 200, { account: cfg.accounts[idx], summary });
      }

      if (req.method === 'DELETE') {
        if (idx === -1) return sendJson(res, 404, { error: 'Account not found' });
        cfg.accounts.splice(idx, 1);
        saveConfig(cfg);
        const summary = await collectSummary(cfg);
        return sendJson(res, 200, { deletedId: id, summary });
      }
    }

    if (req.method === 'GET' && pathname.startsWith('/assets/')) {
      const relAsset = pathname.slice('/assets/'.length);
      const target = path.resolve(ASSETS_DIR, relAsset);
      if (!target.startsWith(ASSETS_DIR) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const ext = path.extname(target).toLowerCase();
      setNoCacheHeaders(res, MIME_TYPES[ext] || 'application/octet-stream');
      res.writeHead(200);
      fs.createReadStream(target).pipe(res);
      return;
    }

    if (req.method === 'GET') {
      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const target = path.resolve(WEB_DIR, safeRel);
      if (!target.startsWith(WEB_DIR) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const ext = path.extname(target).toLowerCase();
      setNoCacheHeaders(res, MIME_TYPES[ext] || 'application/octet-stream');
      res.writeHead(200);
      fs.createReadStream(target).pipe(res);
      return;
    }

    sendJson(res, 405, { error: 'Method Not Allowed' });
  } catch (err) {
    sendJson(res, 500, { error: err?.message || 'Internal Server Error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Quota Widget Server listening at http://${HOST}:${PORT}`);
});
