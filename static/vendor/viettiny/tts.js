// VietTiny-TTS in the browser: ONNX Runtime Web runs the same streaming loop as chotu_tts.inference.onnx.
import { loadG2P } from "./g2p.js?v=0.6.1";

export const SAMPLE_RATE = 24000;
export const HF_MODEL_BASE = "https://huggingface.co/anhnq1130/VietTiny-TTS/resolve/main/";
export const DEFAULT_G2P_BASE = "/static/vendor/viettiny/";
export const MODEL_CACHE_NAME = "viettiny-models-v0.6.1";

const LOOKAHEAD = 160, PAUSE = 0.2; // the encoder sees the rest of the sentence; seconds between two passages
const PASSAGE = 330; // phonemes read in one go, as in the training passages
const VERSION = "?v=0.6"; // so that a cached older model is never mixed with this code

function withTrailingSlash(url) {
  return url.endsWith("/") ? url : `${url}/`;
}

async function fetchCachedBytes(url, { cacheName = MODEL_CACHE_NAME, onProgress = null, label = url } = {}) {
  let cache = null;
  if (cacheName && typeof caches !== "undefined") {
    try {
      cache = await caches.open(cacheName);
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        const buf = await hit.arrayBuffer();
        if (onProgress) onProgress({ label, url, loaded: buf.byteLength, total: buf.byteLength, cached: true });
        return new Uint8Array(buf);
      }
    } catch {
      cache = null;
    }
  }

  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);

  const total = Number(r.headers.get("content-length")) || 0;
  let out;
  if (onProgress && r.body && typeof r.body.getReader === "function") {
    const reader = r.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress({ label, url, loaded, total, cached: false });
    }
    out = new Uint8Array(loaded);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.byteLength;
    }
  } else {
    out = new Uint8Array(await r.arrayBuffer());
    if (onProgress) onProgress({ label, url, loaded: out.byteLength, total: total || out.byteLength, cached: false });
  }

  if (cache) {
    try {
      const contentType = r.headers.get("content-type") || "application/octet-stream";
      await cache.put(
        url,
        new Response(out.slice().buffer, {
          status: 200,
          headers: {
            "Content-Type": contentType,
            "Content-Length": String(out.byteLength),
          },
        })
      );
    } catch {
      // Ignore cache quota/private-mode errors and continue with in-memory bytes.
    }
  }
  return out;
}

async function fetchCachedJson(url, opts) {
  const b = await fetchCachedBytes(url, opts);
  return JSON.parse(new TextDecoder().decode(b));
}

export class VietTiny {
  /**
   * ort: the onnxruntime-web module.
   * base: folder/URL hosting the ONNX model weights, vocab.json, and voice vectors.
   * g2pBase: folder/URL hosting local lexicon.txt.gz and letters.onnx.
   * providers: ["wasm"], ["webgpu"], in Node ["cpu"].
   * first, grow: phonemes in the first piece of audio, and how many more in each next one.
   */
  static async load(
    ort,
    {
      base = HF_MODEL_BASE,
      g2pBase = DEFAULT_G2P_BASE,
      model = "viettiny_int8.onnx",
      g2p = null,
      providers = ["wasm"],
      first = 2,
      grow = 8,
      cacheName = MODEL_CACHE_NAME,
      onProgress = null,
      onStatus = null,
    } = {}
  ) {
    const modelBase = withTrailingSlash(base);
    const localG2pBase = withTrailingSlash(g2pBase);
    const t = new VietTiny();
    const fileProgress = new Map();
    const handleProgress = (evt) => {
      if (!onProgress) return;
      fileProgress.set(evt.label, evt);
      let loaded = 0;
      let total = 0;
      let allCached = true;
      for (const item of fileProgress.values()) {
        loaded += item.loaded || 0;
        total += item.total || item.loaded || 0;
        if (!item.cached) allCached = false;
      }
      onProgress({ ...evt, aggregateLoaded: loaded, aggregateTotal: total, allCached });
    };

    if (onStatus) onStatus({ phase: "loading-model", message: "Đang tải mô hình VietTiny..." });
    const [m, r, vocab, g] = await Promise.all([
      fetchCachedBytes(modelBase + model + VERSION, { cacheName, onProgress: handleProgress, label: model }),
      fetchCachedBytes(modelBase + "viettiny_rhythm.onnx" + VERSION, { cacheName, onProgress: handleProgress, label: "viettiny_rhythm.onnx" }),
      fetchCachedJson(modelBase + "vocab.json" + VERSION, { cacheName, onProgress: handleProgress, label: "vocab.json" }),
      g2p || loadG2P(localG2pBase + "lexicon.txt.gz", ort, localG2pBase + "letters.onnx", providers.includes("cpu") ? ["cpu"] : ["wasm"]),
    ]);
    const open = (x) => ort.InferenceSession.create(x, { executionProviders: providers });
    Object.assign(t, {
      first,
      grow,
      ort,
      base: modelBase,
      g2pBase: localG2pBase,
      cacheName,
      onProgress,
      vocab,
      g2p: g,
      voices: new Map(),
      styles: new Map(),
      session: await open(m),
      rhythm: await open(r),
    });
    // Recurrent state: every input beyond the five below, starting at zero.
    t.states = t.session.inputNames.filter((n) => !["phoneme_chunk", "voice_vec", "commit_len", "hint", "log_dur"].includes(n));
    t.meta = Object.fromEntries((t.session.inputMetadata || []).map((x) => [x.name, x]));
    return t;
  }

