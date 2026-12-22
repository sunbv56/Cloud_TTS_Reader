import * as galaxy from './galaxy.js';
import * as ink from './ink.js';

const BASE = window.location.pathname.startsWith('/cosmos') ? '/cosmos' : '';

const ROOM_RE = /^[a-z0-9_-]{1,24}$/;
const STORAGE_ECO = 'altare:eco';
const STORAGE_FPS = 'altare:fps';
const MAX_TOASTS = 4;
const TOAST_MS = 4200;

const ROUTES = {
  '/galaxy': galaxy,
  '/ink': ink,
};

const stageEl = document.getElementById('stage');
const statusEl = document.getElementById('conn-status');
const statusLabelEl = document.getElementById('conn-label');
const onlineCountEl = document.getElementById('online-count');
const fallbackBadgeEl = document.getElementById('fallback-badge');
const toastRegionEl = document.getElementById('toast-region');
const btnFpsEl = document.getElementById('btn-fps');
const fpsLabelEl = document.getElementById('fps-label');
const btnEcoEl = document.getElementById('btn-eco');
const btnTestBeamEl = document.getElementById('btn-test-beam');
const navLinks = Array.from(document.querySelectorAll('[data-nav]'));

function getRoom() {
  const raw = new URLSearchParams(window.location.search).get('room') || '';
  const cleaned = raw.trim().toLowerCase();
  return ROOM_RE.test(cleaned) ? cleaned : 'default';
}

function readInitialEco() {
  try {
    const saved = window.localStorage.getItem(STORAGE_ECO);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    // ignore storage restrictions
  }
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function readInitialFps(ecoDefault) {
  try {
    const saved = window.localStorage.getItem(STORAGE_FPS);
    if (saved === '30' || saved === '60') return Number(saved);
  } catch {
    // ignore storage restrictions
  }
  return ecoDefault ? 30 : 60;
}

function normalizeRoute(pathname) {
  let raw = pathname || '/';
  if (BASE && raw.startsWith(BASE)) raw = raw.slice(BASE.length) || '/';
  if (!raw || raw === '/') return '/galaxy';
  const trimmed = raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
  return Object.prototype.hasOwnProperty.call(ROUTES, trimmed) ? trimmed : '/galaxy';
}

const room = getRoom();
let ecoMode = readInitialEco();
let targetFps = readInitialFps(ecoMode);
let connStatus = 'connecting';
let fallbackBadge = '';
let currentRoute = null;
let activeModule = null;
let novels = [];
let novelsFetchPromise = null;
let clientId = null;

// WebSocket state
let ws = null;
let wsAttempts = 0;
let wsTimer = null;
let wsShuttingDown = false;
let mockPending = false;

function applyEcoUi() {
  document.documentElement.classList.toggle('is-eco', ecoMode);
  if (btnEcoEl) {
    btnEcoEl.setAttribute('aria-pressed', ecoMode ? 'true' : 'false');
  }
}

function applyFpsUi() {
  if (fpsLabelEl) {
    fpsLabelEl.textContent = String(targetFps);
  }
  if (btnFpsEl) {
    btnFpsEl.setAttribute('aria-pressed', targetFps === 30 ? 'true' : 'false');
  }
}

function setStatus(next) {
  connStatus = next;
  if (statusEl) {
    statusEl.dataset.state = next;
  }
  if (statusLabelEl) {
    statusLabelEl.textContent = next;
  }
}

function setOnlineCount(value) {
  const n = Number(value);
  if (onlineCountEl && Number.isFinite(n) && n >= 0) {
    onlineCountEl.textContent = String(Math.floor(n));
  }
}

function setFallbackBadge(label) {
  const text = typeof label === 'string' ? label.trim().slice(0, 28) : '';
  fallbackBadge = text;
  if (!fallbackBadgeEl) return;
  if (text) {
    fallbackBadgeEl.textContent = text;
    fallbackBadgeEl.hidden = false;
  } else {
    fallbackBadgeEl.textContent = '';
    fallbackBadgeEl.hidden = true;
  }
}

function toast(text, kind = 'info') {
  if (!toastRegionEl) return;
  const message = typeof text === 'string' ? text.trim() : String(text ?? '');
  if (!message) return;

  while (toastRegionEl.children.length >= MAX_TOASTS) {
    toastRegionEl.firstElementChild?.remove();
  }

  const item = document.createElement('div');
  item.className = 'toast-item';
  item.dataset.kind =
    kind === 'beam' || kind === 'warn' || kind === 'error' ? kind : 'info';
  item.textContent = message.slice(0, 220);
  toastRegionEl.appendChild(item);

  window.setTimeout(() => {
    item.classList.add('is-leaving');
    window.setTimeout(() => {
      item.remove();
    }, 180);
  }, TOAST_MS);
}

function getNovels() {
  return novels.slice();
}

function upsertNovel(novel) {
  if (!novel || typeof novel !== 'object') return false;
  const key = novel.id || novel.bookId || novel.url;
  if (!key) return false;

  const idx = novels.findIndex(
    (item) => (item.id || item.bookId || item.url) === key
  );
  if (idx >= 0) {
    novels[idx] = { ...novels[idx], ...novel };
    return true;
  }
  novels.push(novel);
  return false;
}

async function fetchNovels() {
  if (novelsFetchPromise) return novelsFetchPromise;
  novelsFetchPromise = (async () => {
    try {
      const res = await fetch(`${BASE}/api/novels`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return getNovels();
      const data = await res.json();
      if (Array.isArray(data?.novels)) {
        novels = data.novels;
        activeModule?.setNovels?.(getNovels());
      }
    } catch {
      // silent retry on next explicit trigger
    } finally {
      novelsFetchPromise = null;
    }
    return getNovels();
  })();
  return novelsFetchPromise;
}

function send(obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(obj));
    return true;
  } catch {
    return false;
  }
}

