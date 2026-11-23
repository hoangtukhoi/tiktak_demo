/**
 * Mã khách (chưa đăng nhập) — gửi qua header `X-Guest-Id` để feed "Dành cho bạn" học được sở thích
 * của khách. Khi khách đăng nhập / đăng ký, backend gộp sở thích này vào tài khoản.
 * Không lưu được localStorage (chế độ ẩn danh...) → không có mã, feed vẫn chạy bình thường.
 */
const KEY = 'tiktak:guestId';

function randomId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID().replace(/-/g, '');
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}

export function getGuestId() {
  try {
    let id = localStorage.getItem(KEY);
    if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
      id = randomId();
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

/** Header gửi kèm request: chưa đăng nhập (không có token) mới cần */
export const guestHeaders = (token) => {
  if (token) return {};
  const id = getGuestId();
  return id ? { 'X-Guest-Id': id } : {};
};
