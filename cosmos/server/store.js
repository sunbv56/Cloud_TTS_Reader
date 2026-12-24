import fs from 'node:fs';
import path from 'node:path';

const MAX_SEEN_KEYS = 2000;

export class CosmosStore {
  constructor({ seedPath, seenPath }) {
    this.seedPath = seedPath;
    this.seenPath = seenPath;
    this.novels = [];
    this.updatedAt = new Date().toISOString();
    this.seen = new Map(); // insertion-ordered Map acts as LRU
    this._dirty = false;
    this._saveTimer = null;
  }

  init() {
    this._loadNovels();
    this._loadSeen();
  }

  _loadNovels() {
    try {
      const raw = fs.readFileSync(this.seedPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.novels = parsed;
      }
    } catch {
      this.novels = [];
    }
    this.updatedAt = new Date().toISOString();
  }

  _loadSeen() {
    try {
      const raw = fs.readFileSync(this.seenPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const start = Math.max(0, parsed.length - MAX_SEEN_KEYS);
        for (let i = start; i < parsed.length; i++) {
          const entry = parsed[i];
          if (typeof entry === 'string' && entry.length > 0 && entry.length <= 256) {
            this.seen.set(entry, true);
          }
        }
      }
    } catch {
      // Missing or invalid seen.json starts empty.
    }
  }

  hasSeen(key) {
    if (typeof key !== 'string' || !key) return false;
    if (!this.seen.has(key)) return false;
    // Refresh recency (LRU)
    this.seen.delete(key);
    this.seen.set(key, true);
    return true;
  }

  markSeen(key) {
    if (typeof key !== 'string' || !key) return false;
    const existed = this.seen.has(key);
    if (existed) {
      this.seen.delete(key);
    }
    this.seen.set(key, true);
    while (this.seen.size > MAX_SEEN_KEYS) {
      const oldestKey = this.seen.keys().next().value;
      this.seen.delete(oldestKey);
    }
    if (!existed) {
      this._dirty = true;
      this._scheduleSave();
    }
    return !existed;
  }

  _scheduleSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flush();
    }, 500);
    this._saveTimer.unref?.();
  }

  flush() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this._dirty) return;
    try {
      const dir = path.dirname(this.seenPath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.seenPath}.tmp`;
      const keys = Array.from(this.seen.keys());
      fs.writeFileSync(tmpPath, JSON.stringify(keys), 'utf8');
      fs.renameSync(tmpPath, this.seenPath);
      this._dirty = false;
    } catch {
      // Ignore write failures during shutdown; memory state remains intact.
    }
  }

  getNovels() {
    return {
      novels: this.novels,
      updatedAt: this.updatedAt,
    };
  }

  upsertNovelUpdate(input) {
    const nowIso = new Date().toISOString();
    const id = input.id || `${input.host}:${input.bookId}`;
    const existingIndex = this.novels.findIndex(
      (n) => n.id === id || (input.bookId && n.bookId === input.bookId && n.host === input.host)
    );

    let novel;
    if (existingIndex >= 0) {
      const prev = this.novels[existingIndex];
      const added = typeof input.newChapters === 'number' ? input.newChapters : 0;
      const chapters =
        typeof input.chapters === 'number'
          ? input.chapters
          : (typeof prev.chapters === 'number' ? prev.chapters : 0) + added;
      const newChapters =
        typeof input.newChapters === 'number' ? input.newChapters : prev.newChapters || 0;
      novel = {
        ...prev,
        title: input.title || prev.title,
        host: input.host || prev.host,
        chapters,
        newChapters,
        tags: Array.isArray(input.tags) && input.tags.length > 0 ? input.tags : prev.tags || [],
        url: input.url || prev.url,
        lastUpdatedAt: input.lastUpdatedAt || nowIso,
      };
      this.novels[existingIndex] = novel;
    } else {
      novel = {
        id,
        bookId: input.bookId || id,
        title: input.title,
        host: input.host,
        chapters: typeof input.chapters === 'number' ? input.chapters : input.newChapters || 1,
        newChapters: typeof input.newChapters === 'number' ? input.newChapters : 1,
        tags: Array.isArray(input.tags) ? input.tags : [],
        url: input.url,
        lastUpdatedAt: input.lastUpdatedAt || nowIso,
      };
      this.novels.unshift(novel);
      // Cap in-memory novel list to avoid unbounded growth
      if (this.novels.length > 200) {
        this.novels.length = 200;
      }
    }

    this.updatedAt = nowIso;
    return { novel, updatedAt: this.updatedAt };
  }
}
