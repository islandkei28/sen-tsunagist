// オフラインでも開けるようにアプリ本体と見た地図タイルを保存する。
// Android の共有メニューから届いたファイルも受け取る。
const APP = 'app-v12';
const TILES = 'tiles-v1';
const TILE_MAX = 3000;
const SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/store.js', 'js/format.js', 'js/convert-worker.js', 'js/kml-parse.js', 'js/simplify.js',
  'js/stats.js', 'js/dem.js', 'js/zip.js',
  'icons/icon-192.png', 'icons/icon-512.png',
  'vendor/maplibre-gl-4.7.1/maplibre-gl-csp.js', 'vendor/maplibre-gl-4.7.1/maplibre-gl-csp-worker.js',
  'vendor/maplibre-gl-4.7.1/maplibre-gl.css',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => ![APP, TILES, 'share'].includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  if (url.hostname === 'cyberjapandata.gsi.go.jp' || url.hostname === 'tile.openstreetmap.org') {
    e.respondWith(tile(req));
  } else if (url.origin === location.origin) {
    e.respondWith(networkFirst(req));
  }
});

async function receiveShare(req) {
  const form = await req.formData();
  const cache = await caches.open('share');
  let i = 0;
  for (const file of form.getAll('file')) {
    if (typeof file === 'string') continue;
    await cache.put(`shared-file-${i++}`, new Response(file, { headers: { 'X-Filename': encodeURIComponent(file.name) } }));
  }
  return Response.redirect('./?shared=1', 303);
}

// まずネットから新しいものを取りに行く（更新がすぐ届くように）。
// 圏外や電波が弱くて3秒で返ってこないときは、保存してあるものを返す
async function networkFirst(req) {
  const cache = await caches.open(APP);
  const net = fetch(req).then(res => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  net.catch(() => {});  // 3秒で諦めたあとに失敗しても、エラーを出さない
  const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
  if (!hit) return net.catch(async () => (req.mode === 'navigate' && await cache.match('index.html')) || Response.error());
  try {
    return await Promise.race([net, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
  } catch {
    return hit;
  }
}

let puts = 0;
async function tile(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req, res.clone());
    if (++puts % 200 === 0) trim(cache);
  }
  return res;
}

async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - TILE_MAX; i++) await cache.delete(keys[i]);
}
