const state = {
  summary: null,
  config: null,
  viewState: 'live',
  providerFilter: 'all',
  mobileTab: 'overview',
  compact: false,
  alwaysOnTop: true,
  opacity: 92,
  revealFull: false,
  refreshTimer: null
};

const el = (id) => document.getElementById(id);

function showToast(msg) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add('hidden'), 2400);
}

function formatTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(Math.round(n));
}

function formatCountdown(sec, resetElapsed) {
  if (resetElapsed) return '窗口已重置';
  if (sec === null || sec === undefined) return '未设置重置时间';
  if (sec <= 0) return '即将重置';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时后重置`;
  if (h > 0) return `${h}小时 ${m}分后重置`;
  return `${Math.max(1, m)} 分钟后重置`;
}

function formatTimeHHMM(iso) {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function meterColorClass(pct, threshold = 20) {
  if (pct === null || pct === undefined) return 'fill-muted';
  if (pct <= threshold) return 'fill-danger';
  if (pct <= 45) return 'fill-warn';
  return 'fill-ok';
}

function getPreviewSummary() {
  if (state.viewState === 'live') return state.summary;
  const nowIso = new Date().toISOString();
  if (state.viewState === 'empty') {
    return {
      generatedAt: nowIso,
      lowQuotaThreshold: 20,
      runtime: { agyCliAvailable: false },
      totals: { accountCount: 0, codexCount: 0, antigravityCount: 0, minRemainingPercent: null, lowAlertCount: 0, todayTokens: 0, weekTokens: 0 },
      accounts: []
    };
  }
  if (state.viewState === 'unconfigured') {
    return {
      generatedAt: nowIso,
      lowQuotaThreshold: 20,
      runtime: { agyCliAvailable: false },
      totals: { accountCount: 2, codexCount: 1, antigravityCount: 1, minRemainingPercent: null, lowAlertCount: 0, todayTokens: 0, weekTokens: 0 },
      accounts: [
        {
          id: 'preview-codex-uninit',
          provider: 'codex',
          name: 'Codex 工作账号',
          planLabel: 'Plus',
          codexHome: 'D:\\codex-profiles\\work',
          status: 'missing_dir',
          statusText: '目录未就绪',
          dataSource: '本地会话日志',
          window5h: null,
          windowWeekly: null,
          usageStats: { todayTokens: 0, weekTokens: 0, cacheHitRate: 0 },
          warning: '未找到 CODEX_HOME 目录'
        },
        {
          id: 'preview-agy-uninit',
          provider: 'antigravity',
          name: 'Antigravity 主账号',
          planLabel: 'AI Pro',
          status: 'needs_sync',
          statusText: '待同步',
          dataSource: '手动快照',
          window5h: null,
          windowWeekly: null,
          usageStats: null,
          warning: '尚未同步配额'
        }
      ]
    };
  }
  return state.summary;
}

async function fetchAll(silent = false) {
  try {
    const t = Date.now();
    const [sumRes, cfgRes] = await Promise.all([
      fetch(`/api/summary?t=${t}`),
      fetch(`/api/config?t=${t}`)
    ]);
    if (!sumRes.ok || !cfgRes.ok) throw new Error('服务响应异常');
    state.summary = await sumRes.json();
    state.config = await cfgRes.json();

    if (state.config?.widget) {
      state.compact = Boolean(state.config.widget.compact);
      state.alwaysOnTop = state.config.widget.alwaysOnTop !== false;
      state.opacity = Math.round((state.config.widget.opacity ?? 0.92) * 100);
      applyWidgetVisuals();
    }
    syncSettingsInputs();
    render();
    if (!silent) showToast('配额已刷新');
  } catch {
    if (state.viewState === 'live') {
      renderErrorState();
    }
  }
}

function applyWidgetVisuals() {
  const fw = el('floatingWidget');
  fw.classList.toggle('is-compact', state.compact);
  fw.style.setProperty('--widget-opacity', String(state.opacity / 100));
  el('compactToggleBtn').classList.toggle('active', state.compact);
  el('pinToggleBtn').classList.toggle('active', state.alwaysOnTop);
  el('opacityRange').value = String(state.opacity);
  el('opacityValue').textContent = `${state.opacity}%`;
}

async function persistWidgetPrefs() {
  try {
    await fetch(`/api/config?t=${Date.now()}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        widget: {
          theme: document.documentElement.getAttribute('data-theme') || 'dark',
          opacity: state.opacity / 100,
          alwaysOnTop: state.alwaysOnTop,
          compact: state.compact
        }
      })
    });
  } catch {
    // non-fatal
  }
}

