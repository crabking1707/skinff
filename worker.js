// Cloudflare Worker cho skinff.shiroko-1707.workers.dev
const DEFAULT_IOS_RES_URL =
  'https://github.com/crabking1707/timestop/releases/download/1.4/contentcache_ios.zip';
const DEFAULT_ANDROID_RES_URL = '';
const ITEMS_API_URL = 'https://starexx.vercel.app/api/data/items';
const GH_PAGES_BASE = 'https://crabking1707.github.io/skinff';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Type'
};

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Xử lý preflight CORS từ crabking1707.github.io
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // 1. Proxy tải contentcache_ios.zip (238 MB) vượt CORS 100%
    if (url.pathname === '/api/res') {
      const dev = (url.searchParams.get('device') || 'ios').toLowerCase();
      const targetUrl =
        dev === 'android'
          ? String((env && env.ANDROID_RES_URL) || DEFAULT_ANDROID_RES_URL).trim()
          : String((env && env.IOS_RES_URL) || DEFAULT_IOS_RES_URL).trim();

      if (!targetUrl) {
        return jsonRes({ ok: false, error: 'Chưa cấu hình nguồn tải cho ' + dev }, 404);
      }

      const ghHeaders = { 'User-Agent': 'ModskinFF-CF-Worker/1.1' };
      if (env && env.GH_TOKEN) {
        ghHeaders['Authorization'] = 'Bearer ' + String(env.GH_TOKEN).trim();
      }

      const up = await fetch(targetUrl, { headers: ghHeaders, redirect: 'follow' });
      if (!up.ok) {
        return jsonRes({ ok: false, error: 'Upstream HTTP ' + up.status }, 502);
      }

      const headers = new Headers(CORS_HEADERS);
      headers.set('Content-Type', 'application/zip');
      const cl = up.headers.get('content-length');
      if (cl) headers.set('Content-Length', cl);
      headers.set('Cache-Control', 'public, max-age=3600');
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(up.body, { status: 200, headers });
    }

    // 2. Proxy danh sách vật phẩm starexx vượt CORS (dự phòng khi chưa có ff_items.json)
    if (url.pathname === '/api/ff-items') {
      const up = await fetch(ITEMS_API_URL, {
        headers: { 'User-Agent': 'ModskinFF-CF-Worker/1.1' },
        redirect: 'follow'
      });
      if (!up.ok) return jsonRes({ ok: false, error: 'Upstream HTTP ' + up.status }, 502);
      const headers = new Headers(CORS_HEADERS);
      headers.set('Content-Type', 'application/json; charset=utf-8');
      headers.set('Cache-Control', 'public, max-age=1800');
      return new Response(up.body, { status: 200, headers });
    }

    // 3. Nếu Worker có gắn Static Assets thì dùng trực tiếp
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }

    // 4. Nếu deploy Worker thủ công (không có env.ASSETS), tự lấy file tĩnh từ GitHub Pages
    const subPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const upstream = await fetch(GH_PAGES_BASE + subPath + url.search, {
      headers: { 'User-Agent': 'ModskinFF-CF-Worker/1.1' },
      redirect: 'follow'
    });
    const outHeaders = new Headers(upstream.headers);
    outHeaders.set('Cache-Control', 'no-cache');
    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  }
};
