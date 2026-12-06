import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { AudioLines, Check, ChevronRight, RotateCcw } from 'lucide-react';
import Modal from '../common/Modal';
import Spinner from '../common/Spinner';
import DubbingStatusBadge from './DubbingStatusBadge';
import { getDubbingStatus, getSupportedLanguages, getVideoTracks, requestDubbing } from '../../api/dubbing.api';
import { errMsg } from '../../api/axiosClient';
import useCaptions, { isCaptionBusy, langDisplayName } from '../../hooks/useCaptions';
import { LANG_FLAGS } from '../../utils/constants';

let langCache = null;
const POLL_MS = 2000;

/** Dòng phụ dưới "Âm thanh gốc": ngôn ngữ AI nhận diện được trong video */
function originalHint(caption) {
  if (!caption || isCaptionBusy(caption)) return [true, 'Đang xác định ngôn ngữ…'];
  const name = caption.lang ? langDisplayName(caption.lang, caption.langName) : null;
  if (caption.status === 'done') return [false, `${name} · nhận diện tự động`];
  if (caption.status === 'none') return [false, name ? `${name} · không có lời thoại` : 'Không có lời thoại'];
  return [false, 'Chưa xác định được ngôn ngữ'];
}

/**
 * Chọn ngôn ngữ lồng tiếng. Luôn được mount cùng VideoCard để việc polling tiếp tục khi sheet đã đóng.
 * Dòng đầu = âm thanh gốc (kèm ngôn ngữ AI nhận diện), bên dưới = các ngôn ngữ dịch sang được.
 * onSelect(track | null) — null = quay về âm thanh gốc.
 */
