// Cloudflare Worker cho skinff.shiroko-1707.workers.dev
// Hỗ trợ:
//   1. /api/hf?path=ios/bundle_index.json | ios/weapon_index.json | ios/bundles/<file> | android/...
//      -> Tải lẻ từng file từ Hugging Face Datasets (hỗ trợ cả kho Private qua env.HF_TOKEN)
//   2. /api/res?device=ios -> Proxy tải ZIP dự phòng (khi chưa cấu hình Hugging Face)
//   3. /api/ff-items       -> Proxy danh sách vật phẩm Starexx vượt CORS
//   4. Static Assets / GitHub Pages fallback

// Điền tên kho Dataset Hugging Face của bạn vào đây HOẶC cấu hình biến môi trường HF_DATASET_REPO trên Cloudflare
// Ví dụ: 'hieu1707/ff-mod-assets'
const DEFAULT_HF_DATASET_REPO = '';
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

function jsonRes(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

// Tải từ Hugging Face Dataset (xử lý an toàn cả redirect LFS/Xet cho kho Private lẫn Public)
async function fetchFromHuggingFace(repo, relPath, token) {
  const encodedPath = relPath
    .split('/')
    .map(seg => encodeURIComponent(seg))
    .join('/');
  const hfUrl = `https://huggingface.co/datasets/${repo}/resolve/main/${encodedPath}`;
  const reqHeaders = { 'User-Agent': 'ModskinFF-CF-Worker/2.0' };
  if (token) reqHeaders['Authorization'] = 'Bearer ' + token;

  let resp = await fetch(hfUrl, { headers: reqHeaders, redirect: 'manual' });
  let hops = 0;
  while (resp.status >= 300 && resp.status < 400 && hops < 5) {
    const loc = resp.headers.get('location');
    if (!loc) break;
    const nextUrl = new URL(loc, hfUrl);
    // Chỉ giữ Authorization khi vẫn thuộc huggingface.co; khi chuyển sang CDN signed URL (xethub / lfs) thì bỏ header Auth
    const nextHeaders = { 'User-Agent': 'ModskinFF-CF-Worker/2.0' };
    if (token && /(^|\.)huggingface\.co$/i.test(nextUrl.hostname)) {
      nextHeaders['Authorization'] = 'Bearer ' + token;
    }
    resp = await fetch(nextUrl.toString(), { headers: nextHeaders, redirect: 'manual' });
    hops++;
  }
  return resp;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Preflight CORS
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // 1. Proxy tải lẻ từng bundle & index JSON từ Hugging Face Datasets (chuẩn Bot/Web lớn)
    if (url.pathname === '/api/hf') {
      const repo = String((env && env.HF_DATASET_REPO) || DEFAULT_HF_DATASET_REPO).trim();
      const token = String((env && env.HF_TOKEN) || '').trim();

      if (url.searchParams.get('status') === '1') {
        return jsonRes({ ok: true, configured: Boolean(repo), hasToken: Boolean(token) });
      }
      if (!repo) {
        return jsonRes(
          { ok: false, error: 'Chưa cấu hình HF_DATASET_REPO trong worker.js hoặc biến môi trường Cloudflare' },
          503
        );
      }

      const relPath = String(url.searchParams.get('path') || '').replace(/^\/+/, '').trim();
      const validRx = /^(ios|android)\/(bundle_index\.json|weapon_index\.json|bundles\/[A-Za-z0-9._~%-]+)$/;
      if (!validRx.test(relPath) || relPath.includes('..')) {
        return jsonRes({ ok: false, error: 'Đường dẫn path không hợp lệ: ' + relPath }, 400);
      }

      const up = await fetchFromHuggingFace(repo, relPath, token);
      if (!up.ok) {
        return jsonRes(
          { ok: false, error: `Hugging Face HTTP ${up.status} (${relPath})` },
          up.status === 404 ? 404 : 502
        );
      }

      const isJson = relPath.endsWith('.json');
      const headers = new Headers(CORS_HEADERS);
      headers.set('Content-Type', isJson ? 'application/json; charset=utf-8' : 'application/octet-stream');
      const cl = up.headers.get('content-length');
      if (cl) headers.set('Content-Length', cl);
      headers.set('Cache-Control', isJson ? 'public, max-age=300' : 'public, max-age=86400');
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(up.body, { status: 200, headers });
    }

    // 2. Proxy tải ZIP dự phòng (/api/res)
    if (url.pathname === '/api/res') {
      const dev = (url.searchParams.get('device') || 'ios').toLowerCase();
      const targetUrl =
        dev === 'android'
          ? String((env && env.ANDROID_RES_URL) || DEFAULT_ANDROID_RES_URL).trim()
          : String((env && env.IOS_RES_URL) || DEFAULT_IOS_RES_URL).trim();

      if (!targetUrl) {
        return jsonRes({ ok: false, error: 'Chưa cấu hình nguồn tải ZIP cho ' + dev }, 404);
      }

      const ghHeaders = { 'User-Agent': 'ModskinFF-CF-Worker/2.0' };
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

    // 3. Proxy danh sách vật phẩm Starexx vượt CORS
    if (url.pathname === '/api/ff-items') {
      const up = await fetch(ITEMS_API_URL, {
        headers: { 'User-Agent': 'ModskinFF-CF-Worker/2.0' },
        redirect: 'follow'
      });
      if (!up.ok) return jsonRes({ ok: false, error: 'Upstream HTTP ' + up.status }, 502);
      const headers = new Headers(CORS_HEADERS);
      headers.set('Content-Type', 'application/json; charset=utf-8');
      headers.set('Cache-Control', 'public, max-age=1800');
      return new Response(up.body, { status: 200, headers });
    }

    // 4. Static Assets gắn cùng Worker
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }

    // 5. Fallback lấy file tĩnh từ GitHub Pages
    const subPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const upstream = await fetch(GH_PAGES_BASE + subPath + url.search, {
      headers: { 'User-Agent': 'ModskinFF-CF-Worker/2.0' },
      redirect: 'follow'
    });
    const outHeaders = new Headers(upstream.headers);
    outHeaders.set('Cache-Control', 'no-cache');
    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  }
};
