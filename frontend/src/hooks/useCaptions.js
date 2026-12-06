import { useEffect, useState } from 'react';
import { getCaptions, requestCaptions } from '../api/dubbing.api';

/**
 * Phụ đề gốc của 1 video (ngôn ngữ AI nhận diện + lời thoại).
 * Dùng chung giữa nút Phụ đề và bảng Dịch & lồng tiếng: mỗi video chỉ tải / theo dõi 1 lần.
 * enabled=true: tải; chưa có thì yêu cầu server tạo, rồi hỏi lại mỗi 3 giây tới khi xong.
 * Trả về caption | null: { status: pending|processing|done|none|failed|error, lang, langName, segments }
 */
const cache = new Map(); // videoId -> caption
const subs = new Map(); // videoId -> Set<setState>
const timers = new Map(); // videoId -> interval đang hỏi lại
const POLL_MS = 3000;
export const isCaptionBusy = (c) => c?.status === 'pending' || c?.status === 'processing';

function publish(id, c) {
  cache.set(id, c);
  subs.get(id)?.forEach((fn) => fn(c));
}

function poll(id) {
  if (timers.has(id)) return;
  const stop = () => { clearInterval(timers.get(id)); timers.delete(id); };
  timers.set(id, setInterval(async () => {
    try {
      const c = await getCaptions(id);
      publish(id, c);
      if (!isCaptionBusy(c)) stop();
    } catch {
      stop();
    }
  }, POLL_MS));
}

async function load(id) {
  try {
    let c = await getCaptions(id);
    if (c.status === 'missing') c = await requestCaptions(id);
    publish(id, c);
    if (isCaptionBusy(c)) poll(id);
  } catch (e) {
    // 409: video chưa xử lý xong / đang chờ kiểm duyệt
    publish(id, { status: 'error', message: e?.response?.data?.message || 'Không tải được phụ đề' });
  }
}

export default function useCaptions(videoId, enabled) {
  const [caption, setCaption] = useState(() => cache.get(videoId) || null);

  useEffect(() => {
    if (!videoId) return undefined;
    if (!subs.has(videoId)) subs.set(videoId, new Set());
    const set = subs.get(videoId);
    set.add(setCaption);
    setCaption(cache.get(videoId) || null);
    return () => set.delete(setCaption);
  }, [videoId]);

  useEffect(() => {
    if (!enabled || !videoId) return;
    const c = cache.get(videoId);
    if (!c || c.status === 'error') load(videoId);
    else if (isCaptionBusy(c)) poll(videoId);
  }, [videoId, enabled]);

  return caption;
}

/** Tên ngôn ngữ cho cả mã ngoài danh sách hỗ trợ (VD 'nl' → 'Nederlands') */
export function langDisplayName(code, fallback) {
  if (fallback && fallback !== code) return fallback;
  try {
    return new Intl.DisplayNames(['vi'], { type: 'language' }).of(code) || code;
  } catch {
    return code;
  }
}
