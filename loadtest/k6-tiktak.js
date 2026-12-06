/**
 * Test tải TikTak bằng k6 — mô phỏng KHÁCH (chưa đăng nhập) dùng web như người thật:
 *   lướt feed "Dành cho bạn" (xem vài video, gửi lượt xem, đôi khi mở bình luận) → tìm kiếm → xem trang cá nhân.
 *
 * Chỉ gọi API JSON + trang HTML. KHÔNG tải file video / ảnh (tốn băng thông R2 + GCP),
 * KHÔNG tải lên, lồng tiếng, bình luận, thích (ghi dữ liệu thật + chạy model AI nặng).
 *
 * Chạy (xem loadtest/README.md):
 *   k6 run -e PROFILE=smoke  -e LOADTEST_KEY=... loadtest/k6-tiktak.js
 *   k6 run -e PROFILE=stress -e LOADTEST_KEY=... loadtest/k6-tiktak.js
 *
 * Biến:
 *   BASE_URL      mặc định https://34-87-167-72.sslip.io
 *   PROFILE       smoke | load | stress | spike | level (mặc định load)
 *   VUS           với PROFILE=level: số người dùng cố định (giữ 2 phút sau 20 giây tăng dần)
 *   LOADTEST_KEY  khoá vượt giới hạn tần suất (trùng LOADTEST_KEY trong backend/.env); thiếu → sẽ bị 429
 *   VIEWS         false = không gửi lượt xem (không ghi gì vào DB). Mặc định true — dọn bằng
 *                 `node src/scripts/cleanLoadTest.js` sau khi chạy.
 *   P95_MS        ngưỡng p95 độ trễ để coi là "còn chịu được" (mặc định 1000)
 */
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { textSummary } from 'https://jslib.k6.io/k6-summary/0.0.2/index.js';

const BASE = (__ENV.BASE_URL || 'https://34-87-167-72.sslip.io').replace(/\/$/, '');
const API = `${BASE}/api`;
const PROFILE = __ENV.PROFILE || 'load';
const KEY = __ENV.LOADTEST_KEY || '';
const VIEWS = __ENV.VIEWS !== 'false';
const P95 = Number(__ENV.P95_MS) || 1000;

// Mọi khách ảo có mã bắt đầu bằng "loadtest_" → script dọn dữ liệu tìm đúng phần này
const RUN = Date.now().toString(36);

const QUERIES = ['meo', 'nau an', 'du lich', 'xe', 'check in', 'bun bo', 'hai huoc', '#dulich', 'nhay', 'review', 'boss', 'gym'];

// ─── Các mức tải ────────────────────────────────────────────────────────────
const PROFILES = {
  // Kiểm tra kịch bản chạy đúng (5 người, 1 phút)
  smoke: { stages: [{ duration: '1m', target: 5 }] },
  // Tải bình thường: 50 người dùng cùng lúc trong 5 phút
  load: {
    stages: [
      { duration: '1m', target: 50 },
      { duration: '5m', target: 50 },
      { duration: '30s', target: 0 },
    ],
  },
  // Tìm ngưỡng: tăng dần, mỗi mức giữ 2 phút. Vượt ngưỡng lỗi / độ trễ → k6 tự dừng;
  // mức cuối cùng chạy trọn vẹn mà không vượt = số người dùng tối đa chịu được.
  stress: {
    stages: [25, 50, 100, 150, 200, 300, 400, 500].flatMap((n) => [
      { duration: '30s', target: n },
      { duration: '2m', target: n },
    ]),
  },
  // Giữ đúng VUS người trong 2 phút — đo chính xác độ trễ ở một mức tải
  level: {
    stages: [
      { duration: '20s', target: Number(__ENV.VUS) || 50 },
      { duration: '2m', target: Number(__ENV.VUS) || 50 },
    ],
  },
  // Đột biến: 0 → 300 người trong 30 giây (VD lúc chia sẻ link demo)
  spike: {
    stages: [
      { duration: '30s', target: 300 },
      { duration: '1m', target: 300 },
      { duration: '30s', target: 0 },
    ],
  },
};
if (!PROFILES[PROFILE]) throw new Error(`PROFILE không hợp lệ: ${PROFILE} (smoke | load | stress | spike)`);