export default function LanguageSelector({ video, open, onClose, current, onSelect, requireAuth, canRedo = false }) {
  const [langs, setLangs] = useState(langCache || []);
  const [tracks, setTracks] = useState({}); // targetLang -> AudioTrack
  const [langError, setLangError] = useState(false); // không tải được danh sách ngôn ngữ (máy chủ không phản hồi)
  const [retry, setRetry] = useState(0);
  const timers = useRef({});
  const caption = useCaptions(video._id, open);
  // Ngôn ngữ gốc đã biết → không cho "dịch" sang chính nó
  const sourceLang = caption?.status === 'done' || caption?.status === 'none' ? caption.lang : null;
  const noSpeech = caption?.status === 'none';
  const unsupported = caption?.status === 'done' && caption.lang && caption.langSupported === false;
  const [busyOriginal, originalText] = originalHint(caption);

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
    const t = tracks[code];
    if (t?.status === 'done') { onSelect(t); onClose(); return; }
    if (t && t.status !== 'failed') return; // đang xử lý
    if (noSpeech) { toast.error('Video không có lời thoại để dịch'); return; }
    if (!requireAuth('Đăng nhập để dùng AI lồng tiếng')) return;
    try {
      const r = await requestDubbing(video._id, code);
      if (r.status === 'done') { setTracks((s) => ({ ...s, [code]: r })); onSelect(r); onClose(); return; }
      setTracks((s) => ({ ...s, [code]: { _id: r.trackId, targetLang: code, status: r.status || 'pending' } }));
      poll(code, r.trackId);
    } catch (e) {
      toast.error(errMsg(e, 'Không gửi được yêu cầu lồng tiếng'));
    }
  };

  // Tạo lại bản lồng tiếng đã xong / lỗi (chủ video hoặc admin) — VD bản cũ dịch nhầm ngôn ngữ gốc
  const redo = async (code) => {
    try {
      if (current === code) onSelect(null);
      const r = await requestDubbing(video._id, code, true);
      setTracks((s) => ({ ...s, [code]: { _id: r.trackId, targetLang: code, status: r.status === 'done' ? 'pending' : r.status || 'pending' } }));
      poll(code, r.trackId);
    } catch (e) {
      toast.error(errMsg(e, 'Không tạo lại được bản lồng tiếng'));
    }
  };

  const isOriginal = !current;
  const targets = langs.filter((l) => l.code !== sourceLang);

  return (
    <Modal open={open} onClose={onClose} title="Dịch & lồng tiếng AI" variant="drawer">
      <div className="px-5 py-4">
        <p className="mb-4 text-sm text-fg-muted">
          AI nhận diện ngôn ngữ trong video, dịch lời thoại rồi đọc lại bằng ngôn ngữ bạn chọn, kèm phụ đề. Thường mất dưới một phút.
        </p>

        {/* Âm thanh gốc */}
        <button onClick={() => { onSelect(null); onClose(); }} aria-current={isOriginal}
          className={`mb-3 flex h-14 w-full items-center gap-3 rounded px-3 text-left transition-colors ${isOriginal ? 'bg-brand-soft' : 'hover:bg-surface-2'}`}>
          <span className={`grid h-7 w-9 place-items-center rounded-sm ${isOriginal ? 'bg-brand text-white' : 'bg-surface-2 text-fg-muted'}`}>
            <AudioLines size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block text-base ${isOriginal ? 'font-semibold text-brand-text' : 'font-medium'}`}>Âm thanh gốc</span>
            <span className="flex items-center gap-1.5 text-xs text-fg-muted">
              {busyOriginal && <Spinner size={10} />}
              {originalText}
            </span>
          </span>
          {isOriginal ? <Check size={18} className="text-brand-text" /> : <ChevronRight size={18} className="text-fg-subtle" />}
        </button>

        <p className="mb-1 px-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">Dịch sang</p>
        {(noSpeech || unsupported) && (
          <p className="mb-2 rounded bg-surface-2 px-3 py-2 text-sm text-fg-muted">
            {noSpeech ? 'Video không có lời thoại nên không có gì để dịch.'
              : `Chưa hỗ trợ dịch từ ${langDisplayName(caption.lang, caption.langName)}.`}
          </p>
        )}
        {langError && !langs.length && (
          <div className="mb-3 rounded border border-line p-4 text-sm">
            <p className="font-medium">Không tải được danh sách ngôn ngữ</p>
            <p className="mt-1 text-fg-muted">Máy chủ không phản hồi. Kiểm tra backend đang chạy rồi thử lại.</p>
            <button className="btn-secondary mt-3" onClick={() => setRetry((n) => n + 1)}>Thử lại</button>
          </div>
        )}
        <ul className={`space-y-1 ${langError && !langs.length ? 'hidden' : ''} ${noSpeech || unsupported ? 'pointer-events-none opacity-50' : ''}`}>
          {(langs.length ? targets : Array.from({ length: 6 }, (_, i) => ({ code: 'sk' + i }))).map((l) => {
            const t = tracks[l.code];
            const isCurrent = current === l.code;
            if (!l.name) return <li key={l.code} className="skeleton h-12 rounded" />;
            return (
              <li key={l.code} className="flex items-center gap-1">
                <button onClick={() => choose(l.code)} aria-current={isCurrent}
                  className={`flex h-12 min-w-0 flex-1 items-center gap-3 rounded px-3 text-left transition-colors ${isCurrent ? 'bg-brand-soft' : 'hover:bg-surface-2'}`}>
                  <span className={`grid h-7 w-9 place-items-center rounded-sm text-2xs font-bold ${isCurrent ? 'bg-brand text-white' : 'bg-surface-2 text-fg-muted'}`}>
                    {LANG_FLAGS[l.code] || l.code.toUpperCase()}
                  </span>
                  <span className={`flex-1 text-base ${isCurrent ? 'font-semibold text-brand-text' : 'font-medium'}`}>{l.name}</span>
                  {isCurrent ? <Check size={18} className="text-brand-text" />
                    : t ? <DubbingStatusBadge status={t.status} withBar /> : <ChevronRight size={18} className="text-fg-subtle" />}
                </button>
                {canRedo && (t?.status === 'done' || t?.status === 'failed') && (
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
