/* TVA | Quản lý kho — service worker (PWA)
   - Chỉ lưu "vỏ" ứng dụng (index.html, biểu tượng, thư viện CDN) để mở nhanh và mở được khi mất mạng.
   - KHÔNG BAO GIỜ lưu dữ liệu: mọi yêu cầu tới máy chủ (Supabase, Apps Script, POST) đi thẳng ra mạng.
   - Đổi VERSION khi muốn ép máy người dùng nạp lại toàn bộ vỏ. index.html luôn ưu tiên bản mới từ mạng. */
const VERSION = 'tva-v1';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
const CDN = ['https://cdnjs.cloudflare.com/', 'https://cdn.jsdelivr.net/'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;                       // POST (API) → mạng
  const u = new URL(r.url);
  if (u.origin === location.origin) {
    // vỏ ứng dụng: ưu tiên mạng (luôn bản mới nhất), mất mạng thì dùng bản đã lưu
    e.respondWith(fetch(r).then(res => {
      if (res.ok && res.type === 'basic') { const cp = res.clone(); caches.open(VERSION).then(c => c.put(r, cp)); }
      return res;
    }).catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || (r.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
    return;
  }
  if (CDN.some(p => r.url.startsWith(p))) {             // thư viện CDN: dùng bản lưu trước, cập nhật ngầm
    e.respondWith(caches.open(VERSION).then(c => c.match(r).then(m => m || fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }))));
  }
  // còn lại (Supabase, Apps Script, Google…) → không can thiệp
});
