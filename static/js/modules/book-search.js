import { openLayer, closeLayer } from './layer-history.js';
import { trapTab, toggleSidebar } from './ui-interactions.js';
import { displayTitle, shortChapterTitle } from './utils.js';

const LAYER = 'book-search';
const MIN_QUERY = 2;
const MAX_QUERY = 100;
const BOOKS_PER_REQUEST = 100;
const RESULTS_PER_REQUEST = 100;
// The server starts no new book after 60 s but finishes the one it is on.
const SEARCH_TIMEOUT_MS = 90_000;
const DEFAULT_RETRY_SECONDS = 5;
const BUSY_RETRY_MS = 2_000;
const MAX_RETRY_SECONDS = 120;
const LIBRARY_KEY = 'library';

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function icon(name, className = 'ic') {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', `#${name}`);
    svg.appendChild(use);
    return svg;
}

function button(className, ...children) {
    const node = el('button', className);
    node.type = 'button';
    node.append(...children);
    return node;
}

function loadStyles() {
    return new Promise((resolve, reject) => {
        const link = el('link');
        link.rel = 'stylesheet';
        link.href = '/static/css/book-search.css';
        link.onload = resolve;
        link.onerror = () => {
            link.remove();
            reject(new Error('book-search.css failed to load'));
        };
        document.head.appendChild(link);
    });
}

function retryDelaySeconds(header) {
    const seconds = header && /^\s*\d+\s*$/.test(header)
        ? Number(header)
        : (Date.parse(header || '') - Date.now()) / 1000;
    if (!Number.isFinite(seconds)) return DEFAULT_RETRY_SECONDS;
    return Math.min(MAX_RETRY_SECONDS, Math.max(1, Math.ceil(seconds)));
}

function highlighted(snippet, ranges) {
    const text = String(snippet ?? '');
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    const valid = (Array.isArray(ranges) ? ranges : [])
        .filter(range => Array.isArray(range) && Number.isInteger(range[0]) && Number.isInteger(range[1]))
        .sort((a, b) => a[0] - b[0]);
    for (const [rawStart, rawEnd] of valid) {
        const start = Math.max(cursor, rawStart);
        const end = Math.min(text.length, rawEnd);
        if (end <= start) continue;
        fragment.append(text.slice(cursor, start), el('mark', '', text.slice(start, end)));
        cursor = end;
    }
    fragment.append(text.slice(cursor));
    return fragment;
}

function pause(ms, signal) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Request aborted', 'AbortError'));
        }, { once: true });
    });
}

const isResult = (item) => !!item && typeof item.bookId === 'string'
    && Number.isInteger(item.chapterIndex) && item.chapterIndex >= 0
    && Number.isInteger(item.sentenceIndex) && item.sentenceIndex >= 0;

