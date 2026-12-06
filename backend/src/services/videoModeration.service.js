/**
 * Kiểm duyệt hình ảnh video (NSFW) — chạy trong worker, trước khi nén.
 *
 * Luồng: cắt khung hình cách đều + ảnh bìa tự chọn → ai-service chấm điểm từng ảnh → quyết định:
 *   - approved: đăng bình thường
 *   - flagged:  có ảnh nghi ngờ → vẫn nén nhưng ẩn (moderationHold) chờ admin duyệt
 *   - removed:  phần lớn ảnh vi phạm rõ → chặn, không xử lý tiếp
 * Không quét được (AI service tắt, thiếu ffmpeg, file lỗi...) → theo VIDEO_MODERATION_FALLBACK.
 *
 * Biến môi trường (backend/.env):
 *   VIDEO_MODERATION_MODE       auto (mặc định, đủ 3 mức) | semi (không tự chặn, chỉ chờ duyệt) | off
 *   VIDEO_MODERATION_FALLBACK   review (mặc định: chờ admin duyệt) | allow (cho qua — tiện khi dev / demo)
 *   VIDEO_REVIEW_THRESHOLD      ít nhất 1 ảnh ≥ ngưỡng → chờ duyệt
 *   VIDEO_REJECT_THRESHOLD      tỉ lệ ảnh ≥ ngưỡng đạt VIDEO_REJECT_RATIO → chặn
 *   VIDEO_REJECT_RATIO          mặc định 0.75. Model hay nhầm cảnh cận mặt / da (video sấy tóc có 58% ảnh ≥ 0.9),
 *                               nên chỉ tự chặn khi gần như cả video vi phạm; còn lại để admin quyết định.
 *   VIDEO_MODERATION_TIMEOUT_MS thời gian chờ AI service (mặc định 60000)
 */
const path = require('path');
const fsp = require('fs/promises');
const ffmpeg = require('fluent-ffmpeg');
const sharp = require('sharp');
const aiClient = require('./ai/aiClient');

const MIN_FRAMES = 8;
const MAX_FRAMES = 32;
const SECONDS_PER_FRAME = 2;
const FRAME_WIDTH = 336; // model nhận ảnh 224x224, gửi lớn hơn chỉ tốn băng thông

const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

const config = () => ({
  mode: ['off', 'semi', 'auto'].includes(process.env.VIDEO_MODERATION_MODE) ? process.env.VIDEO_MODERATION_MODE : 'auto',
  fallback: process.env.VIDEO_MODERATION_FALLBACK === 'allow' ? 'allow' : 'review',
  review: num(process.env.VIDEO_REVIEW_THRESHOLD, 0.6),
  reject: num(process.env.VIDEO_REJECT_THRESHOLD, 0.9),
  rejectRatio: num(process.env.VIDEO_REJECT_RATIO, 0.75),
  timeoutMs: num(process.env.VIDEO_MODERATION_TIMEOUT_MS, 60000),
});

/** Chọn tối đa max phần tử cách đều nhau */
const pickEvenly = (list, max) =>
  list.length <= max ? list : Array.from({ length: max }, (_, i) => list[Math.floor((i * list.length) / max)]);

/** Số khung hình / giây cần lấy để phủ đều cả video */
function frameRate(durationMs) {
  const sec = durationMs / 1000;
  if (!(sec > 0)) return 1 / SECONDS_PER_FRAME; // webm quay từ trình duyệt thường không ghi thời lượng
  const target = Math.min(MAX_FRAMES, Math.max(MIN_FRAMES, Math.ceil(sec / SECONDS_PER_FRAME)));
  return Math.min(4, target / sec);
}

/** Cắt khung hình cách đều, trả về mảng Buffer JPEG */
async function extractFrames(input, workDir, durationMs) {
  const dir = path.join(workDir, 'frames');
  await fsp.mkdir(dir, { recursive: true });
  await new Promise((resolve, reject) => {
    ffmpeg(input)
      .outputOptions(['-map', '0:v:0', '-vf', `fps=${frameRate(durationMs).toFixed(5)},scale=${FRAME_WIDTH}:-2`, '-q:v', '4'])
      .on('end', resolve)
      .on('error', reject)
      .save(path.join(dir, 'f-%06d.jpg'));
  });
  const files = pickEvenly((await fsp.readdir(dir)).sort(), MAX_FRAMES);
  return Promise.all(files.map((f) => fsp.readFile(path.join(dir, f))));
}

const toFrame = (file) => sharp(file).rotate().resize({ width: FRAME_WIDTH }).flatten().jpeg({ quality: 85 }).toBuffer();

const percent = (x) => `${Math.round(x * 100)}%`;

/** Từ điểm của các ảnh → { status, score, reason } */
function decide(scores) {
  const { mode, review, reject, rejectRatio } = config();
  const score = Math.max(...scores);
  const bad = scores.filter((s) => s >= reject).length;
  if (mode === 'auto' && bad > 0 && bad / scores.length >= rejectRatio) {
    return { status: 'removed', score, reason: `Phát hiện nội dung nhạy cảm (${bad}/${scores.length} khung hình)` };
  }
  if (score >= review) return { status: 'flagged', score, reason: `AI nghi ngờ nội dung nhạy cảm (${percent(score)})` };
  return { status: 'approved', score, reason: null };
}

/**
 * Quét 1 video. Không bao giờ ném lỗi: không quét được thì trả về theo VIDEO_MODERATION_FALLBACK.
 * @param {{ source: string|null, workDir: string, durationMs?: number, loadCover?: () => Promise<string|null> }} opts
 *   source: file video trên ổ đĩa (null = không có file / thiếu ffmpeg)
 *   loadCover: tải ảnh bìa tự chọn về ổ đĩa, trả về đường dẫn
 * @returns {Promise<{ status: 'approved'|'flagged'|'removed', score: number|null, reason: string|null, source: 'model'|'none' }>}
 */
async function moderateVideo({ source, workDir, durationMs = 0, loadCover }) {
  const { mode, fallback, timeoutMs } = config();
  // AI_MOCK: chạy demo không có AI service
  if (mode === 'off' || aiClient.isMock()) return { status: 'approved', score: null, reason: null, source: 'none' };

  try {
    if (!source) throw new Error('không đọc được file video');
    const frames = await extractFrames(source, workDir, durationMs);
    if (!frames.length) throw new Error('không cắt được khung hình');
    const cover = await loadCover?.();
    if (cover) frames.push(await toFrame(cover));

    const data = await aiClient.postQuick('/moderate/video', { frames: frames.map((b) => b.toString('base64')) }, timeoutMs);
    const scores = data?.scores;
    if (!Array.isArray(scores) || scores.length !== frames.length || !scores.every(Number.isFinite)) {
      throw new Error('AI service trả kết quả không hợp lệ');
    }
    return { ...decide(scores), source: 'model' };
  } catch (err) {
    const detail = err.response ? `HTTP ${err.response.status}` : err.code || err.message;
    console.warn(`[videoModeration] Không quét được video (${detail}) → ${fallback === 'allow' ? 'cho qua' : 'chờ admin duyệt'}`);
    return fallback === 'allow'
      ? { status: 'approved', score: null, reason: null, source: 'none' }
      : { status: 'flagged', score: null, reason: 'Chưa quét được nội dung tự động, cần duyệt tay', source: 'none' };
  }
}

module.exports = { moderateVideo, extractFrames, decide, frameRate, pickEvenly, config };
