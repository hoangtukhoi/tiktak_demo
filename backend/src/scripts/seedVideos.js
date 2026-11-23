#!/usr/bin/env node
/**
 * Tool tải + đăng video mẫu cho TikTak (≈100 video, 10 chủ đề, có tiêu đề / mô tả / hashtag đầy đủ).
 *
 * Nguồn video (miễn phí bản quyền, dùng được cho demo) — cần 1 trong 2 key trong backend/.env:
 *   - Pixabay (khuyên dùng): đăng ký tài khoản → key có ngay tại https://pixabay.com/api/docs/  →  PIXABAY_API_KEY=xxxx
 *   - Pexels (đã ngừng cấp key mới, chỉ dùng nếu có sẵn)                                          →  PEXELS_API_KEY=xxxx
 * Video ngang được tự cắt giữa thành khung dọc 720x1280 bằng ffmpeg (tắt bằng --no-crop).
 *
 * Cách chạy (backend + worker phải đang chạy để video được transcode):
 *   npm run seed:videos                       # tải 100 video rồi đăng luôn
 *   npm run seed:videos -- download           # chỉ tải về backend/seed-videos/
 *   npm run seed:videos -- upload             # chỉ đăng những video đã tải (bỏ qua video đã đăng)
 *   npm run seed:videos -- --per-topic 5      # 5 video / chủ đề
 *   npm run seed:videos -- --topics dulich,amthuc
 *   npm run seed:videos -- --help
 *
 * Chạy lại an toàn: video đã tải / đã đăng được ghi trong seed-videos/manifest.json nên không bị trùng.
 * Tài khoản creator lưu ở backend/.seed-accounts.json.
 * Backend giới hạn 20 upload / giờ / IP — đặt UPLOAD_RATE_LIMIT=200 trong .env (dev) để đăng nhanh,
 * nếu không tool sẽ tự chờ hết giới hạn rồi đăng tiếp.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile } = require('child_process');

// ─── Tham số ───────────────────────────────────────────────────────────────
const DEFAULTS = {
  api: `http://localhost:${process.env.PORT || 5000}/api`,
  'per-topic': 10,
  topics: '',
  dir: path.join(__dirname, '../../seed-videos'),
  'max-seconds': 60,
  'max-mb': 40,
  delay: 1.5, // giây nghỉ giữa 2 lần đăng
  source: 'auto', // auto | pixabay | pexels
  'no-crop': false,
  'allow-remote': false,
  help: false,
};

function parseArgs(argv) {
  const out = { ...DEFAULTS, mode: 'all' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      if (['all', 'download', 'upload'].includes(a)) out.mode = a;
      else fail(`Không hiểu lệnh "${a}" (dùng download | upload | bỏ trống)`);
      continue;
    }
    const [k, inline] = a.slice(2).split('=');
    if (!(k in DEFAULTS)) fail(`Không hiểu tham số --${k} (xem --help)`);
    if (typeof DEFAULTS[k] === 'boolean') out[k] = inline === undefined ? true : inline !== 'false';
    else {
      const v = inline ?? argv[++i];
      out[k] = typeof DEFAULTS[k] === 'number' ? Number(v) : v;
      if (typeof DEFAULTS[k] === 'number' && !Number.isFinite(out[k])) fail(`--${k} phải là số`);
    }
  }
  return out;
}

function fail(msg) {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

// ─── 10 chủ đề ─────────────────────────────────────────────────────────────
// queries: từ khoá tìm trên Pexels (tiếng Anh) · tags: hashtag cốt lõi · extra: hashtag xoay vòng
const COMMON_TAGS = ['fyp', 'xuhuong', 'tiktak', 'foryou', 'viral', 'trending'];
const TOPICS = [
  {
    key: 'dulich', name: 'Du lịch', user: 'didedike', bio: 'Đi để kể ✈️ Mỗi tuần một điểm đến',
    queries: ['travel', 'beach', 'mountain landscape', 'city travel', 'road trip'],
    tags: ['dulich', 'travel', 'vietnam'],
    extra: ['dalat', 'phuquoc', 'sapa', 'hoian', 'checkin', 'travelvlog', 'wanderlust', 'bien', 'trekking', 'phuot'],
    titles: ['Một ngày đi trốn', 'Nơi này đẹp quá trời', 'Lưu lại cho chuyến đi tới', 'Góc check-in cực chill', 'Đi là để trở về', 'Hành trình cuối tuần'],
    lines: ['Ai muốn đi cùng mình chuyến sau không?', 'Cảnh này ngoài đời còn đẹp hơn nữa', 'Lưu lại để dành cho kỳ nghỉ nha', 'Một ngày không lịch trình'],
  },
  {
    key: 'amthuc', name: 'Ẩm thực', user: 'anlachinh', bio: 'Ăn là chính 🍜 Review mọi món ngon',
    queries: ['cooking', 'street food', 'food plating', 'coffee', 'dessert'],
    tags: ['amthuc', 'food', 'monngon'],
    extra: ['nauan', 'streetfood', 'reviewdoan', 'anvat', 'foodie', 'cafe', 'banhngot', 'congthuc', 'ancungtiktak', 'yummy'],
    titles: ['Món này phải thử một lần', 'Nấu nhanh trong 10 phút', 'Đói bụng chưa?', 'Review thật lòng', 'Công thức nhà làm', 'Bữa sáng hôm nay'],
    lines: ['Nhìn thôi đã thấy đói rồi', 'Cuối tuần thử làm món này đi', 'Ai ăn món này chưa điểm danh nào', 'Ngon không cần chỉnh'],
  },
  {
    key: 'thucung', name: 'Thú cưng', user: 'sencuaboss', bio: 'Sen của 2 boss 🐱🐶',
    queries: ['cat', 'dog', 'puppy', 'kitten', 'pet'],
    tags: ['thucung', 'pet', 'cute'],
    extra: ['meo', 'cho', 'cat', 'dog', 'boss', 'catlover', 'doglover', 'dangyeu', 'petlover', 'cuncon'],
    titles: ['Boss nhà mình hôm nay', 'Dễ thương muốn xỉu', 'Khi boss đòi ăn', 'Một ngày làm sen', 'Bé cưng nghịch ngợm', 'Ai nuôi bé như này chưa'],
    lines: ['Boss nhà bạn có vậy không?', 'Tim tan chảy luôn', 'Thả tim cho boss đi mọi người', 'Làm sen cực nhưng vui'],
  },
  {
    key: 'thethao', name: 'Thể thao & Gym', user: 'tapmoingay', bio: 'Tập mỗi ngày 💪 Khoẻ để sống vui',
    queries: ['gym workout', 'running', 'yoga', 'football', 'fitness'],
    tags: ['thethao', 'gym', 'fitness'],
    extra: ['workout', 'tapgym', 'yoga', 'chaybo', 'bongda', 'healthy', 'motivation', 'giamcan', 'cardio', 'songkhoe'],
    titles: ['Bài tập hôm nay', 'Không đau không tiến bộ', 'Động lực tập luyện', 'Ngày 30 thử thách', 'Buổi sáng năng lượng', 'Bền bỉ mỗi ngày'],
    lines: ['Bạn tập được mấy hiệp?', 'Kỷ luật là chìa khoá', 'Lưu lại tập theo nha', 'Không có gì là không thể'],
  },
  {
    key: 'thiennhien', name: 'Thiên nhiên', user: 'gocthiennhien', bio: 'Thiên nhiên chữa lành 🌿',
    queries: ['nature', 'forest', 'waterfall', 'sunset', 'ocean waves'],
    tags: ['thiennhien', 'nature', 'chualanh'],
    extra: ['hoanghon', 'binhminh', 'rung', 'thacnuoc', 'bien', 'relax', 'chill', 'naturelover', 'canhdep', 'peaceful'],
    titles: ['Chữa lành tâm hồn', 'Bình yên là đây', 'Nghe tiếng thiên nhiên', 'Hoàng hôn hôm nay', 'Một chút xanh', 'Thở chậm lại nào'],
    lines: ['Xem xong thấy nhẹ lòng hẳn', 'Đeo tai nghe vào để cảm nhận', 'Mong một ngày được ở đây', 'Thiên nhiên luôn biết cách vỗ về'],
  },
  {
    key: 'congnghe', name: 'Công nghệ', user: 'codedao', bio: 'Code dạo 💻 Tips công nghệ mỗi ngày',
    queries: ['technology', 'coding', 'computer setup', 'smartphone', 'robot'],
    tags: ['congnghe', 'tech', 'laptrinh'],
    extra: ['coding', 'developer', 'setup', 'gadget', 'ai', 'smartphone', 'review', 'meocongnghe', 'student', 'it'],
    titles: ['Setup góc làm việc', 'Mẹo công nghệ hay', 'Một ngày của dev', 'Đồ chơi công nghệ mới', 'Code xuyên đêm', 'Bạn biết chưa?'],
    lines: ['Bạn dùng setup như nào?', 'Lưu lại kẻo quên nhé', 'Dân IT điểm danh', 'Công nghệ thay đổi cuộc sống'],
  },
  {
    key: 'thoitrang', name: 'Thời trang', user: 'phoidoxinh', bio: 'Phối đồ mỗi ngày 👗',
    queries: ['fashion', 'outfit', 'model walking', 'street style', 'makeup'],
    tags: ['thoitrang', 'fashion', 'ootd'],
    extra: ['phoido', 'outfit', 'style', 'makeup', 'lamdep', 'streetstyle', 'outfitideas', 'beauty', 'trend', 'xinhdep'],
    titles: ['Outfit hôm nay', 'Phối đồ đi chơi', 'Mặc gì cuối tuần', 'Biến hình cực đỉnh', 'Style tối giản', 'Một set đồ – ba cách mặc'],
    lines: ['Bạn chấm set này mấy điểm?', 'Lưu lại để mặc thử nha', 'Đơn giản nhưng vẫn nổi bật', 'Tự tin là đẹp nhất'],
  },
  {
    key: 'amnhac', name: 'Âm nhạc & Nhảy', user: 'nhaymoingay', bio: 'Nhảy mỗi ngày 💃 Hát cho vui 🎸',
    queries: ['dance', 'guitar', 'concert', 'piano', 'singing'],
    tags: ['amnhac', 'music', 'dance'],
    extra: ['nhay', 'dancechallenge', 'cover', 'guitar', 'piano', 'concert', 'nhacchill', 'challenge', 'singer', 'nhachay'],
    titles: ['Thử thách nhảy mới', 'Cover nhẹ nhàng', 'Giai điệu hôm nay', 'Nhảy theo trend', 'Đêm nhạc cháy hết mình', 'Nghe là nghiện'],
    lines: ['Ai nhảy theo được không?', 'Bật loa to lên nào', 'Bài này nghe hoài không chán', 'Tag đứa bạn hay nhảy cùng'],
  },
  {
    key: 'xeco', name: 'Xe cộ', user: 'meexe', bio: 'Mê xe 🚗🏍️',
    queries: ['car driving', 'motorcycle', 'sports car', 'car night city', 'drift'],
    tags: ['xeco', 'car', 'oto'],
    extra: ['xemay', 'motorbike', 'supercar', 'carlover', 'drift', 'bikelife', 'xedep', 'review', 'phuot', 'carsoftiktak'],
    titles: ['Siêu phẩm trên phố', 'Tiếng pô nghe đã tai', 'Một vòng thành phố đêm', 'Xe đẹp hôm nay', 'Đam mê tốc độ', 'Ước mơ của mọi anh em'],
    lines: ['Anh em chấm em này mấy điểm?', 'Giấc mơ của bao người', 'Lái an toàn nha mọi người', 'Xe này giá bao nhiêu ta?'],
  },
  {
    key: 'doisong', name: 'Đời sống', user: 'motngaycuamin', bio: 'Một ngày bình thường 🌤️',
    queries: ['daily life', 'city street', 'friends laughing', 'study desk', 'morning routine'],
    tags: ['doisong', 'lifestyle', 'vlog'],
    extra: ['dailyvlog', 'morningroutine', 'sinhvien', 'study', 'banbe', 'relatable', 'chill', 'cuocsong', 'motngaycuatoi', 'happy'],
    titles: ['Một ngày của mình', 'Buổi sáng thong thả', 'Góc nhỏ bình yên', 'Ngày học bận rộn', 'Chuyện thường ngày', 'Vui vẻ là được'],
    lines: ['Hôm nay của bạn thế nào?', 'Sống chậm lại một chút', 'Ai cũng có những ngày như vậy', 'Chúc mọi người một ngày vui'],
  },
];

// ─── Tiện ích ──────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => a.map((v) => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map(([, v]) => v);
const fmtMB = (b) => `${(b / 1048576).toFixed(1)} MB`;

const MANIFEST = () => path.join(opt.dir, 'manifest.json');
const ACCOUNTS_FILE = path.join(__dirname, '../../.seed-accounts.json');
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));

function selectedTopics() {
  if (!opt.topics) return TOPICS;
  const keys = opt.topics.split(',').map((s) => s.trim()).filter(Boolean);
  const bad = keys.filter((k) => !TOPICS.some((t) => t.key === k));
  if (bad.length) fail(`Chủ đề không có: ${bad.join(', ')}. Có: ${TOPICS.map((t) => t.key).join(', ')}`);
  return TOPICS.filter((t) => keys.includes(t.key));
}

/** Tiêu đề + mô tả + hashtag cho 1 video (thêm vài tag gốc của nguồn nếu có) */
function buildMeta(topic, c) {
  const extra = shuffle(topic.extra).slice(0, 3 + Math.floor(Math.random() * 3));
  const common = shuffle(COMMON_TAGS).slice(0, 2);
  const srcTags = shuffle((c.tags || []).map((t) => t.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((t) => t.length >= 3 && t.length <= 20)).slice(0, 2);
  const hashtags = [...new Set([...topic.tags, ...extra, ...srcTags, ...common])].slice(0, 12);
  const title = `${pick(topic.titles)} ${pick(['✨', '🔥', '😍', '🎬', '💯', ''])}`.trim();
  const credit = c.author ? `\n\n📹 Video: ${c.author} (${c.sourceName})` : '';
  const description = `${pick(topic.lines)}\n${hashtags.map((t) => `#${t}`).join(' ')}${credit}`;
  return { title, description, hashtags };
}

// ─── Nguồn video ───────────────────────────────────────────────────────────
// Mỗi nguồn trả về danh sách ứng viên chuẩn hoá:
// { id, pageUrl, author, tags[], duration, file: { url, width, height, size } }

/** Chọn bản gần 720p: video dọc lấy chiều ngang ~720, video ngang lấy chiều cao ~1080 (để cắt dọc vẫn nét) */
function pickFile(files) {
  const ok = files.filter((f) => f.url && f.width && f.height);
  const portrait = ok.filter((f) => f.height >= f.width);
  if (portrait.length) return portrait.sort((a, b) => Math.abs(a.width - 720) - Math.abs(b.width - 720))[0];
  if (opt['no-crop']) return null;
  return ok.sort((a, b) => Math.abs(a.height - 1080) - Math.abs(b.height - 1080))[0] || null;
}

async function getJson(url, headers, label) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  if (res.status === 401 || res.status === 403) fail(`${label} API key không hợp lệ`);
  if (res.status === 429) {
    console.log(`  … ${label} báo quá giới hạn, chờ 60 giây`);
    await sleep(60_000);
    return getJson(url, headers, label);
  }
  if (!res.ok) throw new Error(`${label} ${res.status} ${res.statusText}`);
  return res.json();
}

