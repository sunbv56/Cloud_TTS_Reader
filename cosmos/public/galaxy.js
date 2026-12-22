import * as THREE from './vendor/three/build/three.module.js';
import { OrbitControls } from './vendor/three/examples/jsm/controls/OrbitControls.js';
import { gsap } from './vendor/gsap/index.js';

const HOST_PALETTES = {
  fanqie: {
    base: 0x2ca9c9,
    mid: 0x73e6f7,
    deep: 0x0c3852,
    atmo: 0x52dcff,
    ring: 0x80e8f8,
    accent: 0x52d4ec,
  },
  qidian: {
    base: 0x6258d8,
    mid: 0xaba0ff,
    deep: 0x201850,
    atmo: 0x8e83ff,
    ring: 0xb6a9ff,
    accent: 0x8e83ff,
  },
  faloo: {
    base: 0xcc8730,
    mid: 0xf7ce78,
    deep: 0x472609,
    atmo: 0xf4b04e,
    ring: 0xf5cf82,
    accent: 0xf2b55a,
  },
  default: {
    base: 0x2ba882,
    mid: 0x72f0c6,
    deep: 0x0c3d32,
    atmo: 0x57e8b9,
    ring: 0x8df2d2,
    accent: 0x5de0b2,
  },
};

const BEAM_COLOR_CORE = 0xfff3cc;
const BEAM_COLOR_OUTER = 0xf4a942;

const DEFAULT_CAM_POS = new THREE.Vector3(0, 26, 52);
const DEFAULT_TARGET = new THREE.Vector3(0, 0, 0);
const MAX_STARS_NORMAL = 1400;
const MAX_STARS_ECO = 520;
const DRAG_THRESHOLD_PX = 6;
const STYLE_ATTR = 'data-galaxy-styles';
const DESKTOP_DRAWER_BP = 900;

function sanitizeUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function getNovelKey(novel) {
  if (!novel || typeof novel !== 'object') return null;
  const raw = novel.id || novel.bookId || novel.url || novel.title;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function normalizeHost(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 'khác';
  return raw.trim().toLowerCase().slice(0, 24);
}

function getHostPalette(host) {
  const key = normalizeHost(host);
  return HOST_PALETTES[key] ?? HOST_PALETTES.default;
}

function getHostTokenKey(host) {
  const key = normalizeHost(host);
  return key === 'fanqie' || key === 'qidian' || key === 'faloo' ? key : 'other';
}

function formatUpdatedAt(iso) {
  if (typeof iso !== 'string' || !iso.trim()) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Vừa cập nhật';
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} giờ trước`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} ngày trước`;
}

