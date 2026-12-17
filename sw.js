'use strict';
/* C109HUB モバイル: オフラインでも開けるように、アプリのファイルを携帯に覚えておく。
   つながっているときは、いつも新しいファイルを取りに行く（更新がすぐ届く）。つながらないときは、覚えている物を出す */
const CACHE = 'c109hub-mobile-v8';
const FILES = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'book.js', 'export.js', 'imgmatch.js', 'find-worker.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const r = e.request; if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  // いつもサイトに新しい物があるか確かめる（前は最大10分、古いファイルと新しいファイルが混ざることがあった）
  e.respondWith((r.mode === 'navigate' ? fetch(r.url, { cache: 'no-cache' }) : fetch(r, { cache: 'no-cache' })).then((res) => { if (res.ok) { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(r, cp)); } return res; }).catch(() => caches.match(r, { ignoreSearch: true }).then((m) => m || caches.match('index.html'))));
});