const SOURCES = {
  pixabay: {
    name: 'Pixabay',
    env: 'PIXABAY_API_KEY',
    async search(query, page) {
      const qs = new URLSearchParams({ key: process.env.PIXABAY_API_KEY, q: query, safesearch: 'true', per_page: '50', page: String(page), order: 'popular' });
      const data = await getJson(`https://pixabay.com/api/videos/?${qs}`, {}, 'Pixabay');
      return (data.hits || []).map((h) => ({
        id: h.id, pageUrl: h.pageURL, author: h.user || '', duration: h.duration,
        tags: String(h.tags || '').split(',').map((t) => t.trim()),
        file: pickFile(Object.values(h.videos || {})),
      }));
    },
  },
  pexels: {
    name: 'Pexels',
    env: 'PEXELS_API_KEY',
    async search(query, page) {
      const qs = new URLSearchParams({ query, orientation: 'portrait', size: 'medium', per_page: '40', page: String(page) });
      const data = await getJson(`https://api.pexels.com/videos/search?${qs}`, { Authorization: process.env.PEXELS_API_KEY }, 'Pexels');
      return (data.videos || []).map((v) => ({
        id: v.id, pageUrl: v.url, author: v.user?.name || '', duration: v.duration, tags: [],
        file: pickFile((v.video_files || []).filter((f) => f.file_type === 'video/mp4').map((f) => ({ url: f.link, width: f.width, height: f.height }))),
      }));
    },
  },
};