function renderErrorState() {
  el('liveBadge').className = 'status-pill status-danger';
  el('liveBadge').textContent = '连接中断';
  el('accountsContainer').innerHTML = `
    <div class="state-card">
      <h3>本地采集服务暂不可达</h3>
      <button class="btn btn-primary" type="button" id="retryLoadBtn">重新连接</button>
    </div>
  `;
  el('fwList').innerHTML = `<div class="fw-item"><div class="fw-reset"><span>采集服务离线</span></div></div>`;
  el('retryLoadBtn')?.addEventListener('click', () => {
    state.viewState = 'live';
    syncStatePills();
    fetchAll();
  });
}

function renderLoadingState() {
  el('liveBadge').className = 'status-pill status-warn';
  el('liveBadge').textContent = '读取中';
  el('accountsContainer').innerHTML = [1, 2].map(() => `
    <div class="skeleton-card">
      <div class="sk-line" style="width:48%;height:16px;"></div>
      <div class="sk-line" style="width:100%;"></div>
      <div class="sk-line" style="width:82%;"></div>
      <div class="sk-line" style="width:65%;"></div>
    </div>
  `).join('');
  el('fwList').innerHTML = `
    <div class="fw-item">
      <div class="sk-line" style="width:60%;margin-bottom:8px;"></div>
      <div class="sk-line" style="width:100%;height:6px;"></div>
    </div>
  `;
}

function renderMeter(label, win, threshold) {
  if (!win) {
    return `
      <div class="quota-meter">
        <div class="meter-head">
          <span class="meter-title">${label}</span>
          <span class="meter-pct tabular-nums">未同步</span>
        </div>
        <div class="meter-track"><div class="meter-fill fill-muted" style="width:0%"></div></div>
        <div class="meter-sub"><span>--</span><span></span></div>
      </div>
    `;
  }
  const pct = win.remainingPercent;
  const fillCls = meterColorClass(pct, threshold);
  return `
    <div class="quota-meter">
      <div class="meter-head">
        <span class="meter-title">${label}</span>
        <span class="meter-pct tabular-nums">${pct}% 剩余</span>
      </div>
      <div class="meter-track"><div class="meter-fill ${fillCls}" style="width:${pct}%"></div></div>
      <div class="meter-sub">
        <span>${formatCountdown(win.resetsInSec, win.resetElapsed)}</span>
        <span class="tabular-nums">已用 ${win.usedPercent}%</span>
      </div>
    </div>
  `;
}

