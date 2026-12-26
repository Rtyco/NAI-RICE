// Samsung Internet · Chrome Android PWA standalone 설치 조건용 최소 서비스 워커.
// API/HTML 캐싱을 하지 않아 업데이트가 즉시 반영된다.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {});
