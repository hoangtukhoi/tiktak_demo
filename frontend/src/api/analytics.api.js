import api from './axiosClient';

const d = (r) => r.data.data;

// Creator: số liệu của chính mình theo tab — tab: overview | content | viewers | followers; range: 7 | 28 | 60 | 365
export const getMyAnalyticsTab = (tab, range = 7) => api.get(`/users/me/analytics/${tab}`, { params: { range } }).then(d);
export const getMyVideoAnalytics = (id, range = 28) => api.get(`/users/me/analytics/videos/${id}`, { params: { range } }).then(d);

/** Khoảng thời gian của trang quản trị: 7 | 30 (ngày) hoặc { from, to } ('YYYY-MM-DD', giờ VN) */
export const rangeParams = (range) => (range && typeof range === 'object' ? { from: range.from, to: range.to } : { range });

// Admin — Thống kê
export const getAdminAnalytics = (range = 30) => api.get('/admin/analytics', { params: rangeParams(range) }).then(d);
// Admin — tab AI: quét NSFW, kiểm duyệt bình luận, lồng tiếng, phụ đề
export const getAdminAIAnalytics = (range = 7) => api.get('/admin/analytics/ai', { params: rangeParams(range) }).then(d);
/** Tải file CSV (chuỗi theo ngày + top video) */
export const downloadAdminCsv = async (range = 30) => {
  const r = await api.get('/admin/analytics/export', { params: rangeParams(range), responseType: 'blob' });
  const name = /filename="([^"]+)"/.exec(r.headers?.['content-disposition'] || '')?.[1] || 'tiktak-thong-ke.csv';
  const url = URL.createObjectURL(r.data);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// Admin xem phân tích của bất kỳ video nào
export const getAdminVideoAnalytics = (id, range = 30) => api.get(`/admin/analytics/videos/${id}`, { params: { range } }).then(d);

// So sánh 2–3 video của chính mình (tính từ lúc đăng)
export const compareMyVideos = (ids) => api.get('/users/me/analytics/compare', { params: { ids: ids.join(',') } }).then(d);