function formatCompactNumber(num) {
  const n = Number(num);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 10000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return Math.floor(n).toLocaleString('vi-VN');
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;

function getRecentNewChapters(novel) {
  const nc = Number(novel?.newChapters);
  if (!Number.isFinite(nc) || nc <= 0) return 0;
  const ts = Date.parse(novel?.lastUpdatedAt || '');
  if (!Number.isFinite(ts)) return 0;
  const age = Date.now() - ts;
  return age >= -60000 && age <= RECENT_WINDOW_MS ? Math.floor(nc) : 0;
}

function sortNovels(list) {
  return list.slice().sort((a, b) => {
    const na = getRecentNewChapters(a);
    const nb = getRecentNewChapters(b);
    if (nb !== na) return nb - na;
    const ca = Number(a?.chapters) || 0;
    const cb = Number(b?.chapters) || 0;
    if (cb !== ca) return cb - ca;
    const ta = String(a?.title || a?.name || '');
    const tb = String(b?.title || b?.name || '');
    return ta.localeCompare(tb, 'vi');
  });
}

function computeTelemetry(novels) {
  let totalChapters = 0;
  let totalNew = 0;
  let maxChapters = 0;
  const hosts = new Set();

  for (const n of novels) {
    const ch = Number(n?.chapters);
    if (Number.isFinite(ch) && ch > 0) {
      totalChapters += Math.floor(ch);
      if (ch > maxChapters) maxChapters = Math.floor(ch);
    }
    const nc = getRecentNewChapters(n);
    if (nc > 0) totalNew += nc;
    hosts.add(normalizeHost(n?.host));
  }

  return {
    totalNovels: novels.length,
    totalChapters,
    totalNew,
    maxChapters,
    activeHosts: hosts.size,
  };
}

function injectStyles() {
  if (document.querySelector(`style[${STYLE_ATTR}]`)) return null;
  const style = document.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = `
.gx-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
}

.gx-canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: grab;
}

.gx-canvas:active {
  cursor: grabbing;
}

.gx-canvas.is-hovering {
  cursor: pointer;
}

/* Shared host color dots using strictly :root tokens */
.gx-host-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-pill);
  flex-shrink: 0;
}

.gx-host-dot[data-host="fanqie"] { background: var(--color-accent-strong); }
.gx-host-dot[data-host="qidian"] { background: var(--color-indigo); }
.gx-host-dot[data-host="faloo"] { background: var(--color-beam); }
.gx-host-dot[data-host="other"] { background: var(--color-status-online); }

/* Left collapsible Observatory catalog drawer */
.gx-drawer {
  position: fixed;
  top: calc(max(var(--space-3), env(safe-area-inset-top)) + 52px);
  left: max(var(--space-3), env(safe-area-inset-left));
  bottom: calc(max(var(--space-4), env(safe-area-inset-bottom)) + 64px);
  z-index: var(--z-overlay);
  width: 288px;
  max-width: calc(100vw - 24px);
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transform: translateX(0);
  opacity: 1;
  pointer-events: auto;
  transition: transform var(--dur-med) var(--ease-out),
    opacity var(--dur-med) var(--ease-out);
}

.gx-drawer.is-collapsed {
  transform: translateX(calc(-100% - 20px));
  opacity: 0;
  pointer-events: none;
}

.gx-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--color-glass-border);
  flex-shrink: 0;
}

.gx-drawer-title-group {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.gx-drawer-title {
  font-size: 13px;
  font-weight: 600;
  font-style: normal;
  color: var(--color-ink);
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.gx-drawer-count {
  padding: 2px 7px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  border: 1px solid var(--color-glass-border);
  color: var(--color-accent-strong);
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* Telemetry strip */
.gx-telemetry {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--color-glass-border);
  flex-shrink: 0;
}

.gx-telemetry-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 6px 4px;
  border-radius: var(--radius-xs);
  background: var(--color-paper-deep);
  border: 1px solid var(--color-glass-border);
}

.gx-telemetry-val {
  font-family: var(--font-mono);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.gx-telemetry-val.is-beam {
  color: var(--color-beam-strong);
}

.gx-telemetry-lbl {
  font-size: 9.5px;
  color: var(--color-ink-subtle);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.gx-drawer-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overscroll-behavior: contain;
}

.gx-drawer-row {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-ink-muted);
  text-align: left;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.gx-drawer-row:hover {
  background: var(--color-glass-hover);
  color: var(--color-ink);
}

.gx-drawer-row.is-selected {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
  color: var(--color-ink);
}

.gx-drawer-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.gx-drawer-row-title {
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--color-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gx-drawer-row-sub {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-ink-subtle);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.gx-drawer-row-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.gx-new-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--color-beam);
  box-shadow: var(--shadow-glow-beam);
  flex-shrink: 0;
}

html.is-eco .gx-new-dot {
  box-shadow: none;
}

.gx-drawer-new-pill {
  padding: 2px 6px;
  border-radius: var(--radius-pill);
  background: var(--color-beam-soft);
  border: 1px solid var(--color-beam);
  color: var(--color-beam-strong);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.gx-drawer-ch {
  color: var(--color-ink-subtle);
  font-size: 10.5px;
  white-space: nowrap;
}

.gx-drawer-empty {
  padding: 20px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--color-ink-subtle);
}

/* Top-right search, filter & camera toolbar panel */
.gx-controls {
  position: fixed;
  top: max(var(--space-3), env(safe-area-inset-top));
  right: max(var(--space-3), env(safe-area-inset-right));
  z-index: var(--z-overlay);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-2);
  max-width: min(326px, calc(100vw - 24px));
  pointer-events: none;
}

.gx-controls-toggle {
  display: none;
  pointer-events: auto;
  appearance: none;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-glass-border);
  background: var(--color-glass);
  color: var(--color-ink);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: var(--shadow-glass);
  -webkit-backdrop-filter: blur(var(--blur-glass-sm)) saturate(140%);
  backdrop-filter: blur(var(--blur-glass-sm)) saturate(140%);
}

html.is-eco .gx-controls-toggle {
  background: var(--color-glass-strong);
  box-shadow: var(--shadow-glass-eco);
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.gx-controls-body {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 304px;
  max-width: 100%;
  padding: 10px;
  border-radius: var(--radius-md);
}

.gx-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
}

.gx-search-input {
  width: 100%;
  min-height: 34px;
  padding: 0 30px 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-glass-border);
  background: var(--color-paper-deep);
  color: var(--color-ink);
  font-size: 12.5px;
  line-height: 1;
  transition: border-color var(--dur-fast) var(--ease-out);
}

.gx-search-input::placeholder {
  color: var(--color-ink-subtle);
}

.gx-search-input:focus {
  border-color: var(--color-accent);
  outline: none;
}

.gx-search-clear {
  position: absolute;
  right: 6px;
  appearance: none;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-ink-muted);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.gx-search-clear:hover {
  color: var(--color-ink);
  background: var(--color-glass-hover);
}

.gx-search-clear[hidden] {
  display: none;
}

.gx-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.gx-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 27px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-glass-border);
  background: var(--color-glass);
  color: var(--color-ink-muted);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out);
}

.gx-chip:hover {
  color: var(--color-ink);
  background: var(--color-glass-hover);
}

.gx-chip.is-active {
  color: var(--color-ink);
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
}

.gx-toolbar-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 6px;
  border-top: 1px solid var(--color-glass-border);
}

.gx-tool-pill {
  appearance: none;
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 8px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-glass-border);
  background: var(--color-paper-deep);
  color: var(--color-ink-muted);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out);
}

.gx-tool-pill:hover {
  color: var(--color-ink);
  background: var(--color-glass-hover);
}

.gx-tool-pill[aria-pressed="true"],
.gx-tool-pill.is-active {
  color: var(--color-accent-strong);
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
}

.gx-meta-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--color-ink-subtle);
  padding: 0 2px;
  font-variant-numeric: tabular-nums;
}

/* Floating hover label */
.gx-hover-label {
  position: fixed;
  top: 0;
  left: 0;
  z-index: var(--z-overlay);
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 11px;
  border-radius: var(--radius-pill);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-ink);
  white-space: nowrap;
  max-width: 280px;
  overflow: hidden;
  transform: translate(-50%, -140%);
  opacity: 0;
  transition: opacity 120ms var(--ease-out);
}

.gx-hover-label.is-visible {
  opacity: 1;
}

.gx-hover-title {
  overflow: hidden;
  text-overflow: ellipsis;
}

.gx-hover-meta {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-beam-strong);
  flex-shrink: 0;
}

/* Selected novel Liquid Glass detail card (bottom-right on desktop, never collides with left drawer) */
.gx-detail-card {
  position: fixed;
  right: max(var(--space-3), env(safe-area-inset-right));
  bottom: calc(max(var(--space-4), env(safe-area-inset-bottom)) + 64px);
  z-index: var(--z-overlay);
  width: min(352px, calc(100vw - 24px));
  max-height: calc(100vh - 180px);
  overflow-y: auto;
  padding: var(--space-4);
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  gap: 10px;
  opacity: 0;
  transform: translateY(10px) scale(0.98);
  pointer-events: none;
  transition: opacity var(--dur-med) var(--ease-out),
    transform var(--dur-med) var(--ease-out);
}

.gx-detail-card.is-open {
  opacity: 1;
  transform: translateY(0) scale(1);
  pointer-events: auto;
}

.gx-detail-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.gx-detail-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.gx-badge-host {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  border: 1px solid var(--color-glass-border-strong);
  color: var(--color-ink);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.gx-badge-new {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: var(--radius-pill);
  background: var(--color-beam-soft);
  border: 1px solid var(--color-beam);
  color: var(--color-beam-strong);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.gx-close-btn {
  appearance: none;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-glass-border);
  background: transparent;
  color: var(--color-ink-muted);
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.gx-close-btn:hover {
  color: var(--color-ink);
  background: var(--color-glass-hover);
}

.gx-detail-title {
  font-size: 15.5px;
  font-weight: 600;
  font-style: normal;
  line-height: 1.35;
  color: var(--color-ink);
  letter-spacing: -0.01em;
}

.gx-detail-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--color-ink-muted);
  font-variant-numeric: tabular-nums;
}

.gx-share-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.gx-share-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--color-ink-subtle);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.gx-share-track {
  width: 100%;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--color-paper-deep);
  border: 1px solid var(--color-glass-border);
  overflow: hidden;
}

.gx-share-fill {
  height: 100%;
  width: 0%;
  border-radius: var(--radius-pill);
  background: linear-gradient(90deg, var(--color-indigo), var(--color-accent-strong));
  transition: width var(--dur-med) var(--ease-out);
}

.gx-share-fill.is-beam {
  background: linear-gradient(90deg, var(--color-accent), var(--color-beam-strong));
}

.gx-detail-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.gx-tag {
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-paper-deep);
  border: 1px solid var(--color-glass-border);
  color: var(--color-ink-muted);
  font-size: 11px;
  white-space: nowrap;
}

.gx-detail-nav {
  display: flex;
  align-items: center;
  gap: 6px;
}

.gx-nav-btn {
  appearance: none;
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-glass-border);
  background: var(--color-paper-deep);
  color: var(--color-ink-muted);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out);
}

.gx-nav-btn:hover:not(:disabled) {
  color: var(--color-ink);
  background: var(--color-glass-hover);
  border-color: var(--color-glass-border-strong);
}

.gx-nav-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.gx-detail-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gx-link-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  border: 1px solid var(--color-accent);
  color: var(--color-ink);
  text-decoration: none;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out);
}

.gx-link-btn:hover {
  background: var(--color-glass-active);
  box-shadow: var(--shadow-glow-accent);
}

html.is-eco .gx-link-btn:hover {
  box-shadow: none;
}

.gx-reset-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-glass-border);
  background: transparent;
  color: var(--color-ink-muted);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.gx-reset-btn:hover {
  color: var(--color-ink);
  background: var(--color-glass-hover);
}

/* 2D HTML Fallback when WebGL fails */
.gx-fallback {
  position: relative;
  width: 100%;
  height: 100%;
  overflow-y: auto;
  padding: 72px 16px 96px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
}

.gx-fallback-header {
  width: 100%;
  max-width: 780px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: var(--space-4);
  border-radius: var(--radius-md);
}

.gx-fallback-title {
  font-size: 15px;
  font-weight: 600;
  font-style: normal;
  color: var(--color-ink);
}

.gx-fallback-list {
  width: 100%;
  max-width: 780px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
}

.gx-fallback-item {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

@media (max-width: 899px) {
  .gx-drawer {
    left: 12px;
    right: 12px;
    width: auto;
    bottom: auto;
    max-height: 56vh;
    transform: translateY(-12px);
  }

  .gx-drawer.is-collapsed {
    transform: translateY(-18px);
  }
}

@media (max-width: 768px) {
  .gx-controls-toggle {
    display: inline-flex;
  }

  .gx-controls-body {
    display: none;
    width: min(296px, calc(100vw - 24px));
  }

  .gx-controls.is-open .gx-controls-body {
    display: flex;
  }

  .gx-detail-card {
    left: 12px;
    right: 12px;
    width: auto;
    bottom: calc(max(var(--space-3), env(safe-area-inset-bottom)) + 58px);
    max-height: 50vh;
  }
}

@media (max-width: 480px) {
  .gx-detail-card {
    padding: 12px 14px;
    gap: 8px;
  }

  .gx-detail-title {
    font-size: 14.5px;
  }

  .gx-telemetry {
    gap: 4px;
    padding: 8px 10px;
  }

  .gx-toolbar-row {
    flex-wrap: nowrap;
    gap: 4px;
  }

  .gx-tool-pill {
    font-size: 10.5px;
    padding: 0 6px;
  }
}

@media (max-width: 359px) {
  .gx-controls-body {
    padding: 8px;
  }

  .gx-detail-actions {
    gap: 6px;
  }

  .gx-link-btn {
    padding: 0 10px;
    font-size: 11.5px;
  }

  .gx-reset-btn {
    padding: 0 9px;
    font-size: 11px;
  }
}
`;
  document.head.appendChild(style);
  return style;
}

function createGlowTexture() {
  const size = 192;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const c = canvas.getContext('2d');
  if (c) {
    const half = size / 2;
    const grad = c.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.14, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.35, 'rgba(205, 232, 255, 0.34)');
    grad.addColorStop(0.68, 'rgba(150, 195, 255, 0.09)');
    grad.addColorStop(1.0, 'rgba(120, 165, 255, 0.0)');
    c.fillStyle = grad;
    c.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

const NOISE_GLSL = `
  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    float nxy0 = mix(nx00, nx10, f.y);
    float nxy1 = mix(nx01, nx11, f.y);
    return mix(nxy0, nxy1, f.z);
  }

  float fbm(vec3 p, float ecoFlag) {
    float val = 0.0;
    float amp = 0.5;
    vec3 q = p;
    for (int i = 0; i < 4; i++) {
      if (ecoFlag > 0.5 && i == 3) break;
      val += amp * vnoise(q);
      q = q * 2.06 + vec3(17.1, 31.7, 11.3);
      amp *= 0.5;
    }
    return val;
  }
`;

function createNebulaMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uEco: { value: 0 },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uEco;
      varying vec3 vWorldDir;
      ${NOISE_GLSL}

      void main() {
        vec3 d = normalize(vWorldDir);
        float plane = exp(-abs(d.y + 0.08 * sin(d.x * 2.4)) * 3.4);
        float n1 = fbm(d * 2.6 + vec3(uTime * 0.008, 0.0, 0.0), uEco);
        float n2 = fbm(d * 4.4 + vec3(3.1, -1.7, uTime * 0.006), uEco);
        float dust = smoothstep(0.32, 0.78, n1 * 0.7 + n2 * 0.45);
        float lane = smoothstep(0.45, 0.85, n2);

        vec3 base = vec3(0.012, 0.016, 0.036);
        vec3 deepIndigo = vec3(0.055, 0.042, 0.14) * dust * (0.4 + 0.6 * plane);
        vec3 cyanNeb = vec3(0.035, 0.13, 0.22) * lane * plane;
        vec3 goldDust = vec3(0.14, 0.082, 0.028) * pow(plane, 2.8) * smoothstep(0.5, 0.9, n1 * n2 * 1.9);
        vec3 rift = vec3(0.01, 0.012, 0.024) * smoothstep(0.52, 0.74, abs(d.y) * 0.0 + n2) * plane * 0.55;

        float ecoScale = mix(1.0, 0.68, uEco);
        vec3 col = base + (deepIndigo + cyanNeb + goldDust - rift) * ecoScale;
        col = max(col, vec3(0.008, 0.011, 0.026));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createCoreStarMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uEco: { value: 0 },
    },
    vertexShader: `
      varying vec3 vNormalWorld;
      varying vec3 vLocalPos;
      varying vec3 vViewDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vLocalPos = normalize(position);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uEco;
      varying vec3 vNormalWorld;
      varying vec3 vLocalPos;
      varying vec3 vViewDir;
      ${NOISE_GLSL}

      void main() {
        float gran = fbm(vLocalPos * 4.2 + vec3(uTime * 0.18, -uTime * 0.11, uTime * 0.09), uEco);
        float flare = fbm(vLocalPos * 7.8 - vec3(0.0, uTime * 0.24, uTime * 0.16), uEco);
        float ndv = clamp(dot(normalize(vNormalWorld), normalize(vViewDir)), 0.0, 1.0);
        float rim = pow(1.0 - ndv, 2.2);

        vec3 hotCore = vec3(1.0, 0.96, 0.84);
        vec3 warmGold = vec3(0.98, 0.72, 0.34);
        vec3 cyanEdge = vec3(0.42, 0.84, 1.0);

        vec3 col = mix(warmGold, hotCore, smoothstep(0.28, 0.78, gran * 0.8 + flare * 0.3 + ndv * 0.35));
        col = mix(col, cyanEdge, rim * 0.72);
        col += hotCore * pow(ndv, 3.0) * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createSpiralDiskMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uEco: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uEco;
      varying vec2 vUv;
      ${NOISE_GLSL}

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;

        float angle = atan(p.y, p.x);
        float swirl = angle + r * 5.2 - uTime * 0.065;
        vec3 np = vec3(cos(swirl) * r * 3.4, sin(swirl) * r * 3.4, r * 2.0 + uTime * 0.02);
        float n = fbm(np, uEco);

        float arms3 = 0.5 + 0.5 * cos(swirl * 3.0 + (n - 0.5) * 2.4);
        float armMask = pow(clamp(arms3, 0.0, 1.0), 2.1);
        float radialFade = smoothstep(1.0, 0.16, r) * smoothstep(0.03, 0.14, r);
        float coreBulge = exp(-r * r * 11.5);

        vec3 coreGold = vec3(1.0, 0.80, 0.44);
        vec3 innerBlue = vec3(0.24, 0.62, 0.96);
        vec3 outerViolet = vec3(0.42, 0.30, 0.82);

        vec3 armCol = mix(innerBlue, outerViolet, smoothstep(0.2, 0.85, r));
        armCol = mix(armCol, coreGold, smoothstep(0.58, 0.95, armMask * (1.0 - r * 0.55) * n * 1.6));

        float density = armMask * radialFade * (0.35 + 0.85 * n);
        float alpha = clamp((density * 0.34 + coreBulge * 0.58) * mix(1.0, 0.62, uEco), 0.0, 0.88);
        vec3 col = mix(armCol, coreGold, coreBulge * 0.85);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function createAstrolabeGroup() {
  const group = new THREE.Group();
  const materials = [];
  const geometries = [];

  const radii = [11.5, 20.5, 29.5, 38.5];
  radii.forEach((radius, idx) => {
    const segs = 128;
    const pts = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: idx % 2 === 0 ? 0x62cfff : 0x7f78e8,
      transparent: true,
      opacity: idx === 1 || idx === 2 ? 0.14 : 0.09,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const loop = new THREE.LineLoop(geo, mat);
    loop.position.y = -0.78;
    group.add(loop);
    geometries.push(geo);
    materials.push(mat);
  });

  // Tick marks on outer ecliptic rings
  const tickPts = [];
  for (let deg = 0; deg < 360; deg += 10) {
    const a = (deg * Math.PI) / 180;
    const isMajor = deg % 30 === 0;
    const rOuter = 38.5;
    const rInner = isMajor ? 36.8 : 37.8;
    tickPts.push(
      new THREE.Vector3(Math.cos(a) * rInner, -0.78, Math.sin(a) * rInner),
      new THREE.Vector3(Math.cos(a) * rOuter, -0.78, Math.sin(a) * rOuter)
    );
    if (deg % 90 === 0) {
      tickPts.push(
        new THREE.Vector3(Math.cos(a) * 11.5, -0.78, Math.sin(a) * 11.5),
        new THREE.Vector3(Math.cos(a) * 38.5, -0.78, Math.sin(a) * 38.5)
      );
    }
  }
  const tickGeo = new THREE.BufferGeometry().setFromPoints(tickPts);
  const tickMat = new THREE.LineBasicMaterial({
    color: 0x7adfff,
    transparent: true,
    opacity: 0.14,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  group.add(new THREE.LineSegments(tickGeo, tickMat));
  geometries.push(tickGeo);
  materials.push(tickMat);

  return { group, geometries, materials };
}

function createStarfield(maxCount) {
  const starGeo = new THREE.OctahedronGeometry(0.16, 0);
  const phases = new Float32Array(maxCount);
  const colors = new Float32Array(maxCount * 3);

  const palette = [
    new THREE.Color(0x9bd2ff), // cool blue giant
    new THREE.Color(0xeef6ff), // crisp white
    new THREE.Color(0xd2c4ff), // pale violet
    new THREE.Color(0xffe6ba), // warm gold
    new THREE.Color(0xffc996), // amber dwarf
  ];

  const dummy = new THREE.Object3D();
  const starMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.92 },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aPhase;
      uniform float uTime;
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        vColor = aColor;
        float tw = 0.62 + 0.38 * sin(uTime * (1.2 + fract(aPhase) * 1.8) + aPhase * 6.28318);
        vTwinkle = tw;
        vec3 scaled = position * (0.85 + 0.35 * tw);
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(scaled, 1.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        gl_FragColor = vec4(vColor * (0.85 + 0.5 * vTwinkle), uOpacity * vTwinkle);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(starGeo, starMat, maxCount);

  for (let i = 0; i < maxCount; i += 1) {
    const r = 40 + Math.random() * 155;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    dummy.position.set(
      r * Math.sin(phi) * Math.cos(theta),
      r * Math.cos(phi) * 0.72,
      r * Math.sin(phi) * Math.sin(theta)
    );
    const bright = Math.random() > 0.92;
    const s = bright ? 1.2 + Math.random() * 0.95 : 0.38 + Math.random() * 0.85;
    dummy.scale.setScalar(s);
    dummy.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);

    const c = palette[Math.floor(Math.random() * palette.length)];
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
    phases[i] = Math.random() * 10.0;
  }

  starGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 3));
  starGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, starGeo, starMat };
}

function createPlanetMaterial(palette, seed, hasNew) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      uTime: { value: 0 },
      uSeed: { value: seed },
      uHasNew: { value: hasNew ? 1.0 : 0.0 },
      uEco: { value: 0.0 },
      uOpacity: { value: 1.0 },
      uHover: { value: 0.0 },
      uColorDeep: { value: new THREE.Color(palette.deep) },
      uColorBase: { value: new THREE.Color(palette.base) },
      uColorMid: { value: new THREE.Color(palette.mid) },
      uColorAtmo: { value: new THREE.Color(palette.atmo) },
      uColorVein: { value: new THREE.Color(0xffbe55) },
    },
    vertexShader: `
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vViewDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vLocalPos = normalize(position);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uSeed;
      uniform float uHasNew;
      uniform float uEco;
      uniform float uOpacity;
      uniform float uHover;
      uniform vec3 uColorDeep;
      uniform vec3 uColorBase;
      uniform vec3 uColorMid;
      uniform vec3 uColorAtmo;
      uniform vec3 uColorVein;

      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vViewDir;
      ${NOISE_GLSL}

      void main() {
        vec3 N = normalize(vNormalWorld);
        vec3 V = normalize(vViewDir);
        vec3 L = normalize(-vWorldPos + vec3(0.0, 2.5, 0.0));

        float drift = uTime * (0.045 + uSeed * 0.025);
        vec3 p = vLocalPos * 2.4 + vec3(uSeed * 13.7, uSeed * 5.3, drift);
        float turb = fbm(p, uEco);
        float fine = fbm(p * 2.5 + vec3(turb * 1.8, -drift * 0.5, 4.2), uEco);

        float lat = vLocalPos.y + (turb - 0.5) * 0.34;
        float band = 0.5 + 0.5 * sin(lat * (10.5 + uSeed * 4.5) + fine * 2.6);
        float polar = smoothstep(0.66, 0.96, abs(vLocalPos.y) + (fine - 0.5) * 0.14);

        vec3 albedo = mix(uColorDeep, uColorBase, smoothstep(0.18, 0.72, band * 0.7 + turb * 0.38));
        albedo = mix(albedo, uColorMid, smoothstep(0.58, 0.95, fine * 0.65 + band * 0.45) * 0.72);
        albedo = mix(albedo, mix(uColorMid, vec3(0.92, 0.96, 1.0), 0.42), polar * 0.48);

        // Day/night terminator shading from galactic core
        float ndl = dot(N, L);
        float day = smoothstep(-0.18, 0.55, ndl);
        float twilight = exp(-pow((ndl + 0.04) * 5.5, 2.0));

        // Ambient indigo bounce on night side so sphere reads clearly
        vec3 nightFill = mix(uColorDeep * 0.42, vec3(0.04, 0.06, 0.14), 0.48);
        vec3 lit = albedo * mix(nightFill, vec3(1.12, 1.08, 1.02), day);
        lit += mix(uColorAtmo, vec3(1.0, 0.78, 0.52), 0.35) * twilight * 0.22;

        // Subtle atmospheric specular highlight on lit side
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 28.0) * smoothstep(0.0, 0.4, ndl);
        lit += mix(uColorMid, vec3(1.0), 0.4) * spec * 0.28;

        // Fresnel inner edge scatter
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndv, 2.8);
        lit += uColorAtmo * fresnel * (0.35 + 0.45 * day + 0.25 * uHover);

        // Emissive spirit / city veins on nodes with newChapters > 0
        if (uHasNew > 0.5) {
          float ridge = 1.0 - abs(fbm(vLocalPos * 5.6 + vec3(uSeed * 7.1, 0.0, uSeed * 3.9), uEco) * 2.0 - 1.0);
          float veinMask = smoothstep(0.84, 0.96, ridge);
          float pulse = 0.72 + 0.28 * sin(uTime * 2.6 + uSeed * 12.0);
          float nightBoost = mix(0.45, 1.25, 1.0 - day);
          lit += uColorVein * veinMask * pulse * nightBoost * 1.15;
        }

        lit += uColorAtmo * uHover * 0.14;
        gl_FragColor = vec4(lit, uOpacity);
      }
    `,
  });
}

function createAtmoMaterial(palette, hasNew) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(palette.atmo) },
      uNewColor: { value: new THREE.Color(0xffbe55) },
      uHasNew: { value: hasNew ? 1.0 : 0.0 },
      uOpacity: { value: 0.75 },
      uHover: { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform vec3 uNewColor;
      uniform float uHasNew;
      uniform float uOpacity;
      uniform float uHover;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;
      void main() {
        vec3 N = normalize(vNormalWorld);
        vec3 V = normalize(vViewDir);
        vec3 L = normalize(-vWorldPos + vec3(0.0, 2.5, 0.0));
        float rim = pow(clamp(0.68 - dot(N, V), 0.0, 1.0), 2.8);
        float lightBias = 0.45 + 0.55 * smoothstep(-0.4, 0.7, dot(N, L));
        vec3 col = mix(uColor, uNewColor, uHasNew * 0.28);
        float alpha = rim * lightBias * uOpacity * (0.9 + 0.45 * uHover);
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
      }
    `,
  });
}