function render() {
  if (state.viewState === 'loading') return renderLoadingState();
  if (state.viewState === 'error') return renderErrorState();

  const data = getPreviewSummary();
  if (!data) return renderLoadingState();

  const threshold = data.lowQuotaThreshold ?? 20;
  const totals = data.totals || {};

  // Header status badge
  const badge = el('liveBadge');
  if (state.viewState !== 'live') {
    badge.className = 'status-pill status-warn';
    badge.textContent = '状态预览';
  } else if (totals.lowAlertCount > 0) {
    badge.className = 'status-pill status-danger';
    badge.textContent = `${totals.lowAlertCount} 项低额预警`;
  } else {
    badge.className = 'status-pill status-ok';
    badge.textContent = '实时同步';
  }

  // KPI cards
  el('kpiAccountCount').textContent = String(totals.accountCount ?? 0);
  el('kpiAccountSub').textContent = `Codex ${totals.codexCount ?? 0} · Antigravity ${totals.antigravityCount ?? 0}`;
  el('kpiMinQuota').textContent = totals.minRemainingPercent !== null && totals.minRemainingPercent !== undefined
    ? `${totals.minRemainingPercent}%`
    : '--';
  el('kpiAlertSub').textContent = totals.lowAlertCount > 0 ? `低于 ${threshold}% 阈值` : '配额充足';
  el('kpiTodayTokens').textContent = formatTokens(totals.todayTokens || 0);
  el('kpiWeekTokens').textContent = `近 7 日 ${formatTokens(totals.weekTokens || 0)}`;
  el('kpiUpdatedAt').textContent = formatTimeHHMM(data.generatedAt);
  el('kpiCliStatus').textContent = data.runtime?.agyCliAvailable ? 'agy CLI 已连接' : 'agy 快照模式';
  el('fwTime').textContent = formatTimeHHMM(data.generatedAt);

  // Floating widget items
  const allAccounts = data.accounts || [];
  if (allAccounts.length === 0) {
    el('fwList').innerHTML = `<div class="fw-item"><div class="fw-reset"><span>暂无监控账号</span></div></div>`;
  } else {
    el('fwList').innerHTML = allAccounts.map((acc) => {
      const dotCls = acc.provider === 'codex' ? 'dot-codex' : 'dot-agy';
      const w5 = acc.window5h;
      const w7 = acc.windowWeekly;
      const c5 = acc.claude5h;
      const c7 = acc.claudeWeekly;
      const barLine = (tag, w) => {
        const pct = w ? w.remainingPercent : null;
        const fill = meterColorClass(pct, threshold);
        return `
          <div class="fw-bar-row">
            <span style="color:var(--text-muted)">${tag}</span>
            <div class="fw-bar-track"><div class="fw-bar-fill ${fill}" style="width:${pct ?? 0}%"></div></div>
            <span class="tabular-nums" style="text-align:right;font-weight:600">${pct !== null ? pct + '%' : '--'}</span>
          </div>
        `;
      };
      const claudeSummaryLine = (c5 || c7)
        ? `<div class="fw-reset"><span>Claude 池</span><span class="tabular-nums">5h ${c5 ? c5.remainingPercent + '%' : '--'} · 7d ${c7 ? c7.remainingPercent + '%' : '--'}</span></div>`
        : '';
      const resetNote = w5
        ? formatCountdown(w5.resetsInSec, w5.resetElapsed)
        : (w7 ? formatCountdown(w7.resetsInSec, w7.resetElapsed) : acc.statusText);
      const displayName = state.revealFull ? (acc.fullName || acc.name) : acc.name;
      return `
        <div class="fw-item">
          <div class="fw-item-top">
            <div class="fw-acc-name"><span class="dot ${dotCls}"></span><span>${escapeHtml(displayName)}</span></div>
            <span class="fw-plan">${escapeHtml(acc.planLabel || '')}</span>
          </div>
          ${barLine('5h', w5)}
          ${barLine('7d', w7)}
          ${claudeSummaryLine}
          <div class="fw-reset">
            <span>${escapeHtml(resetNote)}</span>
            <span>${escapeHtml(acc.dataSource || '')}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  // Main accounts grid
  const filtered = allAccounts.filter((a) => state.providerFilter === 'all' || a.provider === state.providerFilter);
  if (filtered.length === 0) {
    el('accountsContainer').innerHTML = `
      <div class="state-card">
        <h3>当前筛选下暂无账号</h3>
        <button class="btn btn-primary" type="button" id="emptyAddBtn">添加第一个账号</button>
      </div>
    `;
    el('emptyAddBtn')?.addEventListener('click', () => openAccountModal(null));
    return;
  }

  el('accountsContainer').innerHTML = filtered.map((acc) => {
    const isCodex = acc.provider === 'codex';
    const statusCls = acc.status === 'ok'
      ? 'status-ok'
      : (acc.status === 'missing_dir' ? 'status-danger' : 'status-warn');
    const actionLabel = isCodex ? '编辑' : '校准配额';
    const statsHtml = isCodex
      ? `
        <div class="acc-stats-strip">
          <div class="stat-cell">
            <span class="stat-k">今日消耗</span>
            <span class="stat-v tabular-nums">${formatTokens(acc.usageStats?.todayTokens || 0)}</span>
          </div>
          <div class="stat-cell">
            <span class="stat-k">近 7 日</span>
            <span class="stat-v tabular-nums">${formatTokens(acc.usageStats?.weekTokens || 0)}</span>
          </div>
          <div class="stat-cell">
            <span class="stat-k">缓存命中</span>
            <span class="stat-v tabular-nums">${acc.usageStats?.cacheHitRate ?? 0}%</span>
          </div>
        </div>
      `
      : (() => {
        const extra = Array.isArray(acc.extraPools) && acc.extraPools.length > 0 ? acc.extraPools[0] : null;
        const extraVal = extra
          ? `${extra.remaining5h ?? '--'}% / ${extra.remainingWeekly ?? '--'}%`
          : (acc.credits?.balance ?? '--');
        const extraLabel = extra ? 'Claude / GPT 池' : 'AI Credits';
        return `
        <div class="acc-stats-strip">
          <div class="stat-cell">
            <span class="stat-k">${extraLabel}</span>
            <span class="stat-v tabular-nums">${extraVal}</span>
          </div>
          <div class="stat-cell">
            <span class="stat-k">采集方式</span>
            <span class="stat-v">${escapeHtml(acc.dataSource || '快照')}</span>
          </div>
          <div class="stat-cell">
            <span class="stat-k">最近同步</span>
            <span class="stat-v tabular-nums">${formatTimeHHMM(acc.lastEventAt)}</span>
          </div>
        </div>
      `;
      })();

    const displayName = state.revealFull ? (acc.fullName || acc.name) : acc.name;
    const sourceDisplay = isCodex
      ? (state.revealFull ? (acc.codexHome || acc.dataSource || '') : '本地会话日志（隐私保护）')
      : (acc.dataSource || '');

    return `
      <article class="account-card">
        <div class="acc-head">
          <div class="acc-title-wrap">
            <span class="provider-badge ${isCodex ? 'provider-codex' : 'provider-antigravity'}">${isCodex ? 'CX' : 'AG'}</span>
            <div style="min-width:0">
              <h3 class="acc-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</h3>
              <div class="acc-meta-row">
                <span class="tag-neutral">${escapeHtml(acc.planLabel || '')}</span>
                <span class="status-pill ${statusCls}">${escapeHtml(acc.statusText || '')}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="acc-bars">
          ${renderMeter(isCodex ? '5 小时滚动窗口' : 'Gemini 5 小时窗口', acc.window5h, threshold)}
          ${renderMeter(isCodex ? '7 天周期窗口' : 'Gemini 7 天周期', acc.windowWeekly, threshold)}
          ${!isCodex && (acc.claude5h || acc.claudeWeekly) ? renderMeter('Claude / GPT 5h 池', acc.claude5h, threshold) : ''}
          ${!isCodex && (acc.claude5h || acc.claudeWeekly) ? renderMeter('Claude / GPT 7d 池', acc.claudeWeekly, threshold) : ''}
        </div>
        ${statsHtml}
        <div class="acc-foot">
          <span class="acc-source mono" title="${escapeHtml(sourceDisplay)}">${escapeHtml(sourceDisplay)}</span>
          <div class="acc-actions">
            ${!isCodex ? `<button class="chip-btn" type="button" data-sync-cli="${escapeHtml(acc.id)}" title="将当前 agy CLI 登录账号配额同步到此卡片">同步 CLI</button>` : ''}
            <button class="chip-btn" type="button" data-edit-account="${escapeHtml(acc.id)}">${actionLabel}</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  document.querySelectorAll('[data-edit-account]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.viewState !== 'live') {
        showToast('请先切回“实时数据”后再编辑');
        return;
      }
      const id = btn.getAttribute('data-edit-account');
      const rawAcc = (state.config?.accounts || []).find((a) => a.id === id);
      if (rawAcc) openAccountModal(rawAcc);
    });
  });

  document.querySelectorAll('[data-sync-cli]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (state.viewState !== 'live') {
        showToast('请先切回“实时数据”后再同步');
        return;
      }
      const id = btn.getAttribute('data-sync-cli');
      btn.disabled = true;
      btn.textContent = '同步中...';
      try {
        const res = await fetch(`/api/accounts/${encodeURIComponent(id)}/sync-cli?t=${Date.now()}`, { method: 'POST' });
        if (!res.ok) {
          let errMsg = '同步失败，请确认 agy CLI 已登录';
          try {
            const payload = await res.json();
            if (payload?.error) errMsg = payload.error;
          } catch {}
          throw new Error(errMsg);
        }
        await fetchAll(true);
        showToast('已同步当前 CLI 实时配额到此账号');
      } catch (err) {
        showToast(err?.message || '同步失败，请确认 agy CLI 已登录');
        btn.disabled = false;
        btn.textContent = '同步 CLI';
      }
    });
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toggleProviderFields(provider) {
  el('codexFields').classList.toggle('hidden', provider !== 'codex');
  el('agyFields').classList.toggle('hidden', provider !== 'antigravity');
}

