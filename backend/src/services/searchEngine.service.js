/**
 * Các cách lấy ứng viên cho tìm kiếm video (search.service trộn điểm và cá nhân hoá):
 *
 *   lexical  — khớp chữ. Hai bộ máy, chọn bằng SEARCH_ENGINE trong .env:
 *     atlas: Atlas Search (Lucene) trên chỉ mục `video_search` — bỏ dấu, chịu lỗi gõ 1 ký tự,
 *            gõ dở (autocomplete), ưu tiên khớp cả cụm. Lỗi → tự dùng basic trong 5 phút.
 *     basic: regex trên Video.searchText (đã bỏ dấu) — mọi từ phải có mặt, khớp đầu từ (gõ dở).
 *            Chạy được mọi nơi (test, máy local không có Atlas).
 *   semantic — theo ý nghĩa: vector từ khoá (ai-service /embed) so với vector video.
 *     atlas: $vectorSearch trên chỉ mục `video_vector`; basic: tính cosine trong Node.
 *   correct  — "Có phải bạn muốn tìm": sửa từ gõ sai theo từ vựng của tiêu đề / hashtag / từ khoá phổ biến.
 *
 * Từ đồng nghĩa / viết tắt (utils/searchSynonyms) áp cho cả hai bộ máy khớp chữ.
 * Điểm lexical (rel) và semantic (sim) đều 0..1.
 */
const Video = require('../models/Video');
const SearchLog = require('../models/SearchLog');
const escapeRegex = require('../utils/escapeRegex');
const { fold, levenshtein } = require('../utils/textFold');
const { variants } = require('../utils/searchSynonyms');
const embedding = require('./ai/embedding.service');

const LEXICAL_LIMIT = 400;
const SEMANTIC_LIMIT = 60;
const ATLAS_DOWN_MS = 5 * 60 * 1000;
const FIELDS = 'userId title description hashtags authorName likeCount viewCount commentCount shareCount saveCount watchStats createdAt';

let atlasDownUntil = 0;
const engineName = () => (process.env.SEARCH_ENGINE === 'atlas' && Date.now() >= atlasDownUntil ? 'atlas' : 'basic');
// Model vector nhỏ cho điểm cosine dồn sát nhau (~0.78–0.88) → không dùng ngưỡng cố định mà chọn video
// NỔI TRỘI so với mặt bằng: z = (sim − trung bình) / độ lệch chuẩn ≥ Z, và cao hơn trung bình ≥ GAP.
// Thử trên 16 video mẫu: 14/15 từ khoá ra đúng, từ khoá không liên quan gì thì không ra video nào.
const semanticMin = () => Number(process.env.SEARCH_SEMANTIC_MIN) || 0.78;
const semanticZ = () => Number(process.env.SEARCH_SEMANTIC_Z) || 1.5;
const semanticGap = () => Number(process.env.SEARCH_SEMANTIC_GAP) || 0.03;
const MIN_FOR_STATS = 8; // ít video hơn → chỉ xét ngưỡng tuyệt đối

// ─── Chấm điểm khớp chữ (dùng chung cho cả 2 bộ máy để điểm cùng thang) ──────

/** Mức khớp 1 từ với 1 trường: nguyên từ 1 · đầu từ (gõ dở) 0.7 · nằm trong hashtag viết liền 0.5 */
function tokenHit(tok, fieldWords, joined, isTags) {
  if (fieldWords.includes(tok)) return 1;
  if (tok.length >= 2 && fieldWords.some((w) => w.startsWith(tok))) return 0.7;
  if (isTags && tok.length >= 3 && joined.includes(tok)) return 0.5;
  return 0;
}

/**
 * Độ liên quan 0..1 của video với một cách viết từ khoá (đã fold).
 * Trọng số trường: hashtag 4 · tiêu đề 3 · tác giả 2 · mô tả 1 · phụ đề 1; khớp cả cụm được cộng thêm.
 */
