const CACHE_NAME = 'cloud-tts-v45-fast-returning-boot';
const ASSETS = [
    '/',
    '/static/index.html',
    '/static/app.js',
    '/static/css/console.css',
    '/static/css/redesign-tokens-layout.css',
    '/static/css/redesign-player-reader.css',
    '/static/css/redesign-sheets-modals.css',
    '/static/css/onboarding.css',
    '/static/css/mini-player.css',
    '/static/js/main.js',
    '/static/js/modules/i18n.js',
    '/static/js/modules/onboarding.js',
    '/static/js/modules/ui-interactions.js',
    '/static/js/modules/console-player.js',
    '/static/js/modules/account-menu.js',
    '/static/js/modules/account-sessions.js',
    '/static/js/modules/layer-history.js',
    '/static/js/modules/viettiny-engine.js',
    '/static/js/modules/viettiny-worker.js',
    '/static/js/mini-player-widget.js',
    '/static/js/image-manager.js',
    '/static/icon.svg',
    '/static/icon-192.png',
    '/static/icon-512.png',
    '/static/manifest.json'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(ASSETS.map((asset) => new Request(asset, { cache: 'reload' }))))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys
                    // Preserve user cover cache and VietTiny model weights across shell upgrades.
                    .filter((key) => key !== CACHE_NAME && !key.startsWith('cloud-tts-covers-') && !key.startsWith('viettiny-models-'))
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

// App-shell files use stale-while-revalidate so returning users render
// immediately from cache while updates refresh in the background. Only
// same-origin basic 200 responses are stored; API, WS and user data bypass SW.
self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    const isAppShell = url.origin === self.location.origin
        && (url.pathname === '/' || url.pathname.startsWith('/static/'));
    if (!isAppShell) return;

    const networkRequest = request.mode === 'navigate'
        ? new Request(url.href, { cache: 'no-store', credentials: 'same-origin' })
        : new Request(request, { cache: 'no-store' });

    const networkUpdate = fetch(networkRequest).then((response) => {
        if (response.ok && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
    });
    // Mark as observed so a rejection while caches.match() awaits never triggers unhandledrejection.
    networkUpdate.catch(() => {});

    event.respondWith(
        (async () => {
            const cached = (await caches.match(request))
                || (request.mode === 'navigate'
                    ? (await caches.match('/')) || (await caches.match('/static/index.html'))
                    : null);
            if (cached) {
                event.waitUntil(networkUpdate.catch(() => {}));
                return cached;
            }
            try {
                return await networkUpdate;
            } catch (_) {
                if (request.mode === 'navigate') {
                    const fallback = (await caches.match('/')) || (await caches.match('/static/index.html'));
                    if (fallback) return fallback;
                }
                throw new Error(`Offline asset unavailable: ${url.pathname}`);
            }
        })()
    );
});