function chooseSource() {
  if (opt.source !== 'auto') {
    const s = SOURCES[opt.source];
    if (!s) fail(`--source phải là pixabay hoặc pexels`);
    if (!process.env[s.env]) fail(`Thiếu ${s.env} trong backend/.env`);
    return [opt.source, s];
  }
  const found = Object.entries(SOURCES).find(([, s]) => process.env[s.env]);
  if (!found) {
    fail('Chưa có API key. Đăng ký tài khoản Pixabay, lấy key tại https://pixabay.com/api/docs/ (mục "Parameters → key") rồi thêm PIXABAY_API_KEY=... vào backend/.env');
  }
  return found;
}

async function download(url, dest) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const size = Number(res.headers.get('content-length')) || 0;
  if (size > opt['max-mb'] * 1048576) {
    await res.body.cancel();
    return 0;
  }
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
  return fs.statSync(dest).size;
}

/** Cắt giữa video ngang thành khung dọc 720x1280 (H.264, giữ tiếng nếu có) */
function cropToPortrait(src, dest) {
  return new Promise((resolve, reject) => {
    execFile(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-y', '-loglevel', 'error', '-i', src,
      '-vf', 'scale=-2:1280,crop=720:1280,setsar=1',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', dest,
    ], { timeout: 180_000 }, (err, _o, stderr) => (err ? reject(new Error(stderr?.trim() || err.message)) : resolve()));
  });
}