function createRingMaterial(palette, seed, hasNew, innerRadius, outerRadius, planetRadius) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uInnerRadius: { value: innerRadius },
      uOuterRadius: { value: outerRadius },
      uPlanetRadius: { value: planetRadius },
      uPlanetWorldPos: { value: new THREE.Vector3() },
      uSeed: { value: seed },
      uHasNew: { value: hasNew ? 1.0 : 0.0 },
      uOpacity: { value: 0.72 },
      uColor: { value: new THREE.Color(palette.ring) },
      uAccent: { value: new THREE.Color(palette.accent) },
      uGold: { value: new THREE.Color(0xffc768) },
    },
    vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      void main() {
        vLocalPos = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uInnerRadius;
      uniform float uOuterRadius;
      uniform float uPlanetRadius;
      uniform vec3 uPlanetWorldPos;
      uniform float uSeed;
      uniform float uHasNew;
      uniform float uOpacity;
      uniform vec3 uColor;
      uniform vec3 uAccent;
      uniform vec3 uGold;

      varying vec3 vLocalPos;
      varying vec3 vWorldPos;

      void main() {
        float dist = length(vLocalPos.xy);
        float t = (dist - uInnerRadius) / max(uOuterRadius - uInnerRadius, 0.001);
        if (t < 0.0 || t > 1.0) discard;

        // Soft inner & outer feathering
        float edge = smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.88, t);

        // Fine concentric dust ringlets
        float fine1 = 0.55 + 0.45 * sin(t * (38.0 + uSeed * 18.0));
        float fine2 = 0.68 + 0.32 * sin(t * (94.0 + uSeed * 32.0) + 1.4);
        float density = edge * fine1 * fine2;

        // Cassini-style procedural gaps
        float gap1Center = 0.52 + (uSeed - 0.5) * 0.08;
        float gap1 = 1.0 - smoothstep(0.015, 0.055, abs(t - gap1Center));
        float gap2 = 1.0 - smoothstep(0.008, 0.026, abs(t - 0.81));
        density *= (1.0 - gap1 * 0.88) * (1.0 - gap2 * 0.78);

        // Planet eclipse shadow behind the planet relative to galactic core light
        vec3 lightDir = normalize(-uPlanetWorldPos + vec3(0.0, 2.5, 0.0));
        vec3 rel = vWorldPos - uPlanetWorldPos;
        float along = dot(rel, -lightDir);
        float perp = length(rel + lightDir * along);
        float shadow = smoothstep(0.0, 0.14, along) * (1.0 - smoothstep(uPlanetRadius * 0.84, uPlanetRadius * 1.12, perp));

        vec3 ringCol = mix(uAccent, uColor, t);
        if (uHasNew > 0.5) {
          float rimBand = smoothstep(0.18, 0.42, t) * smoothstep(0.62, 0.38, t);
          ringCol = mix(ringCol, uGold, rimBand * 0.58 + 0.18);
        }

        ringCol *= mix(1.0, 0.24, shadow);
        float alpha = clamp(density * uOpacity * mix(0.65, 1.0, uHasNew), 0.0, 0.85);
        gl_FragColor = vec4(ringCol, alpha);
      }
    `,
  });
}

function computeSpiralPositions(novels) {
  const byHost = new Map();
  for (const novel of novels) {
    const host = normalizeHost(novel.host);
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push(novel);
  }

  const hosts = Array.from(byHost.keys()).sort();
  const armCount = Math.max(hosts.length, 1);
  const positions = new Map();

  hosts.forEach((host, armIdx) => {
    const list = byHost.get(host);
    const armBaseAngle = (armIdx / armCount) * Math.PI * 2 + 0.35;

    list.forEach((novel, idx) => {
      const key = getNovelKey(novel);
      if (!key) return;
      const seed = hashString(key);
      const t = list.length <= 1 ? 0.35 : idx / (list.length - 1);
      const radius = 9.8 + t * 24.5 + (seed - 0.5) * 3.8;
      const spiralTwist = radius * 0.102;
      const jitterAngle = (hashString(key + ':a') - 0.5) * 0.44;
      const angle = armBaseAngle + spiralTwist + jitterAngle;
      const y = (hashString(key + ':y') - 0.5) * (4.4 + t * 3.2) + Math.sin(angle * 2) * 1.15;

      positions.set(key, new THREE.Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius));
    });
  });

  return positions;
}

function buildTelemetryGrid() {
  const grid = document.createElement('div');
  grid.className = 'gx-telemetry';

  const makeCell = (labelText, isBeam = false) => {
    const cell = document.createElement('div');
    cell.className = 'gx-telemetry-cell';
    const val = document.createElement('span');
    val.className = isBeam ? 'gx-telemetry-val is-beam' : 'gx-telemetry-val';
    val.textContent = '0';
    const lbl = document.createElement('span');
    lbl.className = 'gx-telemetry-lbl';
    lbl.textContent = labelText;
    cell.append(val, lbl);
    return { cell, val };
  };

  const cNovels = makeCell('Truyện');
  const cChapters = makeCell('Chương');
  const cNew = makeCell('Mới', true);
  const cHosts = makeCell('Nguồn');

  grid.append(cNovels.cell, cChapters.cell, cNew.cell, cHosts.cell);

  return {
    el: grid,
    update(stats) {
      cNovels.val.textContent = formatCompactNumber(stats.totalNovels);
      cChapters.val.textContent = formatCompactNumber(stats.totalChapters);
      cNew.val.textContent = stats.totalNew > 0 ? `+${formatCompactNumber(stats.totalNew)}` : '0';
      cHosts.val.textContent = String(stats.activeHosts);
    },
  };
}

function buildDrawerDom(initialOpen, callbacks) {
  const drawer = document.createElement('aside');
  drawer.className = initialOpen ? 'gx-drawer glass-surface' : 'gx-drawer glass-surface is-collapsed';
  drawer.setAttribute('aria-label', 'Danh sách truyện');

  const head = document.createElement('div');
  head.className = 'gx-drawer-head';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'gx-drawer-title-group';

  const title = document.createElement('h2');
  title.className = 'gx-drawer-title';
  title.textContent = 'Danh sách truyện';

  const countBadge = document.createElement('span');
  countBadge.className = 'gx-drawer-count';
  countBadge.textContent = '0';

  titleGroup.append(title, countBadge);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'gx-close-btn';
  closeBtn.setAttribute('aria-label', 'Thu gọn danh sách');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => callbacks.onToggle(false));

  head.append(titleGroup, closeBtn);

  const telemetry = buildTelemetryGrid();

  const listEl = document.createElement('div');
  listEl.className = 'gx-drawer-list';
  listEl.setAttribute('role', 'list');

  drawer.append(head, telemetry.el, listEl);

  function setOpen(open) {
    drawer.classList.toggle('is-collapsed', !open);
  }

  function renderList(sortedFiltered, selectedKey) {
    listEl.replaceChildren();
    countBadge.textContent = String(sortedFiltered.length);

    if (sortedFiltered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gx-drawer-empty';
      empty.textContent = 'Không có truyện phù hợp bộ lọc.';
      listEl.appendChild(empty);
      return;
    }

    for (const novel of sortedFiltered) {
      const key = getNovelKey(novel);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'gx-drawer-row';
      row.setAttribute('role', 'listitem');
      if (key && key === selectedKey) row.classList.add('is-selected');

      const dot = document.createElement('span');
      dot.className = 'gx-host-dot';
      dot.dataset.host = getHostTokenKey(novel.host);

      const main = document.createElement('div');
      main.className = 'gx-drawer-row-main';

      const rTitle = document.createElement('span');
      rTitle.className = 'gx-drawer-row-title';
      rTitle.textContent = String(novel.title || novel.name || 'Không rõ tên truyện');

      const rSub = document.createElement('span');
      rSub.className = 'gx-drawer-row-sub';
      const ch = Number(novel.chapters);
      rSub.textContent =
        Number.isFinite(ch) && ch > 0
          ? `${normalizeHost(novel.host)} · ${formatCompactNumber(ch)} ch`
          : normalizeHost(novel.host);

      main.append(rTitle, rSub);

      const right = document.createElement('div');
      right.className = 'gx-drawer-row-right';

      const nc = getRecentNewChapters(novel);
      if (Number.isFinite(nc) && nc > 0) {
        const newDot = document.createElement('span');
        newDot.className = 'gx-new-dot';
        const pill = document.createElement('span');
        pill.className = 'gx-drawer-new-pill';
        pill.textContent = `+${Math.floor(nc)}`;
        right.append(newDot, pill);
      } else if (Number.isFinite(ch) && ch > 0) {
        const chTag = document.createElement('span');
        chTag.className = 'gx-drawer-ch';
        chTag.textContent = formatCompactNumber(ch);
        right.appendChild(chTag);
      }

      row.append(dot, main, right);
      row.addEventListener('click', () => {
        if (key) callbacks.onSelect(key);
      });
      listEl.appendChild(row);
    }
  }

  return {
    el: drawer,
    setOpen,
    renderList,
    updateTelemetry: (stats) => telemetry.update(stats),
  };
}

function buildControlsDom(hosts, state, callbacks) {
  const wrap = document.createElement('div');
  wrap.className = 'gx-controls';

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'gx-controls-toggle';
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleBtn.textContent = 'Lọc & điều khiển';
  toggleBtn.addEventListener('click', () => {
    const open = wrap.classList.toggle('is-open');
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  const body = document.createElement('div');
  body.className = 'gx-controls-body glass-surface';

  const searchWrap = document.createElement('div');
  searchWrap.className = 'gx-search-wrap';

  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'gx-search-input';
  input.placeholder = 'Tìm truyện hoặc thẻ...';
  input.setAttribute('aria-label', 'Tìm truyện trong vũ trụ');
  input.value = state.query;

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'gx-search-clear';
  clearBtn.setAttribute('aria-label', 'Xóa tìm kiếm');
  clearBtn.textContent = '×';
  clearBtn.hidden = !state.query;

  input.addEventListener('input', () => {
    state.query = input.value;
    clearBtn.hidden = !state.query;
    callbacks.onFilterChange();
  });

  clearBtn.addEventListener('click', () => {
    state.query = '';
    input.value = '';
    clearBtn.hidden = true;
    input.focus();
    callbacks.onFilterChange();
  });

  searchWrap.append(input, clearBtn);

  const chipRow = document.createElement('div');
  chipRow.className = 'gx-chip-row';

  const toolbarRow = document.createElement('div');
  toolbarRow.className = 'gx-toolbar-row';

  const orbitBtn = document.createElement('button');
  orbitBtn.type = 'button';
  orbitBtn.className = 'gx-tool-pill';
  orbitBtn.textContent = 'Tự xoay';
  orbitBtn.setAttribute('aria-pressed', state.autoOrbit ? 'true' : 'false');
  orbitBtn.addEventListener('click', () => callbacks.onToggleOrbit());

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'gx-tool-pill';
  resetBtn.textContent = 'Toàn cảnh';
  resetBtn.addEventListener('click', () => callbacks.onResetView());

  const drawerBtn = document.createElement('button');
  drawerBtn.type = 'button';
  drawerBtn.className = 'gx-tool-pill';
  drawerBtn.setAttribute('aria-pressed', state.drawerOpen ? 'true' : 'false');
  drawerBtn.textContent = state.drawerOpen ? 'Ẩn danh sách' : 'Mở danh sách';
  drawerBtn.addEventListener('click', () => callbacks.onToggleDrawer());

  toolbarRow.append(orbitBtn, resetBtn, drawerBtn);

  const metaLine = document.createElement('div');
  metaLine.className = 'gx-meta-line';
  const countSpan = document.createElement('span');
  const hintSpan = document.createElement('span');
  hintSpan.textContent = 'Nhấn hành tinh để xem';
  metaLine.append(countSpan, hintSpan);

  function renderChips(hostList) {
    chipRow.replaceChildren();
    const allHosts = ['all', ...hostList];
    for (const h of allHosts) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'gx-chip';
      if (state.host === h) chip.classList.add('is-active');
      chip.setAttribute('aria-pressed', state.host === h ? 'true' : 'false');

      if (h !== 'all') {
        const dot = document.createElement('span');
        dot.className = 'gx-host-dot';
        dot.dataset.host = getHostTokenKey(h);
        chip.appendChild(dot);
      }

      const label = document.createElement('span');
      label.textContent = h === 'all' ? 'Tất cả' : h;
      chip.appendChild(label);

      chip.addEventListener('click', () => {
        state.host = h;
        renderChips(hostList);
        callbacks.onFilterChange();
      });

      chipRow.appendChild(chip);
    }
  }

  function syncToolbar(autoOrbit, drawerOpen) {
    orbitBtn.setAttribute('aria-pressed', autoOrbit ? 'true' : 'false');
    drawerBtn.setAttribute('aria-pressed', drawerOpen ? 'true' : 'false');
    drawerBtn.textContent = drawerOpen ? 'Ẩn danh sách' : 'Mở danh sách';
  }

  function updateCount(visible, total) {
    countSpan.textContent = `${visible}/${total} truyện`;
  }

  renderChips(hosts);
  body.append(searchWrap, chipRow, toolbarRow, metaLine);
  wrap.append(toggleBtn, body);

  return {
    el: wrap,
    renderChips,
    syncToolbar,
    updateCount,
    focusSearch: () => input.focus(),
  };
}

function buildDetailCardDom(callbacks) {
  const card = document.createElement('aside');
  card.className = 'gx-detail-card glass-surface';
  card.setAttribute('aria-live', 'polite');

  const top = document.createElement('div');
  top.className = 'gx-detail-top';

  const badges = document.createElement('div');
  badges.className = 'gx-detail-badges';

  const hostBadge = document.createElement('span');
  hostBadge.className = 'gx-badge-host';
  const hostDot = document.createElement('span');
  hostDot.className = 'gx-host-dot';
  const hostText = document.createElement('span');
  hostBadge.append(hostDot, hostText);

  const newBadge = document.createElement('span');
  newBadge.className = 'gx-badge-new';
  newBadge.hidden = true;

  badges.append(hostBadge, newBadge);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'gx-close-btn';
  closeBtn.setAttribute('aria-label', 'Đóng chi tiết');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', callbacks.onClose);

  top.append(badges, closeBtn);

  const titleEl = document.createElement('h3');
  titleEl.className = 'gx-detail-title';

  const statsEl = document.createElement('div');
  statsEl.className = 'gx-detail-stats';

  const shareWrap = document.createElement('div');
  shareWrap.className = 'gx-share-wrap';
  const shareMeta = document.createElement('div');
  shareMeta.className = 'gx-share-meta';
  const shareLabel = document.createElement('span');
  shareLabel.textContent = 'Tỷ trọng số chương';
  const sharePct = document.createElement('span');
  shareMeta.append(shareLabel, sharePct);
  const shareTrack = document.createElement('div');
  shareTrack.className = 'gx-share-track';
  const shareFill = document.createElement('div');
  shareFill.className = 'gx-share-fill';
  shareTrack.appendChild(shareFill);
  shareWrap.append(shareMeta, shareTrack);

  const tagsEl = document.createElement('div');
  tagsEl.className = 'gx-detail-tags';

  const navRow = document.createElement('div');
  navRow.className = 'gx-detail-nav';
  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'gx-nav-btn';
  prevBtn.textContent = '← Trước';
  prevBtn.addEventListener('click', callbacks.onPrev);

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'gx-nav-btn';
  nextBtn.textContent = 'Sau →';
  nextBtn.addEventListener('click', callbacks.onNext);
  navRow.append(prevBtn, nextBtn);

  const actionsEl = document.createElement('div');
  actionsEl.className = 'gx-detail-actions';

  const linkEl = document.createElement('a');
  linkEl.className = 'gx-link-btn';
  linkEl.target = '_blank';
  linkEl.rel = 'noopener noreferrer';
  linkEl.textContent = 'Mở sangtacviet ↗';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'gx-reset-btn';
  resetBtn.textContent = 'Toàn cảnh';
  resetBtn.addEventListener('click', callbacks.onResetView);

  actionsEl.append(linkEl, resetBtn);
  card.append(top, titleEl, statsEl, shareWrap, tagsEl, navRow, actionsEl);

  function show(novel, maxChapters = 0, canNavigate = false) {
    if (!novel) {
      card.classList.remove('is-open');
      return;
    }

    hostDot.dataset.host = getHostTokenKey(novel.host);
    hostText.textContent = normalizeHost(novel.host);

    const nc = getRecentNewChapters(novel);
    const hasNew = Number.isFinite(nc) && nc > 0;
    if (hasNew) {
      newBadge.textContent = `+${Math.floor(nc)} chương mới`;
      newBadge.hidden = false;
    } else {
      newBadge.textContent = '';
      newBadge.hidden = true;
    }

    titleEl.textContent = String(novel.title || novel.name || 'Không rõ tên truyện');

    statsEl.replaceChildren();
    const ch = Number(novel.chapters);
    const hasCh = Number.isFinite(ch) && ch > 0;
    if (hasCh) {
      const chSpan = document.createElement('span');
      chSpan.textContent = `${Math.floor(ch).toLocaleString('vi-VN')} chương`;
      statsEl.appendChild(chSpan);
    }
    const updated = formatUpdatedAt(novel.lastUpdatedAt);
    if (updated) {
      const upSpan = document.createElement('span');
      upSpan.textContent = updated;
      statsEl.appendChild(upSpan);
    }

    if (hasCh && maxChapters > 0) {
      const ratio = Math.min(1, ch / maxChapters);
      const pct = Math.max(1, Math.round(ratio * 100));
      sharePct.textContent = `${pct}% đỉnh (${formatCompactNumber(maxChapters)})`;
      shareFill.style.width = `${pct}%`;
      shareFill.classList.toggle('is-beam', hasNew);
      shareWrap.hidden = false;
    } else {
      shareWrap.hidden = true;
    }

    tagsEl.replaceChildren();
    const tags = Array.isArray(novel.tags) ? novel.tags.slice(0, 6) : [];
    for (const t of tags) {
      if (typeof t !== 'string' || !t.trim()) continue;
      const tag = document.createElement('span');
      tag.className = 'gx-tag';
      tag.textContent = t.trim().slice(0, 28);
      tagsEl.appendChild(tag);
    }
    tagsEl.hidden = tagsEl.children.length === 0;

    prevBtn.disabled = !canNavigate;
    nextBtn.disabled = !canNavigate;

    const safeHref = sanitizeUrl(novel.url);
    if (safeHref) {
      linkEl.href = safeHref;
      linkEl.hidden = false;
    } else {
      linkEl.removeAttribute('href');
      linkEl.hidden = true;
    }

    card.classList.add('is-open');
  }

  function hide() {
    card.classList.remove('is-open');
  }

  return { el: card, show, hide };
}

function novelMatchesFilter(novel, state) {
  const host = normalizeHost(novel.host);
  if (state.host !== 'all' && host !== state.host) return false;
  const q = state.query.trim().toLowerCase();
  if (!q) return true;
  const title = String(novel.title || novel.name || '').toLowerCase();
  if (title.includes(q)) return true;
  if (host.includes(q)) return true;
  if (Array.isArray(novel.tags)) {
    return novel.tags.some((t) => String(t).toLowerCase().includes(q));
  }
  return false;
}

function mountFallback(container, ctx, styleEl) {
  ctx?.setFallbackBadge?.('2D fallback');
  let novels = Array.isArray(ctx?.getNovels?.()) ? ctx.getNovels() : [];
  const state = { query: '', host: 'all' };

  const root = document.createElement('div');
  root.className = 'gx-fallback';

  const header = document.createElement('div');
  header.className = 'gx-fallback-header glass-surface';

  const title = document.createElement('h3');
  title.className = 'gx-fallback-title';
  title.textContent = 'Danh sách truyện (chế độ 2D dự phòng)';

  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'gx-search-input';
  search.placeholder = 'Tìm truyện...';
  search.setAttribute('aria-label', 'Tìm truyện');

  header.append(title, search);

  const listEl = document.createElement('div');
  listEl.className = 'gx-fallback-list';

  function render() {
    listEl.replaceChildren();
    const filtered = sortNovels(novels.filter((n) => novelMatchesFilter(n, state)));
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gx-fallback-item glass-surface';
      const emptyMsg = document.createElement('p');
      emptyMsg.className = 'gx-detail-stats';
      emptyMsg.style.margin = '0';
      emptyMsg.textContent = 'Không tìm thấy truyện phù hợp.';
      empty.appendChild(emptyMsg);
      listEl.appendChild(empty);
      return;
    }
    for (const novel of filtered) {
      const card = document.createElement('article');
      card.className = 'gx-fallback-item glass-surface';

      const badges = document.createElement('div');
      badges.className = 'gx-detail-badges';
      const h = document.createElement('span');
      h.className = 'gx-badge-host';
      h.textContent = normalizeHost(novel.host);
      badges.appendChild(h);

      const nc = getRecentNewChapters(novel);
      if (Number.isFinite(nc) && nc > 0) {
        const nb = document.createElement('span');
        nb.className = 'gx-badge-new';
        nb.textContent = `+${Math.floor(nc)}`;
        badges.appendChild(nb);
      }

      const name = document.createElement('h4');
      name.className = 'gx-detail-title';
      name.textContent = String(novel.title || novel.name || 'Không rõ tên');

      const meta = document.createElement('div');
      meta.className = 'gx-detail-stats';
      const ch = Number(novel.chapters);
      if (Number.isFinite(ch) && ch > 0) {
        const s = document.createElement('span');
        s.textContent = `${Math.floor(ch)} chương`;
        meta.appendChild(s);
      }

      card.append(badges, name, meta);

      const href = sanitizeUrl(novel.url);
      if (href) {
        const a = document.createElement('a');
        a.className = 'gx-link-btn';
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = 'Mở truyện ↗';
        card.appendChild(a);
      }

      listEl.appendChild(card);
    }
  }

  const onInput = () => {
    state.query = search.value;
    render();
  };
  search.addEventListener('input', onInput);

  root.append(header, listEl);
  container.appendChild(root);
  render();

  return {
    unmount() {
      search.removeEventListener('input', onInput);
      root.remove();
      styleEl?.remove();
    },
    onMessage(msg) {
      if (msg?.type === 'novel:updated' && msg.novel) {
        const key = getNovelKey(msg.novel);
        const idx = novels.findIndex((n) => getNovelKey(n) === key);
        if (idx >= 0) novels[idx] = { ...novels[idx], ...msg.novel };
        else novels.push(msg.novel);
        render();
      }
    },
    onEcoChange() {},
    onFpsChange() {},
    setNovels(next) {
      if (Array.isArray(next)) {
        novels = next.slice();
        render();
      }
    },
  };
}

export function mount(container, ctx) {
  const styleEl = injectStyles();

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'low-power',
    });
  } catch {
    return mountFallback(container, ctx, styleEl);
  }

  if (!renderer.getContext()) {
    renderer.dispose();
    return mountFallback(container, ctx, styleEl);
  }

  let disposed = false;
  let contextLost = false;
  let ecoMode = Boolean(ctx?.isEco?.());
  let targetFps = Math.max(15, Number(ctx?.getTargetFps?.()) || 60);
  let frameInterval = 1000 / targetFps;
  let rafId = null;
  let lastFrameTime = performance.now();
  let lastTickTime = performance.now();
  let elapsed = 0;

  const isDesktop = (window.innerWidth || container.clientWidth || 1280) >= DESKTOP_DRAWER_BP;
  const filterState = {
    query: '',
    host: 'all',
    autoOrbit: true,
    drawerOpen: isDesktop,
  };
  let novelsList = Array.isArray(ctx?.getNovels?.()) ? ctx.getNovels().slice() : [];
  let orderedFilteredKeys = [];
  let currentMaxChapters = 0;

  const nodeMap = new Map(); // key -> node entry
  const hitMeshes = [];
  const activeBeams = new Set();
  const activeTweens = new Set();
  let selectedKey = null;
  let hoveredKey = null;

  // Root DOM
  const root = document.createElement('div');
  root.className = 'gx-root';

  const canvas = renderer.domElement;
  canvas.className = 'gx-canvas';
  root.appendChild(canvas);

  const hoverLabel = document.createElement('div');
  hoverLabel.className = 'gx-hover-label glass-surface';
  const hoverDot = document.createElement('span');
  hoverDot.className = 'gx-host-dot';
  const hoverTitle = document.createElement('span');
  hoverTitle.className = 'gx-hover-title';
  const hoverMeta = document.createElement('span');
  hoverMeta.className = 'gx-hover-meta';
  hoverLabel.append(hoverDot, hoverTitle, hoverMeta);
  root.appendChild(hoverLabel);

  // Scene & camera
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x04060d);

  const width = container.clientWidth || window.innerWidth || 1280;
  const height = container.clientHeight || window.innerHeight || 720;

  const camera = new THREE.PerspectiveCamera(46, width / Math.max(height, 1), 0.1, 520);
  camera.position.copy(DEFAULT_CAM_POS);

  renderer.setPixelRatio(ecoMode ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(width, height, false);
  if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  }

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.minDistance = 6.5;
  controls.maxDistance = 115;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minPolarAngle = 0.1;
  controls.target.copy(DEFAULT_TARGET);
  controls.update();

  function trackTween(tween) {
    activeTweens.add(tween);
    const prevComplete = tween.eventCallback('onComplete');
    tween.eventCallback('onComplete', () => {
      activeTweens.delete(tween);
      if (typeof prevComplete === 'function') prevComplete();
    });
    return tween;
  }

  function killCameraTweens() {
    gsap.killTweensOf(camera.position);
    gsap.killTweensOf(controls.target);
    for (const tw of Array.from(activeTweens)) {
      const targets = typeof tw?.targets === 'function' ? tw.targets() : [];
      if (targets.includes(camera.position) || targets.includes(controls.target)) {
        tw.kill();
        activeTweens.delete(tw);
      }
    }
  }

  const onControlsStart = () => {
    killCameraTweens();
  };
  controls.addEventListener('start', onControlsStart);

  // Shared disposable assets
  const glowTexture = createGlowTexture();

  // 1. Deep Cosmic Nebula Dome
  const nebulaGeo = new THREE.SphereGeometry(235, 32, 24);
  const nebulaMat = createNebulaMaterial();
  nebulaMat.uniforms.uEco.value = ecoMode ? 1 : 0;
  const nebulaMesh = new THREE.Mesh(nebulaGeo, nebulaMat);
  scene.add(nebulaMesh);

  // 2. Multi-layered Luminous Galactic Core & Volumetric Spiral Disk
  const coreStarGeo = new THREE.SphereGeometry(1.75, 32, 24);
  const coreStarMat = createCoreStarMaterial();
  coreStarMat.uniforms.uEco.value = ecoMode ? 1 : 0;
  const coreStarMesh = new THREE.Mesh(coreStarGeo, coreStarMat);
  scene.add(coreStarMesh);

  const coreInnerHaloMat = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0xffe4ad,
    transparent: true,
    opacity: 0.78,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const coreInnerHalo = new THREE.Sprite(coreInnerHaloMat);
  coreInnerHalo.scale.set(13, 13, 1);
  scene.add(coreInnerHalo);

  const coreOuterHaloMat = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0x67b8ff,
    transparent: true,
    opacity: 0.44,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const coreOuterHalo = new THREE.Sprite(coreOuterHaloMat);
  coreOuterHalo.scale.set(28, 28, 1);
  scene.add(coreOuterHalo);

  const diskGeo = new THREE.PlaneGeometry(92, 92);
  const diskMat = createSpiralDiskMaterial();
  diskMat.uniforms.uEco.value = ecoMode ? 1 : 0;
  const diskMesh = new THREE.Mesh(diskGeo, diskMat);
  diskMesh.rotation.x = -Math.PI / 2;
  diskMesh.position.y = -0.65;
  scene.add(diskMesh);

  // 3. Ecliptic Astrolabe Coordinate Rings
  const astrolabe = createAstrolabeGroup();
  scene.add(astrolabe.group);

  // 4. Multi-temperature twinkling starfield (InstancedMesh)
  const starfield = createStarfield(MAX_STARS_NORMAL);
  starfield.mesh.count = ecoMode ? MAX_STARS_ECO : MAX_STARS_NORMAL;
  scene.add(starfield.mesh);

  // Galaxy node & constellation containers
  const galaxyGroup = new THREE.Group();
  scene.add(galaxyGroup);
  const lineGroup = new THREE.Group();
  galaxyGroup.add(lineGroup);
  const nodesGroup = new THREE.Group();
  galaxyGroup.add(nodesGroup);
  const beamsGroup = new THREE.Group();
  galaxyGroup.add(beamsGroup);

  // Shared geometries for planets & rings
  const PLANET_BASE_RADIUS = 0.68;
  const RING_INNER = 1.06;
  const RING_OUTER = 1.92;
  const planetGeo = new THREE.SphereGeometry(PLANET_BASE_RADIUS, 36, 26);
  const atmoGeo = new THREE.SphereGeometry(PLANET_BASE_RADIUS * 1.2, 24, 18);
  const ringGeo = new THREE.RingGeometry(RING_INNER, RING_OUTER, 64, 1);
  const selectRingGeo = new THREE.RingGeometry(2.08, 2.18, 64);
  const nodeHitGeo = new THREE.SphereGeometry(1.85, 8, 8);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });

  // Selection reticle ring (reused across selections)
  const selectRingMat = new THREE.MeshBasicMaterial({
    color: 0x7be8ff,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const selectRingMesh = new THREE.Mesh(selectRingGeo, selectRingMat);
  selectRingMesh.rotation.x = -Math.PI / 2;
  selectRingMesh.visible = false;
  scene.add(selectRingMesh);

  // Reusable beam geometries
  const beamInnerGeo = new THREE.CylinderGeometry(0.1, 0.36, 28, 12, 1, true);
  beamInnerGeo.translate(0, 14, 0);
  const beamOuterGeo = new THREE.CylinderGeometry(0.28, 0.92, 26, 16, 1, true);
  beamOuterGeo.translate(0, 13, 0);
  const shockGeo = new THREE.RingGeometry(0.8, 1.12, 48);

  function getHostsFromNovels() {
    const set = new Set();
    for (const n of novelsList) {
      set.add(normalizeHost(n.host));
    }
    return Array.from(set).sort();
  }

  function refreshDetailCard() {
    if (!selectedKey) {
      detailCard.hide();
      return;
    }
    const entry = nodeMap.get(selectedKey);
    if (!entry) {
      selectedKey = null;
      detailCard.hide();
      return;
    }
    detailCard.show(entry.novel, currentMaxChapters, orderedFilteredKeys.length > 1);
  }

  function selectNovelByKey(key, collapseOnMobile = false) {
    const entry = nodeMap.get(key);
    if (!entry) return;
    selectedKey = key;
    refreshDetailCard();
    focusCameraOn(entry);
    drawerHud.renderList(getSortedFilteredNovels(), selectedKey);
    if (collapseOnMobile && (window.innerWidth || 0) < DESKTOP_DRAWER_BP) {
      filterState.drawerOpen = false;
      drawerHud.setOpen(false);
      controlsHud.syncToolbar(filterState.autoOrbit, filterState.drawerOpen);
    }
  }

  function stepSelection(delta) {
    if (orderedFilteredKeys.length === 0) return;
    const idx = selectedKey ? orderedFilteredKeys.indexOf(selectedKey) : -1;
    const nextIdx = idx < 0
      ? 0
      : (idx + delta + orderedFilteredKeys.length) % orderedFilteredKeys.length;
    selectNovelByKey(orderedFilteredKeys[nextIdx], false);
  }

  function getSortedFilteredNovels() {
    return sortNovels(novelsList.filter((n) => novelMatchesFilter(n, filterState)));
  }

  const detailCard = buildDetailCardDom({
    onClose: () => {
      selectedKey = null;
      detailCard.hide();
      drawerHud.renderList(getSortedFilteredNovels(), null);
    },
    onResetView: () => {
      selectedKey = null;
      detailCard.hide();
      drawerHud.renderList(getSortedFilteredNovels(), null);
      focusCameraReset();
    },
    onPrev: () => stepSelection(-1),
    onNext: () => stepSelection(1),
  });

  const drawerHud = buildDrawerDom(filterState.drawerOpen, {
    onToggle: (open) => {
      filterState.drawerOpen = Boolean(open);
      drawerHud.setOpen(filterState.drawerOpen);
      controlsHud.syncToolbar(filterState.autoOrbit, filterState.drawerOpen);
    },
    onSelect: (key) => selectNovelByKey(key, true),
  });

  const controlsHud = buildControlsDom(getHostsFromNovels(), filterState, {
    onFilterChange: () => applyFilters(),
    onToggleOrbit: () => {
      filterState.autoOrbit = !filterState.autoOrbit;
      controlsHud.syncToolbar(filterState.autoOrbit, filterState.drawerOpen);
    },
    onResetView: () => {
      selectedKey = null;
      detailCard.hide();
      drawerHud.renderList(getSortedFilteredNovels(), null);
      focusCameraReset();
    },
    onToggleDrawer: () => {
      filterState.drawerOpen = !filterState.drawerOpen;
      drawerHud.setOpen(filterState.drawerOpen);
      controlsHud.syncToolbar(filterState.autoOrbit, filterState.drawerOpen);
    },
  });

  root.append(drawerHud.el, controlsHud.el, detailCard.el);
  container.appendChild(root);

  const tmpWorldPos = new THREE.Vector3();

  function focusCameraOn(entry) {
    killCameraTweens();
    entry.group.getWorldPosition(tmpWorldPos);
    const wp = tmpWorldPos.clone();
    const dir = wp.clone().sub(DEFAULT_TARGET).normalize();
    if (dir.lengthSq() < 0.001) dir.set(0, 0, 1);

    const dist = Math.max(7.2, entry.baseScale * 6.8);
    const camOffset = dir.multiplyScalar(dist).add(new THREE.Vector3(0, entry.baseScale * 2.8 + 1.2, 0));
    const targetCamPos = wp.clone().add(camOffset);

    const dur = ecoMode ? 0.55 : 0.92;
    trackTween(
      gsap.to(camera.position, {
        x: targetCamPos.x,
        y: targetCamPos.y,
        z: targetCamPos.z,
        duration: dur,
        ease: 'power3.out',
      })
    );
    trackTween(
      gsap.to(controls.target, {
        x: wp.x,
        y: wp.y,
        z: wp.z,
        duration: dur,
        ease: 'power3.out',
      })
    );
  }

  function focusCameraReset() {
    killCameraTweens();
    const dur = ecoMode ? 0.5 : 0.85;
    trackTween(
      gsap.to(camera.position, {
        x: DEFAULT_CAM_POS.x,
        y: DEFAULT_CAM_POS.y,
        z: DEFAULT_CAM_POS.z,
        duration: dur,
        ease: 'power2.out',
      })
    );
    trackTween(
      gsap.to(controls.target, {
        x: DEFAULT_TARGET.x,
        y: DEFAULT_TARGET.y,
        z: DEFAULT_TARGET.z,
        duration: dur,
        ease: 'power2.out',
      })
    );
  }

  function clearLines() {
    while (lineGroup.children.length > 0) {
      const child = lineGroup.children[0];
      lineGroup.remove(child);
      child.geometry?.dispose?.();
      child.material?.dispose?.();
    }
  }

  function rebuildConstellations() {
    clearLines();
    const byHost = new Map();
    for (const entry of nodeMap.values()) {
      const h = normalizeHost(entry.novel.host);
      if (!byHost.has(h)) byHost.set(h, []);
      byHost.get(h).push(entry);
    }

    const arcSegments = ecoMode ? 12 : 22;

    for (const [host, entries] of byHost.entries()) {
      if (entries.length < 2) continue;
      // Sort entries by radius for graceful spiral-like constellation arcs
      entries.sort((a, b) => a.group.position.lengthSq() - b.group.position.lengthSq());

      const pts = [];
      for (let i = 0; i < entries.length - 1; i += 1) {
        const p0 = entries[i].group.position;
        const p2 = entries[i + 1].group.position;
        const dist = p0.distanceTo(p2);
        const mid = p0.clone().add(p2).multiplyScalar(0.5);
        mid.y += Math.min(3.8, dist * 0.14) * (i % 2 === 0 ? 1 : -0.65);

        const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
        const samples = curve.getPoints(arcSegments);
        for (let s = 0; s < samples.length - 1; s += 1) {
          pts.push(samples[s], samples[s + 1]);
        }
      }

      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const lineMat = new THREE.LineBasicMaterial({
        color: getHostPalette(host).accent,
        transparent: true,
        opacity: ecoMode ? 0.14 : 0.24,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const segs = new THREE.LineSegments(lineGeo, lineMat);
      segs.userData.host = host;
      lineGroup.add(segs);
    }
  }

  function updateNodeVisual(entry) {
    const novel = entry.novel;
    const ch = Number(novel.chapters);
    const sizeFactor =
      Number.isFinite(ch) && ch > 0
        ? THREE.MathUtils.clamp(0.76 + Math.log10(ch + 10) * 0.28, 0.85, 1.82)
        : 1.0;

    entry.baseScale = sizeFactor;
    entry.planetMesh.scale.setScalar(sizeFactor);
    entry.atmoMesh.scale.setScalar(sizeFactor);
    entry.ringMesh.scale.setScalar(sizeFactor);

    const hasNew = getRecentNewChapters(novel) > 0;
    entry.planetMat.uniforms.uHasNew.value = hasNew ? 1.0 : 0.0;
    entry.planetMat.uniforms.uEco.value = ecoMode ? 1.0 : 0.0;
    entry.atmoMat.uniforms.uHasNew.value = hasNew ? 1.0 : 0.0;
    entry.ringMat.uniforms.uHasNew.value = hasNew ? 1.0 : 0.0;

    const haloBase = sizeFactor * (ecoMode ? 2.5 : hasNew ? 3.9 : 3.0);
    entry.haloBase = haloBase;
    entry.haloSprite.scale.set(haloBase, haloBase, 1);
  }

  function createOrUpdateNode(novel, pos) {
    const key = getNovelKey(novel);
    if (!key) return null;

    const existing = nodeMap.get(key);
    if (existing) {
      existing.novel = { ...existing.novel, ...novel };
      if (pos) existing.group.position.copy(pos);
      updateNodeVisual(existing);
      if (selectedKey === key) refreshDetailCard();
      return existing;
    }

    const host = normalizeHost(novel.host);
    const palette = getHostPalette(host);
    const seed = hashString(key);
    const hasNew = getRecentNewChapters(novel) > 0;

    const group = new THREE.Group();
    if (pos) {
      group.position.copy(pos);
    } else {
      const a = seed * Math.PI * 2;
      const r = 12 + hashString(key + ':r') * 15;
      group.position.set(Math.cos(a) * r, (hashString(key + ':y') - 0.5) * 4, Math.sin(a) * r);
    }

    const planetMat = createPlanetMaterial(palette, seed, hasNew);
    const planetMesh = new THREE.Mesh(planetGeo, planetMat);
    planetMesh.rotation.z = (hashString(key + ':tz') - 0.5) * 0.42;
    group.add(planetMesh);

    const atmoMat = createAtmoMaterial(palette, hasNew);
    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    group.add(atmoMesh);

    const ringMat = createRingMaterial(
      palette,
      seed,
      hasNew,
      RING_INNER,
      RING_OUTER,
      PLANET_BASE_RADIUS
    );
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    const tiltX = -Math.PI / 2 + (hashString(key + ':rx') - 0.5) * 0.55;
    const tiltY = (hashString(key + ':ry') - 0.5) * 0.45;
    ringMesh.rotation.set(tiltX, tiltY, 0);
    group.add(ringMesh);

    const haloMat = new THREE.SpriteMaterial({
      map: glowTexture,
      color: hasNew ? 0xffcf77 : palette.atmo,
      transparent: true,
      opacity: hasNew ? 0.58 : 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const haloSprite = new THREE.Sprite(haloMat);
    group.add(haloSprite);

    const hitMesh = new THREE.Mesh(nodeHitGeo, hitMat);
    hitMesh.userData.novelKey = key;
    group.add(hitMesh);
    hitMeshes.push(hitMesh);

    const entry = {
      key,
      novel: { ...novel },
      group,
      planetMesh,
      planetMat,
      atmoMesh,
      atmoMat,
      ringMesh,
      ringMat,
      haloSprite,
      haloMat,
      hitMesh,
      baseScale: 1,
      haloBase: 3,
      matched: true,
      spinSpeed: 0.08 + seed * 0.14,
      pulsePhase: hashString(key + ':p') * Math.PI * 2,
    };

    updateNodeVisual(entry);
    nodeMap.set(key, entry);
    nodesGroup.add(group);
    return entry;
  }

  function applyFilters() {
    let visibleCount = 0;
    for (const entry of nodeMap.values()) {
      const matched = novelMatchesFilter(entry.novel, filterState);
      entry.matched = matched;
      if (matched) visibleCount += 1;

      entry.planetMat.uniforms.uOpacity.value = matched ? 1.0 : 0.16;
      entry.atmoMat.uniforms.uOpacity.value = matched ? 0.78 : 0.08;
      entry.ringMat.uniforms.uOpacity.value = matched ? 0.72 : 0.08;
      entry.haloMat.opacity = matched
        ? getRecentNewChapters(entry.novel) > 0
          ? 0.58
          : 0.34
        : 0.05;
      entry.hitMesh.visible = matched;
    }

    for (const line of lineGroup.children) {
      const lineHost = line.userData.host;
      const hostMatch = filterState.host === 'all' || lineHost === filterState.host;
      line.material.opacity = hostMatch ? (ecoMode ? 0.14 : 0.24) : 0.04;
    }

    if (hoveredKey !== null) {
      const hoveredEntry = nodeMap.get(hoveredKey);
      if (!hoveredEntry || !hoveredEntry.matched) {
        hoveredKey = null;
        canvas.classList.remove('is-hovering');
        hoverLabel.classList.remove('is-visible');
      }
    }

    const telemetry = computeTelemetry(novelsList);
    currentMaxChapters = telemetry.maxChapters;
    drawerHud.updateTelemetry(telemetry);

    const sortedFiltered = getSortedFilteredNovels();
    orderedFilteredKeys = sortedFiltered.map((n) => getNovelKey(n)).filter(Boolean);
    drawerHud.renderList(sortedFiltered, selectedKey);
    controlsHud.updateCount(visibleCount, nodeMap.size);
    if (selectedKey) refreshDetailCard();
  }

  function syncAllNovels(nextNovels) {
    if (!Array.isArray(nextNovels)) return;
    novelsList = nextNovels.slice();
    const positions = computeSpiralPositions(novelsList);

    const seenKeys = new Set();
    for (const novel of novelsList) {
      const key = getNovelKey(novel);
      if (!key) continue;
      seenKeys.add(key);
      createOrUpdateNode(novel, positions.get(key));
    }

    for (const [key, entry] of nodeMap.entries()) {
      if (!seenKeys.has(key)) {
        nodesGroup.remove(entry.group);
        entry.planetMat.dispose();
        entry.atmoMat.dispose();
        entry.ringMat.dispose();
        entry.haloMat.dispose();
        const hitIdx = hitMeshes.indexOf(entry.hitMesh);
        if (hitIdx >= 0) hitMeshes.splice(hitIdx, 1);
        nodeMap.delete(key);
        if (selectedKey === key) {
          selectedKey = null;
          detailCard.hide();
        }
      }
    }

    rebuildConstellations();
    controlsHud.renderChips(getHostsFromNovels());
    applyFilters();
  }

  function triggerBeam(entry) {
    if (!entry || disposed) return;

    const innerMat = new THREE.MeshBasicMaterial({
      color: BEAM_COLOR_CORE,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const outerMat = new THREE.MeshBasicMaterial({
      color: BEAM_COLOR_OUTER,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const shockMat = new THREE.MeshBasicMaterial({
      color: BEAM_COLOR_OUTER,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const shock2Mat = new THREE.MeshBasicMaterial({
      color: BEAM_COLOR_CORE,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const beamRoot = new THREE.Group();
    beamRoot.position.copy(entry.group.position);

    const innerBeam = new THREE.Mesh(beamInnerGeo, innerMat);
    innerBeam.scale.set(0.4, 0.04, 0.4);
    const outerBeam = new THREE.Mesh(beamOuterGeo, outerMat);
    outerBeam.scale.set(0.5, 0.04, 0.5);
    const shockMesh = new THREE.Mesh(shockGeo, shockMat);
    shockMesh.rotation.x = -Math.PI / 2;
    shockMesh.scale.setScalar(0.6);
    const shockMesh2 = new THREE.Mesh(shockGeo, shock2Mat);
    shockMesh2.rotation.x = -Math.PI / 2;
    shockMesh2.scale.setScalar(0.4);

    beamRoot.add(innerBeam, outerBeam, shockMesh, shockMesh2);
    beamsGroup.add(beamRoot);

    const beamRecord = {
      root: beamRoot,
      materials: [innerMat, outerMat, shockMat, shock2Mat],
      tl: null,
    };
    activeBeams.add(beamRecord);

    const cleanupBeam = () => {
      if (!activeBeams.has(beamRecord)) return;
      activeBeams.delete(beamRecord);
      beamsGroup.remove(beamRoot);
      for (const m of beamRecord.materials) m.dispose();
    };

    const tl = gsap.timeline({ onComplete: cleanupBeam });
    beamRecord.tl = tl;

    tl.to(innerBeam.scale, { y: 1.0, x: 1.0, z: 1.0, duration: 0.36, ease: 'power3.out' }, 0)
      .to(innerMat, { opacity: 0.94, duration: 0.2, ease: 'power2.out' }, 0)
      .to(outerBeam.scale, { y: 1.06, x: 1.2, z: 1.2, duration: 0.5, ease: 'power2.out' }, 0)
      .to(outerMat, { opacity: 0.56, duration: 0.28, ease: 'power2.out' }, 0)
      .to(shockMesh.scale, { x: 6.2, y: 6.2, z: 1, duration: 1.35, ease: 'power2.out' }, 0.04)
      .to(shockMat, { opacity: 0, duration: 1.2, ease: 'power2.in' }, 0.16)
      .to(shockMesh2.scale, { x: 4.1, y: 4.1, z: 1, duration: 1.0, ease: 'power2.out' }, 0.18)
      .to(shock2Mat, { opacity: 0, duration: 0.9, ease: 'power2.in' }, 0.26)
      .to(innerMat, { opacity: 0, duration: 1.4, ease: 'power2.inOut' }, 0.55)
      .to(outerMat, { opacity: 0, duration: 1.75, ease: 'power2.inOut' }, 0.55)
      .to(innerBeam.scale, { x: 0.14, z: 0.14, duration: 1.4, ease: 'power2.in' }, 0.55);

    gsap.killTweensOf(entry.haloSprite.scale);
    const peak = entry.haloBase * 2.15;
    trackTween(
      gsap.fromTo(
        entry.haloSprite.scale,
        { x: entry.haloBase, y: entry.haloBase },
        {
          x: peak,
          y: peak,
          duration: 0.32,
          yoyo: true,
          repeat: 3,
          ease: 'power2.out',
          onComplete: () => {
            if (!disposed) {
              entry.haloSprite.scale.set(entry.haloBase, entry.haloBase, 1);
            }
          },
        }
      )
    );
  }

  // Initial build
  syncAllNovels(novelsList);

  // Raycasting
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2(-99, -99);
  let pointerDownX = 0;
  let pointerDownY = 0;
  let pointerClientX = 0;
  let pointerClientY = 0;

  function updatePointerNdc(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  }

  function pickNode() {
    raycaster.setFromCamera(pointerNdc, camera);
    const activeHits = hitMeshes.filter((m) => m.visible);
    const hits = raycaster.intersectObjects(activeHits, false);
    if (hits.length === 0) return null;
    const key = hits[0].object?.userData?.novelKey;
    return key ? nodeMap.get(key) || null : null;
  }

  const onPointerMove = (e) => {
    pointerClientX = e.clientX;
    pointerClientY = e.clientY;
    updatePointerNdc(e.clientX, e.clientY);

    if (e.pointerType === 'touch') return;
    const hit = pickNode();
    if (hit) {
      hoveredKey = hit.key;
      canvas.classList.add('is-hovering');
      hoverDot.dataset.host = getHostTokenKey(hit.novel.host);
      hoverTitle.textContent = String(hit.novel.title || hit.novel.name || hit.key);
      const nc = getRecentNewChapters(hit.novel);
      hoverMeta.textContent = Number.isFinite(nc) && nc > 0 ? `+${Math.floor(nc)}` : '';
      hoverMeta.hidden = !hoverMeta.textContent;
      hoverLabel.style.left = `${pointerClientX}px`;
      hoverLabel.style.top = `${pointerClientY}px`;
      hoverLabel.classList.add('is-visible');
    } else {
      hoveredKey = null;
      canvas.classList.remove('is-hovering');
      hoverLabel.classList.remove('is-visible');
    }
  };

  const onPointerLeave = () => {
    hoveredKey = null;
    canvas.classList.remove('is-hovering');
    hoverLabel.classList.remove('is-visible');
  };

  const onPointerDown = (e) => {
    pointerDownX = e.clientX;
    pointerDownY = e.clientY;
  };

  const onPointerUp = (e) => {
    const dx = e.clientX - pointerDownX;
    const dy = e.clientY - pointerDownY;
    if (Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) return;

    updatePointerNdc(e.clientX, e.clientY);
    const hit = pickNode();
    if (hit) {
      selectNovelByKey(hit.key, false);
    } else if (selectedKey !== null) {
      selectedKey = null;
      detailCard.hide();
      drawerHud.renderList(getSortedFilteredNovels(), null);
      focusCameraReset();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && selectedKey !== null) {
      selectedKey = null;
      detailCard.hide();
      drawerHud.renderList(getSortedFilteredNovels(), null);
      focusCameraReset();
    } else if (e.key === 'ArrowRight' && selectedKey !== null && document.activeElement?.tagName !== 'INPUT') {
      stepSelection(1);
    } else if (e.key === 'ArrowLeft' && selectedKey !== null && document.activeElement?.tagName !== 'INPUT') {
      stepSelection(-1);
    }
  };

  // Resize handling
  function handleResize() {
    if (disposed) return;
    const w = container.clientWidth || window.innerWidth || 1;
    const h = container.clientHeight || window.innerHeight || 1;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(ecoMode ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(w, h, false);
  }

  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);
  }

  // Context loss & visibility
  function startLoop() {
    if (disposed || contextLost || document.hidden || rafId !== null) return;
    lastFrameTime = performance.now();
    lastTickTime = performance.now();
    rafId = window.requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  const onVisibilityChange = () => {
    if (document.hidden) {
      stopLoop();
      for (const beam of activeBeams) beam.tl?.pause();
      for (const tw of activeTweens) tw?.pause?.();
    } else {
      for (const beam of activeBeams) beam.tl?.resume();
      for (const tw of activeTweens) tw?.resume?.();
      lastFrameTime = performance.now();
      lastTickTime = performance.now();
      startLoop();
    }
  };

  const onContextLost = (e) => {
    e.preventDefault();
    contextLost = true;
    stopLoop();
    ctx?.setFallbackBadge?.('context lost');
  };

  const onContextRestored = () => {
    contextLost = false;
    ctx?.setFallbackBadge?.('');
    startLoop();
  };

  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);
  window.addEventListener('resize', handleResize);
  window.addEventListener('keydown', onKeyDown);
  document.addEventListener('visibilitychange', onVisibilityChange);

  // Render loop
  function tick(now) {
    if (disposed || contextLost || document.hidden) {
      rafId = null;
      return;
    }

    rafId = window.requestAnimationFrame(tick);

    if (now - lastTickTime < frameInterval - 1) return;
    lastTickTime = now;

    const rawDt = (now - lastFrameTime) / 1000;
    const dt = Math.min(Math.max(rawDt, 0), 0.05);
    lastFrameTime = now;
    elapsed += dt;

    nebulaMat.uniforms.uTime.value = elapsed;
    coreStarMat.uniforms.uTime.value = elapsed;
    diskMat.uniforms.uTime.value = elapsed;
    starfield.starMat.uniforms.uTime.value = elapsed;

    const rotSpeed = ecoMode ? 0.01 : 0.022;
    if (filterState.autoOrbit && selectedKey === null) {
      galaxyGroup.rotation.y += dt * rotSpeed;
      astrolabe.group.rotation.y -= dt * rotSpeed * 0.25;
      starfield.mesh.rotation.y -= dt * rotSpeed * 0.16;
    } else if (filterState.autoOrbit) {
      starfield.mesh.rotation.y -= dt * rotSpeed * 0.08;
    }

    coreStarMesh.rotation.y += dt * 0.08;

    // Update procedural planet shaders, shadow positions & hover feedback
    for (const entry of nodeMap.values()) {
      entry.planetMat.uniforms.uTime.value = elapsed;
      entry.planetMesh.rotation.y += dt * entry.spinSpeed;

      const isHovered = entry.key === hoveredKey && entry.matched;
      const isSelected = entry.key === selectedKey;
      const hoverTarget = isHovered || isSelected ? 1.0 : 0.0;
      const curHover = entry.planetMat.uniforms.uHover.value;
      entry.planetMat.uniforms.uHover.value = curHover + (hoverTarget - curHover) * Math.min(1, dt * 10);
      entry.atmoMat.uniforms.uHover.value = entry.planetMat.uniforms.uHover.value;

      const scaleTarget = entry.baseScale * (isHovered ? 1.12 : isSelected ? 1.08 : 1.0);
      entry.planetMesh.scale.setScalar(scaleTarget);
      entry.atmoMesh.scale.setScalar(scaleTarget);
      entry.ringMesh.scale.setScalar(scaleTarget);

      entry.group.getWorldPosition(tmpWorldPos);
      entry.ringMat.uniforms.uPlanetWorldPos.value.copy(tmpWorldPos);
    }

    // Animate selection reticle ring around the selected planet
    if (selectedKey && nodeMap.has(selectedKey)) {
      const selEntry = nodeMap.get(selectedKey);
      selEntry.group.getWorldPosition(tmpWorldPos);
      selectRingMesh.position.copy(tmpWorldPos);
      const pulse = 1 + Math.sin(elapsed * 3.0) * 0.06;
      selectRingMesh.scale.setScalar(selEntry.baseScale * pulse);
      selectRingMesh.rotation.z = elapsed * 0.4;
      selectRingMesh.visible = true;
    } else {
      selectRingMesh.visible = false;
    }

    controls.update();
    renderer.render(scene, camera);
  }

  startLoop();

  return {
    unmount() {
      disposed = true;
      stopLoop();

      killCameraTweens();
      for (const tw of activeTweens) {
        tw?.kill?.();
      }
      activeTweens.clear();

      for (const beam of activeBeams) {
        beam.tl?.kill?.();
        beamsGroup.remove(beam.root);
        for (const m of beam.materials) m.dispose();
      }
      activeBeams.clear();

      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('visibilitychange', onVisibilityChange);

      controls.removeEventListener('start', onControlsStart);
      controls.dispose();
      resizeObserver?.disconnect();

      clearLines();
      for (const entry of nodeMap.values()) {
        gsap.killTweensOf(entry.haloSprite.scale);
        entry.planetMat.dispose();
        entry.atmoMat.dispose();
        entry.ringMat.dispose();
        entry.haloMat.dispose();
      }
      nodeMap.clear();
      hitMeshes.length = 0;

      for (const g of astrolabe.geometries) g.dispose();
      for (const m of astrolabe.materials) m.dispose();

      nebulaGeo.dispose();
      nebulaMat.dispose();
      coreStarGeo.dispose();
      coreStarMat.dispose();
      coreInnerHaloMat.dispose();
      coreOuterHaloMat.dispose();
      diskGeo.dispose();
      diskMat.dispose();
      starfield.starGeo.dispose();
      starfield.starMat.dispose();
      planetGeo.dispose();
      atmoGeo.dispose();
      ringGeo.dispose();
      selectRingGeo.dispose();
      selectRingMat.dispose();
      nodeHitGeo.dispose();
      hitMat.dispose();
      beamInnerGeo.dispose();
      beamOuterGeo.dispose();
      shockGeo.dispose();
      glowTexture.dispose();

      renderer.dispose();
      root.remove();
      styleEl?.remove();
    },

    onMessage(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'novel:updated' && msg.novel) {
        const key = getNovelKey(msg.novel);
        if (!key) return;
        const existed = nodeMap.has(key);
        const idx = novelsList.findIndex((n) => getNovelKey(n) === key);
        if (idx >= 0) {
          novelsList[idx] = { ...novelsList[idx], ...msg.novel };
        } else {
          novelsList.push(msg.novel);
        }

        const entry = createOrUpdateNode(msg.novel);
        if (!existed) {
          rebuildConstellations();
          controlsHud.renderChips(getHostsFromNovels());
        }
        applyFilters();
        if (entry) {
          triggerBeam(entry);
        }
      }
    },

    onEcoChange(eco) {
      ecoMode = Boolean(eco);
      nebulaMat.uniforms.uEco.value = ecoMode ? 1 : 0;
      coreStarMat.uniforms.uEco.value = ecoMode ? 1 : 0;
      diskMat.uniforms.uEco.value = ecoMode ? 1 : 0;
      starfield.mesh.count = ecoMode ? MAX_STARS_ECO : MAX_STARS_NORMAL;
      renderer.setPixelRatio(ecoMode ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5));
      for (const entry of nodeMap.values()) {
        updateNodeVisual(entry);
      }
      rebuildConstellations();
      applyFilters();
    },

    onFpsChange(fps) {
      targetFps = Math.max(15, Number(fps) || 60);
      frameInterval = 1000 / targetFps;
    },

    setNovels(nextNovels) {
      syncAllNovels(nextNovels);
    },
  };
}