async function triggerMockUpdate() {
  if (mockPending) return false;
  mockPending = true;
  if (btnTestBeamEl) btnTestBeamEl.disabled = true;

  try {
    const res = await fetch(`${BASE}/api/dev/mock-update`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
    });

    if (res.status === 404 || res.status === 403) {
      if (btnTestBeamEl) btnTestBeamEl.hidden = true;
      toast('Test Beam chỉ bật ở chế độ dev', 'warn');
      return false;
    }

    if (!res.ok) {
      toast('Không gửi được Test Beam', 'error');
      return false;
    }

    return true;
  } catch {
    toast('Lỗi kết nối khi gửi Test Beam', 'error');
    return false;
  } finally {
    mockPending = false;
    if (btnTestBeamEl) btnTestBeamEl.disabled = false;
  }
}

const ctx = {
  send,
  getStatus: () => connStatus,
  getClientId: () => clientId,
  isEco: () => ecoMode,
  getTargetFps: () => targetFps,
  apiBase: '',
  toast,
  getNovels,
  setFallbackBadge,
  triggerMockUpdate,
};

function updateNavActive(route) {
  for (const el of navLinks) {
    const target = el.dataset.route;
    if (!target) continue;
    const isActive = target === route;
    el.classList.toggle('is-active', isActive);
    if (isActive) {
      el.setAttribute('aria-current', 'page');
    } else {
      el.removeAttribute('aria-current');
    }
  }
}

function mountRoute(pathname, options = {}) {
  const route = normalizeRoute(pathname);
  if (route === currentRoute && activeModule) return;

  if (options.push) {
    const fullPath = `${BASE}${route}`;
    const nextUrl = `${fullPath}${window.location.search}`;
    if (window.location.pathname !== fullPath) {
      window.history.pushState({ route }, '', nextUrl);
    }
  }

  if (activeModule) {
    try {
      activeModule.unmount?.();
    } catch {
      // keep navigation resilient
    }
    activeModule = null;
  }

  setFallbackBadge('');
  if (stageEl) {
    stageEl.replaceChildren();
  }

  currentRoute = route;
  updateNavActive(route);

  const mod = ROUTES[route];
  if (mod && typeof mod.mount === 'function' && stageEl) {
    try {
      activeModule = mod.mount(stageEl, ctx) || null;
      if (novels.length > 0) {
        activeModule?.setNovels?.(getNovels());
      }
    } catch {
      setFallbackBadge('mount error');
      toast('Không thể khởi tạo màn hình', 'error');
    }
  }
}

function scheduleReconnect() {
  if (wsShuttingDown || wsTimer !== null) return;
  const exp = Math.min(wsAttempts, 6);
  const base = Math.min(30000, 1000 * 2 ** exp);
  const jitter = 0.75 + Math.random() * 0.5;
  const delay = Math.round(base * jitter);
  wsAttempts += 1;

  setStatus(wsAttempts === 1 && !navigator.onLine ? 'offline' : 'reconnecting');
  wsTimer = window.setTimeout(() => {
    wsTimer = null;
    connectWs();
  }, delay);
}