const abort = PROFILE === 'stress' ? { abortOnFail: true, delayAbortEval: '1m' } : {};
export const options = {
  stages: PROFILES[PROFILE].stages,
  // "Còn chịu được" = lỗi < 1% và 95% request trả lời dưới P95 ms
  thresholds: {
    http_req_failed: [{ threshold: 'rate<0.01', ...abort }],
    http_req_duration: [{ threshold: `p(95)<${P95}`, ...abort }],
    'http_req_duration{name:feed}': [`p(95)<${P95 * 1.5}`],
    'http_req_duration{name:search}': [`p(95)<${P95 * 1.5}`],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  userAgent: 'tiktak-k6-loadtest',
  insecureSkipTLSVerify: false,
};

const rateLimited = new Counter('rate_limited_429');

function headers(name) {
  const h = { 'X-Guest-Id': `loadtest_${RUN}_vu${__VU}`, Accept: 'application/json' };
  if (KEY) h['X-Loadtest-Key'] = KEY;
  return { headers: h, tags: { name } };
}

function getJson(url, name) {
  const res = http.get(url, headers(name));
  if (res.status === 429) rateLimited.add(1);
  check(res, { [`${name}: 200`]: (r) => r.status === 200 });
  try {
    return res.status === 200 ? res.json() : null;
  } catch {
    return null;
  }
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const think = (min, max) => sleep(min + Math.random() * (max - min));

export function setup() {
  const res = http.get(`${API}/feed/for-you?limit=5`, headers('setup'));
  if (res.status !== 200) throw new Error(`Không gọi được ${API}/feed/for-you (HTTP ${res.status}) — kiểm tra BASE_URL`);
  if (!KEY) console.warn('Chưa có LOADTEST_KEY → giới hạn tần suất sẽ chặn (429) khi tải cao. Xem loadtest/README.md');
  return { run: RUN };
}

// ─── Một lượt dùng web của 1 khách ──────────────────────────────────────────
export default function () {
  // Mở trang (HTML nhỏ do Caddy phục vụ; JS/CSS được trình duyệt cache nên không tính)
  if (__ITER === 0 || Math.random() < 0.2) {
    const page = http.get(`${BASE}/`, { tags: { name: 'html' } });
    check(page, { 'html: 200': (r) => r.status === 200 });
  }

  let videos = [];
  group('Lướt feed Dành cho bạn', () => {
    const feed = getJson(`${API}/feed/for-you?limit=10`, 'feed');
    videos = (feed && feed.data) || [];
    const watchN = Math.min(videos.length, 3 + Math.floor(Math.random() * 3));
    for (let i = 0; i < watchN; i += 1) {
      const v = videos[i];
      const durationMs = v.durationMs || 15000;
      const ratio = Math.random() < 0.3 ? 1 : Math.random(); // 30% xem hết
      think(2, 6); // đang xem video
      if (VIEWS) {
        const r = http.post(
          `${API}/videos/${v._id}/view`,
          JSON.stringify({ watchTimeMs: Math.round(durationMs * ratio), durationMs, completed: ratio >= 0.9, source: 'for_you' }),
          { headers: { ...headers('view').headers, 'Content-Type': 'application/json' }, tags: { name: 'view' } }
        );
        if (r.status === 429) rateLimited.add(1);
        check(r, { 'view: 200': (x) => x.status === 200 });
      }
      if (Math.random() < 0.3) getJson(`${API}/comments/video/${v._id}`, 'comments');
    }
    if (Math.random() < 0.5) getJson(`${API}/feed/for-you?limit=10&cursor=1`, 'feed');
  });

  if (Math.random() < 0.5) {
    group('Tìm kiếm', () => {
      const q = pick(QUERIES);
      // gõ từng chữ → gợi ý (2 lần), rồi bấm tìm
      getJson(`${API}/search/suggest?q=${encodeURIComponent(q.slice(0, 2))}`, 'suggest');
      think(0.3, 1);
      getJson(`${API}/search/suggest?q=${encodeURIComponent(q)}`, 'suggest');
      getJson(`${API}/videos/search?q=${encodeURIComponent(q)}`, 'search');
      getJson(`${API}/users/search?q=${encodeURIComponent(q.replace('#', ''))}`, 'user_search');
      think(2, 5);
    });
  }

  if (videos.length && Math.random() < 0.4) {
    group('Xem trang cá nhân', () => {
      const v = pick(videos);
      const author = v.userId || {};
      if (author.username) getJson(`${API}/users/${encodeURIComponent(author.username)}`, 'profile');
      if (author._id) getJson(`${API}/users/${author._id}/videos`, 'profile_videos');
      getJson(`${API}/videos/${v._id}`, 'video_detail');
      think(2, 5);
    });
  }

  think(1, 3);
}

export function handleSummary(data) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const vus = data.metrics.vus_max ? data.metrics.vus_max.values.max : 0;
  const p95 = data.metrics.http_req_duration.values['p(95)'];
  const failed = data.metrics.http_req_failed.values.rate;
  const rps = data.metrics.http_reqs.values.rate;
  const verdict = failed < 0.01 && p95 < P95 ? 'ĐẠT' : 'KHÔNG ĐẠT';
  const head =
    `\n=== TikTak k6 · ${PROFILE} · ${BASE} ===\n` +
    `Người dùng ảo tối đa: ${vus} · ${rps.toFixed(1)} request/giây · p95 ${p95.toFixed(0)} ms · lỗi ${(failed * 100).toFixed(2)}% → ${verdict}\n` +
    `(ngưỡng: lỗi < 1%, p95 < ${P95} ms${PROFILE === 'stress' ? '; stress dừng sớm khi vượt — xem mức tải cuối cùng ở log' : ''})\n`;
  return {
    stdout: head + textSummary(data, { indent: ' ', enableColors: true }),
    [`loadtest/results/${stamp}-${PROFILE}${PROFILE === 'level' ? `-${__ENV.VUS || 50}` : ''}.json`]: JSON.stringify(data, null, 2),
    [`loadtest/results/${stamp}-${PROFILE}${PROFILE === 'level' ? `-${__ENV.VUS || 50}` : ''}.txt`]: head + textSummary(data, { indent: ' ', enableColors: false }),
  };
}
