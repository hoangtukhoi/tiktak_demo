/**
 * Vector nội dung (embedding) qua ai-service POST /embed — model đa ngôn ngữ multilingual-e5-small (384 số).
 *   - passage: văn bản của video (tiêu đề, mô tả, hashtag, đầu phụ đề)
 *   - query:   từ khoá người dùng tìm
 * Hai vector gần nhau (cosine cao) = nội dung giống nhau, kể cả khác chữ / khác ngôn ngữ.
 * AI service tắt / lỗi → trả null, nơi gọi tự bỏ qua phần tìm theo ý nghĩa.
 */
const ai = require('./aiClient');
const redis = require('../../config/redis');
const { fold } = require('../../utils/textFold');

const QUERY_TTL = 24 * 3600; // giây — cache vector của từ khoá
const DOWN_MS = 60 * 1000; // AI service lỗi → nghỉ 1 phút rồi mới gọi lại (để tìm kiếm không chậm)
let downUntil = 0;

const disabled = () => process.env.SEARCH_SEMANTIC === 'false' || ai.isMock() || Date.now() < downUntil;

/** @returns {Promise<number[][]|null>} */
async function embedTexts(texts, kind = 'passage', timeoutMs = 60000) {
  if (!texts.length || disabled()) return null;
  try {
    const r = await ai.postQuick('/embed', { texts, kind }, timeoutMs);
    return Array.isArray(r?.vectors) && r.vectors.length === texts.length ? r.vectors : null;
  } catch (err) {
    downUntil = Date.now() + DOWN_MS;
    console.warn('[embedding] AI service /embed lỗi:', err.message);
    return null;
  }
}

/** Vector của từ khoá tìm kiếm (cache Redis 1 ngày) */
async function embedQuery(q) {
  const key = `emb:q:${fold(q).slice(0, 100)}`;
  try {
    const hit = await redis.get(key);
    if (hit) return JSON.parse(hit);
  } catch {
    /* Redis lỗi → tính lại */
  }
  const vecs = await embedTexts([q], 'query', Number(process.env.SEARCH_EMBED_TIMEOUT_MS) || 2500);
  if (!vecs) return null;
  redis.set(key, JSON.stringify(vecs[0]), 'EX', QUERY_TTL).catch(() => {});
  return vecs[0];
}

/** Cosine của 2 vector (ai-service trả vector đã chuẩn hoá độ dài 1 → chỉ cần tích vô hướng) */
function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
  return s;
}

module.exports = { embedTexts, embedQuery, cosine, _reset: () => { downUntil = 0; } };