function openAccountModal(account) {
  const isEdit = Boolean(account);
  el('accountModalTitle').textContent = isEdit ? (account.provider === 'antigravity' ? '校准 Antigravity 配额' : '编辑 Codex 账号') : '添加账号';
  el('fieldId').value = account?.id || '';
  const provider = account?.provider || 'codex';
  el('fieldProvider').value = provider;
  el('fieldProvider').disabled = isEdit;
  el('fieldName').value = state.revealFull ? (account?.rawName || account?.name || '') : (account?.name || '');
  el('fieldPlan').value = account?.planLabel || (provider === 'codex' ? 'Plus' : 'AI Pro');
  el('fieldCodexHome').value = account?.codexHome || '';

  const snap = account?.snapshot || {};
  const hasCliAgy = (state.config?.accounts || []).some((a) => a.provider === 'antigravity' && a.useAgyCli !== false);
  const useCli = isEdit ? (account.useAgyCli !== false) : !hasCliAgy;
  el('fieldAgyMode').value = useCli ? 'cli' : 'snapshot';
  el('fieldRem5h').value = snap.remaining5h ?? '';
  el('fieldReset5h').value = '';
  el('fieldRemWeek').value = snap.remainingWeekly ?? '';
  el('fieldResetWeek').value = '';
  el('fieldClaude5h').value = snap.claudeRemaining5h ?? '';
  el('fieldClaudeWeek').value = snap.claudeRemainingWeekly ?? '';
  el('fieldCredits').value = snap.aiCredits ?? '';

  el('deleteAccountBtn').classList.toggle('hidden', !isEdit);
  toggleProviderFields(provider);
  el('accountModal').classList.remove('hidden');
}

