/**
 * Khách chưa đăng nhập: frontend tạo 1 mã ngẫu nhiên (lưu localStorage) và gửi qua header `X-Guest-Id`
 * để feed "Dành cho bạn" học được sở thích của khách. Khi khách đăng nhập / đăng ký, hồ sơ được gộp
 * vào tài khoản (interest.service.mergeGuest).
 */
const GUEST_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** Mã khách hợp lệ trong request (chỉ khi chưa đăng nhập), không có → null */
function guestIdOf(req) {
  if (req.user) return null;
  const raw = req.get?.('x-guest-id') || req.headers?.['x-guest-id'];
  return typeof raw === 'string' && GUEST_ID_RE.test(raw) ? raw : null;
}

/** Mã khách trong request bất kể đã đăng nhập hay chưa (dùng khi gộp hồ sơ lúc đăng nhập) */
function rawGuestId(req) {
  const raw = req.get?.('x-guest-id') || req.headers?.['x-guest-id'];
  return typeof raw === 'string' && GUEST_ID_RE.test(raw) ? raw : null;
}

/**
 * Người xem để ghi tín hiệu / đọc hồ sơ: userId (đã đăng nhập) | { guestId } (khách có mã) | null
 */
function viewerOf(req) {
  if (req.user) return req.user._id;
  const g = guestIdOf(req);
  return g ? { guestId: g } : null;
}

module.exports = { GUEST_ID_RE, guestIdOf, rawGuestId, viewerOf };
