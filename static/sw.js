const CACHE_NAME = 'cloud-tts-v44-account-onboarding-sync';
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

// App-shell files always bypass the browser HTTP cache when online so mobile/PWA
// users receive updates without manual hard reload; offline falls back to cache.
self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    // Scope is '/', so only the shell is handled; /api and other routes go straight to the network.
    const isAppShell = url.origin === self.location.origin
        && (url.pathname === '/' || url.pathname.startsWith('/static/'));
    if (!isAppShell) return;

    const networkRequest = request.mode === 'navigate'
        ? new Request(url.href, { cache: 'no-store', credentials: 'same-origin' })
        : new Request(request, { cache: 'no-store' });

    event.respondWith(
        fetch(networkRequest)
            .then((response) => {
                if (response.status === 200) {
                    const copy = response.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
                }
                return response;
            })
            .catch(async () => {
                const cached = await caches.match(request);
                if (cached) return cached;
                if (request.mode === 'navigate') {
                    return (await caches.match('/')) || caches.match('/static/index.html');
                }
                throw new Error(`Offline asset unavailable: ${url.pathname}`);
            })
    );
});