  async voice(slug) {
    if (!this.voices.has(slug)) {
      const b = await fetchCachedBytes(`${this.base}voices/${slug}.bin${VERSION}`, {
        cacheName: this.cacheName,
        label: `voices/${slug}.bin`,
      });
      const vec = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 4));
      this.voices.set(slug, new this.ort.Tensor("float32", vec, [1, vec.length]));
    }
    return this.voices.get(slug);
  }

  /** The voice as it reads all-English sentences: its own timbre, another rhythm (first part of the vector). */
  async english(slug) {
    if (!this.styles.has(slug)) {
      const v = Float32Array.from((await this.voice(slug)).data);
      const b = await fetchCachedBytes(`${this.base}voices/en/${slug}.bin${VERSION}`, {
        cacheName: this.cacheName,
        label: `voices/en/${slug}.bin`,
      });
      const style = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 4));
      v.set(style.length > v.length ? style.subarray(0, v.length) : style);
      this.styles.set(slug, new this.ort.Tensor("float32", v, [1, v.length]));
    }
    return this.styles.get(slug);
  }

  zeros() {
    const T = this.ort.Tensor;
    return Object.fromEntries(this.states.map((n) => {
      const { type, shape } = this.meta[n], dims = shape.map((d) => (typeof d === "number" ? d : 1)), k = dims.reduce((a, b) => a * b, 1);
      return [n, type === "int64" ? new T("int64", new BigInt64Array(k), dims) : new T("float32", new Float32Array(k), dims)];
    }));
  }

  /** One passage of phoneme ids -> audio chunks. */
  async *ids(ids, vec) {
    const T = this.ort.Tensor;
    const int = (x) => new T("int64", BigInt64Array.from(x, BigInt), [1, x.length]);
    const { hint, log_dur } = await this.rhythm.run({ phonemes: int(ids), voice_vec: vec }), d = hint.dims[2]; // reads the whole text once
    let state = this.zeros(), n = this.first;
    for (let pos = 0; pos < ids.length; n += this.grow) {
      const c = Math.min(n, ids.length - pos), w = ids.slice(pos, pos + c + LOOKAHEAD);
      const text = { hint: new T("float32", hint.data.slice(pos * d, (pos + w.length) * d), [1, w.length, d]), log_dur: new T("float32", log_dur.data.slice(pos, pos + w.length), [1, w.length]) };
      const out = await this.session.run({ ...state, ...text, voice_vec: vec, phoneme_chunk: int(w), commit_len: new T("int64", BigInt64Array.of(BigInt(c)), [1]) });
      state = Object.fromEntries(this.states.map((k) => [k, out[`new_${k}`] || state[k]]));
      pos += c;
      yield out[this.session.outputNames[0]].data;
    }
  }

  /** Text -> [phonemes, is it an English sentence] of every sentence. */
  async phonemes(text) {
    await this.g2p.learn(text);
    return this.g2p.styled(text);
  }

  /** Join neighbouring sentences, so that the voice reads on from one to the next. English ones stay apart: they have a rhythm of their own. */
  static passages(sentences) {
    const out = [], len = (s) => [...s].length;
    for (const [s, english] of sentences) {
      const last = out.at(-1);
      if (last && last[1] === english && len(last[0]) + 1 + len(s) <= PASSAGE) last[0] += " " + s;
      else out.push([s, english]);
    }
    return out;
  }

  /** Text -> pieces of audio (Float32Array), each as soon as it is ready. */
  async *stream(text, slug = "hai_dang") {
    for (const [i, [p, english]] of VietTiny.passages(await this.phonemes(text)).entries()) {
      if (i) yield new Float32Array(SAMPLE_RATE * PAUSE);
      yield* this.ids([0, ...[...p].map((c) => this.vocab[c]).filter((x) => x !== undefined), 0], await (english ? this.english(slug) : this.voice(slug)));
    }
  }

  /** Text -> Float32Array at 24 kHz. */
  async synthesize(text, slug = "hai_dang", onProgress = () => {}) {
    const sentences = VietTiny.passages(await this.phonemes(text)), parts = [];
    for (const [i, [p, english]] of sentences.entries()) {
      const vec = await (english ? this.english(slug) : this.voice(slug));
      if (i) parts.push(new Float32Array(SAMPLE_RATE * PAUSE));
      const ids = [0, ...[...p].map((c) => this.vocab[c]).filter((x) => x !== undefined), 0];
      for await (const a of this.ids(ids, vec)) parts.push(a);
      onProgress(i + 1, sentences.length);
      await new Promise((r) => setTimeout(r)); // let the page repaint
    }
    const out = new Float32Array(parts.reduce((s, a) => s + a.length, 0));
    let at = 0;
    for (const a of parts) out.set(a, at), (at += a.length);
    return out;
  }
}

/** Float32Array -> 16-bit mono WAV. */
export function wav(audio) {
  const b = new DataView(new ArrayBuffer(44 + audio.length * 2)), str = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"), b.setUint32(4, 36 + audio.length * 2, true), str(8, "WAVEfmt "), b.setUint32(16, 16, true), b.setUint16(20, 1, true), b.setUint16(22, 1, true);
  b.setUint32(24, SAMPLE_RATE, true), b.setUint32(28, SAMPLE_RATE * 2, true), b.setUint16(32, 2, true), b.setUint16(34, 16, true), str(36, "data"), b.setUint32(40, audio.length * 2, true);
  for (let i = 0; i < audio.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, audio[i])) * 32767, true);
  return new Blob([b.buffer], { type: "audio/wav" });
}
