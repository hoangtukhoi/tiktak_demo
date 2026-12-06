/**
 * Chỉ mục tìm kiếm của video — các trường phụ trên Video để tìm nhanh và tìm theo ý nghĩa:
 *   searchText   chữ thường, bỏ dấu: tiêu đề | hashtag | tác giả | mô tả | đầu phụ đề
 *   captionText  đầu phụ đề gốc (cho Atlas Search)
 *   authorName   username tác giả
 *   embedding    vector nội dung (ai-service /embed), embeddingHash = băm văn bản đã nhúng
 *
 * Khi nào cập nhật:
 *   - lưu video (save / create): tính searchText ngay (hook trong models/Video.js gọi buildSearchText)
 *   - sửa tiêu đề / mô tả / hashtag bằng update, có phụ đề mới, tác giả đổi username → đánh dấu
 *     searchIndexedAt = null; vòng quét (server.js, mỗi phút) làm lại các video đã đánh dấu
 *     + tạo vector cho video chưa có. Video cũ chưa có chỉ mục (searchIndexedAt null) cũng được quét.
 */
const crypto = require('crypto');
const Video = require('../models/Video');
const User = require('../models/User');
const Caption = require('../models/Caption');
const { fold } = require('../utils/textFold');
const embedding = require('./ai/embedding.service');

const CAPTION_IN_TEXT = 300; // ký tự phụ đề đưa vào searchText
const CAPTION_STORED = 1000; // ký tự phụ đề lưu vào captionText
const CAPTION_IN_EMBED = 500;
const EMBED_RETRY_MS = 30 * 60 * 1000;
const BATCH = 32;

const TEXT_FIELDS = ['title', 'description', 'hashtags'];

/** Văn bản đã bỏ dấu để tìm. Thứ tự các phần không quan trọng — chỉ để lọc ứng viên. */
function buildSearchText({ title, hashtags, description }, authorName, captionText) {
  return [title, (hashtags || []).join(' '), authorName, description, String(captionText || '').slice(0, CAPTION_IN_TEXT)]
    .map(fold)
    .filter(Boolean)
    .join(' | ');
}

/** Bỏ phần vô nghĩa với model: mã UUID / tên file, số trơn */
const meaningful = (s) =>
  String(s || '')
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\S*/gi, ' ')
    .replace(/\S*_all_\S*/g, ' ')
    .replace(/(^|\s)\d+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Văn bản đưa vào model vector; null khi không đủ chữ có nghĩa (VD tiêu đề chỉ là số / tên file)
 * → không tạo vector, để video đó không làm nhiễu tìm theo ý nghĩa.
 */
const embedTextOf = (v, captionText) => {
  const text = [
    meaningful(v.title),
    meaningful(v.description),
    (v.hashtags || []).map((t) => `#${t}`).join(' '),
    meaningful(String(captionText || '').slice(0, CAPTION_IN_EMBED)),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 1500);
  return (text.match(/\p{L}/gu) || []).length >= 4 ? text : null;
};

const hashOf = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

/** Đánh dấu cần lập lại chỉ mục (không đổi updatedAt) */
const markStale = (filter) => Video.updateMany(filter, { $set: { searchIndexedAt: null } }, { timestamps: false });

/**
 * Lập lại chỉ mục cho các video (đọc tác giả + phụ đề), rồi tạo vector cho video có văn bản đổi.
 * @returns {Promise<number>} số video đã cập nhật
 */
async function reindex(videos) {
  if (!videos.length) return 0;
  const ids = videos.map((v) => v._id);
  const [authors, captions] = await Promise.all([
    User.find({ _id: { $in: [...new Set(videos.map((v) => String(v.userId)))] } }).select('username').lean(),
    Caption.find({ videoId: { $in: ids }, status: 'done' }).select('videoId text').lean(),
  ]);
  const nameOf = new Map(authors.map((u) => [String(u._id), u.username]));
  const capOf = new Map(captions.map((c) => [String(c.videoId), c.text || '']));

  const toEmbed = [];
  const now = new Date();
  await Promise.all(
    videos.map((v) => {
      const authorName = nameOf.get(String(v.userId)) || null;
      const cap = capOf.get(String(v._id)) || '';
      const text = embedTextOf(v, cap);
      const hash = text ? hashOf(text) : 'none';
      const retryOk = !v.embeddingTriedAt || now - new Date(v.embeddingTriedAt) > EMBED_RETRY_MS;
      // Không có chữ có nghĩa → bỏ vector cũ (nếu có), đánh dấu 'none' để vòng quét không thử lại
      const noText = !text && v.embeddingHash !== 'none';
      if (text && hash !== v.embeddingHash && retryOk) toEmbed.push({ id: v._id, text, hash });
      return Video.updateOne(
        { _id: v._id },
        {
          $set: {
            searchText: buildSearchText(v, authorName, cap),
            captionText: cap.slice(0, CAPTION_STORED) || null,
            authorName,
            searchIndexedAt: now,
            ...(noText ? { embeddingHash: 'none', embeddingTriedAt: now } : {}),
          },
          ...(noText ? { $unset: { embedding: 1 } } : {}),
        },
        { timestamps: false }
      );
    })
  );

  for (let i = 0; i < toEmbed.length; i += BATCH) {
    const chunk = toEmbed.slice(i, i + BATCH);
    // eslint-disable-next-line no-await-in-loop
    const vecs = await embedding.embedTexts(chunk.map((x) => x.text), 'passage');
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(
      chunk.map((x, j) =>
        Video.updateOne(
          { _id: x.id },
          vecs ? { $set: { embedding: vecs[j], embeddingHash: x.hash, embeddingTriedAt: now } } : { $set: { embeddingTriedAt: now } },
          { timestamps: false }
        )
      )
    );
  }
  return videos.length;
}

const SELECT = 'userId title description hashtags +embeddingHash +embeddingTriedAt';

/** Lập lại chỉ mục ngay cho 1 video */
async function refreshVideo(id) {
  const v = await Video.findById(id).select(SELECT).lean();
  return v ? reindex([v]) : 0;
}

/**
 * Vòng quét: video chưa có / cần làm lại chỉ mục, rồi video chưa có vector (thử lại sau 30 phút nếu AI lỗi).
 * @returns {Promise<number>}
 */
async function sweep(limit = 100) {
  const stale = await Video.find({ searchIndexedAt: null, status: { $ne: 'deleted' } }).select(SELECT).limit(limit).lean();
  let n = await reindex(stale);
  if (n < limit) {
    const noVec = await Video.find({
      status: 'ready',
      embeddingHash: null,
      $or: [{ embeddingTriedAt: null }, { embeddingTriedAt: { $lt: new Date(Date.now() - EMBED_RETRY_MS) } }],
    })
      .select(SELECT)
      .limit(limit - n)
      .lean();
    n += await reindex(noVec);
  }
  return n;
}

module.exports = { TEXT_FIELDS, buildSearchText, embedTextOf, markStale, refreshVideo, reindex, sweep };
