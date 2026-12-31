import {
  VietTiny,
  SAMPLE_RATE,
  HF_MODEL_BASE,
  DEFAULT_G2P_BASE,
  MODEL_CACHE_NAME,
} from "../../vendor/viettiny/tts.js";

const ORT_VERSION = "1.31.1";
const ORT_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const LAMEJS_ESM_URL = "https://cdn.jsdelivr.net/npm/@breezystack/lamejs@1.2.7/dist/lamejs.js";

const MP3_KBPS = 64;
const MP3_FRAME_SIZE = 1152;
const PASSAGE_PAUSE_SEC = 0.2;
const SILENCE_PEAK_THRESHOLD = 1e-4;
const MAX_CANCELLED_SESSIONS = 200;
const SPOKEN_CONTENT_RE = /[\p{L}\p{N}]/u;

let engine = null;
let Mp3EncoderCtor = null;
let initPromise = null;
let lastProgressAt = 0;

const cancelledSessions = new Set();

function markSessionCancelled(sessionId) {
  if (sessionId == null) return;
  if (cancelledSessions.has(sessionId)) return;
  if (cancelledSessions.size >= MAX_CANCELLED_SESSIONS) {
    const oldest = cancelledSessions.values().next().value;
    cancelledSessions.delete(oldest);
  }
  cancelledSessions.add(sessionId);
}

function isCancelled(sessionId) {
  return sessionId != null && cancelledSessions.has(sessionId);
}

function postStatus(phase, message, detail = null) {
  self.postMessage({ type: "status", phase, message, detail });
}

function formatProgressMessage(evt) {
  const total = evt.aggregateTotal || 0;
  const loaded = evt.aggregateLoaded || 0;
  if (evt.allCached) {
    return "Đang khởi tạo mô hình VietTiny từ bộ nhớ đệm...";
  }
  if (total > 0) {
    const pct = Math.min(100, Math.round((loaded / total) * 100));
    const mbLoaded = (loaded / (1024 * 1024)).toFixed(1);
    const mbTotal = (total / (1024 * 1024)).toFixed(1);
    return `Đang tải mô hình VietTiny (${pct}% · ${mbLoaded}/${mbTotal} MB)...`;
  }
  return `Đang tải ${evt.label || "mô hình VietTiny"}...`;
}

async function ensureReady() {
  if (engine && Mp3EncoderCtor) return engine;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    postStatus("loading-model", "Đang tải VietTiny-TTS (WASM)...");
    const [ortMod, lameMod] = await Promise.all([
      import(`${ORT_CDN}ort.wasm.min.mjs`),
      import(LAMEJS_ESM_URL),
    ]);

    const ort = ortMod.default || ortMod;
    ort.env.wasm.wasmPaths = ORT_CDN;
    // Keep single-threaded WASM so the app does not require COOP/COEP headers.
    ort.env.wasm.numThreads = 1;

    const Encoder = lameMod.Mp3Encoder || lameMod.default?.Mp3Encoder;
    if (typeof Encoder !== "function") {
      throw new Error("Không nạp được Mp3Encoder từ @breezystack/lamejs");
    }

    const loaded = await VietTiny.load(ort, {
      base: HF_MODEL_BASE,
      g2pBase: DEFAULT_G2P_BASE,
      model: "viettiny_int8.onnx",
      providers: ["wasm"],
      cacheName: MODEL_CACHE_NAME,
      onProgress(evt) {
        const now = performance.now();
        const isDone = evt.total > 0 && evt.loaded >= evt.total;
        if (!isDone && now - lastProgressAt < 120) return;
        lastProgressAt = now;
        postStatus("loading-model", formatProgressMessage(evt), {
          loaded: evt.aggregateLoaded || 0,
          total: evt.aggregateTotal || 0,
          cached: !!evt.allCached,
          file: evt.label || null,
        });
      },
    });

    Mp3EncoderCtor = Encoder;
    engine = loaded;
    postStatus("ready", "VietTiny-TTS đã sẵn sàng.");
    return engine;
  })().catch((err) => {
    initPromise = null;
    const msg = String(err?.message || err);
    postStatus("error", `Lỗi tải VietTiny-TTS: ${msg}`, { error: msg });
    throw err;
  });

  return initPromise;
}

