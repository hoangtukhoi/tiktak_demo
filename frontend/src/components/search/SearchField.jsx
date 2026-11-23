import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Clock, Hash, Search, X } from 'lucide-react';
import { clearSearchHistory, getSearchSuggest } from '../../api/video.api';
import { formatCount } from '../../utils/format';

/**
 * Ô tìm kiếm có gợi ý (dùng ở sidebar máy tính và trang Tìm kiếm trên điện thoại).
 * Bấm vào ô trống → "Tìm kiếm gần đây"; gõ chữ → lịch sử khớp + từ khoá nhiều người tìm + hashtag.
 * Phím ↑/↓ chọn gợi ý, Enter tìm, Esc đóng.
 * size: "sm" (sidebar) | "md" (trang tìm kiếm)
 */
export default function SearchField({ size = 'md', autoFocus = false }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const current = params.get('q') || '';
  const [q, setQ] = useState(current);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ history: [], queries: [], hashtags: [] });
  const [cursor, setCursor] = useState(-1);
  const box = useRef(null);
  const input = useRef(null);

  useEffect(() => { setQ(current); }, [current]);

  // Gợi ý theo chữ đang gõ (chờ 200 ms sau phím cuối để không gọi API mỗi phím)
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    const t = setTimeout(() => {
      getSearchSuggest(q.trim()).then((r) => alive && r && setData(r)).catch(() => {});
    }, q.trim() ? 200 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [q, open]);

  useEffect(() => { setCursor(-1); }, [data]);

  // Bấm ra ngoài → đóng
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => !box.current?.contains(e.target) && setOpen(false);
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const items = [
    ...data.history.map((text) => ({ kind: 'history', text, value: text })),
    ...data.queries.map((text) => ({ kind: 'query', text, value: text })),
    ...data.hashtags.map((h) => ({ kind: 'tag', text: `#${h.tag}`, value: `#${h.tag}`, count: h.count })),
  ];

  const go = (value) => {
    const term = value.trim();
    setOpen(false);
    input.current?.blur();
    navigate(term ? `/search?q=${encodeURIComponent(term)}` : '/search');
  };

  const remove = async (text) => {
    setData((d) => ({ ...d, history: d.history.filter((h) => h !== text) }));
    clearSearchHistory(text).catch(() => {});
  };

  const onKey = (e) => {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (!items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setCursor((c) => (c + 1) % items.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => (c <= 0 ? items.length - 1 : c - 1)); }
  };

  const sm = size === 'sm';
  const Icon = { history: Clock, query: Search, tag: Hash };

  return (
    <div ref={box} className="relative">
      <form role="search" onSubmit={(e) => { e.preventDefault(); go(cursor >= 0 && items[cursor] ? items[cursor].value : q); }}>
        <label className={`flex items-center gap-2 rounded bg-surface-2 px-3 text-fg-muted focus-within:ring-2 focus-within:ring-brand/30 ${sm ? 'h-10' : 'h-11'}`}>
          <Search size={sm ? 17 : 18} strokeWidth={1.75} />
          <input ref={input} value={q} autoFocus={autoFocus}
            onChange={(e) => { setQ(e.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)} onKeyDown={onKey}
            placeholder="Tìm kiếm" aria-label="Tìm kiếm" role="combobox" aria-expanded={open && items.length > 0} aria-autocomplete="list"
            className={`w-full bg-transparent text-fg outline-none placeholder:text-fg-subtle ${sm ? 'text-sm' : 'text-base'}`} />
          {q && <button type="button" onClick={() => { setQ(''); input.current?.focus(); }} aria-label="Xoá chữ"><X size={sm ? 16 : 18} /></button>}
        </label>
      </form>

      {open && items.length > 0 && (
        <ul role="listbox" className="absolute inset-x-0 top-full z-40 mt-1.5 max-h-[60dvh] overflow-y-auto rounded-lg border border-line bg-surface py-1.5 shadow-pop">
          {!q.trim() && <li className="px-3 pb-1 pt-0.5 text-xs font-semibold text-fg-muted">Tìm kiếm gần đây</li>}
          {items.map((it, i) => {
            const I = Icon[it.kind];
            return (
              <li key={`${it.kind}:${it.value}`} role="option" aria-selected={i === cursor}
                className={`group flex items-center gap-2.5 px-3 text-sm ${i === cursor ? 'bg-surface-2' : 'hover:bg-surface-2'}`}>
                <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => go(it.value)} className="flex min-w-0 flex-1 items-center gap-2.5 py-2 text-left">
                  <I size={16} strokeWidth={1.75} className="shrink-0 text-fg-muted" />
                  <span className={`truncate ${it.kind === 'tag' ? 'font-semibold' : ''}`}>{it.text}</span>
                  {it.kind === 'tag' && <span className="ml-auto shrink-0 text-xs text-fg-muted">{formatCount(it.count)} video</span>}
                </button>
                {it.kind === 'history' && (
                  <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => remove(it.text)}
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-fg-muted hover:bg-surface-3 hover:text-fg" aria-label={`Xoá "${it.text}" khỏi lịch sử`}>
                    <X size={14} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