async function downloadAll(manifest, onTopicDone = async () => {}) {
  const [sourceKey, source] = chooseSource();
  console.log(`Nguồn video: ${source.name}`);
  const usedIds = new Set(manifest.items.map((i) => i.sourceId));
  for (const topic of selectedTopics()) {
    const have = manifest.items.filter((i) => i.topic === topic.key).length;
    let need = opt['per-topic'] - have;
    console.log(`\n▶ ${topic.name}: đã có ${have}, cần tải thêm ${Math.max(need, 0)}`);
    if (need <= 0) { await onTopicDone(topic.key); continue; }
    fs.mkdirSync(path.join(opt.dir, topic.key), { recursive: true });

    // Lấy ứng viên từ nhiều từ khoá để video trong chủ đề đa dạng
    const candidates = [];
    for (const q of topic.queries) {
      const page = 1 + Math.floor(Math.random() * 2);
      const vids = await source.search(q, page).catch((e) => { console.warn(`  ! tìm "${q}" lỗi: ${e.message}`); return []; });
      candidates.push(...vids.filter((v) => v.file && v.duration >= 4 && v.duration <= opt['max-seconds']));
    }
    for (const c of shuffle(candidates)) {
      if (need <= 0) break;
      const sourceId = `${sourceKey}:${c.id}`;
      if (usedIds.has(sourceId)) continue;
      if (c.file.size && c.file.size > opt['max-mb'] * 1048576) continue;
      usedIds.add(sourceId);
      const rel = `${topic.key}/${sourceKey}-${c.id}.mp4`;
      const dest = path.join(opt.dir, rel);
      const landscape = c.file.width > c.file.height;
      try {
        if (!fs.existsSync(dest)) {
          const raw = landscape ? `${dest}.raw.mp4` : dest;
          if (!(await download(c.file.url, raw))) continue; // quá nặng → bỏ
          if (landscape) {
            try {
              await cropToPortrait(raw, dest);
            } finally {
              fs.rmSync(raw, { force: true });
            }
          }
        }
        const size = fs.statSync(dest).size;
        manifest.items.push({
          topic: topic.key, file: rel, sourceId, sourceUrl: c.pageUrl, author: c.author,
          durationS: c.duration, width: landscape ? 720 : c.file.width, height: landscape ? 1280 : c.file.height,
          croppedFromLandscape: landscape, sizeBytes: size,
          ...buildMeta(topic, { ...c, sourceName: source.name }), uploadedVideoId: null,
        });
        writeJson(MANIFEST(), manifest);
        need -= 1;
        console.log(`  ✓ ${rel}  ${c.file.width}x${c.file.height}${landscape ? ' → cắt dọc 720x1280' : ''}  ${c.duration}s  ${fmtMB(size)}`);
      } catch (e) {
        fs.rmSync(dest, { force: true });
        console.warn(`  ! tải ${c.id} lỗi: ${e.message}`);
      }
    }
    if (need > 0) console.warn(`  ! ${topic.name} còn thiếu ${need} video (thử chạy lại để lấy trang kết quả khác)`);
    await onTopicDone(topic.key);
  }
}

