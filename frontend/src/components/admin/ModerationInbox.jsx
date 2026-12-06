import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { BadgeCheck, Check, EyeOff, Search } from 'lucide-react';
import Avatar from '../common/Avatar';
import * as adminApi from '../../api/admin.api';
import { errMsg } from '../../api/axiosClient';
import { formatCount, timeAgo } from '../../utils/format';
import { ROLE_LABEL } from '../../utils/constants';
import { Act, ActLink, Pager, ReportSummary, ScoreBar, Thumb, waitText } from './parts';

// Chip lọc → type của API
export const INBOX_FILTERS = [
  ['all', 'Tất cả'],
  ['held', 'AI giữ lại'],
  ['videoReports', 'Báo cáo video'],
  ['comments', 'Bình luận chờ duyệt'],
  ['contentReports', 'Báo cáo bình luận / tài khoản'],
  ['scanning', 'Đang quét'],
];

const KIND = {
  held: { label: 'AI giữ lại', tone: 'warn' },
  video_report: { label: 'Báo cáo video', tone: 'danger' },
  comment: { label: 'Bình luận chờ duyệt', tone: 'warn' },
  comment_report: { label: 'Báo cáo bình luận', tone: 'danger' },
  user_report: { label: 'Báo cáo tài khoản', tone: 'danger' },
  scanning: { label: 'Đang quét', tone: 'neutral' },
};
const TONE = { warn: 'bg-warn/15 text-warn', danger: 'bg-danger/10 text-danger', neutral: 'bg-surface-3 text-fg-muted' };

const visibilityText = (it) => {
  if (it.kind === 'user_report') return 'Đang hoạt động';
  if (it.kind === 'scanning') return 'Chưa đăng';
  if (it.kind === 'held') return 'Đang ẩn khỏi bảng tin';
  if (it.kind === 'comment') return 'Đang ẩn';
  return it.visible ? 'Vẫn hiển thị' : 'Đang ẩn';
};

/**
 * Hộp thư kiểm duyệt: video AI giữ lại, báo cáo, bình luận chờ duyệt trong một danh sách, cũ nhất lên đầu.
 * Mỗi thao tác dùng lại endpoint có sẵn và đóng luôn các báo cáo của nội dung đó.
 * @param {{ filter: string, onFilter: (f) => void, isAdmin: boolean, setAsk: Function, onChanged: (counts) => void }} props
 */
