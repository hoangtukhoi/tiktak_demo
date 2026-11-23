import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Check, ChevronRight, RotateCcw } from 'lucide-react';
import Modal from '../common/Modal';
import DubbingStatusBadge from './DubbingStatusBadge';
import { getDubbingStatus, getSupportedLanguages, getVideoTracks, requestDubbing } from '../../api/dubbing.api';
import { errMsg } from '../../api/axiosClient';
import { LANG_FLAGS } from '../../utils/constants';

let langCache = null;
const POLL_MS = 2000;
const SOURCE_LANG = 'vi';

/**
 * Chọn ngôn ngữ lồng tiếng. Luôn được mount cùng VideoCard để việc polling tiếp tục khi sheet đã đóng.
 * onSelect(track | null) — null = quay về âm thanh gốc.
 */
export default function LanguageSelector({ video, open, onClose, current, onSelect, requireAuth, canRedo = false }) {
  const [langs, setLangs] = useState(langCache || []);
  const [tracks, setTracks] = useState({}); // targetLang -> AudioTrack
  const [langError, setLangError] = useState(false); // không tải được danh sách ngôn ngữ (máy chủ không phản hồi)
  const [retry, setRetry] = useState(0);
  const timers = useRef({});

  useEffect(() => () => Object.values(timers.current).forEach(clearInterval), []);

  useEffect(() => {
    if (!open) return;
    if (!langCache) {
      setLangError(false);
      getSupportedLanguages().then((l) => setLangs((langCache = l))).catch(() => setLangError(true));
    }
    getVideoTracks(video._id)
      .then((ts) => setTracks((prev) => ({ ...Object.fromEntries((ts || []).map((t) => [t.targetLang, t])), ...prev })))
      .catch(() => {});
  }, [open, video._id, retry]);

  const poll = (lang, trackId) => {
    clearInterval(timers.current[lang]);
    timers.current[lang] = setInterval(async () => {
      try {
        const t = await getDubbingStatus(trackId);
        setTracks((s) => ({ ...s, [lang]: t }));
        if (t.status === 'done' || t.status === 'failed') {
          clearInterval(timers.current[lang]);
          if (t.status === 'done') { onSelect(t); onClose(); toast(`Đã lồng tiếng ${langs.find((l) => l.code === lang)?.name || lang}`); }
          else toast.error(t.error || 'Lồng tiếng thất bại');
        }
      } catch { clearInterval(timers.current[lang]); }
    }, POLL_MS);
  };

  const choose = async (code) => {
    if (code === SOURCE_LANG) { onSelect(null); onClose(); return; }
    const t = tracks[code];
    if (t?.status === 'done') { onSelect(t); onClose(); return; }
    if (t && t.status !== 'failed') return; // đang xử lý
    if (!requireAuth('Đăng nhập để dùng AI lồng tiếng')) return;
    try {
      const r = await requestDubbing(video._id, code, SOURCE_LANG);
      if (r.status === 'done') { setTracks((s) => ({ ...s, [code]: r })); onSelect(r); onClose(); return; }
      setTracks((s) => ({ ...s, [code]: { _id: r.trackId, targetLang: code, status: r.status || 'pending' } }));
      poll(code, r.trackId);
    } catch (e) {
      toast.error(errMsg(e, 'Không gửi được yêu cầu lồng tiếng'));
    }
  };

  // Tạo lại bản lồng tiếng đã xong / lỗi (chủ video hoặc admin) — VD bản cũ không có tiếng
  const redo = async (code) => {
    try {
      if ((current || SOURCE_LANG) === code) onSelect(null);
      const r = await requestDubbing(video._id, code, SOURCE_LANG, true);
      setTracks((s) => ({ ...s, [code]: { _id: r.trackId, targetLang: code, status: r.status === 'done' ? 'pending' : r.status || 'pending' } }));
      poll(code, r.trackId);
    } catch (e) {
      toast.error(errMsg(e, 'Không tạo lại được bản lồng tiếng'));
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Dịch & lồng tiếng AI" variant="drawer">
      <div className="px-5 py-4">
        <p className="mb-4 text-sm text-fg-muted">
          AI nhận dạng giọng nói, dịch rồi đọc lại bằng ngôn ngữ bạn chọn, kèm phụ đề. Thường mất dưới một phút.
        </p>
        {langError && !langs.length && (
          <div className="mb-3 rounded border border-line p-4 text-sm">
            <p className="font-medium">Không tải được danh sách ngôn ngữ</p>
            <p className="mt-1 text-fg-muted">Máy chủ không phản hồi. Kiểm tra backend đang chạy rồi thử lại.</p>
            <button className="btn-secondary mt-3" onClick={() => setRetry((n) => n + 1)}>Thử lại</button>
          </div>
        )}
        <ul className={`space-y-1 ${langError && !langs.length ? 'hidden' : ''}`}>
          {(langs.length ? langs : Array.from({ length: 6 }, (_, i) => ({ code: 'sk' + i }))).map((l) => {
            const t = tracks[l.code];
            const isCurrent = (current || SOURCE_LANG) === l.code;
            if (!l.name) return <li key={l.code} className="skeleton h-12 rounded" />;
            return (
              <li key={l.code} className="flex items-center gap-1">
                <button onClick={() => choose(l.code)} aria-current={isCurrent}
                  className={`flex h-12 min-w-0 flex-1 items-center gap-3 rounded px-3 text-left transition-colors ${isCurrent ? 'bg-brand-soft' : 'hover:bg-surface-2'}`}>
                  <span className={`grid h-7 w-9 place-items-center rounded-sm text-2xs font-bold ${isCurrent ? 'bg-brand text-white' : 'bg-surface-2 text-fg-muted'}`}>
                    {LANG_FLAGS[l.code] || l.code.toUpperCase()}
                  </span>
                  <span className={`flex-1 text-base ${isCurrent ? 'font-semibold text-brand-text' : 'font-medium'}`}>
                    {l.name}
                    {l.code === SOURCE_LANG && <span className="ml-2 text-xs font-normal text-fg-muted">Âm thanh gốc</span>}
                  </span>
                  {isCurrent ? <Check size={18} className="text-brand-text" />
                    : t && l.code !== SOURCE_LANG ? <DubbingStatusBadge status={t.status} withBar /> : <ChevronRight size={18} className="text-fg-subtle" />}
                </button>
                {canRedo && l.code !== SOURCE_LANG && (t?.status === 'done' || t?.status === 'failed') && (
                  <button onClick={() => redo(l.code)} title="Tạo lại bản lồng tiếng" aria-label={`Tạo lại bản lồng tiếng ${l.name}`}
                    className="grid h-10 w-10 shrink-0 place-items-center rounded text-fg-muted hover:bg-surface-2 hover:text-fg">
                    <RotateCcw size={16} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
