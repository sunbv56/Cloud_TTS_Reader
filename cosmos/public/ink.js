/**
 * /ink — Multiplayer Thủy mặc / Fluid Ripple Shader Studio
 * altare-cosmos module contract:
 *   export function mount(container, ctx)
 *   -> { unmount(), onMessage(msg), onEcoChange(eco), onFpsChange(fps) }
 */

const IDLE_SLEEP_MS = 7200;
const STROKE_THROTTLE_MS = 35;
const CURSOR_THROTTLE_MS = 55;
const CURSOR_STALE_MS = 4500;
const MAX_DT = 0.05;
const MAX_BLOOMS_2D = 120;
const MAX_WAVES_2D = 72;
const MAX_FIREFLIES_GL = 112;

const PALETTES = [
  {
    id: 'thuy-mac',
    label: 'Thủy mặc',
    baseHue: 188,
    accentHue: 46,
    dotVar: 'var(--ink-pal-thuymac)',
    bg: [0.048, 0.068, 0.098],
    bgGlow: [0.11, 0.17, 0.22],
    inkDeep: [0.16, 0.30, 0.36],
    inkMid: [0.46, 0.72, 0.74],
    inkHigh: [0.90, 0.96, 0.93],
    waveGlow: [0.76, 0.92, 0.98],
    shimmer: [0.98, 0.85, 0.52],
    firefly: [0.96, 0.98, 0.82],
    canvasBgRgb: '12, 17, 25',
    canvasBgSolid: 'rgb(12, 17, 25)',
  },
  {
    id: 'neon',
    label: 'Neon tinh vân',
    baseHue: 266,
    accentHue: 192,
    dotVar: 'var(--ink-pal-neon)',
    bg: [0.052, 0.036, 0.115],
    bgGlow: [0.16, 0.09, 0.29],
    inkDeep: [0.22, 0.14, 0.62],
    inkMid: [0.20, 0.78, 1.0],
    inkHigh: [0.94, 0.52, 1.0],
    waveGlow: [0.48, 0.92, 1.0],
    shimmer: [1.0, 0.62, 0.94],
    firefly: [0.76, 0.96, 1.0],
    canvasBgRgb: '13, 9, 29',
    canvasBgSolid: 'rgb(13, 9, 29)',
  },
  {
    id: 'di-hoa',
    label: 'Dị hỏa',
    baseHue: 22,
    accentHue: 48,
    dotVar: 'var(--ink-pal-dihoa)',
    bg: [0.082, 0.030, 0.028],
    bgGlow: [0.22, 0.08, 0.05],
    inkDeep: [0.54, 0.11, 0.06],
    inkMid: [0.98, 0.42, 0.12],
    inkHigh: [1.0, 0.88, 0.44],
    waveGlow: [1.0, 0.66, 0.26],
    shimmer: [1.0, 0.92, 0.58],
    firefly: [1.0, 0.90, 0.48],
    canvasBgRgb: '21, 8, 7',
    canvasBgSolid: 'rgb(21, 8, 7)',
  },
  {
    id: 'ngoc-bich',
    label: 'Ngọc bích',
    baseHue: 158,
    accentHue: 184,
    dotVar: 'var(--ink-pal-ngocbich)',
    bg: [0.028, 0.078, 0.082],
    bgGlow: [0.07, 0.20, 0.19],
    inkDeep: [0.06, 0.36, 0.32],
    inkMid: [0.16, 0.82, 0.62],
    inkHigh: [0.78, 0.99, 0.88],
    waveGlow: [0.48, 0.98, 0.86],
    shimmer: [0.84, 0.98, 0.86],
    firefly: [0.82, 1.0, 0.88],
    canvasBgRgb: '7, 20, 21',
    canvasBgSolid: 'rgb(7, 20, 21)',
  },
  {
    id: 'cuc-quang',
    label: 'Cực quang',
    baseHue: 170,
    accentHue: 222,
    dotVar: 'var(--ink-pal-cucquang)',
    bg: [0.032, 0.062, 0.118],
    bgGlow: [0.07, 0.16, 0.26],
    inkDeep: [0.10, 0.28, 0.56],
    inkMid: [0.18, 0.86, 0.72],
    inkHigh: [0.72, 0.96, 1.0],
    waveGlow: [0.56, 0.98, 0.88],
    shimmer: [0.68, 0.92, 1.0],
    firefly: [0.78, 1.0, 0.94],
    canvasBgRgb: '8, 16, 30',
    canvasBgSolid: 'rgb(8, 16, 30)',
  },
  {
    id: 'ngan-ha',
    label: 'Ngân hà',
    baseHue: 336,
    accentHue: 38,
    dotVar: 'var(--ink-pal-nganha)',
    bg: [0.056, 0.042, 0.098],
    bgGlow: [0.16, 0.10, 0.22],
    inkDeep: [0.30, 0.16, 0.44],
    inkMid: [0.92, 0.56, 0.64],
    inkHigh: [1.0, 0.90, 0.76],
    waveGlow: [0.98, 0.80, 0.72],
    shimmer: [1.0, 0.88, 0.62],
    firefly: [1.0, 0.92, 0.80],
    canvasBgRgb: '14, 11, 25',
    canvasBgSolid: 'rgb(14, 11, 25)',
  },
];

const MODES = [
  { id: 'ink', label: 'Vẽ mực' },
  { id: 'firefly', label: 'Thả đom đóm' },
  { id: 'wave', label: 'Bắn sóng' },
  { id: 'vortex', label: 'Xoáy tinh vân' },
  { id: 'rain', label: 'Mưa sao' },
];