// ─── Đăng lên TikTak ───────────────────────────────────────────────────────
class ApiError extends Error {
  constructor(status, message, retryAfter) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

async function call(method, url, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`${API}${url}`, { method, headers, body: form || (body && JSON.stringify(body)) });
  } catch (err) {
    throw new ApiError(0, `không kết nối được ${API} (${err.cause?.code || err.message}) — backend đã chạy chưa?`);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryAfter = Number(res.headers.get('retry-after') || res.headers.get('ratelimit-reset')) || 60;
    throw new ApiError(res.status, [json.message || res.statusText, ...(json.errors || [])].join(' — '), retryAfter);
  }
  return json;
}

async function ensureCreator(topic, accounts) {
  let acc = accounts[topic.key];
  if (!acc) {
    const username = `${topic.user}${crypto.randomInt(10, 99)}`.slice(0, 30);
    acc = { username, email: `${username}@seed.example.com`, password: crypto.randomBytes(9).toString('base64url') };
    accounts[topic.key] = acc;
    writeJson(ACCOUNTS_FILE, accounts);
  }
  try {
    const r = await call('POST', '/auth/login', { body: { email: acc.email, password: acc.password } });
    acc.token = r.data.accessToken;
  } catch (err) {
    if (err.status !== 401 && err.status !== 404) throw err;
    const r = await call('POST', '/auth/register', { body: { username: acc.username, email: acc.email, password: acc.password } });
    acc.token = r.data.accessToken;
    await call('PATCH', '/users/me', { token: acc.token, body: { bio: topic.bio } }).catch(() => {});
    console.log(`  + tạo creator @${acc.username} (${topic.name})`);
  }
  return acc;
}

