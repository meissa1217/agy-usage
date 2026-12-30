(function () {
  'use strict';

  const POLL_INTERVAL_MS = 2000;
  const LOADING_RETRY_MS = 600;
  const FOCUS_COOLDOWN_MS = 400;
  const MODELS_COLLAPSE_LIMIT = 5;
  const PREFS_STORAGE_KEY = 'au.prefs';
  const DEFAULT_PREFS = {
    windowMode: 'calendar',
    lastGlobalBucket: 'day',
    modelsExpanded: false,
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
    const modelsExpanded =
      typeof src.modelsExpanded === 'boolean'
        ? src.modelsExpanded
        : fallback.modelsExpanded;
    return { windowMode, lastGlobalBucket, modelsExpanded };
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
      modelsExpanded: state.modelsExpanded,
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
    barMixCached: document.getElementById('bar-mix-cached'),
    barMixUncached: document.getElementById('bar-mix-uncached'),
    barMixWrite: document.getElementById('bar-mix-write'),
    barMixOutput: document.getElementById('bar-mix-output'),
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
    modelsToggle: document.getElementById('models-toggle'),
  };

  // ---------- Application State ----------

  const initialPrefs = loadInitialPrefs();
  const initialConvId = getConversationId();
  const state = {
    conversationId: initialConvId,
    hasConversation: Boolean(initialConvId),
    windowMode: initialPrefs.windowMode,
    lastGlobalBucket: initialPrefs.lastGlobalBucket,
    modelsExpanded: initialPrefs.modelsExpanded,
    activeScope: initialConvId ? 'current' : initialPrefs.lastGlobalBucket,
    modeSpinDeg: 0,
    usageEtag: '',
    lastDataByPeriod: Object.create(null),
    lastModels: [],
    expandedModels: new Set(),
    renderedActivityPeriod: '',
    activeActivityIdx: null,
    activitySource: null,
    activityChartState: null,
    lastActivityAxisKey: '',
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
        if (fullEl && fullEl.textContent !== cfg.full) fullEl.textContent = cfg.full;
        if (shortEl && shortEl.textContent !== cfg.short) shortEl.textContent = cfg.short;
        if (btn.title !== cfg.title) btn.title = cfg.title;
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

  function showActivityReadout(b, isPeakPoint) {
    if (b.totalTokens === 0) {
      dom.activityReadout.textContent = `${b.label} · ${b.isFuture ? 'Upcoming' : '0'}`;
      return;
    }
    const dot = isPeakPoint ? '<span class="peak-inline-dot" aria-hidden="true"></span>' : '';
    dom.activityReadout.innerHTML = `${dot}${escapeHtml(b.label)} · ${fmtTokens(b.totalTokens)}`;
  }

  function setActivityActive(idx, source) {
    const chart = state.activityChartState;
    if (idx === null || !chart || idx < 0 || idx >= chart.pts.length) {
      state.activeActivityIdx = null;
      state.activitySource = null;
      if (chart) {
        chart.svgEl.classList.remove('is-scrubbing', 'is-scrubbing-peak');
        chart.guide.toggleAttribute('hidden', true);
        chart.activeDot.toggleAttribute('hidden', true);
      }
      dom.activityReadout.textContent = '';
      return;
    }

    const p = chart.pts[idx];
    const isPeakPoint = chart.hasPeak && idx === chart.peakIdx;
    state.activeActivityIdx = idx;
    state.activitySource = source;

    chart.svgEl.classList.add('is-scrubbing');
    chart.svgEl.classList.toggle('is-scrubbing-peak', isPeakPoint);

    chart.guide.setAttribute('x1', p.x.toFixed(2));
    chart.guide.setAttribute('x2', p.x.toFixed(2));
    chart.guide.toggleAttribute('hidden', false);

    if (!p.b.isFuture && !isPeakPoint) {
      chart.activeDot.setAttribute('cx', p.x.toFixed(2));
      chart.activeDot.setAttribute('cy', p.y.toFixed(2));
      chart.activeDot.toggleAttribute('hidden', false);
    } else {
      chart.activeDot.toggleAttribute('hidden', true);
    }
    showActivityReadout(p.b, isPeakPoint);
  }

  function clearActivityInteraction() {
    setActivityActive(null, null);
  }

  function renderActivity(series, period) {
    if (!series || !Array.isArray(series.buckets) || series.buckets.length === 0) {
      clearActivityInteraction();
      state.renderedActivityPeriod = '';
      dom.activitySection.hidden = true;
      return;
    }
    dom.activitySection.hidden = false;

    const isSamePeriod = period === state.renderedActivityPeriod;
    if (!isSamePeriod) {
      clearActivityInteraction();
    }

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
    const slotW = plotW / Math.max(1, n - 1);

    const canReuse = Boolean(state.activityChartState && state.activityChartState.bucketCount === n);
    if (!canReuse) {
      const hitZones = pts
        .map((p, i) => {
          const hx = i === 0 ? 0 : p.x - slotW / 2;
          const hw = i === 0 ? p.x + slotW / 2 : i === n - 1 ? W - hx : slotW;
          return `<rect class="spark-hit-zone" tabindex="0" data-idx="${i}" x="${hx.toFixed(2)}" y="0" width="${hw.toFixed(2)}" height="${H}" fill="transparent" aria-label=""/>`;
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
        `<line id="spark-axis-line" class="spark-axis-line" x1="${padX}" y1="${baseY}" x2="${liveEndX.toFixed(2)}" y2="${baseY}"/>`,
        `<line id="spark-upcoming" class="spark-upcoming" x1="0" y1="${baseY}" x2="${(W - padX).toFixed(2)}" y2="${baseY}" hidden/>`,
        `<path id="spark-area" d="" fill="url(#au-spark-grad)" hidden/>`,
        `<path id="spark-line" class="spark-line" d="" hidden/>`,
        `<line id="spark-guide" class="spark-guide" x1="0" y1="${topPad}" x2="0" y2="${baseY}" hidden/>`,
        `<circle id="spark-peak-halo" class="spark-peak-halo" cx="0" cy="0" r="7" hidden/>`,
        `<circle id="spark-peak-dot" class="spark-peak-dot" cx="0" cy="0" r="3.4" hidden/>`,
        `<circle id="spark-active-dot" class="spark-active-dot" cx="0" cy="0" r="3.6" hidden/>`,
        hitZones,
        `</svg>`,
      ].join('');

      const svgEl = dom.activityChart.querySelector('.spark-svg');
      const zones = Array.from(dom.activityChart.querySelectorAll('.spark-hit-zone'));
      state.activityChartState = {
        bucketCount: n,
        svgEl,
        axisLine: dom.activityChart.querySelector('#spark-axis-line'),
        upcomingLine: dom.activityChart.querySelector('#spark-upcoming'),
        areaPathEl: dom.activityChart.querySelector('#spark-area'),
        linePathEl: dom.activityChart.querySelector('#spark-line'),
        guide: dom.activityChart.querySelector('#spark-guide'),
        peakHalo: dom.activityChart.querySelector('#spark-peak-halo'),
        peakDot: dom.activityChart.querySelector('#spark-peak-dot'),
        activeDot: dom.activityChart.querySelector('#spark-active-dot'),
        zones,
        pts,
        peakIdx,
        hasPeak,
      };

      zones.forEach((zone, idx) => {
        zone.addEventListener('mouseenter', () => setActivityActive(idx, 'hover'));
        zone.addEventListener('focus', () => setActivityActive(idx, 'focus'));
        zone.addEventListener('blur', () => {
          if (state.activitySource === 'focus' && state.activeActivityIdx === idx) {
            clearActivityInteraction();
          }
        });
      });
      dom.activityChart.onmouseleave = () => clearActivityInteraction();
    }

    const chart = state.activityChartState;
    chart.pts = pts;
    chart.peakIdx = peakIdx;
    chart.hasPeak = hasPeak;

    chart.axisLine.setAttribute('x2', liveEndX.toFixed(2));

    chart.upcomingLine.toggleAttribute('hidden', !hasUpcoming);
    if (hasUpcoming) {
      chart.upcomingLine.setAttribute('x1', pts[lastLiveIdx].x.toFixed(2));
    }

    chart.areaPathEl.toggleAttribute('hidden', !areaPath);
    if (areaPath) chart.areaPathEl.setAttribute('d', areaPath);

    chart.linePathEl.toggleAttribute('hidden', !linePath);
    if (linePath) chart.linePathEl.setAttribute('d', linePath);

    chart.peakHalo.toggleAttribute('hidden', !hasPeak);
    chart.peakDot.toggleAttribute('hidden', !hasPeak);
    if (hasPeak) {
      const px = pts[peakIdx].x.toFixed(2);
      const py = pts[peakIdx].y.toFixed(2);
      chart.peakHalo.setAttribute('cx', px);
      chart.peakHalo.setAttribute('cy', py);
      chart.peakDot.setAttribute('cx', px);
      chart.peakDot.setAttribute('cy', py);
    }

    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const nextAria = `${p.b.label}: ${fmtTokens(p.b.totalTokens)} tokens`;
      if (chart.zones[i].getAttribute('aria-label') !== nextAria) {
        chart.zones[i].setAttribute('aria-label', nextAria);
      }
    }

    state.renderedActivityPeriod = period;

    if (!isSamePeriod || !canReuse) {
      clearActivityInteraction();
    } else if (state.activeActivityIdx !== null) {
      if (state.activitySource === 'hover' && !dom.activityChart.matches(':hover')) {
        clearActivityInteraction();
      } else if (state.activeActivityIdx < pts.length) {
        setActivityActive(state.activeActivityIdx, state.activitySource);
      } else {
        clearActivityInteraction();
      }
    }

    const axisLabels = Array.isArray(series.axis) ? series.axis : [];
    const axisKey = axisLabels.join('\u0000');
    if (axisKey !== state.lastActivityAxisKey) {
      state.lastActivityAxisKey = axisKey;
      dom.activityAxis.innerHTML = axisLabels.map((lbl) => `<span>${escapeHtml(lbl)}</span>`).join('');
    }
  }

  function buildModelDetailHtml(m, tokens) {
    const parts = [
      `<span class="detail-narrow-only">Total <strong>${fmtTokens(tokens)}</strong></span>`,
      `<span class="detail-narrow-only">Hit <strong>${fmtPercent(m.cacheHitRate)}</strong></span>`,
      `<span>Cached <strong>${fmtTokens(m.cachedInputTokens)}</strong></span>`,
      `<span>Uncached <strong>${fmtTokens(m.uncachedInputTokens)}</strong></span>`,
    ];
    if ((Number(m.cacheWriteTokens) || 0) > 0) {
      parts.push(`<span>Write <strong>${fmtTokens(m.cacheWriteTokens)}</strong></span>`);
    }
    parts.push(
      `<span>Out <strong>${fmtTokens(m.outputTokens)}</strong></span>`,
      `<span>${plural(m.requestCount, 'req', 'reqs')}</span>`
    );
    return parts.join('');
  }

  function syncModelRowExpansion(row) {
    const entry = row._modelEntry;
    const refs = row._refs;
    if (!entry || !refs) return;

    const { m, displayName, tokens, canExpand } = entry;
    if (!canExpand) {
      row.classList.remove('is-clickable');
      row.removeAttribute('role');
      row.removeAttribute('tabindex');
      row.removeAttribute('aria-expanded');
      refs.chevron.toggleAttribute('hidden', true);
      refs.detail.hidden = true;
      if (refs.detail.innerHTML !== '') refs.detail.innerHTML = '';
      return;
    }

    const isExpanded = state.expandedModels.has(displayName);
    row.classList.add('is-clickable');
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    refs.chevron.toggleAttribute('hidden', false);
    refs.detail.hidden = !isExpanded;
    if (isExpanded) {
      const nextDetailHtml = buildModelDetailHtml(m, tokens);
      if (refs.detail.innerHTML !== nextDetailHtml) {
        refs.detail.innerHTML = nextDetailHtml;
      }
    } else if (refs.detail.innerHTML !== '') {
      refs.detail.innerHTML = '';
    }
  }

  function createModelRow(key) {
    const row = document.createElement('div');
    row.className = 'model-row';
    row.dataset.modelKey = key;
    row.innerHTML = [
      `<div class="model-head">`,
      `<span class="model-name-wrap">`,
      `<span class="model-name"></span>`,
      `<svg class="model-chevron" viewBox="0 0 10 10" width="9" height="9" aria-hidden="true" hidden><path d="M3 1.75L7.25 5L3 8.25Z" fill="currentColor"/></svg>`,
      `</span>`,
      `<span class="model-tokens"></span>`,
      `<span class="model-share"></span>`,
      `<span class="model-hit"></span>`,
      `</div>`,
      `<div class="model-track"><div class="model-fill"></div></div>`,
      `<div class="model-detail" hidden></div>`,
    ].join('');

    row._refs = {
      name: row.querySelector('.model-name'),
      chevron: row.querySelector('.model-chevron'),
      tokens: row.querySelector('.model-tokens'),
      share: row.querySelector('.model-share'),
      hit: row.querySelector('.model-hit'),
      fill: row.querySelector('.model-fill'),
      detail: row.querySelector('.model-detail'),
    };

    const toggle = () => {
      const entry = row._modelEntry;
      if (!entry || !entry.canExpand) return;
      if (state.expandedModels.has(entry.displayName)) {
        state.expandedModels.delete(entry.displayName);
      } else {
        state.expandedModels.add(entry.displayName);
      }
      syncModelRowExpansion(row);
    };

    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (!row._modelEntry?.canExpand) return;
        e.preventDefault();
        toggle();
      }
    });

    return row;
  }

  function syncModelsToggle(hiddenCount) {
    if (!dom.modelsToggle) return;
    if (hiddenCount <= 0) {
      dom.modelsToggle.hidden = true;
      dom.modelsToggle.setAttribute('aria-expanded', 'false');
      return;
    }
    const isExpanded = Boolean(state.modelsExpanded);
    const label = isExpanded
      ? 'Show fewer models'
      : `Show ${hiddenCount} more ${hiddenCount === 1 ? 'model' : 'models'}`;
    dom.modelsToggle.hidden = false;
    dom.modelsToggle.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    if (dom.modelsToggle.title !== label) dom.modelsToggle.title = label;
    if (dom.modelsToggle.getAttribute('aria-label') !== label) {
      dom.modelsToggle.setAttribute('aria-label', label);
    }
  }

  function renderModels(models) {
    const list = Array.isArray(models) ? models.filter((m) => m && (Number(m.tokens) || 0) > 0) : [];
    state.lastModels = list;
    if (list.length === 0) {
      dom.modelsSection.hidden = true;
      dom.modelsList.innerHTML = '';
      syncModelsToggle(0);
      return;
    }

    dom.modelsSection.hidden = false;
    const canExpand = list.length > 1;
    const hiddenCount = Math.max(0, list.length - MODELS_COLLAPSE_LIMIT);
    const visibleList =
      state.modelsExpanded || hiddenCount === 0 ? list : list.slice(0, MODELS_COLLAPSE_LIMIT);
    syncModelsToggle(hiddenCount);

    const existingByKey = new Map();
    for (const child of Array.from(dom.modelsList.children)) {
      if (child.dataset && child.dataset.modelKey) {
        existingByKey.set(child.dataset.modelKey, child);
      } else {
        child.remove();
      }
    }

    const seenNames = new Map();
    for (let i = 0; i < visibleList.length; i++) {
      const m = visibleList[i];
      const displayName = m.name || 'Unknown';
      const occurrence = seenNames.get(displayName) || 0;
      seenNames.set(displayName, occurrence + 1);
      const key = occurrence === 0 ? displayName : `${displayName}#${occurrence}`;

      const tokens = Math.max(0, Number(m.tokens) || 0);
      const shareRatio = Math.max(0, Math.min(1, Number(m.share) || 0));
      const sharePct = shareRatio * 100;

      let row = existingByKey.get(key);
      if (row) {
        existingByKey.delete(key);
      } else {
        row = createModelRow(key);
      }

      row._modelEntry = { m, displayName, tokens, canExpand };
      const refs = row._refs;
      if (refs.name.textContent !== displayName) refs.name.textContent = displayName;
      if (refs.name.title !== displayName) refs.name.title = displayName;

      const tokensText = fmtTokens(tokens);
      const shareText = fmtTablePercent(shareRatio);
      const hitText = `${fmtPercent(m.cacheHitRate)} hit`;
      const fillWidth = `${sharePct.toFixed(2)}%`;

      if (refs.tokens.textContent !== tokensText) refs.tokens.textContent = tokensText;
      if (refs.share.textContent !== shareText) refs.share.textContent = shareText;
      if (refs.hit.textContent !== hitText) refs.hit.textContent = hitText;
      if (refs.fill.style.width !== fillWidth) refs.fill.style.width = fillWidth;

      syncModelRowExpansion(row);

      const currentChild = dom.modelsList.children[i];
      if (currentChild !== row) {
        const hadFocus = row.contains(document.activeElement);
        dom.modelsList.insertBefore(row, currentChild || null);
        if (hadFocus) row.focus({ preventScroll: true });
      }
    }

    for (const staleRow of existingByKey.values()) {
      staleRow.remove();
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
      clearActivityInteraction();
      state.renderedActivityPeriod = '';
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
      clearActivityInteraction();
      state.renderedActivityPeriod = '';
      dom.heroTotal.textContent = '0';
      dom.heroMeta.textContent = isGlobal ? '0 chats · 0 reqs' : '0 reqs';
      dom.heroHit.textContent = '0%';
      dom.compositionWrap.hidden = true;
      dom.emptyNote.hidden = true;
      dom.agentsSection.hidden = true;
      dom.activitySection.hidden = true;
      dom.modelsSection.hidden = true;
      dom.modelsList.innerHTML = '';
      syncModelsToggle(0);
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

      const mixSegments = [
        { el: dom.barMixCached, val: cached },
        { el: dom.barMixUncached, val: uncached },
        { el: dom.barMixWrite, val: cacheWrite },
        { el: dom.barMixOutput, val: output },
      ];
      const mixSum = cached + uncached + cacheWrite + output;
      for (const seg of mixSegments) {
        const visible = mixSum > 0 && seg.val > 0;
        seg.el.hidden = !visible;
        if (visible) {
          seg.el.style.flexGrow = (seg.val / mixSum).toFixed(6);
        }
      }
    }

    const subs = Math.max(0, Number(data.subagentCount) || 0);
    const mainTokens = Math.max(0, Number(data.mainTokens) || 0);
    const subagentTokens = Math.max(0, Number(data.subagentTokens) || 0);
    if (!isGlobal && !isEmpty && subs > 0 && subagentTokens > 0) {
      dom.agentsSection.hidden = false;
      const mainShare = total > 0 ? mainTokens / total : 0;
      const subShare = total > 0 ? subagentTokens / total : 0;
      const agentSum = mainTokens + subagentTokens;
      const showMain = agentSum > 0 && mainTokens > 0;
      const showSub = agentSum > 0 && subagentTokens > 0;
      dom.barMainAgent.hidden = !showMain;
      if (showMain) dom.barMainAgent.style.flexGrow = (mainTokens / agentSum).toFixed(6);
      dom.barSubAgents.hidden = !showSub;
      if (showSub) dom.barSubAgents.style.flexGrow = (subagentTokens / agentSum).toFixed(6);
      dom.valMainTokens.textContent = fmtTokens(mainTokens);
      dom.valMainShare.textContent = fmtPercent(mainShare);
      dom.valSubTokens.textContent = fmtTokens(subagentTokens);
      dom.valSubShare.textContent = fmtPercent(subShare);
    } else {
      dom.agentsSection.hidden = true;
    }

    if (isGlobal && !isEmpty) {
      renderActivity(data.series, period);
    } else {
      clearActivityInteraction();
      state.renderedActivityPeriod = '';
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
      clearActivityInteraction();
      state.renderedActivityPeriod = '';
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
        clearActivityInteraction();
        state.renderedActivityPeriod = '';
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
    clearActivityInteraction();
    state.renderedActivityPeriod = '';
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

  if (dom.modelsToggle) {
    dom.modelsToggle.addEventListener('click', () => {
      state.modelsExpanded = !state.modelsExpanded;
      persistPrefs({ modelsExpanded: state.modelsExpanded });
      renderModels(state.lastModels);
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearPollTimer();
      if (state.activitySource === 'hover') clearActivityInteraction();
    } else {
      poll(false);
    }
  });

  window.addEventListener('blur', () => {
    if (state.activitySource === 'hover') clearActivityInteraction();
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