export default function ModerationInbox({ filter, onFilter, isAdmin, setAsk, onChanged }) {
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const reqId = useRef(0);

  useEffect(() => { const t = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => { setPage(1); }, [filter]);

  const reload = useCallback(() => {
    const id = ++reqId.current;
    adminApi.getInbox({ type: filter, page, search: query })
      .then((r) => { if (id === reqId.current) { setData(r); onChanged?.(r.counts); } })
      .catch((e) => { if (id === reqId.current) { setData({ items: [], counts: {}, page: 1, totalPages: 1, total: 0 }); toast.error(errMsg(e)); } });
  }, [filter, page, query, onChanged]);
  useEffect(() => { reload(); }, [reload]);

  const done = (msg) => { toast(msg); reload(); };
  const act = async (fn, msg) => { try { await fn(); done(msg); } catch (e) { toast.error(errMsg(e)); } };

  const removeVideo = (it) => setAsk({
    kind: 'removeVideo', title: 'Gỡ video này?', confirm: 'Gỡ video', reasonHint: 'gửi kèm thông báo cho chủ video',
    text: `“${it.title}” của @${it.author?.username} sẽ bị ẩn với mọi người${it.openReports ? ' và các báo cáo được đóng' : ''}. Chủ video nhận được thông báo.`,
    run: async (reason) => { await adminApi.removeVideo(it.id, reason); done('Đã gỡ video'); },
  });
  const hideComment = (it) => setAsk({
    kind: 'hideComment', title: 'Ẩn bình luận này?', confirm: 'Ẩn bình luận', reasonHint: 'gửi kèm thông báo cho người viết',
    text: `“${String(it.title).slice(0, 140)}”`,
    run: async (reason) => { await adminApi.rejectComment(it.id, reason); done('Đã ẩn bình luận'); },
  });
  const banUser = (it) => setAsk({
    kind: 'ban', title: `Khoá @${it.title}?`, confirm: 'Khoá tài khoản', reasonHint: 'người bị khoá thấy khi đăng nhập',
    text: 'Tài khoản bị đăng xuất ngay. Toàn bộ video và bình luận của họ bị ẩn cho tới khi mở khoá. Các báo cáo được đóng.',
    run: async (reason) => { await adminApi.banUser(it.id, reason); done('Đã khoá tài khoản'); },
  });

  const actions = (it) => {
    switch (it.kind) {
      case 'held':
      case 'video_report':
        return (
          <>
            <Act onClick={() => act(() => adminApi.approveVideo(it.id), it.kind === 'held' ? 'Đã duyệt — video được đăng' : 'Đã giữ video, bỏ qua các báo cáo')}>
              {it.kind === 'held' ? 'Duyệt cho hiện' : 'Giữ video'}
            </Act>
            <Act danger onClick={() => removeVideo(it)}>Gỡ video</Act>
            <ActLink to={`/admin/videos/${it.id}/analytics`}>Phân tích</ActLink>
          </>
        );
      case 'comment':
        return (
          <>
            <Act onClick={() => act(() => adminApi.approveComment(it.id), 'Đã duyệt — bình luận hiện công khai')}><Check size={13} /> Hiện</Act>
            <Act danger onClick={() => hideComment(it)}><EyeOff size={13} /> Ẩn bình luận</Act>
            {it.video && <ActLink to={`/watch/${it.video._id}`}>Xem video</ActLink>}
          </>
        );
      case 'comment_report':
        return (
          <>
            <Act onClick={() => act(() => adminApi.dismissCommentReports(it.id), 'Đã bỏ qua báo cáo')}>Không vi phạm</Act>
            {it.moderationStatus !== 'rejected' && <Act danger onClick={() => hideComment(it)}><EyeOff size={13} /> Ẩn bình luận</Act>}
            {it.video && <ActLink to={`/watch/${it.video._id}`}>Xem video</ActLink>}
          </>
        );
      case 'user_report':
        return (
          <>
            <Act onClick={() => act(() => adminApi.dismissUserReports(it.id), 'Đã bỏ qua báo cáo')}>Không vi phạm</Act>
            {isAdmin ? <Act danger onClick={() => banUser(it)}>Khoá tài khoản</Act> : <span className="px-3 py-1 text-xs text-fg-subtle">Chỉ quản trị mới khoá được</span>}
            <ActLink to={`/profile/${it.title}`}>Xem hồ sơ</ActLink>
          </>
        );
      default:
        return <span className="px-3 py-1 text-xs text-fg-subtle">Chờ quét xong</span>;
    }
  };

  const counts = data?.counts || {};
  const rows = data?.items;
  const isVideo = (it) => ['held', 'video_report', 'scanning'].includes(it.kind);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {INBOX_FILTERS.map(([k, label]) => (
          <button key={k} onClick={() => onFilter(k)} className={`chip ${filter === k ? 'chip-active' : ''}`}>
            {label}{counts[k] > 0 && <span className="tabular text-xs opacity-70">{counts[k]}</span>}
          </button>
        ))}
        <label className="ml-auto flex h-9 w-full items-center gap-2 rounded bg-surface-2 px-3 text-fg-muted focus-within:ring-2 focus-within:ring-brand/30 sm:w-64">
          <Search size={16} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} className="w-full bg-transparent text-sm text-fg outline-none placeholder:text-fg-subtle" placeholder="Tìm tiêu đề, nội dung, tên người dùng" />
        </label>
      </div>
      <p className="mt-3 text-sm text-fg-muted">Một hộp thư cho báo cáo, video AI giữ lại và bình luận chờ duyệt · cũ nhất lên đầu · mỗi thao tác đóng luôn các báo cáo của nội dung đó</p>

      <div className="mt-2 pb-4">
        {rows == null ? (
          <div className="mt-2 space-y-2">{[0, 1, 2, 3].map((i) => <span key={i} className="skeleton block h-24 rounded" />)}</div>
        ) : !rows.length ? (
          <p className="px-6 py-14 text-center text-fg-muted">{query ? 'Không tìm thấy mục nào.' : filter === 'scanning' ? 'Không có video nào đang quét.' : 'Không còn việc nào cần xử lý.'}</p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((it) => (
              <li key={`${it.kind}:${it.id}`} className="flex flex-col gap-4 px-3 py-4 sm:flex-row">
                {isVideo(it) ? (
                  <Link to={`/watch/${it.id}`} className="shrink-0"><Thumb src={it.thumbnailUrl} className="h-28 w-20" /></Link>
                ) : (
                  <Link to={`/profile/${it.author?.username}`} className="shrink-0"><Avatar user={it.author} size={44} /></Link>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`rounded-sm px-1.5 py-0.5 font-semibold ${TONE[KIND[it.kind].tone]}`}>{KIND[it.kind].label}</span>
                    <span className={`rounded-sm px-1.5 py-0.5 font-semibold ${it.visible || it.kind === 'user_report' ? 'bg-surface-2 text-fg-muted' : 'bg-fg/80 text-bg'}`}>{visibilityText(it)}</span>
                    <span className="text-fg-subtle">chờ {waitText(it.waitingSince)}</span>
                  </div>
                  {it.kind === 'user_report' ? (
                    <>
                      <Link to={`/profile/${it.title}`} className="mt-1 flex items-center gap-1 font-semibold hover:text-brand-text">{it.title}{it.user?.isVerified && <BadgeCheck size={14} className="text-brand-text" />}</Link>
                      <p className="text-sm text-fg-muted">{ROLE_LABEL[it.user?.role] || 'Người dùng'} · {formatCount(it.user?.followerCount || 0)} follower · tham gia {timeAgo(it.user?.createdAt)}</p>
                    </>
                  ) : isVideo(it) ? (
                    <>
                      <Link to={`/watch/${it.id}`} className="mt-1 line-clamp-1 font-semibold hover:text-brand-text">{it.title}</Link>
                      <p className="text-sm text-fg-muted">@{it.author?.username}</p>
                    </>
                  ) : (
                    <>
                      <p className="mt-1 whitespace-pre-wrap break-words">“{it.title}”</p>
                      <p className="text-sm text-fg-muted">
                        <Link to={`/profile/${it.author?.username}`} className="hover:text-fg hover:underline">@{it.author?.username}</Link>
                        {it.author?.bannedAt && <span className="ml-1 rounded-sm bg-danger/10 px-1.5 text-2xs text-danger">Đã khoá</span>}
                        {it.video && <> · trong video <Link to={`/watch/${it.video._id}`} className="hover:text-fg hover:underline">{it.video.title}</Link>{it.video.author && ` của ${it.video.author.username}`}</>}
                      </p>
                    </>
                  )}
                  {it.reason && <p className="mt-1 text-sm">{it.kind === 'comment' ? `Nhãn của model: ${it.reason}` : it.reason}</p>}
                  <ReportSummary item={it} />
                  {it.kind !== 'user_report' && it.kind !== 'scanning' && (it.score != null || it.kind === 'held' || it.kind === 'comment') && (
                    <div className="mt-2"><ScoreBar score={it.score} source={it.scoreSource} /></div>
                  )}
                </div>
                <div className="flex shrink-0 items-start gap-1 sm:flex-col sm:items-end">{actions(it)}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {data && <Pager page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => { setPage(p); setData((d) => ({ ...d, items: null })); }} />}
    </div>
  );
}