async function uploadOne(item, acc) {
  const filePath = path.join(opt.dir, item.file);
  const form = new FormData();
  form.append('video', new Blob([fs.readFileSync(filePath)], { type: 'video/mp4' }), path.basename(filePath));
  form.append('title', item.title);
  form.append('description', item.description);
  form.append('hashtags', JSON.stringify(item.hashtags));
  form.append('visibility', 'public');
  form.append('sourceLang', 'vi');
  return call('POST', '/upload', { token: acc.token, form });
}

async function uploadAll(manifest, onlyTopics = null) {
  const topicKeys = new Set(onlyTopics || selectedTopics().map((t) => t.key));
  const pending = manifest.items.filter((i) => topicKeys.has(i.topic) && !i.uploadedVideoId && fs.existsSync(path.join(opt.dir, i.file)));
  console.log(`\n▶ Đăng ${pending.length} video lên ${API}`);
  if (!pending.length) return;

  const accounts = readJson(ACCOUNTS_FILE, {});
  const creators = {};
  for (const t of TOPICS.filter((x) => topicKeys.has(x.key))) creators[t.key] = await ensureCreator(t, accounts);

  // Trộn chủ đề để feed không bị 10 video cùng chủ đề liền nhau
  let done = 0;
  for (const item of shuffle(pending)) {
    const acc = creators[item.topic];
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      try {
        const r = await uploadOne(item, acc);
        item.uploadedVideoId = r.data.videoId;
        item.uploadedBy = acc.username;
        writeJson(MANIFEST(), manifest);
        done += 1;
        console.log(`  ✓ [${done}/${pending.length}] @${acc.username}  "${item.title}"  ${item.hashtags.map((t) => `#${t}`).join(' ')}`);
        break;
      } catch (err) {
        if (err.status === 429) {
          const wait = Math.min(Math.max(err.retryAfter, 30), 3600);
          console.log(`  … hết lượt upload (${err.message}). Chờ ${Math.ceil(wait / 60)} phút — đặt UPLOAD_RATE_LIMIT=200 trong .env để khỏi chờ`);
          await sleep(wait * 1000);
        } else if (err.status === 401) {
          await ensureCreator(TOPICS.find((t) => t.key === item.topic), accounts);
        } else if (err.status === 0) {
          // Backend đang khởi động lại (nodemon...) → chờ rồi thử lại
          if (attempt >= 5) fail(err.message);
          console.log(`  … ${err.message}. Thử lại sau 10 giây`);
          await sleep(10_000);
        } else {
          console.warn(`  ! ${item.file}: ${err.status} ${err.message}`);
          if (attempt >= 2) break;
          await sleep(3000);
        }
      }
    }
    await sleep(opt.delay * 1000);
  }
  console.log(`\n✔ Đã đăng ${done}/${pending.length} video. Worker transcode sẽ xử lý dần (npm run worker).`);
}

