(function (global) {
  "use strict";

  const VIETTINY_VOICE_PREFIX = "viettiny:";
  const MAX_CANCELLED_SESSIONS = 200;

  const GENDER_LABELS = {
    male: "Nam",
    female: "Nữ",
  };

  const REGION_LABELS = {
    north: "Bắc",
    central: "Trung",
    south: "Nam",
  };

  const RAW_VOICES = [
    ["truc_ly", "Trúc Ly", "female", "north"],
    ["ngoc_huyen", "Ngọc Huyền", "female", "north"],
    ["hai_dang", "Hải Đăng", "male", "north"],
    ["adam_bua", "Adam bựa", "male", "north"],
    ["thien_minh", "Thiện Minh", "male", "north"],
    ["mai_anh", "Mai Anh", "female", "north"],
    ["thien_tam_duc", "Thiền Tâm Đức", "male", "north"],
    ["minh_duc", "Minh Đức", "male", "north"],
    ["pham_tuyen", "Phạm Tuyên", "male", "north"],
    ["xuan_vinh", "Xuân Vĩnh", "male", "north"],
    ["thanh_binh", "Thanh Bình", "male", "north"],
    ["ngoc_linh", "Ngọc Linh", "female", "north"],
    ["doan_trang", "Đoan Trang", "female", "north"],
    ["quynh_anh", "Quỳnh Anh", "female", "north"],
    ["quoc_tuan", "Quốc Tuấn", "male", "north"],
    ["quang_son", "Quang Sơn", "male", "central"],
    ["ngoc_tran", "Ngọc Trân", "female", "central"],
    ["thai_son", "Thái Sơn", "male", "south"],
    ["thuc_doan", "Thục Đoan", "female", "south"],
    ["thuy_dung", "Thùy Dung", "female", "south"],
    ["minh_triet", "Minh Triết", "male", "south"],
    ["my_duyen", "Mỹ Duyên", "female", "south"],
    ["duc_tri", "Đức Trí", "male", "south"],
    ["kim_thanh", "Kim Thanh", "female", "south"],
  ];

  const VOICES = RAW_VOICES.map(([slug, name, gender, region]) => ({
    id: `${VIETTINY_VOICE_PREFIX}${slug}`,
    slug,
    name,
    gender,
    region,
    label: `${name} (${GENDER_LABELS[gender]} - ${REGION_LABELS[region]})`,
  }));

  const VOICE_SLUG_SET = new Set(VOICES.map((v) => v.slug));

  const WORKER_URL = (() => {
    try {
      const current = typeof document !== "undefined" ? document.currentScript?.src : null;
      if (current) return new URL("./viettiny-worker.js", current).href;
    } catch {
      // Fallback to root-relative path below.
    }
    return "/static/js/modules/viettiny-worker.js";
  })();

  let worker = null;
  let nextRequestId = 1;
  let activeTask = null;
  let readyState = "idle"; // idle | loading | ready | error
  let preloadPromise = null;
  let preloadWaiters = [];
  const queue = [];
  const statusListeners = new Set();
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

  function isSessionCancelled(sessionId) {
    return sessionId != null && cancelledSessions.has(sessionId);
  }

  function emitStatus(status) {
    if (activeTask && typeof activeTask.onStatus === "function") {
      try {
        activeTask.onStatus(status);
      } catch {
        // Listener errors must not disrupt synthesis.
      }
    }
    for (const listener of statusListeners) {
      try {
        listener(status);
      } catch {
        // Listener errors must not disrupt synthesis.
      }
    }
  }

  function settlePreloadWaiters(err = null) {
    const waiters = preloadWaiters;
    preloadWaiters = [];
    preloadPromise = null;
    for (const waiter of waiters) {
      if (err) waiter.reject(err);
      else waiter.resolve();
    }
  }

  function cancelledResult() {
    return { mp3: null, duration: 0, empty: true, cancelled: true };
  }

  function resetWorker(err = null) {
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // Ignore terminate errors.
      }
      worker = null;
    }
    readyState = err ? "error" : "idle";
    if (err) {
      settlePreloadWaiters(err);
      if (activeTask) {
        const task = activeTask;
        activeTask = null;
        if (isSessionCancelled(task.sessionId)) task.resolve(cancelledResult());
        else task.reject(err);
      }
      while (queue.length > 0) {
        const item = queue.shift();
        if (isSessionCancelled(item.sessionId)) item.resolve(cancelledResult());
        else item.reject(err);
      }
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    const w = new Worker(WORKER_URL, { type: "module" });

    w.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === "status") {
        if (msg.phase === "loading-model") readyState = "loading";
        else if (msg.phase === "ready") {
          readyState = "ready";
          settlePreloadWaiters(null);
        } else if (msg.phase === "error") {
          readyState = "error";
        }
        emitStatus({
          phase: msg.phase,
          message: msg.message || "",
          detail: msg.detail || null,
        });
        return;
      }

      if (msg.type === "result") {
        if (activeTask && activeTask.id === msg.id) {
          const task = activeTask;
          activeTask = null;
          if (msg.cancelled || isSessionCancelled(task.sessionId)) {
            task.resolve(cancelledResult());
          } else {
            task.resolve({
              mp3: msg.mp3 || null,
              duration: typeof msg.duration === "number" ? msg.duration : 0,
              empty: !!msg.empty,
            });
          }
          pumpQueue();
        }
        return;
      }

      if (msg.type === "error") {
        const err = new Error(msg.error || "Lỗi không xác định từ VietTiny worker");
        if (msg.id != null && activeTask && activeTask.id === msg.id) {
          const task = activeTask;
          activeTask = null;
          if (isSessionCancelled(task.sessionId)) task.resolve(cancelledResult());
          else task.reject(err);
          pumpQueue();
        } else if (preloadWaiters.length > 0) {
          readyState = "error";
          settlePreloadWaiters(err);
        }
      }
    };

    w.onerror = (event) => {
      const message = event?.message || "VietTiny Web Worker gặp sự cố";
      resetWorker(new Error(message));
    };

    w.onmessageerror = () => {
      resetWorker(new Error("Không thể đọc dữ liệu trả về từ VietTiny Web Worker"));
    };

    worker = w;
    return w;
  }

  function pumpQueue() {
    if (activeTask) return;
    while (queue.length > 0) {
      const next = queue.shift();
      if (isSessionCancelled(next.sessionId)) {
        next.resolve(cancelledResult());
        continue;
      }
      activeTask = next;
      try {
        const w = ensureWorker();
        w.postMessage({
          type: "synthesize",
          id: next.id,
          text: next.text,
          slug: next.slug,
          sessionId: next.sessionId,
        });
      } catch (err) {
        activeTask = null;
        next.reject(err);
        continue;
      }
      return;
    }
  }

  function isSupported() {
    return typeof WebAssembly === "object" && typeof Worker === "function";
  }

  function isVietTinyVoice(voice) {
    return typeof voice === "string" && voice.startsWith(VIETTINY_VOICE_PREFIX);
  }

  /**
   * Strips the "viettiny:" prefix and validates against the 24 known voice slugs.
   * Returns null if the voice string does not carry the prefix or the slug is unknown.
   */
  function getVoiceSlug(voice) {
    if (!isVietTinyVoice(voice)) return null;
    const slug = voice.slice(VIETTINY_VOICE_PREFIX.length);
    return VOICE_SLUG_SET.has(slug) ? slug : null;
  }

  function getVoices() {
    return VOICES.map((voice) => ({ ...voice }));
  }

  function preload(onStatus) {
    if (!isSupported()) {
      return Promise.reject(new Error("Trình duyệt không hỗ trợ WebAssembly hoặc Web Worker."));
    }
    if (typeof onStatus === "function") {
      statusListeners.add(onStatus);
    }
    if (readyState === "ready") {
      if (typeof onStatus === "function") {
        onStatus({ phase: "ready", message: "VietTiny-TTS đã sẵn sàng.", detail: null });
        statusListeners.delete(onStatus);
      }
      return Promise.resolve();
    }

    const wrap = (promise) => {
      if (typeof onStatus !== "function") return promise;
      return promise.finally(() => {
        statusListeners.delete(onStatus);
      });
    };

    if (preloadPromise) return wrap(preloadPromise);

    preloadPromise = new Promise((resolve, reject) => {
      preloadWaiters.push({ resolve, reject });
    });

    try {
      const w = ensureWorker();
      readyState = "loading";
      w.postMessage({ type: "init" });
    } catch (err) {
      readyState = "error";
      settlePreloadWaiters(err);
    }

    return wrap(preloadPromise);
  }

  function synthesizeMp3(text, voice, options = {}) {
    if (!isSupported()) {
      return Promise.reject(new Error("Trình duyệt không hỗ trợ WebAssembly hoặc Web Worker."));
    }

    const slug = getVoiceSlug(voice);
    if (!slug) {
      return Promise.reject(new Error(`Giọng VietTiny không hợp lệ: ${String(voice)}`));
    }

    const sessionId = options && options.sessionId !== undefined ? options.sessionId : null;
    const onStatus = options && typeof options.onStatus === "function" ? options.onStatus : null;

    if (isSessionCancelled(sessionId)) {
      return Promise.resolve(cancelledResult());
    }

    return new Promise((resolve, reject) => {
      queue.push({
        id: nextRequestId++,
        text: typeof text === "string" ? text : "",
        slug,
        sessionId,
        onStatus,
        resolve,
        reject,
      });
      pumpQueue();
    });
  }

  function cancelSession(sessionId) {
    if (sessionId == null) return;
    markSessionCancelled(sessionId);

    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].sessionId === sessionId) {
        const [removed] = queue.splice(i, 1);
        removed.resolve(cancelledResult());
      }
    }

    if (worker && activeTask && activeTask.sessionId === sessionId) {
      try {
        worker.postMessage({ type: "cancel", sessionId });
      } catch {
        // Ignore postMessage failures during worker teardown.
      }
    }
  }

  global.VietTinyEngine = {
    VIETTINY_VOICE_PREFIX,
    isSupported,
    isVietTinyVoice,
    getVoiceSlug,
    getVoices,
    preload,
    synthesizeMp3,
    cancelSession,
  };
})(typeof window !== "undefined" ? window : globalThis);
