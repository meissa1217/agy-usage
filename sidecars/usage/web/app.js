(function () {
  'use strict';

  const POLL_INTERVAL_MS = 2000;
  const LOADING_RETRY_MS = 600;
  const FOCUS_COOLDOWN_MS = 400;
  const PREFS_STORAGE_KEY = 'au.prefs';
  const DEFAULT_PREFS = {
    windowMode: 'calendar',
    lastGlobalBucket: 'day',
  };
  const WINDOW_CONFIG = {
    calendar: {
      day: { period: 'today', full: 'Today', short: 'Day', title: 'Today · Since 00:00' },
      week: { period: 'week', full: 'Week', short: 'Wk', title: 'This Week · Since Mon 00:00' },
      month: { period: 'month', full: 'Month', short: 'Mo', title: 'This Month · Since 1st 00:00' },
    },
    rolling: {
      day: { period: '24h', full: '24h', short: '24h', title: 'Rolling 24h · Past 24 hours' },
      week: { period: '7d', full: '7d', short: '7d', title: 'Rolling 7d · Past 7 days' },
      month: { period: '30d', full: '30d', short: '30d', title: 'Rolling 30d · Past 30 days' },
    },
  };

  // ---------- Host Theme Detection ----------

  function syncScheme() {
    const probe = document.createElement('span');
    probe.style.cssText =
      'position:absolute;visibility:hidden;pointer-events:none;color:var(--background, var(--au-fallback-bg))';
    document.documentElement.appendChild(probe);
    const computed = getComputedStyle(probe).color;
    probe.remove();

    const nums = (computed.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;

    let lum;
    if (computed.startsWith('oklch(') || computed.startsWith('oklab(')) {
      const isPct = /^okl(?:ch|ab)\(\s*[\d.]+%/.test(computed);
      lum = isPct ? nums[0] / 100 : nums[0];
    } else if (computed.startsWith('lch(') || computed.startsWith('lab(')) {
      lum = nums[0] / 100;
    } else {
      const scale = computed.startsWith('color(') ? 1 : 255;
      const r = nums[0] / scale;
      const g = nums[1] / scale;
      const b = nums[2] / scale;
      lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    const theme = lum < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
    if (document.documentElement.style.colorScheme !== theme) {
      document.documentElement.style.colorScheme = theme;
    }
  }

  syncScheme();
  requestAnimationFrame(syncScheme);
  window.addEventListener('load', syncScheme);
  window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', syncScheme);
  new MutationObserver(syncScheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'class'],
  });
  if (document.head) {
    new MutationObserver(syncScheme).observe(document.head, {
      childList: true,
      subtree: true,
    });
  }

  // ---------- Helpers & Formatting ----------

  function getConversationId() {
    if (
      window.sidecar &&
      typeof window.sidecar.conversationId === 'string' &&
      window.sidecar.conversationId
    ) {
      return window.sidecar.conversationId;
    }
    const rawSearch =
      (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
        window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
      window.location.search ||
      '';
    const search = rawSearch && !rawSearch.startsWith('?') ? `?${rawSearch}` : rawSearch;
    return new URLSearchParams(search).get('conversationId') || '';
  }

  function trimTrailingZero(str) {
    return str.indexOf('.') >= 0 ? str.replace(/\.?0+$/, '') : str;
  }

  function fmtTokens(n) {
    const v = Math.max(0, Number(n) || 0);
    if (v >= 1e9) {
      const b = v / 1e9;
      const digits = b >= 100 ? 0 : b >= 10 ? 1 : 2;
      return `${trimTrailingZero(b.toFixed(digits))}B`;
    }
    if (v >= 1e6) {
      const m = v / 1e6;
      const digits = m >= 100 ? 0 : 1;
      const rounded = Number(m.toFixed(digits));
      if (rounded >= 1000) return '1B';
      return `${trimTrailingZero(m.toFixed(digits))}M`;
    }
    if (v >= 1e3) {
      const k = v / 1e3;
      const rounded = Number(k.toFixed(1));
      if (rounded >= 1000) return '1M';
      return `${trimTrailingZero(k.toFixed(1))}K`;
    }
    return String(Math.round(v));
  }

  function fmtPercent(ratio) {
    const pct = Math.max(0, Math.min(100, (Number(ratio) || 0) * 100));
    if (!Number.isFinite(pct) || pct <= 0) return '0%';
    if (pct < 0.1) return '<0.1%';
    if (pct >= 99.95) return '100%';
    return `${trimTrailingZero(pct.toFixed(1))}%`;
  }

  function fmtTablePercent(ratio) {
    const pct = Math.max(0, Math.min(100, (Number(ratio) || 0) * 100));
    if (!Number.isFinite(pct) || pct <= 0) return '0%';
    if (pct < 0.1) return '<0.1%';
    if (pct >= 99.95) return '100%';
    return `${pct.toFixed(1)}%`;
  }

  function plural(count, singular, pluralWord) {
    const n = Math.max(0, Math.round(Number(count) || 0));
    return `${n} ${n === 1 ? singular : pluralWord}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function sanitizePrefs(raw, base) {
    const fallback = base || DEFAULT_PREFS;
    const src = raw && typeof raw === 'object' ? raw : {};
    const windowMode =
      src.windowMode === 'calendar' || src.windowMode === 'rolling'
        ? src.windowMode
        : fallback.windowMode;
    const lastGlobalBucket =
      src.lastGlobalBucket === 'day' ||
      src.lastGlobalBucket === 'week' ||
      src.lastGlobalBucket === 'month'
        ? src.lastGlobalBucket
        : fallback.lastGlobalBucket;
    return { windowMode, lastGlobalBucket };
  }

  function loadInitialPrefs() {
    if (window.__AU_PREFS__ && typeof window.__AU_PREFS__ === 'object') {
      return sanitizePrefs(window.__AU_PREFS__, DEFAULT_PREFS);
    }
    try {
      const stored = window.localStorage.getItem(PREFS_STORAGE_KEY);
      if (stored) {
        return sanitizePrefs(JSON.parse(stored), DEFAULT_PREFS);
      }
    } catch {
      // Sandboxed webviews can block localStorage; backend prefs remain authoritative.
    }
    return { ...DEFAULT_PREFS };
  }

  function apiFetch(url, isBackground) {
    const headers = isBackground ? { 'X-Sidecar-Background-Poll': '1' } : {};
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(url, { method: 'GET', headers });
    }
    return fetch(url, { method: 'GET', headers });
  }

  function apiPost(url, payload) {
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    };
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(url, init);
    }
    return fetch(url, init);
  }

  function persistPrefs(patch) {
    const snapshot = {
      windowMode: state.windowMode,
      lastGlobalBucket: state.lastGlobalBucket,
    };
    try {
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Sandboxed webviews can block localStorage; backend prefs remain authoritative.
    }
    apiPost('api/prefs', patch).catch(() => {});
  }

  function resolvePeriod(scope, mode) {
    if (scope === 'current') return 'current';
    const modeMap = WINDOW_CONFIG[mode] || WINDOW_CONFIG.calendar;
    return (modeMap[scope] || modeMap.day).period;
  }

  /**
   * Fritsch-Carlson monotone cubic Hermite spline (equivalent to d3.curveMonotoneX):
   * produces smooth curves through every point while guaranteeing zero negative dips
   * along zero-value baselines and zero overshoot above local peaks.
   */
  function buildMonotonePath(pts) {
    const n = pts.length;
    if (n === 0) return '';
    if (n === 1) return `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
    if (n === 2) {
      return `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)} L ${pts[1].x.toFixed(2)} ${pts[1].y.toFixed(2)}`;
    }

    const dx = new Array(n - 1);
    const slope = new Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      dx[i] = pts[i + 1].x - pts[i].x;
      slope[i] = dx[i] > 0 ? (pts[i + 1].y - pts[i].y) / dx[i] : 0;
    }

    const m = new Array(n);
    m[0] = slope[0];
    m[n - 1] = slope[n - 2];
    for (let i = 1; i < n - 1; i++) {
      if (slope[i - 1] * slope[i] <= 0) {
        m[i] = 0;
      } else {
        const w1 = dx[i] + 2 * dx[i - 1];
        const w2 = 2 * dx[i] + dx[i - 1];
        m[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
      }
    }

    for (let i = 0; i < n - 1; i++) {
      const d = slope[i];
      if (d === 0) {
        m[i] = 0;
        m[i + 1] = 0;
        continue;
      }
      const a = m[i] / d;
      const b = m[i + 1] / d;
      const sq = a * a + b * b;
      if (sq > 9) {
        const tau = 3 / Math.sqrt(sq);
        m[i] = tau * a * d;
        m[i + 1] = tau * b * d;
      }
    }

    let path = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
    for (let i = 0; i < n - 1; i++) {
      const h = dx[i] / 3;
      const cp1x = pts[i].x + h;
      const cp1y = pts[i].y + h * m[i];
      const cp2x = pts[i + 1].x - h;
      const cp2y = pts[i + 1].y - h * m[i + 1];
      path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${pts[i + 1].x.toFixed(2)} ${pts[i + 1].y.toFixed(2)}`;
    }
    return path;
  }

  // ---------- DOM References ----------

  const dom = {
    runtimeError: document.getElementById('runtime-error'),
    runtimeRequired: document.getElementById('runtime-required'),
    runtimeVersion: document.getElementById('runtime-version'),
    runtimeExec: document.getElementById('runtime-exec'),
    panelBody: document.getElementById('panel-body'),

    periodButtons: Array.from(document.querySelectorAll('#period-switcher .nav-tab')),
    windowModeToggle: document.getElementById('window-mode-toggle'),
    windowModeIcon: document.getElementById('window-mode-icon'),
    liveDot: document.getElementById('live-dot'),
    windowSubtitle: document.getElementById('window-subtitle'),
    headerStatus: document.getElementById('header-status'),
    headerStatusText: document.getElementById('header-status-text'),

    indexingState: document.getElementById('indexing-state'),
    indexingCount: document.getElementById('indexing-count'),
    indexingBar: document.getElementById('indexing-bar'),
    usageBody: document.getElementById('usage-body'),

    heroTotal: document.getElementById('hero-total'),
    heroMeta: document.getElementById('hero-meta'),
    heroHit: document.getElementById('hero-hit'),
    compositionWrap: document.getElementById('composition-wrap'),
    mixBar: document.getElementById('mix-bar'),
    breakdownGrid: document.getElementById('breakdown-grid'),
    valCached: document.getElementById('val-cached'),
    valUncached: document.getElementById('val-uncached'),
    colWrite: document.getElementById('col-write'),
    valWrite: document.getElementById('val-write'),
    valOutput: document.getElementById('val-output'),
    emptyNote: document.getElementById('empty-note'),

    agentsSection: document.getElementById('agents-section'),
    barMainAgent: document.getElementById('bar-main-agent'),
    barSubAgents: document.getElementById('bar-sub-agents'),
    valMainTokens: document.getElementById('val-main-tokens'),
    valMainShare: document.getElementById('val-main-share'),
    valSubTokens: document.getElementById('val-sub-tokens'),
    valSubShare: document.getElementById('val-sub-share'),

    activitySection: document.getElementById('activity-section'),
    activityReadout: document.getElementById('activity-readout'),
    activityChart: document.getElementById('activity-chart'),
    activityAxis: document.getElementById('activity-axis'),

    modelsSection: document.getElementById('models-section'),
    modelsList: document.getElementById('models-list'),
  };

  // ---------- Application State ----------

  const initialPrefs = loadInitialPrefs();
  const initialConvId = getConversationId();
  const state = {
    conversationId: initialConvId,
    hasConversation: Boolean(initialConvId),
    windowMode: initialPrefs.windowMode,
    lastGlobalBucket: initialPrefs.lastGlobalBucket,
    activeScope: initialConvId ? 'current' : initialPrefs.lastGlobalBucket,
    modeSpinDeg: 0,
    usageEtag: '',
    lastDataByPeriod: Object.create(null),
    lastModels: [],
    expandedModels: new Set(),
    lastGlobalLoading: false,
    runtimeError: null,
    connectionError: false,
    pollTimer: null,
    loadingDelayTimer: null,
    pollInFlight: false,
    pollQueued: false,
    pollSeq: 0,
    periodSwitchSeq: 0,
    lastPollStartedAt: 0,
  };

  function getActivePeriod() {
    return resolvePeriod(state.activeScope, state.windowMode);
  }

  // ---------- Renderers ----------

  function applyPeriodButtons(animateSwap) {
    const modeMap = WINDOW_CONFIG[state.windowMode] || WINDOW_CONFIG.calendar;
    for (const btn of dom.periodButtons) {
      const scope = btn.dataset.scope;
      if (scope === 'current') {
        btn.disabled = !state.hasConversation;
        btn.title = btn.disabled ? 'No active conversation' : 'Full lifetime of this conversation';
      } else {
        const cfg = modeMap[scope] || modeMap.day;
        const fullEl = btn.querySelector('.tab-full');
        const shortEl = btn.querySelector('.tab-short');
        if (fullEl) fullEl.textContent = cfg.full;
        if (shortEl) shortEl.textContent = cfg.short;
        btn.title = cfg.title;
        if (animateSwap) {
          btn.classList.remove('is-swapping');
          void btn.offsetWidth;
          btn.classList.add('is-swapping');
        }
      }
      btn.setAttribute('aria-selected', scope === state.activeScope ? 'true' : 'false');
    }

    if (dom.windowModeToggle) {
      const toggleTitle =
        state.windowMode === 'calendar'
          ? 'Calendar window · Switch to Rolling (24h / 7d / 30d)'
          : 'Rolling window · Switch to Calendar (Today / Week / Month)';
      dom.windowModeToggle.title = toggleTitle;
      dom.windowModeToggle.setAttribute('aria-label', toggleTitle);
    }
  }

  function renderLiveDot() {
    const isIdle = !state.hasConversation && state.activeScope === 'current';
    dom.liveDot.classList.toggle('is-error', state.connectionError);
    dom.liveDot.classList.toggle('is-idle', !state.connectionError && isIdle);
    if (state.connectionError) {
      dom.liveDot.title = 'Connection interrupted — retrying';
    } else if (!state.hasConversation) {
      dom.liveDot.title = 'No active conversation';
    } else {
      dom.liveDot.title = 'Live';
    }
  }

  function renderRuntimeError(err) {
    if (!err) {
      dom.runtimeError.hidden = true;
      dom.panelBody.hidden = false;
      return false;
    }
    dom.runtimeRequired.textContent = err.required || '>=22.13.0';
    dom.runtimeVersion.textContent = err.nodeVersion || 'unknown';
    dom.runtimeExec.textContent = err.execPath || 'unknown';
    dom.runtimeError.hidden = false;
    dom.panelBody.hidden = true;
    return true;
  }

  function fallbackSubtitle(period) {
    if (period === 'current') return 'Full conversation';
    if (period === 'today') return 'Today · Since 00:00';
    if (period === 'week') return 'This week · Mon 00:00 – Now';
    if (period === 'month') return 'This month · 1st – Now';
    if (period === '24h') return 'Past 24 hours';
    if (period === '7d') return 'Past 7 days';
    return 'Past 30 days';
  }

  function renderActivity(series) {
    if (!series || !Array.isArray(series.buckets) || series.buckets.length === 0) {
      dom.activitySection.hidden = true;
      return;
    }
    dom.activitySection.hidden = false;

    const buckets = series.buckets;
    let peakIdx = -1;
    let peakVal = 0;
    for (let i = 0; i < buckets.length; i++) {
      if (!buckets[i].isFuture && buckets[i].totalTokens > peakVal) {
        peakVal = buckets[i].totalTokens;
        peakIdx = i;
      }
    }
    const hasPeak = peakIdx >= 0 && peakVal > 0;
    const maxVal = Math.max(1, peakVal);

    const resetReadout = () => {
      dom.activityReadout.textContent = '';
    };
    const showBucketReadout = (b, isPeakPoint) => {
      if (b.totalTokens === 0) {
        dom.activityReadout.textContent = `${b.label} · ${b.isFuture ? 'Upcoming' : '0'}`;
        return;
      }
      const dot = isPeakPoint ? '<span class="peak-inline-dot" aria-hidden="true"></span>' : '';
      dom.activityReadout.innerHTML = `${dot}${escapeHtml(b.label)} · ${fmtTokens(b.totalTokens)}`;
    };
    resetReadout();

    const W = 504;
    const H = 76;
    const padX = 5;
    const topPad = 10;
    const baseY = H - 3;
    const plotW = W - padX * 2;
    const plotH = baseY - topPad;
    const n = buckets.length;

    let lastLiveIdx = n - 1;
    while (lastLiveIdx > 0 && buckets[lastLiveIdx].isFuture) lastLiveIdx--;

    const stepX = n > 1 ? plotW / (n - 1) : plotW;
    const pts = buckets.map((b, i) => ({
      x: padX + i * stepX,
      y: baseY - (Math.max(0, Number(b.totalTokens) || 0) / maxVal) * plotH,
      b,
    }));
    const livePts = pts.slice(0, lastLiveIdx + 1);

    const linePath = livePts.length >= 2 ? buildMonotonePath(livePts) : '';
    const areaPath =
      livePts.length >= 2
        ? `${linePath} L ${livePts[livePts.length - 1].x.toFixed(2)} ${baseY} L ${livePts[0].x.toFixed(2)} ${baseY} Z`
        : '';

    const hasUpcoming = lastLiveIdx < n - 1;
    const liveEndX = hasUpcoming ? pts[lastLiveIdx].x : W - padX;
    const upcomingLine = hasUpcoming
      ? `<line class="spark-upcoming" x1="${pts[lastLiveIdx].x.toFixed(2)}" y1="${baseY}" x2="${(W - padX).toFixed(2)}" y2="${baseY}"/>`
      : '';

    const peakMarkup = hasPeak
      ? `<circle class="spark-peak-halo" cx="${pts[peakIdx].x.toFixed(2)}" cy="${pts[peakIdx].y.toFixed(2)}" r="7"/>` +
        `<circle class="spark-peak-dot" cx="${pts[peakIdx].x.toFixed(2)}" cy="${pts[peakIdx].y.toFixed(2)}" r="3.4"/>`
      : '';

    const slotW = plotW / Math.max(1, n - 1);
    const hitZones = pts
      .map((p, i) => {
        const hx = i === 0 ? 0 : p.x - slotW / 2;
        const hw = i === 0 ? p.x + slotW / 2 : i === n - 1 ? W - hx : slotW;
        return `<rect class="spark-hit-zone" tabindex="0" data-idx="${i}" x="${hx.toFixed(2)}" y="0" width="${hw.toFixed(2)}" height="${H}" fill="transparent" aria-label="${escapeHtml(p.b.label)}: ${fmtTokens(p.b.totalTokens)} tokens"/>`;
      })
      .join('');

    dom.activityChart.innerHTML = [
      `<svg class="spark-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Token usage trend">`,
      `<defs>`,
      `<linearGradient id="au-spark-grad" x1="0" y1="${topPad}" x2="0" y2="${baseY}" gradientUnits="userSpaceOnUse">`,
      `<stop offset="0%" stop-color="var(--au-accent)" stop-opacity="0.24"/>`,
      `<stop offset="65%" stop-color="var(--au-accent)" stop-opacity="0.06"/>`,
      `<stop offset="100%" stop-color="var(--au-accent)" stop-opacity="0"/>`,
      `</linearGradient>`,
      `</defs>`,
      `<line class="spark-axis-line" x1="${padX}" y1="${baseY}" x2="${liveEndX.toFixed(2)}" y2="${baseY}"/>`,
      upcomingLine,
      areaPath ? `<path d="${areaPath}" fill="url(#au-spark-grad)"/>` : '',
      linePath ? `<path d="${linePath}" class="spark-line"/>` : '',
      `<line id="spark-guide" class="spark-guide" x1="0" y1="${topPad}" x2="0" y2="${baseY}" hidden/>`,
      peakMarkup,
      `<circle id="spark-active-dot" class="spark-active-dot" cx="0" cy="0" r="3.6" hidden/>`,
      hitZones,
      `</svg>`,
    ].join('');

    const svgEl = dom.activityChart.querySelector('.spark-svg');
    const guide = dom.activityChart.querySelector('#spark-guide');
    const activeDot = dom.activityChart.querySelector('#spark-active-dot');
    const zones = Array.from(dom.activityChart.querySelectorAll('.spark-hit-zone'));

    const setActive = (idx) => {
      if (idx === null) {
        svgEl.classList.remove('is-scrubbing', 'is-scrubbing-peak');
        guide.hidden = true;
        activeDot.hidden = true;
        resetReadout();
        return;
      }
      const p = pts[idx];
      const isPeakPoint = hasPeak && idx === peakIdx;
      svgEl.classList.add('is-scrubbing');
      svgEl.classList.toggle('is-scrubbing-peak', isPeakPoint);

      guide.setAttribute('x1', p.x.toFixed(2));
      guide.setAttribute('x2', p.x.toFixed(2));
      guide.hidden = false;

      if (!p.b.isFuture && !isPeakPoint) {
        activeDot.setAttribute('cx', p.x.toFixed(2));
        activeDot.setAttribute('cy', p.y.toFixed(2));
        activeDot.hidden = false;
      } else {
        activeDot.hidden = true;
      }
      showBucketReadout(p.b, isPeakPoint);
    };

    zones.forEach((zone, idx) => {
      zone.addEventListener('mouseenter', () => setActive(idx));
      zone.addEventListener('focus', () => setActive(idx));
      zone.addEventListener('blur', () => setActive(null));
    });
    dom.activityChart.onmouseleave = () => setActive(null);

    const axisLabels = Array.isArray(series.axis) ? series.axis : [];
    dom.activityAxis.innerHTML = axisLabels.map((lbl) => `<span>${escapeHtml(lbl)}</span>`).join('');
  }

  function renderModels(models) {
    const list = Array.isArray(models) ? models.filter((m) => m && (Number(m.tokens) || 0) > 0) : [];
    state.lastModels = list;
    if (list.length === 0) {
      dom.modelsSection.hidden = true;
      return;
    }

    dom.modelsSection.hidden = false;
    const canExpand = list.length > 1;
    dom.modelsList.innerHTML = '';

    for (const m of list) {
      const displayName = m.name || 'Unknown';
      const tokens = Math.max(0, Number(m.tokens) || 0);
      const shareRatio = Math.max(0, Math.min(1, Number(m.share) || 0));
      const sharePct = shareRatio * 100;
      const isExpanded = canExpand && state.expandedModels.has(displayName);

      const row = document.createElement('div');
      row.className = `model-row${canExpand ? ' is-clickable' : ''}`;
      if (canExpand) {
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      }

      const chevronHtml = canExpand
        ? '<svg class="model-chevron" viewBox="0 0 10 10" width="9" height="9" aria-hidden="true"><path d="M3 1.75L7.25 5L3 8.25Z" fill="currentColor"/></svg>'
        : '';

      const detailParts = [];
      if (isExpanded) {
        detailParts.push(
          `<span class="detail-narrow-only">Total <strong>${fmtTokens(tokens)}</strong></span>`,
          `<span class="detail-narrow-only">Hit <strong>${fmtPercent(m.cacheHitRate)}</strong></span>`,
          `<span>Cached <strong>${fmtTokens(m.cachedInputTokens)}</strong></span>`,
          `<span>Uncached <strong>${fmtTokens(m.uncachedInputTokens)}</strong></span>`
        );
        if ((Number(m.cacheWriteTokens) || 0) > 0) {
          detailParts.push(`<span>Write <strong>${fmtTokens(m.cacheWriteTokens)}</strong></span>`);
        }
        detailParts.push(
          `<span>Out <strong>${fmtTokens(m.outputTokens)}</strong></span>`,
          `<span>${plural(m.requestCount, 'req', 'reqs')}</span>`
        );
      }

      row.innerHTML = [
        `<div class="model-head">`,
        `<span class="model-name-wrap">`,
        `<span class="model-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>`,
        chevronHtml,
        `</span>`,
        `<span class="model-tokens">${fmtTokens(tokens)}</span>`,
        `<span class="model-share">${fmtTablePercent(shareRatio)}</span>`,
        `<span class="model-hit">${fmtPercent(m.cacheHitRate)} hit</span>`,
        `</div>`,
        `<div class="model-track"><div class="model-fill" style="width:${sharePct.toFixed(2)}%"></div></div>`,
        isExpanded ? `<div class="model-detail">${detailParts.join('')}</div>` : '',
      ].join('');

      if (canExpand) {
        const toggle = () => {
          if (state.expandedModels.has(displayName)) {
            state.expandedModels.delete(displayName);
          } else {
            state.expandedModels.add(displayName);
          }
          renderModels(state.lastModels);
        };
        row.addEventListener('click', toggle);
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        });
      }

      dom.modelsList.appendChild(row);
    }
  }

  function clearLoadingDelay() {
    if (state.loadingDelayTimer !== null) {
      clearTimeout(state.loadingDelayTimer);
      state.loadingDelayTimer = null;
    }
  }

  function renderUsage(data, period) {
    clearLoadingDelay();
    const isGlobal = period !== 'current';
    const isLoading = Boolean(isGlobal && data && data.loading);

    dom.windowSubtitle.textContent =
      (isGlobal && data?.series?.subtitle) || fallbackSubtitle(period);

    if (isLoading) {
      const done = Math.max(0, Number(data.indexProgress?.done) || 0);
      const total = Math.max(0, Number(data.indexProgress?.total) || 0);
      const pct = total > 0 ? Math.max(6, Math.min(100, Math.round((done / total) * 100))) : 15;
      dom.headerStatus.hidden = false;
      dom.headerStatusText.textContent = total > 0 ? `${done} / ${total}` : 'Indexing…';
      dom.indexingCount.textContent = total > 0 ? `${done} / ${total}` : '';
      dom.indexingBar.style.width = `${pct}%`;
      dom.indexingState.hidden = false;
      dom.usageBody.hidden = true;
      return;
    }

    dom.headerStatus.hidden = true;
    dom.indexingState.hidden = true;
    dom.usageBody.hidden = false;

    if (!data) {
      dom.heroTotal.textContent = '0';
      dom.heroMeta.textContent = isGlobal ? '0 chats · 0 reqs' : '0 reqs';
      dom.heroHit.textContent = '0%';
      dom.compositionWrap.hidden = true;
      dom.emptyNote.hidden = true;
      dom.agentsSection.hidden = true;
      dom.activitySection.hidden = true;
      dom.modelsSection.hidden = true;
      return;
    }

    const total = Math.max(0, Number(data.totalTokens) || 0);
    const input = Math.max(0, Number(data.inputTokens) || 0);
    const cached = Math.max(0, Number(data.cachedInputTokens) || 0);
    const uncached = Math.max(0, Number(data.uncachedInputTokens) || 0);
    const cacheWrite = Math.max(0, Number(data.cacheWriteTokens) || 0);
    const output = Math.max(0, Number(data.outputTokens) || 0);
    const reqs = Math.max(0, Number(data.requestCount) || 0);
    const hitRatio = input > 0 ? Math.max(0, Math.min(1, Number(data.cacheHitRate) || 0)) : 0;

    dom.heroTotal.textContent = fmtTokens(total);
    dom.heroHit.textContent = fmtPercent(hitRatio);

    if (isGlobal) {
      const chats = Math.max(0, Number(data.sessionCount) || 0);
      dom.heroMeta.textContent = `${plural(chats, 'chat', 'chats')} · ${plural(reqs, 'req', 'reqs')}`;
    } else {
      const subs = Math.max(0, Number(data.subagentCount) || 0);
      dom.heroMeta.textContent =
        subs > 0
          ? `${plural(reqs, 'req', 'reqs')} · ${plural(subs, 'subagent', 'subagents')}`
          : plural(reqs, 'req', 'reqs');
    }

    const isEmpty = total === 0 && reqs === 0;
    dom.compositionWrap.hidden = isEmpty;
    dom.emptyNote.hidden = !isEmpty;
    if (isEmpty) {
      dom.emptyNote.textContent = isGlobal
        ? 'No usage recorded in this period'
        : 'Waiting for first turn';
    } else {
      const hasWrite = cacheWrite > 0;
      dom.colWrite.hidden = !hasWrite;
      dom.breakdownGrid.classList.toggle('has-write', hasWrite);
      dom.valCached.textContent = fmtTokens(cached);
      dom.valUncached.textContent = fmtTokens(uncached);
      dom.valWrite.textContent = fmtTokens(cacheWrite);
      dom.valOutput.textContent = fmtTokens(output);

      const segments = [
        { cls: 'mix-cached', val: cached },
        { cls: 'mix-uncached', val: uncached },
        { cls: 'mix-write', val: cacheWrite },
        { cls: 'mix-output', val: output },
      ].filter((s) => s.val > 0);

      dom.mixBar.innerHTML = segments
        .map((s) => `<div class="mix-seg ${s.cls}" style="flex-grow:${s.val}"></div>`)
        .join('');
    }

    const subs = Math.max(0, Number(data.subagentCount) || 0);
    const mainTokens = Math.max(0, Number(data.mainTokens) || 0);
    const subagentTokens = Math.max(0, Number(data.subagentTokens) || 0);
    if (!isGlobal && !isEmpty && subs > 0 && subagentTokens > 0) {
      dom.agentsSection.hidden = false;
      const mainShare = total > 0 ? mainTokens / total : 0;
      const subShare = total > 0 ? subagentTokens / total : 0;
      dom.barMainAgent.hidden = mainTokens === 0;
      dom.barMainAgent.style.flexGrow = String(mainTokens);
      dom.barSubAgents.style.flexGrow = String(subagentTokens);
      dom.valMainTokens.textContent = fmtTokens(mainTokens);
      dom.valMainShare.textContent = fmtPercent(mainShare);
      dom.valSubTokens.textContent = fmtTokens(subagentTokens);
      dom.valSubShare.textContent = fmtPercent(subShare);
    } else {
      dom.agentsSection.hidden = true;
    }

    if (isGlobal && !isEmpty) {
      renderActivity(data.series);
    } else {
      dom.activitySection.hidden = true;
    }

    renderModels(data.models);
  }

  // ---------- Polling & Data Coordination ----------

  function clearPollTimer() {
    if (state.pollTimer !== null) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function scheduleNextPoll(delayMs) {
    clearPollTimer();
    if (document.hidden) return;
    state.pollTimer = setTimeout(() => {
      state.pollTimer = null;
      poll(true);
    }, delayMs);
  }

  async function fetchUsagePayload(period, convId, isBackground) {
    const qs = new URLSearchParams({ period });
    if (convId) qs.set('conversationId', convId);
    if (state.usageEtag) qs.set('etag', state.usageEtag);
    const res = await apiFetch(`api/usage?${qs.toString()}`, isBackground);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function poll(isBackground) {
    if (document.hidden) {
      clearPollTimer();
      return;
    }
    if (state.pollInFlight) {
      state.pollQueued = true;
      return;
    }

    clearPollTimer();
    state.pollInFlight = true;
    state.pollQueued = false;
    state.lastPollStartedAt = Date.now();
    const reqSeq = ++state.pollSeq;

    const convId = getConversationId();
    if (convId !== state.conversationId) {
      state.conversationId = convId;
      state.hasConversation = Boolean(convId);
      state.usageEtag = '';
      delete state.lastDataByPeriod.current;
      state.expandedModels.clear();
      if (!state.hasConversation && state.activeScope === 'current') {
        state.activeScope = state.lastGlobalBucket;
      }
      applyPeriodButtons(false);
    }

    const periodAtStart = getActivePeriod();
    let hadError = false;
    let needsQuickRetry = false;

    try {
      const payload = await fetchUsagePayload(periodAtStart, convId, isBackground);

      // Ignore responses overtaken by a manual period switch.
      if (reqSeq !== state.pollSeq) return;

      if (payload.etag) state.usageEtag = payload.etag;

      let autoSwitchedToGlobal = false;
      if (!payload.unchanged) {
        if (payload.runtimeError) {
          state.runtimeError = payload.runtimeError;
        } else {
          state.runtimeError = null;
          state.hasConversation = Boolean(payload.hasConversation);
          if (!state.hasConversation && state.activeScope === 'current') {
            state.activeScope = state.lastGlobalBucket;
            state.usageEtag = '';
            autoSwitchedToGlobal = true;
          }
          applyPeriodButtons(false);
          if (!autoSwitchedToGlobal && getActivePeriod() === periodAtStart) {
            state.lastDataByPeriod[periodAtStart] = payload;
            state.lastGlobalLoading = Boolean(payload.loading);
            renderUsage(payload, periodAtStart);
          }
        }
      }

      if (state.lastGlobalLoading && periodAtStart !== 'current') {
        needsQuickRetry = true;
      }

      if (state.runtimeError) {
        renderRuntimeError(state.runtimeError);
      } else {
        renderRuntimeError(null);
      }

      state.connectionError = false;
      renderLiveDot();

      if (autoSwitchedToGlobal && !state.runtimeError) {
        const fallbackPeriod = getActivePeriod();
        const cached = state.lastDataByPeriod[fallbackPeriod];
        if (cached) renderUsage(cached, fallbackPeriod);
        state.pollQueued = true;
      }
    } catch {
      if (reqSeq !== state.pollSeq) return;
      hadError = true;
      state.connectionError = true;
      renderLiveDot();
    } finally {
      state.pollInFlight = false;
      if (state.pollQueued) {
        state.pollQueued = false;
        poll(false);
      } else {
        scheduleNextPoll(needsQuickRetry && !hadError ? LOADING_RETRY_MS : POLL_INTERVAL_MS);
      }
    }
  }

  // ---------- Interactions & Lifecycle ----------

  function switchActivePeriodDisplay(nextPeriod) {
    state.usageEtag = '';
    state.runtimeError = null;
    state.lastGlobalLoading = Boolean(state.lastDataByPeriod[nextPeriod]?.loading);
    state.pollSeq += 1;
    state.periodSwitchSeq += 1;
    state.expandedModels.clear();
    clearLoadingDelay();

    const cached = state.lastDataByPeriod[nextPeriod];
    if (cached) {
      renderUsage(cached, nextPeriod);
    } else if (nextPeriod !== 'current') {
      dom.windowSubtitle.textContent = fallbackSubtitle(nextPeriod);
      dom.headerStatus.hidden = true;
      const pendingSeq = state.periodSwitchSeq;
      state.loadingDelayTimer = setTimeout(() => {
        state.loadingDelayTimer = null;
        if (
          state.periodSwitchSeq === pendingSeq &&
          getActivePeriod() === nextPeriod &&
          !state.lastDataByPeriod[nextPeriod]
        ) {
          dom.headerStatusText.textContent = 'Indexing…';
          dom.headerStatus.hidden = false;
        }
      }, 180);
    } else {
      dom.windowSubtitle.textContent = fallbackSubtitle('current');
    }

    poll(false);
  }

  for (const btn of dom.periodButtons) {
    btn.addEventListener('click', () => {
      const nextScope = btn.dataset.scope;
      if (!nextScope || btn.disabled || nextScope === state.activeScope) return;

      state.activeScope = nextScope;
      if (nextScope !== 'current' && state.lastGlobalBucket !== nextScope) {
        state.lastGlobalBucket = nextScope;
        persistPrefs({ lastGlobalBucket: nextScope });
      }
      applyPeriodButtons(false);
      switchActivePeriodDisplay(getActivePeriod());
    });
  }

  if (dom.windowModeToggle) {
    dom.windowModeToggle.addEventListener('click', () => {
      state.windowMode = state.windowMode === 'calendar' ? 'rolling' : 'calendar';
      state.modeSpinDeg += 180;
      if (dom.windowModeIcon) {
        dom.windowModeIcon.style.transform = `rotate(${state.modeSpinDeg}deg)`;
      }
      persistPrefs({ windowMode: state.windowMode });
      applyPeriodButtons(true);

      if (state.activeScope === 'current') return;
      switchActivePeriodDisplay(getActivePeriod());
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearPollTimer();
    } else {
      poll(false);
    }
  });

  window.addEventListener('focus', () => {
    if (document.hidden) return;
    if (Date.now() - state.lastPollStartedAt >= FOCUS_COOLDOWN_MS) {
      poll(false);
    }
  });

  // ---------- Boot ----------

  applyPeriodButtons(false);
  renderLiveDot();
  poll(false);
})();