function encodeFloat32ToMp3(audio) {
  const sampleCount = audio.length;
  const pcm = new Int16Array(sampleCount);
  let peak = 0;

  for (let i = 0; i < sampleCount; i++) {
    let s = audio[i];
    if (!Number.isFinite(s)) s = 0;
    else if (s > 1) s = 1;
    else if (s < -1) s = -1;
    const abs = s < 0 ? -s : s;
    if (abs > peak) peak = abs;
    pcm[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }

  if (peak < SILENCE_PEAK_THRESHOLD) {
    return null;
  }

  const encoder = new Mp3EncoderCtor(1, SAMPLE_RATE, MP3_KBPS);
  const chunks = [];
  let totalBytes = 0;

  for (let offset = 0; offset < pcm.length; offset += MP3_FRAME_SIZE) {
    const frame = pcm.subarray(offset, offset + MP3_FRAME_SIZE);
    const encoded = encoder.encodeBuffer(frame);
    if (encoded.length > 0) {
      const copy = new Uint8Array(encoded);
      chunks.push(copy);
      totalBytes += copy.byteLength;
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    const copy = new Uint8Array(flushed);
    chunks.push(copy);
    totalBytes += copy.byteLength;
  }

  if (totalBytes === 0) return null;

  const mp3 = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const chunk of chunks) {
    mp3.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return mp3;
}

function concatFloat32(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const merged = new Float32Array(total);
  let cursor = 0;
  for (const part of parts) {
    merged.set(part, cursor);
    cursor += part.length;
  }
  return merged;
}

async function handleSynthesize({ id, text, slug, sessionId }) {
  if (isCancelled(sessionId)) {
    self.postMessage({ type: "result", id, sessionId, empty: true, cancelled: true, duration: 0 });
    return;
  }

  const cleaned = typeof text === "string" ? text.trim() : "";
  if (!cleaned || !SPOKEN_CONTENT_RE.test(cleaned)) {
    self.postMessage({ type: "result", id, sessionId, empty: true, duration: 0 });
    return;
  }

  const tts = await ensureReady();
  if (isCancelled(sessionId)) {
    self.postMessage({ type: "result", id, sessionId, empty: true, cancelled: true, duration: 0 });
    return;
  }

  postStatus("synthesizing", "Đang tổng hợp giọng đọc trên máy...", { id, sessionId, slug });

  const sentences = await tts.phonemes(cleaned);
  if (isCancelled(sessionId)) {
    self.postMessage({ type: "result", id, sessionId, empty: true, cancelled: true, duration: 0 });
    postStatus("idle", "Sẵn sàng.");
    return;
  }

  const passages = VietTiny.passages(sentences);
  if (!passages.length) {
    self.postMessage({ type: "result", id, sessionId, empty: true, duration: 0 });
    postStatus("idle", "Sẵn sàng.");
    return;
  }

  const targetSlug = slug || "hai_dang";
  const parts = [];
  for (let i = 0; i < passages.length; i++) {
    if (isCancelled(sessionId)) {
      self.postMessage({ type: "result", id, sessionId, empty: true, cancelled: true, duration: 0 });
      postStatus("idle", "Sẵn sàng.");
      return;
    }

    const [phonemes, isEnglish] = passages[i];
    const ids = [0];
    for (const ch of phonemes) {
      const token = tts.vocab[ch];
      if (token !== undefined) ids.push(token);
    }
    ids.push(0);
    if (ids.length <= 2) continue;

    const vec = await (isEnglish ? tts.english(targetSlug) : tts.voice(targetSlug));
    if (isCancelled(sessionId)) {
      self.postMessage({ type: "result", id, sessionId, empty: true, cancelled: true, duration: 0 });
      postStatus("idle", "Sẵn sàng.");
      return;
    }

    if (parts.length > 0) {
      parts.push(new Float32Array(Math.round(SAMPLE_RATE * PASSAGE_PAUSE_SEC)));
    }

    for await (const chunk of tts.ids(ids, vec)) {
      if (isCancelled(sessionId)) {
        self.postMessage({ type: "result", id, sessionId, empty: true, cancelled: true, duration: 0 });
        postStatus("idle", "Sẵn sàng.");
        return;
      }
      if (chunk && chunk.length > 0) {
        parts.push(chunk.slice());
      }
    }
  }

  if (!parts.length) {
    self.postMessage({ type: "result", id, sessionId, empty: true, duration: 0 });
    postStatus("idle", "Sẵn sàng.");
    return;
  }

  const audio = concatFloat32(parts);
  if (audio.length === 0) {
    self.postMessage({ type: "result", id, sessionId, empty: true, duration: 0 });
    postStatus("idle", "Sẵn sàng.");
    return;
  }

  const mp3 = encodeFloat32ToMp3(audio);
  if (!mp3) {
    self.postMessage({ type: "result", id, sessionId, empty: true, duration: 0 });
    postStatus("idle", "Sẵn sàng.");
    return;
  }

  const duration = audio.length / SAMPLE_RATE;
  self.postMessage(
    {
      type: "result",
      id,
      sessionId,
      mp3: mp3.buffer,
      duration,
      empty: false,
    },
    [mp3.buffer]
  );
  postStatus("idle", "Sẵn sàng.");
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === "cancel") {
      markSessionCancelled(msg.sessionId);
      return;
    }
    if (msg.type === "init") {
      await ensureReady();
      return;
    }
    if (msg.type === "synthesize") {
      await handleSynthesize(msg);
      return;
    }
  } catch (err) {
    const errorText = String(err?.message || err);
    if (msg.type === "synthesize") {
      self.postMessage({
        type: "error",
        id: msg.id,
        sessionId: msg.sessionId,
        error: errorText,
      });
      postStatus("idle", `Lỗi tổng hợp: ${errorText}`, { error: errorText });
    } else if (msg.type === "init") {
      self.postMessage({
        type: "error",
        id: msg.id ?? null,
        sessionId: msg.sessionId ?? null,
        error: errorText,
      });
    }
  }
};