function lexicalScore(v, query, rawLower) {
  const toks = query.split(' ').filter(Boolean);
  if (!toks.length) return 0;
  const tagsJoined = (v.hashtags || []).map(fold).join(' ');
  const fields = [
    [fold(v.title), 3, false],
    [tagsJoined, 4, true],
    [fold(v.authorName), 2, false],
    [fold(v.description), 1, false],
    [fold(v.captionText), 1, false],
  ].map(([text, w, isTags]) => ({ text, w, isTags, words: text.split(' ') }));

  let sum = 0;
  for (const tok of toks) {
    let best = 0;
    for (const f of fields) best = Math.max(best, f.w * tokenHit(tok, f.words, f.text.replace(/ /g, ''), f.isTags));
    sum += best;
  }
  let score = sum / (4 * toks.length);
  if (toks.length > 1) {
    const phrase = fields.find((f) => ` ${f.text} `.includes(` ${query} `));
    if (phrase) score += 0.3 * (phrase.w / 4);
  }
  // Gõ đúng dấu ("mèo") → video có đúng chữ có dấu xếp trên video chỉ trùng khi bỏ dấu ("mẹo")
  if (rawLower) {
    const raw = `${v.title || ''} ${(v.hashtags || []).join(' ')} ${v.description || ''}`.toLowerCase();
    const rawToks = rawLower.split(/\s+/).filter((t) => t.length > 1);
    if (rawToks.length && rawToks.every((t) => raw.includes(t))) score += 0.1;
  }
  return Math.min(1, score);
}

/** Điểm tốt nhất qua các cách viết (đồng nghĩa ×0.85) */
function bestLexical(v, vars, rawLower) {
  let best = 0;
  vars.forEach((q, i) => {
    best = Math.max(best, lexicalScore(v, q, i === 0 ? rawLower : null) * (i === 0 ? 1 : 0.85));
  });
  return best;
}

// ─── basic: regex trên searchText ───────────────────────────────────────────

async function lexicalBasic(match, term) {
  const vars = variants(term).filter(Boolean);
  if (!vars.length) return [];
  const or = vars.map((q) => ({
    $and: q.split(' ').map((t) => ({ searchText: { $regex: `(^|[ |])${escapeRegex(t)}` } })),
  }));
  const docs = await Video.find({ ...match, $or: or }).select(`${FIELDS} +captionText`).limit(LEXICAL_LIMIT).lean();
  const rawLower = term.toLowerCase();
  return docs.map((v) => ({ v, rel: bestLexical(v, vars, rawLower) })).filter((x) => x.rel > 0);
}

// ─── atlas: $search ─────────────────────────────────────────────────────────

const ATLAS_INDEX = () => process.env.SEARCH_ATLAS_INDEX || 'video_search';

const ALL_PATHS = ['title', 'hashtags', 'authorName', 'description', 'captionText'];
const boost = (value) => ({ boost: { value } });

/**
 * Một cách viết từ khoá → điều kiện Atlas: MỌI từ phải khớp (như bộ máy cơ bản — mặc định Atlas chỉ cần 1 từ,
 * ra rất nhiều kết quả lung tung). Mỗi từ khớp khi: đúng từ (bỏ dấu), gõ dở (autocomplete), hoặc sai 1 ký tự
 * (chỉ với từ ≥ 4 ký tự — từ ngắn như "da" mà cho sai 1 ký tự thì khớp gần như mọi thứ).
 * Các điều kiện `should` chỉ để xếp: khớp cả cụm trong tiêu đề, khớp hashtag / tiêu đề / tác giả.
 */
