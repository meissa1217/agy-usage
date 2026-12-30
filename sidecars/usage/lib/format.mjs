const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLOT_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ROLLING_ALIGN_MS = 60 * 1000;
const ROLLING_SPAN_MS = Object.freeze({
  '24h': 24 * HOUR_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
});
const VALID_USAGE_PERIODS = new Set(['today', 'week', 'month', '24h', '7d', '30d']);
const VALID_API_PERIODS = new Set(['current', 'today', 'week', 'month', '24h', '7d', '30d']);

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const dateFormatters = new Map();
const dateTimeFormatters = new Map();
const windowSlotCache = new Map();

/**
 * Validates that a conversation identifier is a canonical UUID string.
 */
export function isValidUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Rounds a floating-point number to a fixed number of decimal places.
 */
export function roundTo(value, decimals = 2) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Returns the host's local IANA timezone identifier.
 */
export function getLocalTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function getDateFormatter(timeZone) {
  let fmt = dateFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFormatters.set(timeZone, fmt);
  }
  return fmt;
}

function getDateTimeFormatter(timeZone) {
  let fmt = dateTimeFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    dateTimeFormatters.set(timeZone, fmt);
  }
  return fmt;
}

function localDateParts(ms, timeZone) {
  const isoDate = getDateFormatter(timeZone).format(ms);
  const [y, m, d] = isoDate.split('-').map(Number);
  return { year: y, month: m, day: d, isoDate };
}

function localDateTimeParts(ms, timeZone) {
  const parts = getDateTimeFormatter(timeZone).formatToParts(ms);
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
  }
  return { year, month, day, hour, minute, second };
}