// ─── Main ──────────────────────────────────────────────────────────────────
const opt = parseArgs(process.argv.slice(2));
const API = opt.api.replace(/\/$/, '');

if (opt.help) {
  console.log(`
Tải + đăng video mẫu cho TikTak (cần PIXABAY_API_KEY hoặc PEXELS_API_KEY trong backend/.env)

  npm run seed:videos [-- download | upload] [tuỳ chọn]

  --per-topic N       số video mỗi chủ đề (mặc định ${DEFAULTS['per-topic']})
  --topics a,b        chỉ chạy các chủ đề: ${TOPICS.map((t) => t.key).join(', ')}
  --dir DIR           thư mục lưu video (mặc định backend/seed-videos)
  --max-seconds N     bỏ video dài hơn N giây (mặc định ${DEFAULTS['max-seconds']})
  --max-mb N          bỏ file nặng hơn N MB (mặc định ${DEFAULTS['max-mb']})
  --delay N           số giây nghỉ giữa 2 lần đăng (mặc định ${DEFAULTS.delay})
  --source NAME       auto | pixabay | pexels (mặc định auto: dùng key nào có trong .env)
  --no-crop           không cắt video ngang thành dọc (chỉ lấy video vốn đã dọc)
  --api URL           địa chỉ API (mặc định ${DEFAULTS.api})
  --allow-remote      cho phép đăng lên server không phải localhost
`);
  process.exit(0);
}

(async () => {
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(`${API}/`);
  if (opt.mode !== 'download' && !isLocal && !opt['allow-remote']) {
    fail(`${API} không phải localhost — thêm --allow-remote nếu chắc chắn muốn đăng lên đó`);
  }
  fs.mkdirSync(opt.dir, { recursive: true });
  const manifest = readJson(MANIFEST(), { items: [] });
  // Chế độ mặc định: tải xong chủ đề nào đăng luôn chủ đề đó → thấy video trên web sớm
  if (opt.mode === 'all') await downloadAll(manifest, (key) => uploadAll(manifest, [key]));
  else if (opt.mode === 'download') await downloadAll(manifest);
  else await uploadAll(manifest);
  const total = manifest.items.length;
  const up = manifest.items.filter((i) => i.uploadedVideoId).length;
  console.log(`\nTổng: ${total} video đã tải, ${up} đã đăng. Danh sách: ${MANIFEST()}`);
})().catch((err) => {
  console.error('✖', err.message);
  process.exit(1);
});