export async function createBookSearch(host) {
    await loadStyles();

    const { tr } = host;
    // One finished or partial search per scope, kept for this session only.
    const searches = new Map();
    let scope = 'library';
    let running = null;
    let returnFocus = null;
    let retryTimer = null;

    // ---------------------------------------------------------------- markup
    const localized = [];
    function localize(node, key, fallback, attribute = null) {
        localized.push(() => {
            const text = tr(key, fallback);
            if (!attribute) node.textContent = text;
            else node.setAttribute(attribute, text);
        });
        return node;
    }

    const scrim = el('div', 'sheet-scrim book-search-scrim');
    scrim.hidden = true;
    const sheet = el('section', 'book-search');
    sheet.id = 'book-search-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-labelledby', 'book-search-title');
    sheet.tabIndex = -1;
    sheet.hidden = true;

    const closeBtn = button('icon-btn', icon('i-back', 'ic book-search__back'), icon('i-x', 'ic book-search__x'));
    localize(closeBtn, 'content-search-close', 'Đóng tìm kiếm', 'aria-label');
    const title = localize(el('h2', 'book-search__title'), 'content-search-title', 'Tìm trong nội dung');
    title.id = 'book-search-title';
    const head = el('header', 'book-search__head');
    head.append(closeBtn, title);

    const input = el('input');
    input.type = 'text';
    input.id = 'book-search-input';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = MAX_QUERY;
    input.enterKeyHint = 'search';
    input.setAttribute('aria-describedby', 'book-search-invalid');
    localize(input, 'content-search-placeholder', 'Từ hoặc câu cần tìm', 'placeholder');
    localize(input, 'content-search-placeholder', 'Từ hoặc câu cần tìm', 'aria-label');
    const clearBtn = button('search-field__clear', icon('i-x', 'ic ic--sm'));
    clearBtn.hidden = true;
    localize(clearBtn, 'clear-search', 'Xoá tìm kiếm', 'aria-label');
    const field = el('div', 'search-field');
    field.append(icon('i-search', 'ic ic--sm'), input, clearBtn);
    const submitBtn = localize(el('button', 'btn btn--primary'), 'content-search-submit', 'Tìm');
    submitBtn.type = 'submit';
    const invalid = el('p', 'book-search__invalid');
    invalid.id = 'book-search-invalid';
    invalid.setAttribute('role', 'alert');
    invalid.hidden = true;

    const bookScopeBtn = localize(button(''), 'content-search-scope-book', 'Truyện này');
    const libraryScopeBtn = localize(button(''), 'content-search-scope-library', 'Cả thư viện');
    const scopeSwitch = el('div', 'seg book-search__scope');
    scopeSwitch.setAttribute('role', 'group');
    localize(scopeSwitch, 'content-search-scope', 'Phạm vi tìm', 'aria-label');
    scopeSwitch.append(bookScopeBtn, libraryScopeBtn);

    const form = el('form', 'book-search__form');
    form.setAttribute('role', 'search');
    form.noValidate = true;
    form.append(field, submitBtn, invalid, scopeSwitch);

    const status = el('p', 'book-search__status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const notices = el('div', 'book-search__notices');
    const list = el('div', 'book-search__results');
    const body = el('div', 'book-search__body');
    body.append(status, notices, list);
    sheet.append(head, form, body);
    document.body.append(scrim, sheet);

    // ---------------------------------------------------------- entry points
    function entry(className, labelKey, labelText, openScope) {
        const label = localize(el('span'), labelKey, labelText);
        const node = button(className, icon('i-search-text', 'ic ic--sm'), label);
        node.hidden = true;
        node.setAttribute('aria-haspopup', 'dialog');
        node.addEventListener('click', () => open(openScope, node));
        return node;
    }
    const tocEntry = entry('book-search-entry', 'content-search-entry-book', 'Tìm trong nội dung truyện', 'book');
    const drawerEntry = entry('book-search-entry', 'content-search-entry-library', 'Tìm trong nội dung mọi truyện', 'library');
    const shelfEntry = entry('btn shelf-add book-search-shelf', 'content-search-title', 'Tìm trong nội dung', 'library');
    localize(shelfEntry, 'content-search-entry-library', 'Tìm trong nội dung mọi truyện', 'aria-label');
    localize(shelfEntry, 'content-search-entry-library', 'Tìm trong nội dung mọi truyện', 'title');
    const entries = [tocEntry, drawerEntry, shelfEntry];
    document.querySelector('#panel-toc .toc-tools')?.after(tocEntry);
    document.querySelector('#panel-library .lib-tools')?.after(drawerEntry);
    $('discovery-add-btn')?.before(shelfEntry);

    // ---------------------------------------------------------------- state
    const scopeKey = () => {
        const book = scope === 'book' ? host.openBook() : null;
        return book ? `book:${book.id}` : LIBRARY_KEY;
    };
    const currentSearch = () => searches.get(scopeKey()) || null;

    function stop() {
        const task = running;
        running = null;
        clearTimeout(retryTimer);
        task?.controller.abort();
        if (!task) return;
        task.search.loading = false;
        if (task.search.pending.length === task.search.total) searches.delete(task.key);
    }

    function showInvalid(message) {
        invalid.textContent = message;
        invalid.hidden = !message;
        input.toggleAttribute('aria-invalid', !!message);
        if (message) input.setAttribute('aria-invalid', 'true');
    }

    function submit() {
        const query = input.value.normalize('NFC').replace(/\s+/g, ' ').trim();
        if (query.length < MIN_QUERY) {
            showInvalid(tr('content-search-too-short', 'Gõ ít nhất {n} ký tự.', { n: MIN_QUERY }));
            input.focus();
            return;
        }
        showInvalid('');
        stop();
        const book = scope === 'book' ? host.openBook() : null;
        const bookIds = book ? [book.id] : host.library().map(item => item.id);
        if (!bookIds.length) {
            render();
            return;
        }
        const search = {
            query,
            results: [],
            pending: bookIds,
            total: bookIds.length,
            truncated: false,
            failed: [],
            error: null,
            retryAt: 0,
            loading: false
        };
        searches.set(scopeKey(), search);
        if (isTouch()) sheet.focus({ preventScroll: true });
        void run(search);
    }

    // Works through search.pending; whatever is left there can be resumed later.
    async function run(search) {
        const task = { key: scopeKey(), search, controller: new AbortController() };
        let mayRetryBusy = true;
        running = task;
        search.loading = true;
        search.error = null;
        render();
        body.scrollTop = 0;
        try {
            while (search.pending.length) {
                const batch = search.pending.slice(0, BOOKS_PER_REQUEST);
                const response = await host.authFetch('/api/search/content', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        userId: host.userId(),
                        query: search.query,
                        bookIds: batch,
                        limit: RESULTS_PER_REQUEST
                    }),
                    signal: task.controller.signal,
                    timeoutMs: SEARCH_TIMEOUT_MS,
                    retries: 0
                });
                if (running !== task) return;
                // A search aborted a moment ago can still hold this user's only slot.
                if (response.status === 429 && mayRetryBusy) {
                    mayRetryBusy = false;
                    await pause(BUSY_RETRY_MS, task.controller.signal);
                    continue;
                }
                if (response.status === 429) {
                    search.retryAt = Date.now() + retryDelaySeconds(response.headers.get('Retry-After')) * 1000;
                    search.error = { busy: true };
                    break;
                }
                if (response.status === 400) {
                    search.error = { message: tr('content-search-rejected', 'Máy chủ không nhận câu tìm này. Thử từ khác, từ {min} đến {max} ký tự.', { min: MIN_QUERY, max: MAX_QUERY }) };
                    break;
                }
                if (!response.ok) throw new Error(`Search HTTP ${response.status}`);
                const data = await response.json();
                if (running !== task) return;
                const failed = Array.isArray(data.failedBooks) ? data.failedBooks : [];
                const results = Array.isArray(data.results) ? data.results : [];
                // Books are searched in the order sent, so the ones not reached are the tail.
                const reached = Math.min(batch.length, (Number(data.searchedBooks) || 0) + failed.length);
                const stoppedEarly = reached < batch.length;
                search.results.push(...results.filter(isResult));
                search.truncated ||= data.truncated === true && (!stoppedEarly || results.length >= RESULTS_PER_REQUEST);
                search.failed.push(...failed);
                search.pending = search.pending.slice(reached);
                if (stoppedEarly) break;
                if (search.pending.length) render();
            }
        } catch (error) {
            if (running !== task) return;
            console.warn('[Search] Content search failed:', error);
            search.error = { message: error?.userFacing ? error.message : tr('content-search-error', 'Chưa tìm được. Hãy thử lại.') };
        }
        running = null;
        search.loading = false;
        render();
    }

    // ------------------------------------------------------------- rendering
    function notice(iconName, text, action = null) {
        const node = el('div', 'book-search__notice');
        node.append(icon(iconName, 'ic ic--sm'), el('p', '', text));
        if (action) node.append(action);
        return node;
    }

    function actionButton(label, onClick) {
        const node = button('btn btn--sm', label);
        node.addEventListener('click', () => {
            if (node.getAttribute('aria-disabled') === 'true') return;
            sheet.focus({ preventScroll: true });
            onClick();
        });
        return node;
    }

    function resume(search) {
        if (running) return;
        void run(search);
    }

    function busyNotice(search) {
        const retry = actionButton('', () => resume(search));
        const tick = () => {
            const left = Math.ceil((search.retryAt - Date.now()) / 1000);
            retry.setAttribute('aria-disabled', String(left > 0));
            retry.textContent = left > 0
                ? tr('content-search-retry-in', 'Thử lại sau {n} giây', { n: left })
                : tr('retry', 'Thử lại');
            if (left > 0) retryTimer = setTimeout(tick, 1000);
        };
        tick();
        return notice('i-info', tr('content-search-busy', 'Máy chủ đang bận. Đợi chút rồi thử lại.'), retry);
    }

    function bookTitle(id, fallback = '') {
        const known = host.library().find(item => item.id === id)?.title
            || (host.openBook()?.id === id ? host.openBook().title : '');
        return displayTitle(known || fallback) || tr('content-search-untitled', 'Truyện không tên');
    }

    function renderNotices(search) {
        const nodes = [];
        if (search.error) {
            const problem = search.error.busy
                ? busyNotice(search)
                : notice('i-alert', search.error.message, actionButton(tr('retry', 'Thử lại'), () => resume(search)));
            problem.querySelector('p').setAttribute('role', 'alert');
            nodes.push(problem);
        }
        const done = search.total - search.pending.length;
        if (!search.loading && search.pending.length && done > 0) {
            nodes.push(notice('i-info', tr('content-search-partial', 'Mới tìm {n}/{total} truyện, còn lại chưa tìm.', { n: done, total: search.total }),
                search.error ? null : actionButton(tr('content-search-continue', 'Tìm tiếp'), () => resume(search))));
        }
        if (search.truncated) {
            nodes.push(notice('i-info', tr('content-search-truncated', 'Có thể còn đoạn khớp chưa hiện. Gõ cụm từ dài hơn để thu hẹp.')));
        }
        if (search.failed.length && !search.loading) {
            const names = search.failed.slice(0, 3).map(id => bookTitle(id)).join(', ');
            const text = search.failed.length > 3
                ? tr('content-search-failed-more', 'Chưa tìm được trong {names} và {n} truyện khác.', { names, n: search.failed.length - 3 })
                : tr('content-search-failed', 'Chưa tìm được trong {names}.', { names });
            nodes.push(notice('i-alert', text, search.pending.length ? null : actionButton(tr('retry', 'Thử lại'), () => {
                search.pending = search.failed;
                search.failed = [];
                resume(search);
            })));
        }
        notices.replaceChildren(...nodes);
    }

    function resultButton(item) {
        const node = button('book-search__hit');
        node.append(highlighted(item.snippet, item.ranges));
        node.addEventListener('click', () => { void choose(item); });
        return node;
    }

    function renderResults(search, showBooks) {
        const books = new Map();
        for (const item of search.results) {
            if (!books.has(item.bookId)) books.set(item.bookId, new Map());
            const chapters = books.get(item.bookId);
            if (!chapters.has(item.chapterIndex)) chapters.set(item.chapterIndex, []);
            chapters.get(item.chapterIndex).push(item);
        }
        const nodes = [];
        for (const [bookId, chapters] of books) {
            const section = el('section', 'book-search__book');
            if (showBooks) {
                const first = chapters.values().next().value[0];
                section.append(el('h3', 'book-search__book-title', bookTitle(bookId, first.bookTitle)));
            }
            for (const [chapterIndex, items] of chapters) {
                const heading = el(showBooks ? 'h4' : 'h3', 'book-search__chapter');
                heading.append(el('span', 'book-search__chapter-num', `C.${chapterIndex + 1}`),
                    el('span', '', shortChapterTitle(items[0].chapterTitle)));
                const hits = el('ul', 'book-search__hits');
                for (const item of items) {
                    const row = el('li');
                    row.append(resultButton(item));
                    hits.append(row);
                }
                section.append(heading, hits);
            }
            nodes.push(section);
        }
        const focused = [...list.querySelectorAll('.book-search__hit')].indexOf(document.activeElement);
        list.replaceChildren(...nodes);
        if (focused >= 0) list.querySelectorAll('.book-search__hit')[focused]?.focus({ preventScroll: true });
    }

    function hint(iconName, heading, text) {
        const node = el('div', 'book-search__hint');
        node.append(icon(iconName), el('p', 'book-search__hint-title', heading), el('p', '', text));
        return node;
    }

    const foundNothing = (search) => !!search && !search.loading && !search.error
        && !search.results.length && !search.pending.length && !search.failed.length;

    function statusText(search) {
        if (!search) return '';
        if (foundNothing(search)) return tr('content-search-none', 'Không có đoạn nào khớp “{query}”', { query: search.query });
        if (search.loading) {
            const done = search.total - search.pending.length;
            return done > 0 && search.pending.length
                ? tr('content-search-loading-part', 'Đang tìm “{query}”… {n}/{total} truyện', { query: search.query, n: done, total: search.total })
                : tr('content-search-loading', 'Đang tìm “{query}”…', { query: search.query });
        }
        if (!search.results.length) return '';
        const count = search.results.length;
        const books = new Set(search.results.map(item => item.bookId)).size;
        const plus = search.truncated || search.pending.length ? '+' : '';
        if (scopeKey() !== LIBRARY_KEY) {
            return count === 1 && !plus
                ? tr('content-search-count-one', '1 đoạn có “{query}”', { query: search.query })
                : tr('content-search-count', '{n} đoạn có “{query}”', { n: count + plus, query: search.query });
        }
        return tr('content-search-count-books', '“{query}”: {n} đoạn · {books} truyện', { n: count + plus, books, query: search.query });
    }

    function render() {
        clearTimeout(retryTimer);
        const book = host.openBook();
        const search = currentSearch();
        const inBook = scope === 'book' && !!book;
        scopeSwitch.hidden = !book;
        bookScopeBtn.setAttribute('aria-pressed', String(inBook));
        libraryScopeBtn.setAttribute('aria-pressed', String(!inBook));
        clearBtn.hidden = !input.value;
        sheet.toggleAttribute('data-loading', !!search?.loading);
        body.setAttribute('aria-busy', String(!!search?.loading));
        const message = statusText(search);
        status.classList.toggle('sr-only-text', foundNothing(search));
        if (status.textContent !== message) status.textContent = message;

        if (!search) {
            notices.replaceChildren();
            list.replaceChildren(!inBook && !host.library().length
                ? hint('i-book', tr('content-search-no-books', 'Chưa có truyện để tìm'), tr('content-search-no-books-text', 'Thêm truyện vào kệ sách trước, hoặc đợi thư viện tải xong.'))
                : hint('i-search-text', inBook
                    ? tr('content-search-hint-book', 'Tìm trong “{title}”', { title: displayTitle(book.title) })
                    : tr('content-search-hint-library', 'Tìm trong mọi truyện trên kệ'),
                    tr('content-search-hint-text', 'Gõ một từ, tên nhân vật hay một câu bạn nhớ. Không cần gõ dấu.')));
            return;
        }
        renderNotices(search);
        if (search.results.length) {
            renderResults(search, !inBook);
        } else if (search.loading) {
            const wait = el('div', 'book-search__loading');
            wait.append(el('span', 'book-search__bar'),
                el('p', '', tr('content-search-slow', 'Lần tìm đầu trong truyện dài có thể mất khoảng 30 giây. Các lần sau nhanh hơn.')));
            list.replaceChildren(wait);
        } else if (!foundNothing(search)) {
            list.replaceChildren();
        } else {
            list.replaceChildren(hint('i-search', tr('content-search-none', 'Không có đoạn nào khớp “{query}”', { query: search.query }),
                inBook
                    ? tr('content-search-none-book', 'Thử từ ngắn hơn, hoặc tìm trong cả thư viện.')
                    : tr('content-search-none-library', 'Thử từ ngắn hơn hoặc cách viết khác.')));
        }
    }

    // ----------------------------------------------------------- open / close
    const isOpen = () => !sheet.hidden;
    const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

    function setScope(next) {
        if (scope === next) return;
        stop();
        scope = next;
        showInvalid('');
        const search = currentSearch();
        if (search) input.value = search.query;
        render();
        body.scrollTop = 0;
    }

    function open(nextScope, trigger) {
        if (isOpen()) return;
        returnFocus = trigger;
        if (!$('toc-sheet')?.hidden) {
            window.closeTOC?.();
            returnFocus = $('reader-toc-toggle-btn');
        } else if ($('sidebar-container')?.classList.contains('open')) {
            toggleSidebar(false);
            returnFocus = $('mobile-menu-btn');
        }
        scope = nextScope === 'book' && host.openBook() ? 'book' : 'library';
        const search = currentSearch();
        if (search) input.value = search.query;
        showInvalid('');
        sheet.hidden = false;
        scrim.hidden = false;
        document.documentElement.toggleAttribute('data-book-search-open', true);
        document.addEventListener('keydown', onKey, true);
        openLayer(LAYER, () => close());
        render();
        // With results on screen a phone keyboard would only cover them.
        (isTouch() && search?.results.length ? sheet : input).focus({ preventScroll: true });
        if (!search?.results.length) input.select();
    }

    function close({ restoreFocus = true } = {}) {
        if (!isOpen()) return;
        stop();
        clearTimeout(retryTimer);
        closeLayer(LAYER);
        sheet.hidden = true;
        scrim.hidden = true;
        document.documentElement.removeAttribute('data-book-search-open');
        document.removeEventListener('keydown', onKey, true);
        if (restoreFocus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        returnFocus = null;
    }

    function onKey(event) {
        if (event.isComposing || window.isBlockingLoadingActive?.()) return;
        if (document.querySelector('.modal[aria-modal="true"]:not(.hidden)')) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
        }
        trapTab(sheet, event);
    }

    async function choose(item) {
        close({ restoreFocus: false });
        const opened = await host.openResult(item);
        if (!opened) {
            window.APP_STATUS?.toast(tr('content-search-open-failed', 'Không mở được đoạn này. Truyện có thể vừa được sửa hoặc xoá.'), 'error');
            return;
        }
        const sentence = document.querySelector('#text-container .chunk-active');
        if (!sentence || isOpen()) return;
        sentence.tabIndex = -1;
        sentence.focus({ preventScroll: true });
    }

    // ---------------------------------------------------------------- events
    form.addEventListener('submit', event => {
        event.preventDefault();
        submit();
    });
    input.addEventListener('input', () => {
        clearBtn.hidden = !input.value;
        if (!invalid.hidden) showInvalid('');
    });
    clearBtn.addEventListener('click', () => {
        input.value = '';
        stop();
        searches.delete(scopeKey());
        showInvalid('');
        render();
        input.focus();
    });
    bookScopeBtn.addEventListener('click', () => setScope('book'));
    libraryScopeBtn.addEventListener('click', () => setScope('library'));
    closeBtn.addEventListener('click', () => close());
    scrim.addEventListener('click', () => close());

    function applyLanguage() {
        localized.forEach(update => update());
        if (isOpen()) render();
    }
    window.addEventListener('uilanguagechange', applyLanguage);
    applyLanguage();

    return {
        setAvailable(available) {
            entries.forEach(node => { node.hidden = !available; });
        },
        // Kept results point at chapter and sentence positions, which any book change can move.
        invalidate() {
            stop();
            searches.clear();
        },
        reset() {
            close({ restoreFocus: false });
            searches.clear();
            input.value = '';
            showInvalid('');
        }
    };
}