function closeAccountModal() {
  el('accountModal').classList.add('hidden');
}

function syncSettingsInputs() {
  if (!state.config) return;
  el('setRefreshSec').value = String(state.config.refreshIntervalSec ?? 30);
  el('setLowThreshold').value = String(state.config.lowQuotaThreshold ?? 20);
  el('setAgyPath').value = state.config.agyCliPath || '';
}

function syncStatePills() {
  document.querySelectorAll('.state-pill').forEach((p) => {
    p.classList.toggle('active', p.dataset.viewState === state.viewState);
  });
}

function applyMobileTab() {
  const isMobile = window.innerWidth <= 767;
  const widgetPane = el('paneWidget');
  const accountsPane = el('paneAccounts');
  const settingsPane = el('paneSettingsMobile');
  const kpi = el('kpiSection');

  if (!isMobile) {
    widgetPane.classList.remove('mobile-pane-hidden');
    accountsPane.classList.remove('mobile-pane-hidden');
    kpi.classList.remove('mobile-pane-hidden');
    settingsPane.classList.add('hidden');
    return;
  }

  kpi.classList.toggle('mobile-pane-hidden', state.mobileTab !== 'overview');
  accountsPane.classList.toggle('mobile-pane-hidden', state.mobileTab !== 'overview');
  widgetPane.classList.toggle('mobile-pane-hidden', state.mobileTab !== 'widget');
  settingsPane.classList.toggle('hidden', state.mobileTab !== 'settings');
  if (state.mobileTab === 'settings') {
    el('mobileSettingsHost').innerHTML = `
      <div class="modal-form">
        <div class="form-row">
          <label>刷新周期（秒）</label>
          <input id="mRefreshSec" class="input tabular-nums" type="number" min="10" max="600" value="${state.config?.refreshIntervalSec ?? 30}" />
        </div>
        <div class="form-row">
          <label>低配额预警线 (%)</label>
          <input id="mLowThreshold" class="input tabular-nums" type="number" min="5" max="80" value="${state.config?.lowQuotaThreshold ?? 20}" />
        </div>
        <div class="form-row">
          <label>agy CLI 路径（可选）</label>
          <input id="mAgyPath" class="input mono" type="text" value="${escapeHtml(state.config?.agyCliPath || '')}" placeholder="留空自动检测 PATH" />
        </div>
        <button id="mSaveSettingsBtn" class="btn btn-primary" type="button">保存参数</button>
      </div>
    `;
    el('mSaveSettingsBtn')?.addEventListener('click', async () => {
      await saveGlobalSettings({
        refreshIntervalSec: Number(el('mRefreshSec').value),
        lowQuotaThreshold: Number(el('mLowThreshold').value),
        agyCliPath: el('mAgyPath').value
      });
    });
  }
}

