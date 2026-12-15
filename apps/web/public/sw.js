/**
 * 九宫 Plus · Service Worker
 *
 * 目标：让 Web 版可以「安装到手机桌面」并离线打开。
 *
 * ⚠️ 策略选择：**网络优先，失败回退缓存**。
 *
 * 为什么不用缓存优先：
 *   这是个联机游戏，前端一更新（协议变了、修了 bug），
 *   用户如果一直跑旧缓存，会出现「别人能玩我不能」的诡异问题。
 *   网络优先保证在线时永远是最新版，只有真正断网才用缓存兜底。
 *
 * ⚠️ 不缓存的内容：
 *   - WebSocket（ws:// wss://）—— SW 不拦截非 http(s)
 *   - /archive 等 API —— 每次都取最新的
 */

const VERSION = 'v1';
const STATIC_CACHE = `jiugong-static-${VERSION}`;

/** 需要预缓存的静态资源（应用外壳） */
const PRECACHE = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];

/** 安装：预缓存外壳 */
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      // 单个失败不影响其它（例如某个图标 404）
      await Promise.allSettled(PRECACHE.map((url) => cache.add(url)));
      // 立即接管，不等旧页面关闭
      await self.skipWaiting();
    })(),
  );
});

/** 激活：清掉旧版本缓存 */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith('jiugong-static-') && n !== STATIC_CACHE).map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

/** 请求拦截 */
self.addEventListener('fetch', (event) => {
  const { request } = event;

  // 只处理 GET；POST/DELETE 等直接放行
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 只处理同源请求（跨域 API 不碰）
  if (url.origin !== self.location.origin) return;

  /*
   * 动态接口一律走网络，不缓存：
   *   /health /archive /rooms
   * 这些数据必须实时，缓存了反而害人。
   */
  if (/^\/(health|archive|rooms)/.test(url.pathname)) return;

  event.respondWith(
    (async () => {
      try {
        // 网络优先
        const fresh = await fetch(request);
        // 成功的静态资源顺手更新缓存
        if (fresh.ok && fresh.type === 'basic') {
          const cache = await caches.open(STATIC_CACHE);
          cache.put(request, fresh.clone());
        }
        return fresh;
      } catch {
        // 断网了，回退缓存
        const cached = await caches.match(request);
        if (cached) return cached;

        // 导航请求（地址栏打开）回退到首页 —— SPA 的常规做法
        if (request.mode === 'navigate') {
          const shell = await caches.match('/index.html');
          if (shell) return shell;
        }

        return new Response('离线且无缓存', {
          status: 503,
          statusText: 'Offline',
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      }
    })(),
  );
});
