/** Thành phần dùng chung của trang quản trị (hộp thư kiểm duyệt, tổng quan, AI, thống kê, bảng người dùng / video) */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Bot, CalendarRange, CheckCircle2, ChevronLeft, ChevronRight, Flag } from 'lucide-react';
import Button from '../common/Button';
import Modal from '../common/Modal';
import { errMsg } from '../../api/axiosClient';
import { formatCount, timeAgo } from '../../utils/format';
import { REPORT_REASON_LABEL } from '../../utils/constants';
import { COLORS, RangeTabs } from '../analytics/Charts';

export const LOG_LABEL = {
  ban_user: 'Khoá tài khoản', unban_user: 'Mở khoá tài khoản', verify_user: 'Cấp tích xanh', unverify_user: 'Thu tích xanh', change_role: 'Đổi vai trò',
  remove_video: 'Gỡ video', approve_video: 'Duyệt video', flag_video: 'Gắn cờ video',
  approve_comment: 'Duyệt bình luận', reject_comment: 'Ẩn bình luận', dismiss_report: 'Bỏ qua báo cáo',
};

// Lý do gợi ý cho từng thao tác (bấm để điền nhanh)
export const QUICK_REASONS = {
  ban: ['Spam / lừa đảo', 'Quấy rối người khác', 'Đăng nội dung vi phạm nhiều lần', 'Mạo danh'],
  removeVideo: ['Vi phạm bản quyền', 'Nội dung khiêu dâm', 'Bạo lực', 'Thông tin sai lệch', 'Spam'],
  hideComment: ['Ngôn từ xúc phạm', 'Quấy rối', 'Spam / quảng cáo', 'Ngôn từ thù ghét'],
};

/** "5 phút", "2 giờ", "3 ngày" — đã chờ bao lâu */
export const waitText = (at) => {
  if (!at) return '—';
  const t = timeAgo(at);
  return t === 'Vừa xong' ? 'dưới 1 phút' : t;
};

/** Thanh điểm vi phạm 0–1 do model / bộ lọc chấm */
export function ScoreBar({ score, source }) {
  if (score == null) return <span className="text-xs text-fg-subtle">Chưa có điểm</span>;
  const pct = Math.round(score * 100);
  const tone = score >= 0.85 ? 'bg-danger' : score >= 0.5 ? 'bg-warn' : 'bg-success';
  const src = source === 'model' ? 'AI' : source === 'keyword' ? 'từ khoá' : source;
  return (
    <span className="inline-flex items-center gap-2" title={`Nguồn: ${source === 'model' ? 'model AI' : source === 'keyword' ? 'bộ lọc từ khoá' : source}`}>
      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-3"><span className={`block h-full ${tone}`} style={{ width: `${pct}%` }} /></span>
      <span className="tabular text-xs font-semibold">{pct}%</span>
      {src && <span className="text-2xs text-fg-subtle">{src}</span>}
    </span>
  );
}