const STYLE_ID = 'ink-playground-styles';

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .ink-root {
      --ink-pal-thuymac: oklch(0.78 0.08 195);
      --ink-pal-neon: oklch(0.72 0.22 285);
      --ink-pal-dihoa: oklch(0.70 0.21 35);
      --ink-pal-ngocbich: oklch(0.74 0.16 162);
      --ink-pal-cucquang: oklch(0.78 0.15 178);
      --ink-pal-nganha: oklch(0.78 0.13 350);
      --ink-surface: var(--color-glass, oklch(0.16 0.024 265 / 0.56));
      --ink-surface-strong: var(--color-glass-strong, oklch(0.17 0.024 265 / 0.86));
      --ink-surface-hover: var(--color-glass-hover, oklch(0.24 0.03 262 / 0.72));
      --ink-border: var(--color-glass-border, oklch(0.88 0.03 240 / 0.14));
      --ink-border-strong: var(--color-glass-border-strong, oklch(0.92 0.04 220 / 0.25));
      --ink-text: var(--color-ink, oklch(0.95 0.01 255));
      --ink-muted: var(--color-ink-muted, oklch(0.76 0.02 252));
      --ink-subtle: var(--color-ink-subtle, oklch(0.58 0.02 255));
      --ink-accent: var(--color-accent, oklch(0.76 0.13 215));
      --ink-accent-strong: var(--color-accent-strong, oklch(0.84 0.11 205));
      --ink-accent-soft: var(--color-accent-soft, oklch(0.76 0.13 215 / 0.18));
      --ink-beam: var(--color-beam, oklch(0.80 0.16 74));
      --ink-beam-strong: var(--color-beam-strong, oklch(0.88 0.14 82));
      --ink-beam-soft: var(--color-beam-soft, oklch(0.80 0.16 74 / 0.20));
      position: relative;
      width: 100%;
      height: 100%;
      overflow: hidden;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      background: var(--color-paper, oklch(0.11 0.02 265));
    }

    .ink-canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      display: block;
      cursor: crosshair;
      touch-action: none;
    }

    .ink-cursor-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      z-index: 4;
    }

    .ink-remote-cursor {
      position: absolute;
      left: 0;
      top: 0;
      width: 10px;
      height: 10px;
      margin: -5px 0 0 -5px;
      border-radius: var(--radius-pill, 999px);
      background: var(--cursor-color, var(--ink-accent));
      box-shadow: 0 0 12px var(--cursor-color, var(--ink-accent)), 0 0 2px var(--ink-text);
      opacity: 0.92;
      will-change: transform, opacity;
      transition: opacity 0.25s ease;
    }

    .ink-hint {
      position: fixed;
      top: 4.1rem;
      left: 50%;
      transform: translateX(-50%);
      z-index: 12;
      pointer-events: none;
      font-size: 0.72rem;
      letter-spacing: 0.015em;
      color: var(--ink-muted);
      background: var(--ink-surface);
      border: 1px solid var(--ink-border);
      padding: 0.28rem 0.76rem;
      border-radius: var(--radius-pill, 999px);
      white-space: nowrap;
      backdrop-filter: blur(var(--blur-glass-sm, 12px));
      -webkit-backdrop-filter: blur(var(--blur-glass-sm, 12px));
      opacity: 0.88;
      transition: opacity 0.5s ease;
    }

    .ink-hint.is-hidden {
      opacity: 0;
    }

    .ink-studio {
      position: fixed;
      left: 50%;
      bottom: calc(5.05rem + env(safe-area-inset-bottom, 0px));
      transform: translateX(-50%);
      z-index: 18;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.34rem;
      max-width: calc(100vw - 1.25rem);
      padding: 0.42rem 0.56rem;
      border-radius: var(--radius-lg, 22px);
      background: var(--ink-surface);
      border: 1px solid var(--ink-border);
      box-shadow: var(--shadow-glass, 0 12px 36px oklch(0.04 0.02 265 / 0.48));
      backdrop-filter: blur(var(--blur-glass, 18px)) saturate(140%);
      -webkit-backdrop-filter: blur(var(--blur-glass, 18px)) saturate(140%);
      color: var(--ink-text);
      font-size: 0.76rem;
    }

    html.is-eco .ink-studio,
    html.is-eco .ink-hint {
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      background: var(--ink-surface-strong);
      border-color: var(--ink-border-strong);
      box-shadow: var(--shadow-glass-eco, 0 6px 18px oklch(0.04 0.02 265 / 0.42));
    }

    .ink-row {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 0.32rem;
      width: 100%;
      overflow-x: auto;
      scrollbar-width: none;
    }

    .ink-row::-webkit-scrollbar {
      display: none;
    }

    .ink-mobile-bar {
      display: none;
      align-items: center;
      justify-content: center;
      gap: 0.28rem;
      width: 100%;
    }

    .ink-collapsible {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.34rem;
      width: 100%;
    }

    .ink-group {
      display: inline-flex;
      align-items: center;
      gap: 0.2rem;
      flex: 0 0 auto;
    }

    .ink-sep {
      width: 1px;
      height: 1.15rem;
      background: var(--ink-border-strong);
      flex: 0 0 auto;
      margin: 0 0.12rem;
    }

    .ink-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: var(--ink-muted);
      font: inherit;
      font-weight: 500;
      font-style: normal;
      line-height: 1;
      white-space: nowrap;
      flex: 0 0 auto;
      min-height: 28px;
      padding: 0 0.6rem;
      border-radius: var(--radius-pill, 999px);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.34rem;
      cursor: pointer;
      transition: background-color var(--dur-fast, 150ms) var(--ease-out, ease),
        color var(--dur-fast, 150ms) var(--ease-out, ease),
        border-color var(--dur-fast, 150ms) var(--ease-out, ease);
    }

    .ink-btn:hover {
      color: var(--ink-text);
      background: var(--ink-surface-hover);
    }

    .ink-btn:focus-visible {
      outline: 2px solid var(--ink-accent-strong);
      outline-offset: 2px;
    }

    .ink-btn.is-active,
    .ink-btn[aria-pressed="true"] {
      color: var(--ink-text);
      background: var(--ink-accent-soft);
      border-color: var(--ink-accent);
    }

    .ink-btn-pal {
      padding: 0 0.52rem;
    }

    .ink-btn-beam {
      color: var(--ink-beam-strong);
      background: var(--ink-beam-soft);
      border-color: var(--ink-beam);
    }

    .ink-btn-beam:hover {
      color: var(--ink-text);
      background: var(--ink-beam-soft);
      border-color: var(--ink-beam-strong);
    }

    .ink-dot {
      width: 9px;
      height: 9px;
      border-radius: var(--radius-pill, 999px);
      display: inline-block;
      flex: 0 0 auto;
      box-shadow: 0 0 0 1px var(--ink-border-strong);
    }

    .ink-slider-wrap {
      display: inline-flex;
      align-items: center;
      gap: 0.38rem;
      padding: 0 0.35rem;
      color: var(--ink-muted);
      font-size: 0.72rem;
      white-space: nowrap;
      flex: 0 0 auto;
    }

    .ink-slider {
      width: 72px;
      height: 4px;
      accent-color: var(--ink-accent-strong);
      cursor: pointer;
    }

    @media (max-width: 768px) {
      .ink-studio {
        bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px));
        max-width: calc(100vw - 0.9rem);
        padding: 0.34rem 0.42rem;
        border-radius: var(--radius-md, 16px);
      }

      .ink-mobile-bar {
        display: flex;
        flex-wrap: nowrap;
      }

      .ink-collapsible {
        display: none;
        padding-top: 0.28rem;
        border-top: 1px solid var(--ink-border);
      }

      .ink-studio.is-open .ink-collapsible {
        display: flex;
      }

      .ink-row {
        flex-wrap: wrap;
        overflow-x: visible;
        gap: 0.24rem;
      }

      .ink-sep {
        display: none;
      }

      .ink-btn {
        min-height: 31px;
        padding: 0 0.52rem;
        font-size: 0.73rem;
      }

      .ink-slider {
        width: 84px;
      }

      .ink-hint {
        top: 3.7rem;
        font-size: 0.68rem;
        max-width: calc(100vw - 1.4rem);
        overflow: hidden;
        text-overflow: ellipsis;
      }
    }

    @media (max-width: 414px) {
      .ink-studio {
        max-width: calc(100vw - 0.65rem);
        padding: 0.3rem 0.36rem;
      }

      .ink-btn {
        padding: 0 0.46rem;
        font-size: 0.7rem;
      }

      .ink-pal-label {
        display: none;
      }

      .ink-btn-pal {
        min-width: 29px;
        padding: 0 0.36rem;
      }
    }

    @media (max-width: 340px) {
      .ink-btn {
        padding: 0 0.4rem;
        font-size: 0.68rem;
      }

      .ink-slider {
        width: 68px;
      }
    }
  `;
  document.head.appendChild(style);
}

function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function isMobileViewport() {
  return window.innerWidth <= 768 || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function hueToRgbNormalized(hue) {
  const h = ((hue % 360) + 360) % 360;
  const s = 0.84;
  const l = 0.68;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [r + m, g + m, b + m];
}

// ---------------------------------------------------------------------------
// GLSL Shaders (WebGL2 GLSL ES 3.00)
// ---------------------------------------------------------------------------

const QUAD_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Wave ping-pong shader:
// R = current wave height, G = previous wave height, B = flow velX, A = flow velY
const WAVE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uWave;
uniform vec2 uTexel;
uniform float uDamp;
uniform float uVelDamp;
uniform vec2 uDropPos;
uniform float uDropStrength;
uniform float uDropRadius;
uniform vec2 uDropVel;
uniform float uWaveMode;

void main() {
  vec4 c = texture(uWave, vUv);
  float hL = texture(uWave, clamp(vUv - vec2(uTexel.x, 0.0), 0.0, 1.0)).r;
  float hR = texture(uWave, clamp(vUv + vec2(uTexel.x, 0.0), 0.0, 1.0)).r;
  float hD = texture(uWave, clamp(vUv - vec2(0.0, uTexel.y), 0.0, 1.0)).r;
  float hU = texture(uWave, clamp(vUv + vec2(0.0, uTexel.y), 0.0, 1.0)).r;

  float hTL = texture(uWave, clamp(vUv + vec2(-uTexel.x, uTexel.y), 0.0, 1.0)).r;
  float hTR = texture(uWave, clamp(vUv + vec2(uTexel.x, uTexel.y), 0.0, 1.0)).r;
  float hBL = texture(uWave, clamp(vUv + vec2(-uTexel.x, -uTexel.y), 0.0, 1.0)).r;
  float hBR = texture(uWave, clamp(vUv + vec2(uTexel.x, -uTexel.y), 0.0, 1.0)).r;

  float avg = (hL + hR + hD + hU) * 0.4 + (hTL + hTR + hBL + hBR) * 0.1;
  float hNext = (avg - c.g) * uDamp;

  vec2 grad = vec2((hL - hR) + (hTL - hTR + hBL - hBR) * 0.25, (hD - hU) + (hBL - hTL + hBR - hTR) * 0.25) * 0.34;
  vec2 vel = (c.ba * uVelDamp) + grad;

  if (uDropStrength != 0.0) {
    vec2 diff = vUv - uDropPos;
    float d = length(diff);
    if (uWaveMode > 0.5) {
      float w1 = max(uDropRadius * 0.26, 0.004);
      float ringOuter = exp(-pow((d - uDropRadius * 0.72) / w1, 2.0));
      float ringInner = exp(-pow((d - uDropRadius * 0.32) / max(w1 * 0.75, 0.003), 2.0));
      float core = exp(-d * d / max(uDropRadius * uDropRadius * 0.18, 0.00018));
      hNext += (ringOuter * 0.9 + ringInner * 0.52 - core * 0.48) * uDropStrength;
      if (d > 0.0001) {
        vel += normalize(diff) * (ringOuter * 0.65 + ringInner * 0.3) * abs(uDropStrength);
      }
    } else {
      float splat = exp(-d * d / max(uDropRadius * uDropRadius, 0.0002));
      hNext += splat * uDropStrength;
      vel += uDropVel * splat;
    }
  }

  hNext = clamp(hNext, -1.8, 1.8);
  float hPrev = clamp(c.r, -1.8, 1.8);
  vel = clamp(vel, -2.4, 2.4);
  fragColor = vec4(hNext, hPrev, vel.x, vel.y);
}
`;

// Ink advection shader:
// R,G,B = luminous dye pigment, A = ink concentration
const INK_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInk;
uniform sampler2D uWave;
uniform vec2 uTexel;
uniform float uDt;
uniform float uFade;
uniform float uManualBilerp;

uniform vec2 uSplatPos;
uniform float uSplatRadius;
uniform float uSplatAmount;
uniform vec3 uSplatColor;
uniform float uSplatMode; // 0 = ink, 1 = firefly, 2 = wave