function atlasClause(q) {
  const toks = q.split(' ').filter(Boolean);
  const must = toks.map((tok) => ({
    compound: {
      should: [
        { text: { query: tok, path: ALL_PATHS, ...(tok.length >= 4 ? { fuzzy: { maxEdits: 1, prefixLength: 1, maxExpansions: 50 } } : {}) } },
        ...(tok.length >= 2 ? ['title', 'hashtags', 'authorName'].map((path) => ({ autocomplete: { query: tok, path } })) : []),
      ],
      minimumShouldMatch: 1,
    },
  }));
  return {
    compound: {
      must,
      should: [
        { phrase: { query: q, path: 'title', score: boost(5) } },
        { text: { query: q, path: 'hashtags', score: boost(4) } },
        { text: { query: q, path: 'title', score: boost(3) } },
        { text: { query: q, path: 'authorName', score: boost(2) } },
      ],
    },
  };
}

async function lexicalAtlas(match, term) {
  const vars = variants(term).filter(Boolean);
  const docs = await Video.aggregate([
    { $search: { index: ATLAS_INDEX(), compound: { should: vars.map(atlasClause), minimumShouldMatch: 1 } } },
    { $limit: LEXICAL_LIMIT },
    { $match: match },
    { $addFields: { _s: { $meta: 'searchScore' } } },
    { $project: { embedding: 0, searchText: 0, embeddingHash: 0 } },
  ]);
  const max = Math.max(0, ...docs.map((d) => d._s)) || 1;
  const rawLower = term.toLowerCase();
  // Điểm Lucene chỉ so được trong cùng 1 lần tìm → dùng điểm khớp chữ chung (cùng thang với bộ máy cơ bản);
  // video chỉ khớp nhờ chịu lỗi gõ (điểm khớp chữ = 0) được tối đa 0.5
  return docs.map((v) => ({ v, rel: Math.max(0.5 * (v._s / max), bestLexical(v, vars, rawLower)) }));
}

/** @returns {Promise<{ items: {v, rel}[], engine: string }>} */
async function lexical(match, term) {
  if (engineName() === 'atlas') {
    try {
      return { items: await lexicalAtlas(match, term), engine: 'atlas' };
    } catch (err) {
      atlasDownUntil = Date.now() + ATLAS_DOWN_MS;
      console.warn('[search] Atlas Search lỗi, dùng bộ máy cơ bản 5 phút:', err.message);
    }
  }
  return { items: await lexicalBasic(match, term), engine: 'basic' };
}

// ─── semantic ───────────────────────────────────────────────────────────────

/** @returns {Promise<{v, sim, z}[]>} video nổi trội về ý nghĩa, gần nhất trước */
async function semantic(match, term) {
  const qv = await embedding.embedQuery(term);
  if (!qv) return [];
  let scored;
  if (engineName() === 'atlas') {
    try {
      const docs = await Video.aggregate([
        { $vectorSearch: { index: process.env.SEARCH_VECTOR_INDEX || 'video_vector', path: 'embedding', queryVector: qv, numCandidates: 300, limit: 120 } },
        { $match: match },
        { $addFields: { _s: { $meta: 'vectorSearchScore' } } },
        { $project: { embedding: 0, searchText: 0, captionText: 0 } },
      ]);
      scored = docs.map((v) => ({ v, sim: 2 * v._s - 1 })); // cosine trong Atlas trả (1 + cos) / 2
    } catch (err) {
      console.warn('[search] Atlas Vector Search lỗi, tính trong Node:', err.message);
    }
  }
  if (!scored) {
    const docs = await Video.find({ ...match, embeddingHash: { $ne: null } }).select(`${FIELDS} +embedding`).limit(3000).lean();
    scored = docs.map((v) => ({ v, sim: v.embedding?.length === qv.length ? embedding.cosine(v.embedding, qv) : -1 }));
    for (const x of scored) delete x.v.embedding;
  }
  scored = scored.filter((x) => x.sim > -1);
  const n = scored.length;
  const mean = n ? scored.reduce((s, x) => s + x.sim, 0) / n : 0;
  const sd = n ? Math.sqrt(scored.reduce((s, x) => s + (x.sim - mean) ** 2, 0) / n) : 0;
  const useStats = n >= MIN_FOR_STATS && sd > 0;
  return scored
    .map((x) => ({ ...x, z: useStats ? (x.sim - mean) / sd : null }))
    .filter((x) => x.sim >= semanticMin() && (!useStats || (x.z >= semanticZ() && x.sim - mean >= semanticGap())))
    .sort((a, b) => b.sim - a.sim)
    .slice(0, SEMANTIC_LIMIT);
}

