const MAX_CONSECUTIVE_ERRORS = 5;
const FETCH_TIMEOUT_MS = 8000;
const MIN_POLL_INTERVAL_MS = 60_000;
const CIRCUIT_BREAKER_PROBE_MS = 60 * 60 * 1000;

const HREF_RE = /href=["'](\/truyen\/([^/"']+)\/\d+\/([^/"']+)\/?)["']/i;
const TIME_RE = /<span>\s*(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{1,2}):(\d{1,2})\s*<\/span>/i;
const TITLE_RE = /Truyện\s*<b\s+class=["']cap["']>([^<]+)<\/b>\s*nguồn\s*([^\s<]+)\s*đã có\s*<b>(\d+)<\/b>\s*chương mới/i;

function decodeHtmlEntities(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function parseTimestamp(match) {
  if (!match) return null;
  const [, y, m, d, hh, mm, ss] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const hour = Number(hh);
  const minute = Number(mm);
  const second = Number(ss);
  if (
    !Number.isInteger(year) ||
    month < 1 || month > 12 ||
    day < 1 || day > 31 ||
    hour < 0 || hour > 23 ||
    minute < 0 || minute > 59 ||
    second < 0 || second > 59
  ) {
    return null;
  }
  return `${y}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}.000Z`;
}

export function parseNotificationsHtml(html, baseUrl) {
  const results = [];
  if (typeof html !== 'string' || !html.includes('noti')) {
    return { ok: false, items: [] };
  }

  const lower = html.toLowerCase();
  let cursor = 0;
  const maxAnchorLen = 4096;

  while (cursor < html.length) {
    const aStart = lower.indexOf('<a ', cursor);
    if (aStart === -1) break;
    const aClose = lower.indexOf('</a>', aStart);
    if (aClose === -1) break;
    cursor = aClose + 4;
    if (aClose - aStart > maxAnchorLen) continue;

    const openEnd = lower.indexOf('>', aStart);
    if (openEnd === -1 || openEnd > aClose) continue;

    const openTag = html.slice(aStart, openEnd + 1);
    const hrefMatch = HREF_RE.exec(openTag);
    if (!hrefMatch) continue;

    const innerHtml = html.slice(openEnd + 1, aClose);
    if (!innerHtml.toLowerCase().includes('noti')) continue;

    const [, relHref, hrefHost, bookId] = hrefMatch;
    const timeMatch = TIME_RE.exec(innerHtml);
    const isoTime = parseTimestamp(timeMatch);
    if (!isoTime) continue;

    const titleMatch = TITLE_RE.exec(innerHtml);
    if (!titleMatch) continue;

    const title = decodeHtmlEntities(titleMatch[1]).trim().slice(0, 200);
    const host = decodeHtmlEntities(titleMatch[2] || hrefHost || 'unknown')
      .trim()
      .toLowerCase()
      .slice(0, 32);
    if (!title || !host) continue;
    const newChapters = Math.min(9999, Math.max(1, Number.parseInt(titleMatch[3], 10) || 1));

    let fullUrl;
    try {
      const u = new URL(relHref, baseUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      fullUrl = u.toString();
    } catch {
      continue;
    }

    results.push({
      bookId: String(bookId).slice(0, 64),
      host,
      title,
      newChapters,
      url: fullUrl,
      lastUpdatedAt: isoTime,
      dedupKey: `${host}|${bookId}|${isoTime}`,
    });
  }

  return { ok: true, items: results };
}

export class StvPoller {
  constructor({ baseUrl, accessCookie, intervalMs, store, onUpdate }) {
    this.baseUrl = (baseUrl || 'https://sangtacviet.com').replace(/\/+$/, '');
    this.accessCookie = accessCookie || '';
    this.intervalMs = Math.max(MIN_POLL_INTERVAL_MS, Number(intervalMs) || 600_000);
    this.store = store;
    this.onUpdate = onUpdate;

    this.enabled = Boolean(this.accessCookie);
    this.status = this.enabled ? 'idle' : 'disabled';
    this.lastOkAt = null;
    this.consecutiveErrors = 0;
    this._timer = null;
    this._stopped = false;
  }

  start() {
    if (!this.enabled) return;
    this._stopped = false;
    this._scheduleNext(5_000);
  }

  stop() {
    this._stopped = true;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this.enabled) {
      this.status = 'stopped';
    }
  }

  getStatus() {
    return {
      enabled: this.enabled,
      status: this.status,
      lastOkAt: this.lastOkAt,
      consecutiveErrors: this.consecutiveErrors,
    };
  }

  _scheduleNext(delayMs) {
    if (this._stopped) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this.pollOnce();
    }, delayMs);
    this._timer.unref?.();
  }

  _recordError(reason) {
    this.consecutiveErrors += 1;
    console.warn(`[stvPoller] error #${this.consecutiveErrors}: ${reason}`);
    if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      this.status = 'paused';
      // Circuit breaker: schedule slow half-open probe instead of stopping permanently.
      this._scheduleNext(CIRCUIT_BREAKER_PROBE_MS);
      return;
    }
    this.status = 'backoff';
    const backoffMs = Math.min(
      this.intervalMs * Math.pow(2, this.consecutiveErrors),
      60 * 60 * 1000
    );
    this._scheduleNext(backoffMs);
  }

  async pollOnce() {
    if (!this.enabled || this._stopped) return;
    this.status = 'polling';
    try {
      const endpoint = `${this.baseUrl}/io/user/notification`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          cookie: `access=${this.accessCookie}`,
          'user-agent': 'altare-cosmos/1.0',
          accept: 'text/html,*/*',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (res.status >= 300 && res.status < 400) {
        this._recordError(`unexpected redirect (${res.status})`);
        return;
      }
      if (!res.ok) {
        this._recordError(`HTTP ${res.status}`);
        return;
      }

      const html = await res.text();
      if (!html.includes('div') || !html.includes('noti')) {
        this._recordError('missing div.noti in response');
        return;
      }

      const parsed = parseNotificationsHtml(html, this.baseUrl);
      if (!parsed.ok) {
        this._recordError('failed to parse notification markup');
        return;
      }

      this.consecutiveErrors = 0;
      this.lastOkAt = new Date().toISOString();
      this.status = 'ok';

      for (const item of parsed.items) {
        if (this.store.hasSeen(item.dedupKey)) continue;
        this.store.markSeen(item.dedupKey);
        const { novel } = this.store.upsertNovelUpdate({
          id: `${item.host}:${item.bookId}`,
          bookId: item.bookId,
          title: item.title,
          host: item.host,
          newChapters: item.newChapters,
          url: item.url,
          lastUpdatedAt: item.lastUpdatedAt,
        });
        this.onUpdate?.(novel);
      }

      this._scheduleNext(this.intervalMs);
    } catch (err) {
      const name = err?.name || 'Error';
      this._recordError(name);
    }
  }
}