function wallClockAsUtcMs(ms, timeZone) {
  const { year, month, day, hour, minute, second } = localDateTimeParts(ms, timeZone);
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/**
 * Resolves the UTC epoch millisecond for local `year-month-day 00:00:00.000` in `timeZone`.
 * Iterative offset refinements handle arbitrary offsets and DST transitions accurately.
 */
function localMidnightUtcMs(year, month, day, timeZone) {
  const targetUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  let guess = targetUtc;
  for (let i = 0; i < 3; i++) {
    const observed = wallClockAsUtcMs(guess, timeZone);
    const diff = observed - targetUtc;
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

function computeCalendarBounds(nowMs, timeZone) {
  const { year, month, day } = localDateParts(nowMs, timeZone);
  const todayStart = localMidnightUtcMs(year, month, day, timeZone);

  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const daysSinceMonday = (utcDay + 6) % 7;
  const mondayDate = new Date(Date.UTC(year, month - 1, day - daysSinceMonday));
  const weekStart = localMidnightUtcMs(
    mondayDate.getUTCFullYear(),
    mondayDate.getUTCMonth() + 1,
    mondayDate.getUTCDate(),
    timeZone
  );

  const monthStart = localMidnightUtcMs(year, month, 1, timeZone);
  return { today: todayStart, week: weekStart, month: monthStart };
}

/**
 * Returns the UTC epoch ms for the start of `today`, `week` (Monday 00:00), or `month` (1st 00:00)
 * in the specified timezone, using a 15-minute slot cache safe across DST boundaries.
 */
export function getCalendarWindowStart(period, nowMs = Date.now(), timeZone = getLocalTimeZone()) {
  const slot = Math.floor(nowMs / SLOT_MS);
  const cacheKey = `${timeZone}:${slot}`;
  let bounds = windowSlotCache.get(cacheKey);
  if (!bounds) {
    const slotStartMs = slot * SLOT_MS;
    const slotEndMs = slotStartMs + SLOT_MS - 1;
    const startDate = getDateFormatter(timeZone).format(slotStartMs);
    const endDate = getDateFormatter(timeZone).format(slotEndMs);
    if (startDate === endDate) {
      bounds = computeCalendarBounds(slotStartMs, timeZone);
      if (windowSlotCache.size > 64) {
        windowSlotCache.clear();
      }
      windowSlotCache.set(cacheKey, bounds);
    } else {
      bounds = computeCalendarBounds(nowMs, timeZone);
    }
  }
  return bounds[period] ?? bounds.today;
}

/**
 * Normalizes a requested global usage period (`today`/`week`/`month` or `24h`/`7d`/`30d`).
 */
export function normalizeUsagePeriod(period) {
  return typeof period === 'string' && VALID_USAGE_PERIODS.has(period) ? period : 'today';
}

/**
 * Normalizes an API period including `current` (`This Chat`).
 */
export function normalizeApiPeriod(period) {
  return typeof period === 'string' && VALID_API_PERIODS.has(period) ? period : 'current';
}

/**
 * Returns the UTC epoch ms start of a calendar or rolling usage window.
 * Rolling starts are floored to minute boundaries so 2-second polls reuse cached ETags within each minute.
 */
export function getUsageWindowStart(period, nowMs = Date.now(), timeZone = getLocalTimeZone()) {
  const normalized = normalizeUsagePeriod(period);
  const rollingSpan = ROLLING_SPAN_MS[normalized];
  if (rollingSpan) {
    const alignedNowMs = Math.floor(nowMs / ROLLING_ALIGN_MS) * ROLLING_ALIGN_MS;
    return alignedNowMs - rollingSpan;
  }
  return getCalendarWindowStart(normalized, nowMs, timeZone);
}

/**
 * Returns a cache-key token representing the current live bucket boundary so calendar series
 * advance their `isFuture` cutoff cleanly across hour/day boundaries even when idle.
 */
export function getSeriesBucketTick(period, nowMs = Date.now(), timeZone = getLocalTimeZone()) {
  const normalized = normalizeUsagePeriod(period);
  if (normalized === 'today') {
    const { year, month, day, hour } = localDateTimeParts(nowMs, timeZone);
    return `${year}-${month}-${day}T${hour}`;
  }
  if (normalized === 'week' || normalized === 'month') {
    return localDateParts(nowMs, timeZone).isoDate;
  }
  return String(Math.floor(nowMs / ROLLING_ALIGN_MS));
}

function findBucketByBounds(ts, bounds) {
  let lo = 0;
  let hi = bounds.length - 2;
  if (ts < bounds[0]) return 0;
  if (ts >= bounds[bounds.length - 1]) return hi;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ts < bounds[mid]) {
      hi = mid - 1;
    } else if (ts >= bounds[mid + 1]) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return Math.max(0, Math.min(bounds.length - 2, lo));
}

function addRecordToBucket(bucket, r) {
  const total = r.u + r.c + r.cw + r.o;
  bucket.totalTokens += total;
  bucket.requestCount += 1;
}

/**
 * Projects deduplicated in-window records into chronological time-series buckets for the Activity chart.
 * Uses precomputed local day/hour boundaries so 30-day aggregations run in < 1ms and remain DST-safe.
 */
export function buildTimeSeries(
  records,
  period,
  windowStartMs,
  nowMs = Date.now(),
  timeZone = getLocalTimeZone()
) {
  const normalized = normalizeUsagePeriod(period);
  const makeBucket = (label, isFuture = false) => ({
    label,
    totalTokens: 0,
    requestCount: 0,
    isFuture,
  });

  if (normalized === 'today') {
    const nowParts = localDateTimeParts(nowMs, timeZone);
    const nextDate = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + 1));
    const tomorrowStart = localMidnightUtcMs(
      nextDate.getUTCFullYear(),
      nextDate.getUTCMonth() + 1,
      nextDate.getUTCDate(),
      timeZone
    );
    const isStandardDay = tomorrowStart - windowStartMs === DAY_MS;

    const buckets = [];
    for (let h = 0; h < 24; h++) {
      buckets.push(makeBucket(`${String(h).padStart(2, '0')}:00`, h > nowParts.hour));
    }

    for (const r of records) {
      const h = isStandardDay
        ? Math.max(0, Math.min(23, Math.floor((r.ts - windowStartMs) / HOUR_MS)))
        : localDateTimeParts(r.ts, timeZone).hour;
      addRecordToBucket(buckets[h], r);
    }

    return {
      granularity: 'hour',
      subtitle: 'Today · Since 00:00',
      axis: ['00:00', '06:00', '12:00', '18:00', '23:00'],
      buckets,
    };
  }

  if (normalized === '24h') {
    const buckets = [];
    for (let i = 0; i < 24; i++) {
      const p = localDateTimeParts(windowStartMs + i * HOUR_MS, timeZone);
      buckets.push(makeBucket(`${String(p.hour).padStart(2, '0')}:00`, false));
    }
    for (const r of records) {
      const idx = Math.max(0, Math.min(23, Math.floor((r.ts - windowStartMs) / HOUR_MS)));
      addRecordToBucket(buckets[idx], r);
    }
    return {
      granularity: 'hour',
      subtitle: 'Past 24 hours',
      axis: [buckets[0].label, buckets[6].label, buckets[12].label, buckets[18].label, 'Now'],
      buckets,
    };
  }

  if (normalized === 'week') {
    const { year, month, day } = localDateParts(nowMs, timeZone);
    const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const todayIdx = (utcDay + 6) % 7;
    const mondayBase = Date.UTC(year, month - 1, day - todayIdx);

    const bounds = [];
    const buckets = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(mondayBase + i * DAY_MS);
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth() + 1;
      const dom = d.getUTCDate();
      bounds.push(localMidnightUtcMs(y, m, dom, timeZone));
      buckets.push(makeBucket(`${WEEKDAYS[i]}, ${SHORT_MONTHS[m - 1]} ${dom}`, i > todayIdx));
    }
    const endDate = new Date(mondayBase + 7 * DAY_MS);
    bounds.push(
      localMidnightUtcMs(
        endDate.getUTCFullYear(),
        endDate.getUTCMonth() + 1,
        endDate.getUTCDate(),
        timeZone
      )
    );

    for (const r of records) {
      const idx = findBucketByBounds(r.ts, bounds);
      addRecordToBucket(buckets[idx], r);
    }

    return {
      granularity: 'day',
      subtitle: 'This week · Mon 00:00 – Now',
      axis: WEEKDAYS.slice(),
      buckets,
    };
  }

  if (normalized === '7d') {
    const buckets = [];
    for (let i = 0; i < 7; i++) {
      const slotEnd = Math.min(nowMs, windowStartMs + (i + 1) * DAY_MS);
      const p = localDateParts(slotEnd, timeZone);
      buckets.push(makeBucket(`${SHORT_MONTHS[p.month - 1]} ${p.day}`, false));
    }
    for (const r of records) {
      const idx = Math.max(0, Math.min(6, Math.floor((r.ts - windowStartMs) / DAY_MS)));
      addRecordToBucket(buckets[idx], r);
    }
    return {
      granularity: 'day',
      subtitle: 'Past 7 days',
      axis: [buckets[0].label, buckets[2].label, buckets[4].label, buckets[6].label],
      buckets,
    };
  }

  if (normalized === 'month') {
    const { year, month, day } = localDateParts(nowMs, timeZone);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const monShort = SHORT_MONTHS[month - 1];
    const monFull = FULL_MONTHS[month - 1];

    const bounds = [];
    const buckets = [];
    for (let d = 1; d <= daysInMonth; d++) {
      bounds.push(localMidnightUtcMs(year, month, d, timeZone));
      buckets.push(makeBucket(`${monShort} ${d}`, d > day));
    }
    const nextMonth = new Date(Date.UTC(year, month, 1));
    bounds.push(
      localMidnightUtcMs(
        nextMonth.getUTCFullYear(),
        nextMonth.getUTCMonth() + 1,
        nextMonth.getUTCDate(),
        timeZone
      )
    );

    for (const r of records) {
      const idx = findBucketByBounds(r.ts, bounds);
      addRecordToBucket(buckets[idx], r);
    }

    return {
      granularity: 'day',
      subtitle: `${monFull} · ${monShort} 1 – Now`,
      axis: [
        buckets[0].label,
        buckets[Math.min(9, daysInMonth - 1)].label,
        buckets[Math.min(19, daysInMonth - 1)].label,
        buckets[daysInMonth - 1].label,
      ],
      buckets,
    };
  }

  // Rolling 30d
  const buckets = [];
  for (let i = 0; i < 30; i++) {
    const slotEnd = Math.min(nowMs, windowStartMs + (i + 1) * DAY_MS);
    const p = localDateParts(slotEnd, timeZone);
    buckets.push(makeBucket(`${SHORT_MONTHS[p.month - 1]} ${p.day}`, false));
  }
  for (const r of records) {
    const idx = Math.max(0, Math.min(29, Math.floor((r.ts - windowStartMs) / DAY_MS)));
    addRecordToBucket(buckets[idx], r);
  }
  return {
    granularity: 'day',
    subtitle: 'Past 30 days',
    axis: [buckets[0].label, buckets[9].label, buckets[19].label, buckets[29].label],
    buckets,
  };
}
