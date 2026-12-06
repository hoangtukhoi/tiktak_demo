import api from './axiosClient';

const d = (r) => r.data.data;

// POST /dubbing/request -> 202 { trackId, jobId, status } | 200 AudioTrack (đã có bản dịch)
// Ngôn ngữ nguồn do AI tự nhận diện (phụ đề gốc) — không gửi từ trình duyệt.
// force=true: tạo lại bản đã xong (chỉ chủ video / admin)
export const requestDubbing = (videoId, targetLang, force = false) =>
  api.post('/dubbing/request', { videoId, targetLang, ...(force ? { force: true } : {}) }).then((r) => {
    const t = d(r);
    return { ...t, trackId: t.trackId || t._id };
  });
// AudioTrack: status pending|transcribing|translating|synthesizing|done|failed, translatedText, audioUrl, subtitleUrl
export const getDubbingStatus = (trackId) => api.get(`/dubbing/${trackId}/status`).then(d);
export const getVideoTracks = (videoId) => api.get(`/dubbing/video/${videoId}`).then(d);
export const getSupportedLanguages = () => api.get('/dubbing/languages').then(d); // [{ code, name }]

/**
 * Phụ đề gốc: { status: missing|pending|processing|done|none|failed, lang, langName, langSupported, segments[{start,end,text}] }
 * none = video không có lời thoại. getCaptions chỉ đọc; requestCaptions xếp hàng tạo nếu chưa có.
 */
export const getCaptions = (videoId) => api.get(`/dubbing/captions/${videoId}`).then(d);
export const requestCaptions = (videoId, force = false) =>
  api.post(`/dubbing/captions/${videoId}`, force ? { force: true } : {}).then(d);