/** Bộ kiểm duyệt bình luận đang chạy bằng model hay bộ lọc từ khoá + 3 mức xử lý */
export function ModerationBanner({ status }) {
  if (!status) return null;
  const pct = (v) => `${Math.round(v * 100)}%`;
  const on = status.engine === 'model';
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-4 py-3 text-sm ${on ? 'border-success/30 bg-success/5' : 'border-warn/40 bg-warn/5'}`}>
      <span className="inline-flex items-center gap-2 font-semibold">
        <Bot size={17} className={on ? 'text-success' : 'text-warn'} />
        {status.engine === 'off' ? 'Kiểm duyệt bình luận tự động đang tắt' : on ? 'Bình luận đang được chấm bằng model NLP' : 'Bình luận đang dùng bộ lọc từ khoá'}
      </span>
      {status.engine === 'keyword' && <span className="text-fg-muted">{status.reason} — bình luận nghi vấn chỉ vào hàng chờ, không tự ẩn.</span>}
      {on && (
        <span className="text-fg-muted">
          Điểm &lt; {pct(status.reviewThreshold)}: hiện ngay · {pct(status.reviewThreshold)}–{pct(status.rejectThreshold)}: chờ duyệt ·{' '}
          {status.mode === 'auto' ? <>≥ {pct(status.rejectThreshold)}: ẩn luôn</> : 'không tự ẩn (chế độ semi)'}
        </span>
      )}
    </div>
  );
}

/** Ô số liệu nhỏ có icon trạng thái (không dùng màu đơn thuần để báo trạng thái) */
export function StatusStat({ icon, label, value, tone = 'neutral' }) {
  const Icon = tone === 'good' ? CheckCircle2 : icon;
  const color = { good: 'rgb(var(--success))', warn: 'rgb(var(--warn))', bad: 'rgb(var(--danger))', neutral: COLORS.textDim }[tone];
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-surface-2/60 px-4 py-3">
      {Icon && <Icon size={20} style={{ color }} aria-hidden className="shrink-0" />}
      <div className="min-w-0">
        <p className="tabular text-xl font-bold">{value}</p>
        <p className="text-xs text-fg-muted">{label}</p>
      </div>
    </div>
  );
}

/** Hộp thoại xác nhận có ô lý do (khoá tài khoản, gỡ video, ẩn bình luận) */
export function ReasonDialog({ ask, onClose }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (ask) setReason(''); }, [ask]);
  const run = async () => {
    setBusy(true);
    try { await ask.run(reason.trim() || undefined); onClose(); } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  };
  return (
    <Modal open={!!ask} onClose={onClose} title={ask?.title || ''} variant="dialog" width={460}
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Huỷ</Button><Button loading={busy} onClick={run} className="!bg-danger hover:!bg-danger/90">{ask?.confirm}</Button></div>}>
      {ask && (
        <div className="px-5 py-4">
          <p className="text-base">{ask.text}</p>
          <label className="mt-4 block">
            <span className="label">Lý do <span className="font-normal text-fg-muted">(không bắt buộc, {ask.reasonHint})</span></span>
            <textarea className="input min-h-[72px] resize-none" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="VD: Spam quảng cáo" />
          </label>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(QUICK_REASONS[ask.kind] || []).map((r) => (
              <button key={r} type="button" onClick={() => setReason(r)} className={`chip !h-7 !text-xs ${reason === r ? 'chip-active' : ''}`}>{r}</button>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

export function Pager({ page, totalPages, total, onPage }) {
  if (!total) return null;
  return (
    <div className="mt-4 flex items-center justify-between gap-3 text-sm text-fg-muted">
      <span className="tabular">{formatCount(total)} mục</span>
      {totalPages > 1 && (
        <span className="flex items-center gap-1">
          <button className="icon-btn" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Trang trước"><ChevronLeft size={18} /></button>
          <span className="tabular px-1">Trang {page} / {totalPages}</span>
          <button className="icon-btn" disabled={page >= totalPages} onClick={() => onPage(page + 1)} aria-label="Trang sau"><ChevronRight size={18} /></button>
        </span>
      )}
    </div>
  );
}

export const Count = ({ n, tone = 'warn' }) => (n > 0 ? <span className={`tabular ml-1.5 rounded-full px-1.5 text-2xs ${tone === 'danger' ? 'bg-danger/15 text-danger' : 'bg-warn/15 text-warn'}`}>{n}</span> : null);
export const Row = ({ children }) => <tr className="border-b border-line transition hover:bg-surface-2/70">{children}</tr>;
export const Th = ({ children, className = '' }) => <th className={`px-3 py-2.5 text-left text-xs font-semibold text-fg-muted ${className}`}>{children}</th>;
export const Td = ({ children, className = '' }) => <td className={`px-3 py-3 align-middle ${className}`}>{children}</td>;
export const Act = ({ danger, ...p }) => <button className={`btn-sm btn ${danger ? 'text-danger hover:bg-danger/10' : 'hover:bg-surface-2'}`} {...p} />;
export const ActLink = (p) => <Link className="btn-sm btn hover:bg-surface-2" {...p} />;
export const Thumb = ({ src, className = 'h-12 w-9' }) => (src ? <img src={src} alt="" className={`${className} rounded-sm object-cover`} /> : <span className={`${className} block rounded-sm bg-surface-3`} />);

/** Số báo cáo + thống kê lý do + ghi chú của người báo cáo */
export function ReportSummary({ item }) {
  if (!item.openReports) return null;
  return (
    <>
      <p className="mt-1 flex items-center gap-1.5 text-sm"><Flag size={14} className="text-danger" /><b className="tabular">{item.openReports}</b> báo cáo · gần nhất {waitText(item.lastReportedAt)}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {Object.entries(item.reasonCounts || {}).sort((a, b) => b[1] - a[1]).map(([r, n]) => (
          <span key={r} className="rounded bg-surface-2 px-2 py-0.5 text-xs font-medium">{REPORT_REASON_LABEL[r] || r} <b className="tabular">×{n}</b></span>
        ))}
      </div>
      {item.reports?.some((r) => r.note) && (
        <ul className="mt-2 space-y-1 text-sm text-fg-muted">
          {item.reports.filter((r) => r.note).map((r) => (
            <li key={r._id} className="line-clamp-2">“{r.note}” <span className="text-xs text-fg-subtle">— {r.reporterId?.username || 'ẩn danh'}</span></li>
          ))}
        </ul>
      )}
    </>
  );
}

// ── Khoảng thời gian: 7 ngày / 30 ngày / Tùy chọn (từ ngày → đến ngày) ──────────

const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
const addDays = (key, n) => {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const viDay = (key) => key.split('-').reverse().slice(0, 2).join('/');

/** Nhãn ngắn của khoảng đang chọn: "7 ngày" | "01/11 – 15/11" */
export const rangeLabel = (range) => (typeof range === 'object' ? `${viDay(range.from)} – ${viDay(range.to)}` : `${range} ngày`);

/**
 * value: 7 | 30 | { from, to }. Bấm "Tùy chọn" mở ô chọn từ ngày đến ngày (tối đa 366 ngày).
 */
export function DateRangePicker({ value, onChange }) {
  const custom = typeof value === 'object';
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => (custom ? value : { from: addDays(todayKey(), -13), to: todayKey() }));
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  const span = draft.from && draft.to ? Math.round((new Date(draft.to) - new Date(draft.from)) / 86400000) + 1 : 0;
  const invalid = !draft.from || !draft.to || span < 1 ? 'Chọn đủ hai ngày, ngày bắt đầu trước ngày kết thúc' : span > 366 ? 'Tối đa 366 ngày' : null;
  const apply = () => { if (invalid) return; onChange({ ...draft }); setOpen(false); };

  return (
    <div className="relative" ref={box}>
      <RangeTabs
        value={custom ? 'custom' : value}
        onChange={(v) => (v === 'custom' ? setOpen((o) => !o) : (setOpen(false), onChange(v)))}
        options={[[7, '7 ngày'], [30, '30 ngày'], ['custom', custom ? rangeLabel(value) : 'Tùy chọn']]}
      />
      {open && (
        <div className="absolute right-0 top-full z-20 mt-2 w-[300px] rounded-2xl border border-line bg-bg p-4 shadow-xl">
          <p className="mb-3 flex items-center gap-2 text-sm font-bold"><CalendarRange size={16} /> Chọn khoảng ngày</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-fg-muted">Từ ngày
              <input type="date" className="input mt-1 !h-9 !px-2 text-sm" value={draft.from} max={draft.to || todayKey()} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
            </label>
            <label className="text-xs text-fg-muted">Đến ngày
              <input type="date" className="input mt-1 !h-9 !px-2 text-sm" value={draft.to} min={draft.from} max={todayKey()} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
            </label>
          </div>
          <p className={`mt-2 text-xs ${invalid ? 'text-danger' : 'text-fg-subtle'}`}>{invalid || `${span} ngày · so với ${span} ngày liền trước`}</p>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>Huỷ</Button>
            <Button size="sm" disabled={!!invalid} onClick={apply}>Áp dụng</Button>
          </div>
        </div>
      )}
    </div>
  );
}
