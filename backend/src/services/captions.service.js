/**
 * Phụ đề gốc: AI nhận diện ngôn ngữ người nói rồi nhận dạng lời thoại (Whisper).
 *
 * Chạy tự động khi video xử lý xong (và khi admin duyệt video bị giữ lại). Bản lồng tiếng
 * dịch từ chính phụ đề này, nên ngôn ngữ nguồn luôn là ngôn ngữ AI nhận diện được,
 * không còn mặc định tiếng Việt (video tiếng Anh trước đây bị "nghe" thành tiếng Việt).
 */
const Caption = require('../models/Caption');
const Video = require('../models/Video');
const AudioTrack = require('../models/AudioTrack');
const { SUPPORTED_LANGS } = require('../utils/constants');
const { transcribe } = require('./ai/speechToText.service');
const { mediaUrlForAI } = require('./ai/aiClient');
const { langLabel, saveSubtitle } = require('./ai/subtitle.service');

const CODES = SUPPORTED_LANGS.map((l) => l.code);
// Đang chờ / đang chạy quá lâu (worker bị tắt giữa chừng) → cho xếp hàng lại
const STALE_MS = 20 * 60 * 1000;
// Chỉ tin kết quả nhận diện đủ chắc chắn mới đổi ngôn ngữ gốc của video / huỷ bản lồng tiếng cũ
const CONFIDENT = 0.6;

/** File MP4 để AI đọc: bản nén 720p nếu có, không thì file gốc. */
const mediaUrlOf = (video) => (video.hlsUrl && !video.hlsUrl.endsWith('.m3u8') ? video.hlsUrl : video.originalUrl);

/** Dữ liệu trả cho trình duyệt. Chưa có bản ghi → status 'missing'. */
function toPublic(cap) {
  if (!cap) return { status: 'missing', lang: null, langName: null, segments: [] };
  return {
    status: cap.status,
    lang: cap.lang || null,
    langName: cap.lang ? langLabel(cap.lang) : null,
    langSupported: CODES.includes(cap.lang),
    langProbability: cap.langProbability ?? null,
    segments: cap.status === 'done' ? cap.segments || [] : [],
    subtitleUrl: cap.subtitleUrl || null,
    error: cap.status === 'failed' ? cap.error : null,
    updatedAt: cap.updatedAt,
  };
}

const isBusy = (cap) => ['pending', 'processing'].includes(cap.status) && Date.now() - new Date(cap.updatedAt).getTime() < STALE_MS;

/**
 * Xếp hàng tạo phụ đề gốc. Đã có (done / none) hoặc đang chạy thì thôi, trừ khi force.
 * Video chưa xử lý xong / đang chờ kiểm duyệt → bỏ qua.
 */
async function queueCaptions(video, { force = false } = {}) {
  if (!video || video.status !== 'ready' || video.moderationHold) return null;
  const existing = await Caption.findOne({ videoId: video._id });
  if (existing && !force && (['done', 'none'].includes(existing.status) || isBusy(existing))) return existing;
  if (existing && force && isBusy(existing)) return existing;

  let cap;
  try {
    cap = await Caption.findOneAndUpdate(
      { videoId: video._id },
      { status: 'pending', error: null },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (err) {
    if (err.code === 11000) return Caption.findOne({ videoId: video._id }); // 2 yêu cầu cùng lúc
    throw err;
  }
  const { dubbingQueue } = require('../jobs/queue');
  const job = await dubbingQueue.add('caption', { videoId: String(video._id) });
  cap.jobId = job.id;
  await cap.save();
  return cap;
}

/** Chạy nhận dạng (worker gọi, hoặc pipeline lồng tiếng khi video chưa có phụ đề gốc). */
async function generateCaptions(videoId) {
  const video = await Video.findById(videoId).lean();
  if (!video || video.status === 'deleted') return null;
  const cap = await Caption.findOneAndUpdate(
    { videoId },
    { status: 'processing', error: null },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  try {
    const mediaUrl = mediaUrlOf(video);
    if (!mediaUrl) throw new Error('Video này không có file MP4 để nhận dạng lời thoại');

    // Người đăng tự chọn ngôn ngữ lúc tải lên → dùng luôn; không thì AI tự nhận diện
    const stt = await transcribe(mediaUrlForAI(mediaUrl), video.sourceLangManual ? video.sourceLang : null);
    const lang = String(stt.language || '').toLowerCase() || null;
    const segments = stt.segments.map((s) => ({ start: s.start, end: Math.max(s.end, s.start + 0.5), text: s.text }));

    cap.lang = lang;
    cap.langProbability = stt.languageProbability ?? null;
    cap.model = stt.model || null;
    if (segments.length) {
      cap.text = stt.text;
      cap.segments = segments;
      cap.subtitleUrl = await saveSubtitle(video._id, lang || 'und', segments).catch((err) => {
        console.warn('[captions] Lưu file phụ đề thất bại:', err.message);
        return null;
      });
      cap.status = 'done';
    } else {
      cap.text = null;
      cap.segments = undefined;
      cap.status = 'none'; // video chỉ có nhạc / không ai nói
    }
    await cap.save();
    // Lời thoại vào chỉ mục tìm kiếm (tìm theo nội dung nói trong video)
    if (cap.status === 'done') await require('./searchIndex.service').markStale({ _id: video._id }).catch(() => {});

    if (lang && CODES.includes(lang) && (cap.langProbability ?? 1) >= CONFIDENT) {
      if (lang !== video.sourceLang) await Video.updateOne({ _id: video._id }, { sourceLang: lang });
      // Bản lồng tiếng làm trước đây với ngôn ngữ nguồn sai (mặc định tiếng Việt) → đánh dấu để tạo lại
      await AudioTrack.updateMany(
        { videoId: video._id, status: 'done', sourceLang: { $ne: lang } },
        { status: 'failed', error: `Bản cũ dịch nhầm ngôn ngữ gốc (video nói ${langLabel(lang)}). Hãy tạo lại.` }
      );
    }
    return cap;
  } catch (err) {
    cap.status = 'failed';
    cap.error = err.message;
    await cap.save();
    throw err;
  }
}

/** Phụ đề gốc đã xong thì dùng lại; chưa có thì nhận dạng ngay (trong job lồng tiếng). */
async function ensureCaption(video) {
  const cap = await Caption.findOne({ videoId: video._id });
  if (cap && ['done', 'none'].includes(cap.status)) return cap;
  return generateCaptions(video._id);
}

module.exports = { queueCaptions, generateCaptions, ensureCaption, toPublic, mediaUrlOf, CODES };