async function saveGlobalSettings(payload) {
  const res = await fetch(`/api/config?t=${Date.now()}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (res.ok) {
    el('settingsModal').classList.add('hidden');
    showToast('参数已保存');
    await fetchAll(true);
  }
}

function bindEvents() {
  // Info popover
  el('infoBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = el('infoPopover');
    const open = pop.classList.toggle('hidden');
    el('infoBtn').setAttribute('aria-expanded', String(!open));
  });
  el('infoCloseBtn').addEventListener('click', () => {
    el('infoPopover').classList.add('hidden');
    el('infoBtn').setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('click', (e) => {
    if (!el('infoPopover').contains(e.target) && e.target !== el('infoBtn')) {
      el('infoPopover').classList.add('hidden');
      el('infoBtn').setAttribute('aria-expanded', 'false');
    }
  });

  // Reveal eye toggle
  const toggleReveal = () => {
    state.revealFull = !state.revealFull;
    el('revealToggleBtn').setAttribute('aria-pressed', String(state.revealFull));
    el('revealIcon').textContent = state.revealFull ? '👁' : '🙈';
    const txt = el('revealText');
    if (txt) txt.textContent = state.revealFull ? '隐藏明文' : '显示明文';
    el('fwRevealBtn').style.opacity = state.revealFull ? '1' : '0.6';
    render();
  };
  el('revealToggleBtn').addEventListener('click', toggleReveal);
  el('fwRevealBtn').addEventListener('click', toggleReveal);

  // Theme toggle
  el('themeToggleBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    el('themeIcon').textContent = next === 'dark' ? '☀' : '☾';
    el('themeToggleBtn').querySelector('.btn-text-desktop').textContent = next === 'dark' ? '浅色' : '深色';
    persistWidgetPrefs();
  });

  // Refresh
  el('refreshBtn').addEventListener('click', () => fetchAll(false));
  el('fwRefreshBtn').addEventListener('click', () => fetchAll(false));

  // State switcher bar + collapse
  document.querySelectorAll('.state-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewState = btn.dataset.viewState;
      syncStatePills();
      render();
    });
  });
  el('stateBarToggle').addEventListener('click', () => {
    el('stateBar').classList.add('hidden');
    el('stateBarRestore').classList.remove('hidden');
  });
  el('stateBarRestore').addEventListener('click', () => {
    el('stateBar').classList.remove('hidden');
    el('stateBarRestore').classList.add('hidden');
  });

  // Provider filters
  document.querySelectorAll('.filter-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.providerFilter = tab.dataset.providerFilter;
      document.querySelectorAll('.filter-tab').forEach((t) => t.classList.toggle('active', t === tab));
      render();
    });
  });

  // Floating widget controls
  el('compactToggleBtn').addEventListener('click', () => {
    state.compact = !state.compact;
    applyWidgetVisuals();
    persistWidgetPrefs();
  });
  el('pinToggleBtn').addEventListener('click', () => {
    state.alwaysOnTop = !state.alwaysOnTop;
    applyWidgetVisuals();
    persistWidgetPrefs();
  });
  el('opacityRange').addEventListener('input', (e) => {
    state.opacity = Number(e.target.value);
    applyWidgetVisuals();
  });
  el('opacityRange').addEventListener('change', () => persistWidgetPrefs());

  // Account modal
  el('addAccountBtn').addEventListener('click', () => openAccountModal(null));
  el('accountModalClose').addEventListener('click', closeAccountModal);
  el('accountCancelBtn').addEventListener('click', closeAccountModal);
  el('fieldProvider').addEventListener('change', (e) => toggleProviderFields(e.target.value));

  el('accountForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = el('fieldId').value;
    const provider = el('fieldProvider').value;
    const payload = {
      provider,
      name: el('fieldName').value.trim(),
      planLabel: el('fieldPlan').value.trim()
    };
    if (provider === 'codex') {
      payload.codexHome = el('fieldCodexHome').value.trim();
    } else {
      payload.useAgyCli = el('fieldAgyMode').value === 'cli';
      payload.snapshot = {
        remaining5h: el('fieldRem5h').value,
        resetHours5h: el('fieldReset5h').value,
        remainingWeekly: el('fieldRemWeek').value,
        resetHoursWeekly: el('fieldResetWeek').value,
        claudeRemaining5h: el('fieldClaude5h').value,
        claudeRemainingWeekly: el('fieldClaudeWeek').value,
        aiCredits: el('fieldCredits').value
      };
    }

    const url = id ? `/api/accounts/${encodeURIComponent(id)}?t=${Date.now()}` : `/api/accounts?t=${Date.now()}`;
    const res = await fetch(url, {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      closeAccountModal();
      state.viewState = 'live';
      syncStatePills();
      await fetchAll(true);
      showToast(id ? '账号已更新' : '账号已添加');
    } else {
      showToast('保存失败，请核对输入');
    }
  });

  el('deleteAccountBtn').addEventListener('click', async () => {
    const id = el('fieldId').value;
    if (!id) return;
    const res = await fetch(`/api/accounts/${encodeURIComponent(id)}?t=${Date.now()}`, { method: 'DELETE' });
    if (res.ok) {
      closeAccountModal();
      await fetchAll(true);
      showToast('账号已删除');
    }
  });

  // Settings modal
  el('settingsBtn').addEventListener('click', () => {
    syncSettingsInputs();
    el('settingsModal').classList.remove('hidden');
  });
  el('settingsModalClose').addEventListener('click', () => el('settingsModal').classList.add('hidden'));
  el('settingsCancelBtn').addEventListener('click', () => el('settingsModal').classList.add('hidden'));
  el('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveGlobalSettings({
      refreshIntervalSec: Number(el('setRefreshSec').value),
      lowQuotaThreshold: Number(el('setLowThreshold').value),
      agyCliPath: el('setAgyPath').value
    });
  });

  // Mobile nav
  document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mobileTab = btn.dataset.mobileTab;
      document.querySelectorAll('.mobile-nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
      applyMobileTab();
    });
  });
  window.addEventListener('resize', applyMobileTab);
}

bindEvents();
applyMobileTab();
fetchAll(true);
state.refreshTimer = setInterval(() => {
  if (state.viewState === 'live') fetchAll(true);
}, 30000);