vec4 sampleTex(sampler2D tex, vec2 uv) {
  vec2 cuv = clamp(uv, 0.0, 1.0);
  if (uManualBilerp < 0.5) {
    return texture(tex, cuv);
  }
  vec2 px = cuv / uTexel - 0.5;
  vec2 f = fract(px);
  vec2 base = (floor(px) + 0.5) * uTexel;
  vec4 a = texture(tex, clamp(base, 0.0, 1.0));
  vec4 b = texture(tex, clamp(base + vec2(uTexel.x, 0.0), 0.0, 1.0));
  vec4 c = texture(tex, clamp(base + vec2(0.0, uTexel.y), 0.0, 1.0));
  vec4 d = texture(tex, clamp(base + uTexel, 0.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
  vec4 w = sampleTex(uWave, vUv);
  vec2 vel = w.ba;
  vec2 backUv = vUv - vel * uTexel * (18.0 * (uDt / 0.016));

  vec4 cur = sampleTex(uInk, backUv);
  vec4 nL = sampleTex(uInk, backUv - vec2(uTexel.x, 0.0));
  vec4 nR = sampleTex(uInk, backUv + vec2(uTexel.x, 0.0));
  vec4 nD = sampleTex(uInk, backUv - vec2(0.0, uTexel.y));
  vec4 nU = sampleTex(uInk, backUv + vec2(0.0, uTexel.y));
  vec4 diffused = mix(cur, (nL + nR + nD + nU) * 0.25, 0.16);

  vec4 col = diffused * uFade;

  if (uSplatAmount > 0.0) {
    vec2 diff = vUv - uSplatPos;
    float d2 = dot(diff, diff);
    float r = max(uSplatRadius, 0.004);
    float r2 = r * r;

    if (uSplatMode < 0.5) {
      float g = exp(-d2 / r2);
      float mask = g * uSplatAmount;
      col.rgb = mix(col.rgb, uSplatColor * 1.15, clamp(mask * 0.68, 0.0, 1.0)) + uSplatColor * mask * 0.34;
      col.a = clamp(col.a + mask * 0.9, 0.0, 1.15);
    } else if (uSplatMode < 1.5) {
      float core = exp(-d2 / max(r2 * 0.16, 0.00003));
      float halo = exp(-d2 / (r2 * 1.8));
      col.rgb += uSplatColor * (core * 1.55 + halo * 0.38) * uSplatAmount;
      col.a = clamp(col.a + (core * 0.95 + halo * 0.28) * uSplatAmount, 0.0, 1.25);
    } else {
      float d = sqrt(d2);
      float rim1 = exp(-pow((d - r * 0.72) / max(r * 0.22, 0.0035), 2.0));
      float rim2 = exp(-pow((d - r * 0.34) / max(r * 0.18, 0.003), 2.0));
      float rims = rim1 + rim2 * 0.65;
      col.rgb += uSplatColor * rims * 0.52 * uSplatAmount;
      col.a = clamp(col.a + rims * 0.36 * uSplatAmount, 0.0, 1.2);
    }
  }

  fragColor = clamp(col, 0.0, 1.45);
}
`;

// Luminous multi-layer display composite shader with manual bilerp + 9-tap soft normal
const DISPLAY_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInk;
uniform sampler2D uWave;
uniform vec2 uTexel;
uniform vec2 uResolution;
uniform float uTime;
uniform float uEco;
uniform float uManualBilerp;

uniform vec3 uBg;
uniform vec3 uBgGlow;
uniform vec3 uInkDeep;
uniform vec3 uInkMid;
uniform vec3 uInkHigh;
uniform vec3 uWaveGlow;
uniform vec3 uShimmer;
uniform vec3 uFireflyColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec4 sampleSmooth(sampler2D tex, vec2 uv) {
  vec2 cuv = clamp(uv, 0.0, 1.0);
  if (uManualBilerp < 0.5) {
    return texture(tex, cuv);
  }
  vec2 px = cuv / uTexel - 0.5;
  vec2 f = fract(px);
  vec2 sf = f * f * (3.0 - 2.0 * f);
  vec2 base = (floor(px) + 0.5) * uTexel;
  vec4 a = texture(tex, clamp(base, 0.0, 1.0));
  vec4 b = texture(tex, clamp(base + vec2(uTexel.x, 0.0), 0.0, 1.0));
  vec4 c = texture(tex, clamp(base + vec2(0.0, uTexel.y), 0.0, 1.0));
  vec4 d = texture(tex, clamp(base + uTexel, 0.0, 1.0));
  return mix(mix(a, b, sf.x), mix(c, d, sf.x), sf.y);
}

vec4 sampleInkSmooth(vec2 uv) {
  vec4 c = sampleSmooth(uInk, uv);
  vec2 e = uTexel * 0.85;
  vec4 crossAvg = (
    sampleSmooth(uInk, uv + vec2(e.x, 0.0)) +
    sampleSmooth(uInk, uv - vec2(e.x, 0.0)) +
    sampleSmooth(uInk, uv + vec2(0.0, e.y)) +
    sampleSmooth(uInk, uv - vec2(0.0, e.y))
  ) * 0.25;
  return mix(c, crossAvg, 0.24);
}

void main() {
  vec2 aspect = vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);

  // 9-tap soft Sobel gradient for silky anti-aliased wave normals
  vec2 t = uTexel * 1.35;
  float hTL = sampleSmooth(uWave, vUv + vec2(-t.x, t.y)).r;
  float hT  = sampleSmooth(uWave, vUv + vec2(0.0, t.y)).r;
  float hTR = sampleSmooth(uWave, vUv + vec2(t.x, t.y)).r;
  float hL  = sampleSmooth(uWave, vUv + vec2(-t.x, 0.0)).r;
  float hR  = sampleSmooth(uWave, vUv + vec2(t.x, 0.0)).r;
  float hBL = sampleSmooth(uWave, vUv + vec2(-t.x, -t.y)).r;
  float hB  = sampleSmooth(uWave, vUv + vec2(0.0, -t.y)).r;
  float hBR = sampleSmooth(uWave, vUv + vec2(t.x, -t.y)).r;

  vec2 normal = vec2(
    (hTL + 2.0 * hL + hBL) - (hTR + 2.0 * hR + hBR),
    (hBL + 2.0 * hB + hBR) - (hTL + 2.0 * hT + hTR)
  ) * 0.28;

  vec2 flow = sampleSmooth(uWave, vUv).ba;
  float speed = length(flow);

  // Subtle chromatic refraction along wave crests
  vec2 rOff = normal * 0.036;
  vec4 inkC = sampleInkSmooth(vUv + rOff);
  float inkR = sampleSmooth(uInk, vUv + rOff * 1.18).r;
  float inkB = sampleSmooth(uInk, vUv + rOff * 0.82).b;
  vec3 refractedDye = vec3(mix(inkC.r, inkR, 0.45), inkC.g, mix(inkC.b, inkB, 0.45));

  // Luminous cosmic water / xuan-paper backdrop gradient
  vec2 centered = (vUv - 0.5) * aspect;
  float dist = length(centered);
  float vig = smoothstep(1.45, 0.12, dist);
  float diag = clamp(vUv.x * 0.42 + vUv.y * 0.58, 0.0, 1.0);
  vec3 col = mix(uBg * 0.84, uBgGlow, diag * 0.62 + vig * 0.34);

  // Soft breathing aurora haze
  float drift = uEco < 0.5 ? sin(uTime * 0.35 + vUv.x * 3.0 - vUv.y * 2.2) * 0.5 + 0.5 : 0.45;
  float haze = exp(-dot(centered, centered) * 1.1) * (0.20 + drift * 0.10);
  col += uInkDeep * haze;

  // Multi-stop luminous ink ramp + dye pigment blend
  float density = clamp(inkC.a, 0.0, 1.0);
  vec3 ramp = mix(uInkDeep, uInkMid, smoothstep(0.03, 0.44, density));
  ramp = mix(ramp, uInkHigh, smoothstep(0.42, 0.90, density));
  vec3 dye = clamp(refractedDye, 0.0, 1.4);
  vec3 inkCol = mix(ramp, dye * 1.12, 0.52);

  col = mix(col, inkCol, smoothstep(0.012, 0.86, density) * 0.94);

  // Additive energy bloom for bright firefly cores & overlapping swirls
  float energy = max(max(dye.r, dye.g), dye.b);
  float bloom = smoothstep(0.28, 1.25, energy);
  col += mix(uInkMid, uFireflyColor, 0.68) * bloom * 0.56;

  // Subtle round twinkling gold-foil / mineral bokeh sparks along active swirls
  if (uEco < 0.5) {
    float aspect = uResolution.x / max(uResolution.y, 1.0);
    vec2 scaled = vec2(vUv.x * aspect, vUv.y) * 92.0;
    vec2 cell = floor(scaled);
    vec2 f = fract(scaled) - 0.5;
    float rnd = hash21(cell);
    float rnd2 = hash21(cell + 17.3);
    vec2 center = (vec2(rnd, rnd2) - 0.5) * 0.52;
    float dist = length(f - center);
    float radius = 0.08 + 0.14 * rnd2;
    float disc = smoothstep(radius, 0.0, dist);
    float core = smoothstep(radius * 0.42, 0.0, dist);
    float twinkle = sin(uTime * 3.8 + rnd * 62.83) * 0.5 + 0.5;
    float spark = step(0.93, rnd) * (disc * 0.55 + core * 0.85) * (0.3 + 0.7 * twinkle);
    float mask = smoothstep(0.08, 0.45, speed + density * 0.35);
    col += uShimmer * spark * mask * 0.75;
  }

  // Iridescent caustic light + dual-specular sheen on wave rims
  vec3 n3 = normalize(vec3(normal * 11.5, 1.0));
  vec3 l1 = normalize(vec3(0.36, 0.56, 0.78));
  vec3 l2 = normalize(vec3(-0.48, 0.28, 0.82));
  float spec1 = pow(max(dot(n3, l1), 0.0), 16.0);
  float spec2 = pow(max(dot(n3, l2), 0.0), 12.0);
  float slope = length(normal);
  float caustic = smoothstep(0.015, 0.22, slope);
  vec3 iridescent = mix(uWaveGlow, uInkHigh, clamp(0.5 + 0.5 * sin(slope * 18.0 + uTime * 1.1), 0.0, 1.0));
  col += iridescent * caustic * 0.38;
  col += mix(uWaveGlow, vec3(1.0), 0.35) * (spec1 * 0.58 + spec2 * 0.24);

  // Subtle paper fiber grain (non-eco only)
  if (uEco < 0.5) {
    float grain = (hash21(vUv * uResolution + fract(uTime) * 3.1) - 0.5) * 0.013;
    col += grain;
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// WebGL2 helpers
// ---------------------------------------------------------------------------

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[ink] Shader compile error:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn('[ink] Program link error:', gl.getProgramInfoLog(prog));
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function probeFloatFboFormat(gl) {
  const extColorFloat = gl.getExtension('EXT_color_buffer_float');
  const extColorHalf = gl.getExtension('EXT_color_buffer_half_float');
  const extHalfLinear = gl.getExtension('OES_texture_half_float_linear');
  const extFloatLinear = gl.getExtension('OES_texture_float_linear');

  const candidates = [];
  if (extColorHalf || extColorFloat) {
    candidates.push({
      name: 'RGBA16F',
      internalFormat: gl.RGBA16F,
      format: gl.RGBA,
      type: gl.HALF_FLOAT,
      filter: extHalfLinear ? gl.LINEAR : gl.NEAREST,
      manualBilerp: !extHalfLinear,
    });
  }
  if (extColorFloat) {
    candidates.push({
      name: 'RGBA32F',
      internalFormat: gl.RGBA32F,
      format: gl.RGBA,
      type: gl.FLOAT,
      filter: extFloatLinear ? gl.LINEAR : gl.NEAREST,
      manualBilerp: !extFloatLinear,
    });
  }

  for (const cand of candidates) {
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, cand.filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, cand.filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    let complete = false;
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, cand.internalFormat, 4, 4, 0, cand.format, cand.type, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      complete = status === gl.FRAMEBUFFER_COMPLETE && gl.getError() === gl.NO_ERROR;
    } catch {
      complete = false;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    if (complete) return cand;
  }
  return null;
}

function createFboTarget(gl, size, fmt) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fmt.filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fmt.filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, fmt.internalFormat, size, size, 0, fmt.format, fmt.type, null);

  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { tex, fbo, size };
}

function createPingPong(gl, size, fmt) {
  return {
    read: createFboTarget(gl, size, fmt),
    write: createFboTarget(gl, size, fmt),
    swap() {
      const tmp = this.read;
      this.read = this.write;
      this.write = tmp;
    },
    destroy() {
      gl.deleteFramebuffer(this.read.fbo);
      gl.deleteTexture(this.read.tex);
      gl.deleteFramebuffer(this.write.fbo);
      gl.deleteTexture(this.write.tex);
    },
    clear() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.read.fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.write.fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    },
  };
}

// ---------------------------------------------------------------------------
// Module entry point
// ---------------------------------------------------------------------------

export function mount(container, ctx = {}) {
  ensureStyles();

  let eco = Boolean(ctx.isEco?.());
  let targetFps = Number(ctx.getTargetFps?.()) === 30 ? 30 : 60;
  let paletteIndex = 0;
  let currentMode = 'ink';
  let brushScale = 1.0;
  let spreadScale = 1.1;
  let autoFlow = !eco && !prefersReducedMotion();
  let drawerOpen = false;
  let destroyed = false;
  let contextLost = false;
  let useFallback2D = false;

  let width = Math.max(container.clientWidth || window.innerWidth, 1);
  let height = Math.max(container.clientHeight || window.innerHeight, 1);

  const root = document.createElement('div');
  root.className = 'ink-root';

  let canvas = document.createElement('canvas');
  canvas.className = 'ink-canvas';
  canvas.setAttribute('aria-label', 'Mặt nước thủy mặc tương tác');
  root.appendChild(canvas);

  const cursorLayer = document.createElement('div');
  cursorLayer.className = 'ink-cursor-layer';
  root.appendChild(cursorLayer);

  const hint = document.createElement('div');
  hint.className = 'ink-hint';
  hint.textContent = 'Kéo để vẽ · Bấm bảng màu để đổi sắc độ ánh sáng';
  root.appendChild(hint);

  // Studio toolbar (collapsible on mobile <= 768px)
  const studio = document.createElement('div');
  studio.className = 'ink-studio';
  studio.setAttribute('role', 'toolbar');
  studio.setAttribute('aria-label', 'Bảng điều khiển thủy mặc');

  const mobileBar = document.createElement('div');
  mobileBar.className = 'ink-mobile-bar';

  const mobileToggleBtn = document.createElement('button');
  mobileToggleBtn.type = 'button';
  mobileToggleBtn.className = 'ink-btn';
  mobileToggleBtn.textContent = 'Bảng vẽ';
  mobileToggleBtn.setAttribute('aria-expanded', 'false');
  mobileToggleBtn.addEventListener('click', () => {
    drawerOpen = !drawerOpen;
    studio.classList.toggle('is-open', drawerOpen);
    mobileToggleBtn.setAttribute('aria-expanded', String(drawerOpen));
    mobileToggleBtn.classList.toggle('is-active', drawerOpen);
  });

  const mobileAutoBtn = document.createElement('button');
  mobileAutoBtn.type = 'button';
  mobileAutoBtn.className = 'ink-btn';
  mobileAutoBtn.textContent = 'Tự chảy';
  mobileAutoBtn.setAttribute('aria-pressed', String(autoFlow));
  mobileAutoBtn.addEventListener('click', () => toggleAutoFlow());

  const mobileClearBtn = document.createElement('button');
  mobileClearBtn.type = 'button';
  mobileClearBtn.className = 'ink-btn ink-btn-beam';
  mobileClearBtn.textContent = 'Xóa mặt nước';
  mobileClearBtn.addEventListener('click', () => clearSurface(true));

  mobileBar.appendChild(mobileToggleBtn);
  mobileBar.appendChild(mobileAutoBtn);
  mobileBar.appendChild(mobileClearBtn);
  studio.appendChild(mobileBar);

  const collapsible = document.createElement('div');
  collapsible.className = 'ink-collapsible';

  // Row 1: Palettes + Modes
  const row1 = document.createElement('div');
  row1.className = 'ink-row';

  const palGroup = document.createElement('div');
  palGroup.className = 'ink-group';
  const palButtons = new Map();

  for (let i = 0; i < PALETTES.length; i += 1) {
    const pal = PALETTES[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ink-btn ink-btn-pal' + (i === paletteIndex ? ' is-active' : '');
    btn.title = pal.label;
    btn.setAttribute('aria-label', 'Bảng màu ' + pal.label);

    const dot = document.createElement('span');
    dot.className = 'ink-dot';
    dot.style.background = pal.dotVar;
    btn.appendChild(dot);

    const lbl = document.createElement('span');
    lbl.className = 'ink-pal-label';
    lbl.textContent = pal.label;
    btn.appendChild(lbl);

    btn.addEventListener('click', () => setPalette(i));
    palButtons.set(i, btn);
    palGroup.appendChild(btn);
  }
  row1.appendChild(palGroup);

  const sep1 = document.createElement('span');
  sep1.className = 'ink-sep';
  row1.appendChild(sep1);

  const modeGroup = document.createElement('div');
  modeGroup.className = 'ink-group';
  const modeButtons = new Map();

  for (const m of MODES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ink-btn' + (m.id === currentMode ? ' is-active' : '');
    btn.textContent = m.label;
    btn.setAttribute('aria-pressed', String(m.id === currentMode));
    btn.addEventListener('click', () => setMode(m.id));
    modeButtons.set(m.id, btn);
    modeGroup.appendChild(btn);
  }
  row1.appendChild(modeGroup);
  collapsible.appendChild(row1);

  // Row 2: Sliders + Actions
  const row2 = document.createElement('div');
  row2.className = 'ink-row';

  const sizeWrap = document.createElement('label');
  sizeWrap.className = 'ink-slider-wrap';
  const sizeLabel = document.createElement('span');
  sizeLabel.textContent = 'Cỡ bút';
  const sizeInput = document.createElement('input');
  sizeInput.type = 'range';
  sizeInput.className = 'ink-slider';
  sizeInput.min = '0.5';
  sizeInput.max = '2.0';
  sizeInput.step = '0.05';
  sizeInput.value = String(brushScale);
  sizeInput.setAttribute('aria-label', 'Cỡ bút');
  sizeInput.addEventListener('input', () => {
    brushScale = clamp(Number(sizeInput.value), 0.5, 2.0);
  });
  sizeWrap.appendChild(sizeLabel);
  sizeWrap.appendChild(sizeInput);
  row2.appendChild(sizeWrap);

  const spreadWrap = document.createElement('label');
  spreadWrap.className = 'ink-slider-wrap';
  const spreadLabel = document.createElement('span');
  spreadLabel.textContent = 'Độ lan';
  const spreadInput = document.createElement('input');
  spreadInput.type = 'range';
  spreadInput.className = 'ink-slider';
  spreadInput.min = '0.5';
  spreadInput.max = '1.8';
  spreadInput.step = '0.05';
  spreadInput.value = String(spreadScale);
  spreadInput.setAttribute('aria-label', 'Độ lan');
  spreadInput.addEventListener('input', () => {
    spreadScale = clamp(Number(spreadInput.value), 0.5, 1.8);
  });
  spreadWrap.appendChild(spreadLabel);
  spreadWrap.appendChild(spreadInput);
  row2.appendChild(spreadWrap);

  const sep2 = document.createElement('span');
  sep2.className = 'ink-sep';
  row2.appendChild(sep2);

  const actionGroup = document.createElement('div');
  actionGroup.className = 'ink-group';

  const autoFlowBtn = document.createElement('button');
  autoFlowBtn.type = 'button';
  autoFlowBtn.className = 'ink-btn' + (autoFlow ? ' is-active' : '');
  autoFlowBtn.textContent = 'Tự chảy';
  autoFlowBtn.setAttribute('aria-pressed', String(autoFlow));
  autoFlowBtn.addEventListener('click', () => toggleAutoFlow());
  actionGroup.appendChild(autoFlowBtn);

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'ink-btn';
  saveBtn.textContent = 'Lưu ảnh';
  saveBtn.addEventListener('click', () => exportPng());
  actionGroup.appendChild(saveBtn);

  const inviteBtn = document.createElement('button');
  inviteBtn.type = 'button';
  inviteBtn.className = 'ink-btn';
  inviteBtn.textContent = 'Mời bạn';
  inviteBtn.addEventListener('click', () => copyInviteLink());
  actionGroup.appendChild(inviteBtn);

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'ink-btn ink-btn-beam';
  clearBtn.textContent = 'Xóa mặt nước';
  clearBtn.addEventListener('click', () => clearSurface(true));
  actionGroup.appendChild(clearBtn);

  row2.appendChild(actionGroup);
  collapsible.appendChild(row2);
  studio.appendChild(collapsible);
  root.appendChild(studio);
  container.appendChild(root);

  const remoteCursors = new Map();
  let localClientId = ctx.getClientId?.() || null;
  let hintTimer = window.setTimeout(() => {
    hint.classList.add('is-hidden');
  }, 6000);

  let isDrawing = false;
  let activePointerId = null;
  let lastPointer = null;
  let lastStrokeEmitAt = 0;
  let lastCursorEmitAt = 0;
  let lastActivityAt = performance.now();
  let nextAutoFlowAt = performance.now() + 1400;
  let rafId = 0;
  let sleeping = false;
  let lastFrameAt = performance.now();
  let elapsedTime = 0;
  let initialPulseDone = false;

  const pendingStrokes = [];
  const fireflies = [];

  let gl = null;
  let fboFmt = null;
  let simSize = 512;
  let wavePP = null;
  let inkPP = null;
  let waveProg = null;
  let inkProg = null;
  let displayProg = null;
  let quadVao = null;
  let quadBuf = null;
  let waveLocs = null;
  let inkLocs = null;
  let displayLocs = null;

  let ctx2d = null;
  const blooms2D = [];
  const waves2D = [];

  function computeSimSize() {
    if (eco || isMobileViewport()) return 256;
    return window.innerWidth >= 1440 ? 640 : 512;
  }

  function computeDpr() {
    const cap = eco ? 1.0 : 1.75;
    return Math.min(window.devicePixelRatio || 1, cap);
  }

  function getPalette() {
    return PALETTES[paletteIndex] || PALETTES[0];
  }

  function syncAutoFlowButtons() {
    autoFlowBtn.classList.toggle('is-active', autoFlow);
    autoFlowBtn.setAttribute('aria-pressed', String(autoFlow));
    mobileAutoBtn.classList.toggle('is-active', autoFlow);
    mobileAutoBtn.setAttribute('aria-pressed', String(autoFlow));
  }

  function toggleAutoFlow() {
    autoFlow = !autoFlow;
    syncAutoFlowButtons();
    if (autoFlow) {
      nextAutoFlowAt = performance.now() + 260;
      wake();
    }
    ctx.toast?.(autoFlow ? 'Đã bật tự chảy' : 'Đã tắt tự chảy', 'info');
  }

  function setPalette(idx) {
    paletteIndex = clamp(idx, 0, PALETTES.length - 1);
    for (const [k, btn] of palButtons) {
      btn.classList.toggle('is-active', k === paletteIndex);
    }
    wake();
    renderSingleFrame(0.016);
  }

  function setMode(mode) {
    if (!MODES.some((m) => m.id === mode)) return;
    currentMode = mode;
    for (const [k, btn] of modeButtons) {
      const active = k === currentMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    wake();
  }

  function exportPng() {
    try {
      renderSingleFrame(0.016);
      const dataUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `altare-ink-${getPalette().id}-${Date.now()}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      ctx.toast?.('Đã lưu ảnh PNG', 'info');
    } catch {
      ctx.toast?.('Không thể xuất ảnh trên trình duyệt này', 'warn');
    }
  }

  async function copyInviteLink() {
    const url = window.location.href;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(url);
        ctx.toast?.('Đã sao chép liên kết mời bạn', 'info');
        return;
      }
    } catch {
      // Fallback below
    }
    ctx.toast?.('Hãy sao chép đường dẫn từ thanh địa chỉ', 'warn');
  }

  function destroyWebGL() {
    if (!gl) return;
    if (wavePP) {
      wavePP.destroy();
      wavePP = null;
    }
    if (inkPP) {
      inkPP.destroy();
      inkPP = null;
    }
    if (waveProg) {
      gl.deleteProgram(waveProg);
      waveProg = null;
    }
    if (inkProg) {
      gl.deleteProgram(inkProg);
      inkProg = null;
    }
    if (displayProg) {
      gl.deleteProgram(displayProg);
      displayProg = null;
    }
    if (quadBuf) {
      gl.deleteBuffer(quadBuf);
      quadBuf = null;
    }
    if (quadVao) {
      gl.deleteVertexArray(quadVao);
      quadVao = null;
    }
    waveLocs = null;
    inkLocs = null;
    displayLocs = null;
  }

  function initWebGL() {
    destroyWebGL();
    if (!gl) {
      try {
        gl = canvas.getContext('webgl2', {
          alpha: false,
          antialias: false,
          depth: false,
          stencil: false,
          premultipliedAlpha: false,
          preserveDrawingBuffer: false,
          powerPreference: eco ? 'low-power' : 'default',
        });
      } catch {
        gl = null;
      }
    }
    if (!gl) return false;

    fboFmt = probeFloatFboFormat(gl);
    if (!fboFmt) {
      gl = null;
      return false;
    }

    waveProg = createProgram(gl, QUAD_VERT, WAVE_FRAG);
    inkProg = createProgram(gl, QUAD_VERT, INK_FRAG);
    displayProg = createProgram(gl, QUAD_VERT, DISPLAY_FRAG);
    if (!waveProg || !inkProg || !displayProg) {
      destroyWebGL();
      gl = null;
      return false;
    }

    quadVao = gl.createVertexArray();
    quadBuf = gl.createBuffer();
    gl.bindVertexArray(quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    waveLocs = {
      uWave: gl.getUniformLocation(waveProg, 'uWave'),
      uTexel: gl.getUniformLocation(waveProg, 'uTexel'),
      uDamp: gl.getUniformLocation(waveProg, 'uDamp'),
      uVelDamp: gl.getUniformLocation(waveProg, 'uVelDamp'),
      uDropPos: gl.getUniformLocation(waveProg, 'uDropPos'),
      uDropStrength: gl.getUniformLocation(waveProg, 'uDropStrength'),
      uDropRadius: gl.getUniformLocation(waveProg, 'uDropRadius'),
      uDropVel: gl.getUniformLocation(waveProg, 'uDropVel'),
      uWaveMode: gl.getUniformLocation(waveProg, 'uWaveMode'),
    };

    inkLocs = {
      uInk: gl.getUniformLocation(inkProg, 'uInk'),
      uWave: gl.getUniformLocation(inkProg, 'uWave'),
      uTexel: gl.getUniformLocation(inkProg, 'uTexel'),
      uDt: gl.getUniformLocation(inkProg, 'uDt'),
      uFade: gl.getUniformLocation(inkProg, 'uFade'),
      uManualBilerp: gl.getUniformLocation(inkProg, 'uManualBilerp'),
      uSplatPos: gl.getUniformLocation(inkProg, 'uSplatPos'),
      uSplatRadius: gl.getUniformLocation(inkProg, 'uSplatRadius'),
      uSplatAmount: gl.getUniformLocation(inkProg, 'uSplatAmount'),
      uSplatColor: gl.getUniformLocation(inkProg, 'uSplatColor'),
      uSplatMode: gl.getUniformLocation(inkProg, 'uSplatMode'),
    };

    displayLocs = {
      uInk: gl.getUniformLocation(displayProg, 'uInk'),
      uWave: gl.getUniformLocation(displayProg, 'uWave'),
      uTexel: gl.getUniformLocation(displayProg, 'uTexel'),
      uResolution: gl.getUniformLocation(displayProg, 'uResolution'),
      uTime: gl.getUniformLocation(displayProg, 'uTime'),
      uEco: gl.getUniformLocation(displayProg, 'uEco'),
      uManualBilerp: gl.getUniformLocation(displayProg, 'uManualBilerp'),
      uBg: gl.getUniformLocation(displayProg, 'uBg'),
      uBgGlow: gl.getUniformLocation(displayProg, 'uBgGlow'),
      uInkDeep: gl.getUniformLocation(displayProg, 'uInkDeep'),
      uInkMid: gl.getUniformLocation(displayProg, 'uInkMid'),
      uInkHigh: gl.getUniformLocation(displayProg, 'uInkHigh'),
      uWaveGlow: gl.getUniformLocation(displayProg, 'uWaveGlow'),
      uShimmer: gl.getUniformLocation(displayProg, 'uShimmer'),
      uFireflyColor: gl.getUniformLocation(displayProg, 'uFireflyColor'),
    };

    simSize = computeSimSize();
    wavePP = createPingPong(gl, simSize, fboFmt);
    inkPP = createPingPong(gl, simSize, fboFmt);
    return true;
  }

  function initFallback2D() {
    useFallback2D = true;
    const replacement = document.createElement('canvas');
    replacement.className = 'ink-canvas';
    replacement.setAttribute('aria-label', 'Mặt nước thủy mặc tương tác');
    canvas.replaceWith(replacement);
    canvas = replacement;
    attachCanvasListeners();
    ctx2d = canvas.getContext('2d');
    ctx.setFallbackBadge?.('2D fallback');
    resize();
  }

  function resize() {
    if (destroyed) return;
    width = Math.max(root.clientWidth || window.innerWidth, 1);
    height = Math.max(root.clientHeight || window.innerHeight, 1);
    const dpr = computeDpr();
    canvas.width = Math.max(Math.round(width * dpr), 1);
    canvas.height = Math.max(Math.round(height * dpr), 1);

    if (!useFallback2D && gl && !contextLost) {
      const nextSim = computeSimSize();
      if (nextSim !== simSize && fboFmt) {
        simSize = nextSim;
        if (wavePP) wavePP.destroy();
        if (inkPP) inkPP.destroy();
        wavePP = createPingPong(gl, simSize, fboFmt);
        inkPP = createPingPong(gl, simSize, fboFmt);
      }
      wake();
      renderSingleFrame(0.016);
    } else if (ctx2d) {
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      wake();
      render2D(0.016);
    }
  }

  function clearSurface(emitNetwork) {
    pendingStrokes.length = 0;
    fireflies.length = 0;
    blooms2D.length = 0;
    waves2D.length = 0;

    if (!useFallback2D && gl && !contextLost && wavePP && inkPP) {
      wavePP.clear();
      inkPP.clear();
      renderSingleFrame(0.016);
    } else if (ctx2d) {
      ctx2d.fillStyle = getPalette().canvasBgSolid;
      ctx2d.fillRect(0, 0, width, height);
    }

    if (emitNetwork) {
      ctx.send?.({ type: 'ink:clear' });
    }
    wake();
  }

  function enqueueStroke(stroke) {
    if (!stroke || typeof stroke !== 'object') return;
    const x = clamp(Number(stroke.x), 0, 1);
    const y = clamp(Number(stroke.y), 0, 1);
    const vx = clamp(Number(stroke.vx) || 0, -2.5, 2.5);
    const vy = clamp(Number(stroke.vy) || 0, -2.5, 2.5);
    const hue = clamp(Number.isFinite(Number(stroke.hue)) ? Number(stroke.hue) : getPalette().baseHue, 0, 360);
    const radius = clamp(Number(stroke.radius) || 0.04, 0.006, 0.2);
    const mode = stroke.mode === 'firefly' || stroke.mode === 'wave' ? stroke.mode : 'ink';

    pendingStrokes.push({ x, y, vx, vy, hue, radius, mode });
    if (pendingStrokes.length > 260) {
      pendingStrokes.splice(0, pendingStrokes.length - 260);
    }

    if (mode === 'firefly') {
      const count = eco ? 1 : 2;
      for (let i = 0; i < count; i += 1) {
        if (fireflies.length >= MAX_FIREFLIES_GL) fireflies.shift();
        fireflies.push({
          x: clamp(x + (Math.random() - 0.5) * 0.025, 0, 1),
          y: clamp(y + (Math.random() - 0.5) * 0.025, 0, 1),
          vx: vx * 0.08 + (Math.random() - 0.5) * 0.028,
          vy: vy * 0.08 - 0.014 - Math.random() * 0.02,
          hue,
          life: 1.0,
          radius: radius * (0.58 + Math.random() * 0.45),
        });
      }
    }

    if (useFallback2D) {
      const rgb = hueToRgbNormalized(hue);
      const r = Math.round(rgb[0] * 255);
      const g = Math.round(rgb[1] * 255);
      const b = Math.round(rgb[2] * 255);
      if (mode === 'wave') {
        if (waves2D.length >= MAX_WAVES_2D) waves2D.shift();
        waves2D.push({
          x,
          y,
          r: 8,
          maxR: Math.max(width, height) * (0.14 + radius * 1.5),
          alpha: 0.78,
          color: `${r},${g},${b}`,
        });
      } else if (mode === 'ink') {
        if (blooms2D.length >= MAX_BLOOMS_2D) blooms2D.shift();
        blooms2D.push({
          x,
          y,
          vx: vx * 0.14,
          vy: vy * 0.14,
          r: Math.max(width, height) * radius * 0.75,
          alpha: 0.48,
          color: `${r},${g},${b}`,
        });
      }
    }

    wake();
  }

  function stepWaveGL(drop) {
    gl.useProgram(waveProg);
    gl.bindVertexArray(quadVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, wavePP.write.fbo);
    gl.viewport(0, 0, simSize, simSize);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, wavePP.read.tex);
    gl.uniform1i(waveLocs.uWave, 0);
    gl.uniform2f(waveLocs.uTexel, 1 / simSize, 1 / simSize);
    gl.uniform1f(waveLocs.uDamp, eco ? 0.972 : 0.984);
    gl.uniform1f(waveLocs.uVelDamp, 0.968);

    if (drop) {
      const gy = 1.0 - drop.y;
      const isWave = drop.mode === 'wave';
      const strength = (isWave ? 0.78 : drop.mode === 'firefly' ? 0.2 : 0.38) * spreadScale;
      const r = isWave ? clamp(drop.radius * 1.55, 0.02, 0.16) : clamp(drop.radius * 1.08, 0.015, 0.13);
      gl.uniform2f(waveLocs.uDropPos, drop.x, gy);
      gl.uniform1f(waveLocs.uDropStrength, strength);
      gl.uniform1f(waveLocs.uDropRadius, r);
      gl.uniform2f(waveLocs.uDropVel, drop.vx * 1.2 * spreadScale, -drop.vy * 1.2 * spreadScale);
      gl.uniform1f(waveLocs.uWaveMode, isWave ? 1.0 : 0.0);
    } else {
      gl.uniform2f(waveLocs.uDropPos, -10, -10);
      gl.uniform1f(waveLocs.uDropStrength, 0.0);
      gl.uniform1f(waveLocs.uDropRadius, 0.04);
      gl.uniform2f(waveLocs.uDropVel, 0, 0);
      gl.uniform1f(waveLocs.uWaveMode, 0.0);
    }

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    wavePP.swap();
  }

  function stepInkGL(dt, splat) {
    gl.useProgram(inkProg);
    gl.bindVertexArray(quadVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, inkPP.write.fbo);
    gl.viewport(0, 0, simSize, simSize);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inkPP.read.tex);
    gl.uniform1i(inkLocs.uInk, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, wavePP.read.tex);
    gl.uniform1i(inkLocs.uWave, 1);

    gl.uniform2f(inkLocs.uTexel, 1 / simSize, 1 / simSize);
    gl.uniform1f(inkLocs.uDt, dt);
    gl.uniform1f(inkLocs.uFade, eco ? 0.992 : 0.9958);
    gl.uniform1f(inkLocs.uManualBilerp, fboFmt && fboFmt.manualBilerp ? 1.0 : 0.0);

    if (splat) {
      const rgb = hueToRgbNormalized(splat.hue);
      const gy = 1.0 - splat.y;
      const modeNum = splat.mode === 'firefly' ? 1.0 : splat.mode === 'wave' ? 2.0 : 0.0;
      const baseAmount = splat.mode === 'firefly' ? 0.62 : splat.mode === 'wave' ? 0.5 : 0.52;
      const amount = clamp(baseAmount * spreadScale, 0.2, 1.25);
      const rad = splat.mode === 'firefly' ? clamp(splat.radius * 0.54, 0.008, 0.038) : splat.radius;
      gl.uniform2f(inkLocs.uSplatPos, splat.x, gy);
      gl.uniform1f(inkLocs.uSplatRadius, rad);
      gl.uniform1f(inkLocs.uSplatAmount, amount);
      gl.uniform3f(inkLocs.uSplatColor, rgb[0], rgb[1], rgb[2]);
      gl.uniform1f(inkLocs.uSplatMode, modeNum);
    } else {
      gl.uniform2f(inkLocs.uSplatPos, -10, -10);
      gl.uniform1f(inkLocs.uSplatRadius, 0.04);
      gl.uniform1f(inkLocs.uSplatAmount, 0.0);
      gl.uniform3f(inkLocs.uSplatColor, 0, 0, 0);
      gl.uniform1f(inkLocs.uSplatMode, 0.0);
    }

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    inkPP.swap();
  }

  function renderDisplayGL() {
    const pal = getPalette();
    gl.useProgram(displayProg);
    gl.bindVertexArray(quadVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inkPP.read.tex);
    gl.uniform1i(displayLocs.uInk, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, wavePP.read.tex);
    gl.uniform1i(displayLocs.uWave, 1);

    gl.uniform2f(displayLocs.uTexel, 1 / simSize, 1 / simSize);
    gl.uniform2f(displayLocs.uResolution, canvas.width, canvas.height);
    gl.uniform1f(displayLocs.uTime, elapsedTime);
    gl.uniform1f(displayLocs.uEco, eco ? 1.0 : 0.0);
    gl.uniform1f(displayLocs.uManualBilerp, fboFmt && fboFmt.manualBilerp ? 1.0 : 0.0);

    gl.uniform3f(displayLocs.uBg, pal.bg[0], pal.bg[1], pal.bg[2]);
    gl.uniform3f(displayLocs.uBgGlow, pal.bgGlow[0], pal.bgGlow[1], pal.bgGlow[2]);
    gl.uniform3f(displayLocs.uInkDeep, pal.inkDeep[0], pal.inkDeep[1], pal.inkDeep[2]);
    gl.uniform3f(displayLocs.uInkMid, pal.inkMid[0], pal.inkMid[1], pal.inkMid[2]);
    gl.uniform3f(displayLocs.uInkHigh, pal.inkHigh[0], pal.inkHigh[1], pal.inkHigh[2]);
    gl.uniform3f(displayLocs.uWaveGlow, pal.waveGlow[0], pal.waveGlow[1], pal.waveGlow[2]);
    gl.uniform3f(displayLocs.uShimmer, pal.shimmer[0], pal.shimmer[1], pal.shimmer[2]);
    gl.uniform3f(displayLocs.uFireflyColor, pal.firefly[0], pal.firefly[1], pal.firefly[2]);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  function stepFireflies(dt) {
    for (let i = fireflies.length - 1; i >= 0; i -= 1) {
      const f = fireflies[i];
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.vx += Math.sin(elapsedTime * 3.1 + i * 1.7) * 0.016 * dt;
      f.life -= dt * 0.25;
      if (f.life <= 0 || f.x < -0.05 || f.x > 1.05 || f.y < -0.05 || f.y > 1.05) {
        fireflies.splice(i, 1);
      }
    }
  }

  function spawnAutoFlowBurst(now) {
    const pal = getPalette();
    const roll = Math.random();
    const x = 0.16 + Math.random() * 0.68;
    const y = 0.18 + Math.random() * 0.62;
    const hueShift = Math.random() < 0.35 ? pal.accentHue : pal.baseHue;
    const hue = ((hueShift + (Math.random() - 0.5) * 32) % 360 + 360) % 360;

    if (roll < 0.45) {
      const angle = Math.random() * Math.PI * 2;
      enqueueStroke({
        x,
        y,
        vx: Math.cos(angle) * 0.55,
        vy: Math.sin(angle) * 0.42,
        hue,
        radius: 0.058 * brushScale,
        mode: 'ink',
      });
    } else if (roll < 0.78) {
      enqueueStroke({
        x,
        y,
        vx: 0,
        vy: 0,
        hue,
        radius: 0.062 * brushScale,
        mode: 'wave',
      });
    } else {
      enqueueStroke({
        x,
        y,
        vx: (Math.random() - 0.5) * 0.2,
        vy: -0.25,
        hue,
        radius: 0.036 * brushScale,
        mode: 'firefly',
      });
    }

    nextAutoFlowAt = now + 1200 + Math.random() * 1000;
  }

  function renderSingleFrame(dt) {
    if (destroyed || contextLost) return;
    if (useFallback2D) {
      render2D(dt);
      return;
    }
    if (!gl || !wavePP || !inkPP) return;

    stepFireflies(dt);

    const maxBatch = Math.min(pendingStrokes.length, 6);
    if (maxBatch > 0) {
      for (let i = 0; i < maxBatch; i += 1) {
        const s = pendingStrokes.shift();
        stepWaveGL(s);
        stepInkGL(dt, s);
      }
    } else {
      stepWaveGL(null);
      stepInkGL(dt, null);
    }

    if (fireflies.length > 0) {
      const n = Math.min(fireflies.length, eco ? 1 : 3);
      for (let i = 0; i < n; i += 1) {
        const idx = (i + Math.floor(elapsedTime * 15)) % fireflies.length;
        const f = fireflies[idx];
        stepInkGL(dt, {
          x: f.x,
          y: f.y,
          vx: f.vx,
          vy: f.vy,
          hue: f.hue,
          radius: f.radius * clamp(f.life, 0.28, 1.0),
          mode: 'firefly',
        });
      }
    }

    renderDisplayGL();
  }

  function render2D(dt) {
    if (!ctx2d) return;
    const pal = getPalette();

    const baseFade = 0.11;
    const fadeAlpha = clamp(1 - Math.pow(1 - baseFade, dt * 60), 0.02, 0.45);
    ctx2d.fillStyle = `rgba(${pal.canvasBgRgb}, ${fadeAlpha.toFixed(4)})`;
    ctx2d.fillRect(0, 0, width, height);

    for (let i = blooms2D.length - 1; i >= 0; i -= 1) {
      const b = blooms2D[i];
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.r += 28 * spreadScale * dt;
      b.alpha -= 0.12 * dt;
      if (b.alpha <= 0.01) {
        blooms2D.splice(i, 1);
        continue;
      }
      const px = b.x * width;
      const py = b.y * height;
      const grad = ctx2d.createRadialGradient(px, py, 0, px, py, b.r);
      grad.addColorStop(0, `rgba(${b.color},${b.alpha.toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(${b.color},${(b.alpha * 0.48).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${b.color},0)`);
      ctx2d.fillStyle = grad;
      ctx2d.beginPath();
      ctx2d.arc(px, py, b.r, 0, Math.PI * 2);
      ctx2d.fill();
    }

    ctx2d.lineWidth = 1.7;
    for (let i = waves2D.length - 1; i >= 0; i -= 1) {
      const w = waves2D[i];
      w.r += 160 * spreadScale * dt;
      w.alpha -= 0.36 * dt;
      if (w.alpha <= 0.01 || w.r >= w.maxR) {
        waves2D.splice(i, 1);
        continue;
      }
      const px = w.x * width;
      const py = w.y * height;
      ctx2d.strokeStyle = `rgba(${w.color},${w.alpha.toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(px, py, w.r, 0, Math.PI * 2);
      ctx2d.stroke();

      if (w.r > 18) {
        ctx2d.strokeStyle = `rgba(${w.color},${(w.alpha * 0.52).toFixed(3)})`;
        ctx2d.beginPath();
        ctx2d.arc(px, py, w.r * 0.62, 0, Math.PI * 2);
        ctx2d.stroke();
      }
    }

    stepFireflies(dt);
    for (let i = 0; i < fireflies.length; i += 1) {
      const f = fireflies[i];
      const rgb = hueToRgbNormalized(f.hue);
      const px = f.x * width;
      const py = f.y * height;
      const rr = Math.max(6, Math.min(width, height) * f.radius * 0.72);
      const grad = ctx2d.createRadialGradient(px, py, 0, px, py, rr);
      grad.addColorStop(0, `rgba(255,255,255,${(f.life * 0.94).toFixed(3)})`);
      grad.addColorStop(
        0.35,
        `rgba(${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)},${(f.life * 0.62).toFixed(3)})`,
      );
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx2d.fillStyle = grad;
      ctx2d.beginPath();
      ctx2d.arc(px, py, rr, 0, Math.PI * 2);
      ctx2d.fill();
    }
  }

  function updateRemoteCursors(dt, now) {
    const lerp = clamp(dt * 12, 0.08, 0.45);
    for (const [cid, cur] of remoteCursors) {
      if (now - cur.lastSeen > CURSOR_STALE_MS) {
        cur.el.remove();
        remoteCursors.delete(cid);
        continue;
      }
      cur.x += (cur.tx - cur.x) * lerp;
      cur.y += (cur.ty - cur.y) * lerp;
      const px = cur.x * width;
      const py = cur.y * height;
      cur.el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
      const fade = now - cur.lastSeen > CURSOR_STALE_MS - 1200 ? 0.25 : 0.9;
      cur.el.style.opacity = String(fade);
    }
  }

  function wake() {
    lastActivityAt = performance.now();
    if (destroyed || document.hidden || contextLost) return;
    if (sleeping || !rafId) {
      sleeping = false;
      lastFrameAt = performance.now();
      rafId = window.requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    rafId = 0;
    if (destroyed || document.hidden || contextLost) {
      sleeping = true;
      return;
    }

    const minFrameMs = 1000 / (targetFps || 60);
    const rawDeltaMs = now - lastFrameAt;
    if (rawDeltaMs < minFrameMs - 1.5) {
      rafId = window.requestAnimationFrame(tick);
      return;
    }

    lastFrameAt = now;
    const dt = clamp(rawDeltaMs / 1000, 0.004, MAX_DT);
    elapsedTime += dt;

    if (autoFlow && now >= nextAutoFlowAt) {
      spawnAutoFlowBurst(now);
    }

    renderSingleFrame(dt);
    updateRemoteCursors(dt, now);

    const idleMs = now - lastActivityAt;
    const hasPending = pendingStrokes.length > 0 || fireflies.length > 0 || isDrawing;
    if (!autoFlow && !hasPending && remoteCursors.size === 0 && idleMs > IDLE_SLEEP_MS) {
      sleeping = true;
      return;
    }

    rafId = window.requestAnimationFrame(tick);
  }

  // -------------------------------------------------------------------------
  // Pointer input handling
  // -------------------------------------------------------------------------

  function getNormalizedPointer(e) {
    const rect = canvas.getBoundingClientRect();
    const x = clamp((e.clientX - rect.left) / Math.max(rect.width, 1), 0, 1);
    const y = clamp((e.clientY - rect.top) / Math.max(rect.height, 1), 0, 1);
    return { x, y };
  }

  function emitSingleStroke(x, y, vx, vy, radius, mode, hueOverride) {
    const pal = getPalette();
    const baseHue = Number.isFinite(hueOverride) ? hueOverride : pal.baseHue;
    const hueJitter = (Math.random() - 0.5) * 28;
    const hue = ((baseHue + hueJitter) % 360 + 360) % 360;
    const safeMode = mode === 'firefly' || mode === 'wave' ? mode : 'ink';
    const payload = {
      type: 'ink:stroke',
      x: Number(clamp(x, 0, 1).toFixed(4)),
      y: Number(clamp(y, 0, 1).toFixed(4)),
      vx: Number(clamp(vx, -2.2, 2.2).toFixed(4)),
      vy: Number(clamp(vy, -2.2, 2.2).toFixed(4)),
      hue: Math.round(hue),
      radius: Number(clamp(radius, 0.01, 0.16).toFixed(4)),
      mode: safeMode,
    };

    enqueueStroke(payload);

    const now = performance.now();
    if (now - lastStrokeEmitAt >= STROKE_THROTTLE_MS) {
      lastStrokeEmitAt = now;
      ctx.send?.(payload);
    }
  }

  function emitModeAction(x, y, vx, vy, baseRadius) {
    const pal = getPalette();
    const r = baseRadius * brushScale;

    if (currentMode === 'vortex') {
      const spin = elapsedTime * 5.2;
      const offset = 0.028 * brushScale;
      const ax = x + Math.cos(spin) * offset;
      const ay = y + Math.sin(spin) * offset;
      const bx = x - Math.cos(spin) * offset;
      const by = y - Math.sin(spin) * offset;
      emitSingleStroke(ax, ay, -Math.sin(spin) * 1.15 + vx * 0.4, Math.cos(spin) * 1.15 + vy * 0.4, r * 0.9, 'ink', pal.baseHue);
      emitSingleStroke(bx, by, Math.sin(spin) * 1.15 + vx * 0.4, -Math.cos(spin) * 1.15 + vy * 0.4, r * 0.85, 'ink', pal.accentHue);
      return;
    }

    if (currentMode === 'rain') {
      const drops = eco ? 2 : 3;
      for (let i = 0; i < drops; i += 1) {
        const dx = (Math.random() - 0.5) * 0.11;
        const dy = (Math.random() - 0.5) * 0.11;
        const hue = i % 2 === 0 ? pal.baseHue : pal.accentHue;
        emitSingleStroke(x + dx, y + dy, 0, 0, r * (0.68 + Math.random() * 0.48), 'wave', hue);
      }
      return;
    }

    emitSingleStroke(x, y, vx, vy, r, currentMode, pal.baseHue);
  }

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    if (activePointerId !== null) return;
    activePointerId = e.pointerId;
    isDrawing = true;
    hint.classList.add('is-hidden');
    const pt = getNormalizedPointer(e);
    lastPointer = pt;
    const baseRad = currentMode === 'wave' ? 0.062 : currentMode === 'firefly' ? 0.04 : 0.048;
    emitModeAction(pt.x, pt.y, 0, 0, baseRad);
  }

  function onPointerMove(e) {
    if (isDrawing && activePointerId !== null && e.pointerId !== activePointerId) return;
    const pt = getNormalizedPointer(e);
    const now = performance.now();

    if (now - lastCursorEmitAt >= CURSOR_THROTTLE_MS) {
      lastCursorEmitAt = now;
      ctx.send?.({
        type: 'ink:cursor',
        x: Number(pt.x.toFixed(4)),
        y: Number(pt.y.toFixed(4)),
        hue: getPalette().baseHue,
      });
    }

    if (!isDrawing) return;

    const prev = lastPointer || pt;
    const vx = clamp((pt.x - prev.x) * 28, -2.2, 2.2);
    const vy = clamp((pt.y - prev.y) * 28, -2.2, 2.2);
    lastPointer = pt;

    const speed = Math.hypot(vx, vy);
    const rad =
      currentMode === 'wave' || currentMode === 'rain'
        ? clamp(0.046 + speed * 0.015, 0.036, 0.088)
        : currentMode === 'firefly'
          ? clamp(0.03 + speed * 0.008, 0.024, 0.056)
          : clamp(0.036 + speed * 0.012, 0.03, 0.078);

    emitModeAction(pt.x, pt.y, vx, vy, rad);
  }

  function onPointerUp(e) {
    if (activePointerId !== null && e && e.pointerId !== activePointerId) return;
    activePointerId = null;
    isDrawing = false;
    lastPointer = null;
  }

  function onVisibilityChange() {
    if (document.hidden) {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      sleeping = true;
    } else {
      lastFrameAt = performance.now();
      nextAutoFlowAt = performance.now() + 900;
      if (autoFlow || pendingStrokes.length > 0 || fireflies.length > 0 || remoteCursors.size > 0 || isDrawing) {
        wake();
      }
    }
  }

  function onContextLost(e) {
    e.preventDefault();
    contextLost = true;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    sleeping = true;
  }

  function onContextRestored() {
    contextLost = false;
    if (initWebGL()) {
      resize();
      triggerAmbientOpening();
      wake();
    } else {
      initFallback2D();
    }
  }

  function attachCanvasListeners() {
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    canvas.addEventListener('webglcontextrestored', onContextRestored, false);
  }

  function detachCanvasListeners() {
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('webglcontextlost', onContextLost, false);
    canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
  }

  function triggerAmbientOpening() {
    if (initialPulseDone) return;
    initialPulseDone = true;
    const pal = getPalette();
    enqueueStroke({ x: 0.42, y: 0.46, vx: 0.52, vy: -0.22, hue: pal.baseHue, radius: 0.078, mode: 'ink' });
    enqueueStroke({ x: 0.58, y: 0.52, vx: -0.42, vy: 0.24, hue: pal.accentHue, radius: 0.072, mode: 'wave' });
    enqueueStroke({ x: 0.5, y: 0.42, vx: 0.06, vy: -0.14, hue: (pal.baseHue + 36) % 360, radius: 0.042, mode: 'firefly' });
  }

  function upsertRemoteCursor(cid, x, y, hue) {
    if (!cid) return;
    const now = performance.now();
    const nx = clamp(Number(x), 0, 1);
    const ny = clamp(Number(y), 0, 1);
    const nhue = clamp(Number(hue) || getPalette().baseHue, 0, 360);
    const color = `oklch(0.78 0.16 ${nhue.toFixed(1)})`;

    let cur = remoteCursors.get(cid);
    if (!cur) {
      const el = document.createElement('div');
      el.className = 'ink-remote-cursor';
      el.style.setProperty('--cursor-color', color);
      cursorLayer.appendChild(el);
      cur = { x: nx, y: ny, tx: nx, ty: ny, hue: nhue, el, lastSeen: now };
      remoteCursors.set(cid, cur);
    } else {
      cur.tx = nx;
      cur.ty = ny;
      cur.lastSeen = now;
      if (Math.abs(cur.hue - nhue) > 4) {
        cur.hue = nhue;
        cur.el.style.setProperty('--cursor-color', color);
      }
    }
    wake();
  }

  attachCanvasListeners();
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', onVisibilityChange);

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  if (resizeObserver) resizeObserver.observe(root);

  if (!initWebGL()) {
    initFallback2D();
  } else {
    resize();
  }

  triggerAmbientOpening();
  wake();

  // -------------------------------------------------------------------------
  // Public module API
  // -------------------------------------------------------------------------

  return {
    onMessage(msg) {
      if (!msg || typeof msg !== 'object' || destroyed) return;

      const myId = ctx.getClientId?.() || localClientId;

      if (msg.type === 'welcome') {
        if (msg.clientId) localClientId = msg.clientId;
        if (Array.isArray(msg.inkReplay)) {
          for (const s of msg.inkReplay) {
            enqueueStroke(s);
          }
        }
        return;
      }

      if (msg.type === 'ink:batch' && Array.isArray(msg.strokes)) {
        for (const s of msg.strokes) {
          if (myId && s && s.cid === myId) continue;
          enqueueStroke(s);
        }
        return;
      }

      if (msg.type === 'ink:cursors') {
        const list = Array.isArray(msg.cursors)
          ? msg.cursors
          : msg.cursors && typeof msg.cursors === 'object'
            ? Object.entries(msg.cursors).map(([cid, c]) => ({ cid, ...c }))
            : [];
        for (const c of list) {
          const cid = c.cid || c.clientId || c.id;
          if (myId && cid === myId) continue;
          upsertRemoteCursor(cid, c.x, c.y, c.hue);
        }
        return;
      }

      if (msg.type === 'ink:cursor:leave') {
        const cid = msg.cid || msg.clientId || msg.id;
        if (cid && remoteCursors.has(cid)) {
          remoteCursors.get(cid).el.remove();
          remoteCursors.delete(cid);
        }
        return;
      }

      if (msg.type === 'ink:clear') {
        clearSurface(false);
        return;
      }

      if (msg.type === 'ink:clear:denied') {
        const retryMs = Number(msg.retryAfterMs) || 0;
        const secs = Math.max(1, Math.ceil(retryMs / 1000));
        ctx.toast?.(`Chờ thêm ${secs}s để xóa lại`, 'warn');
      }
    },

    onEcoChange(nextEco) {
      eco = Boolean(nextEco);
      if (eco && autoFlow) {
        autoFlow = false;
        syncAutoFlowButtons();
      }
      if (!useFallback2D && gl && !contextLost) {
        const nextSim = computeSimSize();
        if (nextSim !== simSize && fboFmt) {
          simSize = nextSim;
          if (wavePP) wavePP.destroy();
          if (inkPP) inkPP.destroy();
          wavePP = createPingPong(gl, simSize, fboFmt);
          inkPP = createPingPong(gl, simSize, fboFmt);
        }
      }
      resize();
    },

    onFpsChange(nextFps) {
      targetFps = Number(nextFps) === 30 ? 30 : 60;
      wake();
    },

    unmount() {
      if (destroyed) return;
      destroyed = true;

      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (hintTimer) {
        window.clearTimeout(hintTimer);
        hintTimer = 0;
      }

      detachCanvasListeners();
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibilityChange);

      if (resizeObserver) {
        resizeObserver.disconnect();
      }

      for (const cur of remoteCursors.values()) {
        cur.el.remove();
      }
      remoteCursors.clear();

      if (gl) {
        destroyWebGL();
        try {
          const loseExt = gl.getExtension('WEBGL_lose_context');
          if (loseExt) loseExt.loseContext();
        } catch {
          // Ignore optional context loss failures
        }
        gl = null;
      }

      ctx2d = null;
      pendingStrokes.length = 0;
      fireflies.length = 0;
      blooms2D.length = 0;
      waves2D.length = 0;

      root.remove();
    },
  };
}