function handleWsMessage(msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'welcome' || msg.type === 'presence') {
    if (msg.type === 'welcome' && typeof msg.clientId === 'string') {
      clientId = msg.clientId;
    }
    if (msg.online !== undefined) {
      setOnlineCount(msg.online);
    }
  } else if (msg.type === 'novel:updated' && msg.novel) {
    const existed = upsertNovel(msg.novel);
    const title = msg.novel.title || msg.novel.name || 'Truyện mới';
    const count = Number(msg.novel.newChapters);
    const label =
      Number.isFinite(count) && count > 0
        ? `+${count} chương: ${title}`
        : `Cập nhật: ${title}`;
    toast(label, 'beam');
    if (!existed && !msg.novel.title) {
      fetchNovels();
    } else {
      activeModule?.setNovels?.(getNovels());
    }
  }

  activeModule?.onMessage?.(msg);
}

function connectWs() {
  if (wsShuttingDown) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${window.location.host}${BASE}/ws?room=${encodeURIComponent(room)}`;

  if (wsAttempts === 0) {
    setStatus('connecting');
  }

  try {
    ws = new WebSocket(url);
  } catch {
    scheduleReconnect();
    return;
  }

  ws.addEventListener('open', () => {
    wsAttempts = 0;
    setStatus('online');
  });

  ws.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      handleWsMessage(msg);
    } catch {
      // ignore malformed frames
    }
  });

  ws.addEventListener('close', () => {
    ws = null;
    clientId = null;
    if (!wsShuttingDown) {
      scheduleReconnect();
    }
  });

  ws.addEventListener('error', () => {
    // close handler performs backoff reconnect
  });
}

function bindEvents() {
  for (const el of navLinks) {
    el.addEventListener('click', (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = el.dataset.nav;
      if (!target) return;
      event.preventDefault();
      mountRoute(target, { push: true });
    });
  }

  window.addEventListener('popstate', () => {
    mountRoute(window.location.pathname, { push: false });
  });

  if (btnFpsEl) {
    btnFpsEl.addEventListener('click', () => {
      targetFps = targetFps === 60 ? 30 : 60;
      try {
        window.localStorage.setItem(STORAGE_FPS, String(targetFps));
      } catch {
        // ignore storage errors
      }
      applyFpsUi();
      activeModule?.onFpsChange?.(targetFps);
      toast(`Giới hạn khung hình: ${targetFps} FPS`, 'info');
    });
  }

  if (btnEcoEl) {
    btnEcoEl.addEventListener('click', () => {
      ecoMode = !ecoMode;
      try {
        window.localStorage.setItem(STORAGE_ECO, ecoMode ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      applyEcoUi();
      activeModule?.onEcoChange?.(ecoMode);
      toast(ecoMode ? 'Đã bật chế độ Eco' : 'Đã tắt chế độ Eco', 'info');
    });
  }

  if (btnTestBeamEl) {
    btnTestBeamEl.addEventListener('click', () => {
      triggerMockUpdate();
    });
  }

  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotionChange = (e) => {
      let hasSaved = false;
      try {
        hasSaved = window.localStorage.getItem(STORAGE_ECO) !== null;
      } catch {
        hasSaved = false;
      }
      if (hasSaved) return;
      ecoMode = Boolean(e.matches);
      applyEcoUi();
      activeModule?.onEcoChange?.(ecoMode);
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onMotionChange);
    }
  }

  window.addEventListener('offline', () => {
    setStatus('offline');
  });

  window.addEventListener('online', () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      if (wsTimer !== null) {
        window.clearTimeout(wsTimer);
        wsTimer = null;
      }
      wsAttempts = 0;
      connectWs();
    }
  });

  window.addEventListener('beforeunload', () => {
    wsShuttingDown = true;
    if (wsTimer !== null) {
      window.clearTimeout(wsTimer);
      wsTimer = null;
    }
    try {
      activeModule?.unmount?.();
    } catch {
      // ignore teardown errors
    }
    try {
      ws?.close();
    } catch {
      // ignore close errors
    }
  });
}

applyEcoUi();
applyFpsUi();
bindEvents();
fetchNovels();
mountRoute(window.location.pathname, { push: false });
connectWs();
