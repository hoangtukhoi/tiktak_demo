/**
 * Định nghĩa chỉ mục Atlas Search / Atlas Vector Search cho collection `videos`.
 * Tạo / cập nhật bằng: node src/scripts/createSearchIndexes.js
 *
 *  - video_search: tìm chữ. Analyzer vnFold = tách từ chuẩn + chữ thường + icuFolding (bỏ dấu, đ → d)
 *    → "bun bo" khớp "Bún bò". Trường autocomplete (edgeGram 2–15) cho gõ dở.
 *  - video_vector: tìm theo ý nghĩa trên Video.embedding (384 chiều, multilingual-e5-small).
 */
const vnFold = 'vnFold';
const autocomplete = { type: 'autocomplete', analyzer: 'lucene.standard', tokenization: 'edgeGram', minGrams: 2, maxGrams: 15, foldDiacritics: true };

const videoSearch = {
  name: 'video_search',
  definition: {
    analyzer: vnFold,
    searchAnalyzer: vnFold,
    analyzers: [
      {
        name: vnFold,
        tokenizer: { type: 'standard' },
        tokenFilters: [{ type: 'lowercase' }, { type: 'icuFolding' }],
      },
    ],
    mappings: {
      dynamic: false,
      fields: {
        title: [{ type: 'string', analyzer: vnFold }, autocomplete],
        hashtags: [{ type: 'string', analyzer: vnFold }, autocomplete],
        authorName: [{ type: 'string', analyzer: vnFold }, autocomplete],
        description: { type: 'string', analyzer: vnFold },
        captionText: { type: 'string', analyzer: vnFold },
      },
    },
  },
};

const videoVector = {
  name: 'video_vector',
  type: 'vectorSearch',
  definition: {
    fields: [{ type: 'vector', path: 'embedding', numDimensions: 384, similarity: 'cosine' }],
  },
};

module.exports = { videoSearch, videoVector };