// ─── Sửa lỗi gõ ─────────────────────────────────────────────────────────────

const VOCAB_TTL = 10 * 60 * 1000;
let vocabCache = null;

/** Từ vựng: từ trong tiêu đề + hashtag của video đang hiển thị + từ khoá phổ biến → { fold: { raw, n } } */
async function vocabulary(match) {
  if (vocabCache && Date.now() - vocabCache.at < VOCAB_TTL) return vocabCache.map;
  const [docs, queries] = await Promise.all([
    Video.find(match).select('title hashtags').sort({ createdAt: -1 }).limit(3000).lean(),
    SearchLog.aggregate([
      { $match: { createdAt: { $gte: new Date(Date.now() - 30 * 864e5) }, resultCount: { $gt: 0 } } },
      { $group: { _id: '$norm', n: { $sum: 1 } } },
      { $sort: { n: -1 } },
      { $limit: 2000 },
    ]),
  ]);
  const map = new Map();
  const add = (raw, n = 1) => {
    for (const w of String(raw || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      const f = fold(w);
      if (f.length < 2 || /^\d+$/.test(f)) continue;
      const cur = map.get(f) || { forms: new Map(), n: 0 };
      cur.n += n;
      cur.forms.set(w, (cur.forms.get(w) || 0) + n);
      map.set(f, cur);
    }
  };
  for (const d of docs) {
    add(d.title);
    for (const t of d.hashtags || []) add(t, 2);
  }
  for (const q of queries) add(q._id, q.n);
  const out = new Map();
  for (const [f, { forms, n }] of map) out.set(f, { raw: [...forms.entries()].sort((a, b) => b[1] - a[1])[0][0], n });
  vocabCache = { at: Date.now(), map: out };
  return out;
}

/**
 * Từ khoá đã sửa lỗi gõ, hoặc null nếu không sửa được / không cần sửa.
 *   "bonh da" → "bóng đá" (từ nào có trong từ vựng thì giữ, từ lạ thay bằng từ gần nhất)
 */
async function correct(match, term) {
  const typed = term.trim().split(/\s+/);
  if (!typed.length || typed.length > 6) return null;
  const vocab = await vocabulary(match);
  let changed = false;
  const out = typed.map((rawTok) => {
    const f = fold(rawTok);
    const own = vocab.get(f)?.n || 0;
    // Từ phổ biến → coi là gõ đúng. Từ hiếm (có thể chính là lỗi gõ của ai đó) → vẫn tìm từ phổ biến hơn gần nó
    if (f.length < 3 || own >= 3) return rawTok;
    const maxEdits = f.length >= 6 ? 2 : 1;
    let best = null;
    for (const [w, info] of vocab) {
      if (w === f || info.n <= own || Math.abs(w.length - f.length) > maxEdits) continue;
      const dist = levenshtein(f, w, maxEdits);
      if (dist > maxEdits) continue;
      if (!best || dist < best.dist || (dist === best.dist && info.n > best.n)) best = { dist, n: info.n, raw: info.raw };
    }
    if (!best) return rawTok;
    changed = true;
    return best.raw;
  });
  return changed ? out.join(' ') : null;
}

module.exports = {
  lexical,
  semantic,
  correct,
  engineName,
  // cho test
  lexicalScore,
  _resetVocab: () => { vocabCache = null; },
  _resetAtlas: () => { atlasDownUntil = 0; },
};
