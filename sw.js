// sw.js — Service Worker
// アプリ本体(SHELL_FILES)を install 時にまとめてキャッシュし、fetch は cache-first で返す。
// リリースごとに SHELL_VERSION を変え、古いキャッシュは activate で消す。
//
// ★リリース手順: ファイルを変更したら必ず SHELL_VERSION を上げること(README参照)

const SHELL_VERSION = 'v10';
const SHELL_CACHE = `app-shell-${SHELL_VERSION}`;

const SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/base.css',
  './css/layout.css',
  './js/app.js',
  './js/router.js',
  './js/db.js',
  './js/seed.js',
  './js/platform.js',
  './js/util.js',
  './js/data/default-exercises.js',
  './js/data/circuits.js',
  './js/logic/calories.js',
  './js/logic/stats.js',
  './js/logic/suggestion.js',
  './js/logic/sync.js',
  './js/logic/backup.js',
  './js/ui/components.js',
  './js/ui/icons.js',
  './js/ui/stepper.js',
  './js/ui/rest-timer.js',
  './js/views/home.js',
  './js/views/workout.js',
  './js/views/cardio.js',
  './js/views/body.js',
  './js/views/history.js',
  './js/views/charts.js',
  './js/views/suggest.js',
  './js/views/exercises.js',
  './js/views/settings.js',
  './js/views/onboarding.js',
  './js/views/circuit.js',
  './vendor/chart.umd.min.js',
  './vendor/chartjs-adapter-date-fns.bundle.min.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    // cache:'reload' = ブラウザのHTTPキャッシュを使わず取り直す。
    // 付けないと古いファイルを拾って新旧が混ざり、import が合わずに起動しなくなることがある
    caches.open(SHELL_CACHE).then((cache) =>
      cache.addAll(SHELL_FILES.map((f) => new Request(f, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k !== SHELL_CACHE)
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  // 送信元を同一オリジンのクライアントに限定(他オリジン文脈からの指示を拒否)
  if (event.source && event.source.url) {
    try {
      if (new URL(event.source.url).origin !== self.location.origin) return;
    } catch { return; }
  }
  const data = event.data;
  if (data && data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || event.request.method !== 'GET') return;

  // アプリシェル: cache-first。navigateはindex.htmlへフォールバック
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const hit = await cache.match(event.request);
    if (hit) return hit;
    if (event.request.mode === 'navigate') {
      const shell = await cache.match('./index.html');
      if (shell) return shell;
    }
    return fetch(event.request);
  })());
});
