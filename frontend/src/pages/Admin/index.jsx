import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { BadgeCheck, MoreHorizontal, Search, ShieldCheck, ShieldOff, UserCog } from 'lucide-react';
import Avatar from '../../components/common/Avatar';
import Menu from '../../components/common/Menu';
import AdminAnalytics from '../../components/analytics/AdminAnalytics';
import AdminOverview from '../../components/admin/AdminOverview';
import AdminAI from '../../components/admin/AdminAI';
import ModerationInbox from '../../components/admin/ModerationInbox';
import { Act, ActLink, Count, LOG_LABEL, Pager, ReasonDialog, Row, Td, Th, Thumb } from '../../components/admin/parts';
import useAuth from '../../hooks/useAuth';
import * as adminApi from '../../api/admin.api';
import { errMsg } from '../../api/axiosClient';
import { formatCount, timeAgo } from '../../utils/format';
import { ROLE_LABEL } from '../../utils/constants';

// adminOnly: kiểm duyệt viên không thấy tab này
const TABS = [
  { key: 'overview', label: 'Tổng quan' },
  { key: 'moderation', label: 'Kiểm duyệt' },
  { key: 'ai', label: 'AI', adminOnly: true },
  { key: 'stats', label: 'Thống kê', adminOnly: true },
  { key: 'users', label: 'Người dùng' },
  { key: 'videos', label: 'Video' },
  { key: 'logs', label: 'Nhật ký', adminOnly: true },
];

const STATUS_LABEL = { uploading: 'Đang tải lên', processing: 'Đang xử lý', ready: 'Sẵn sàng', failed: 'Xử lý lỗi', deleted: 'Chủ đã xoá' };
/** Nhãn kiểm duyệt của 1 video → { text, tone } hoặc null (đang hiện bình thường) */
const modLabel = (v) => {
  if (v.status === 'deleted') return null;
  if (v.moderationStatus === 'removed') return { text: 'Đã gỡ', tone: 'danger' };
  if (v.moderationStatus === 'flagged') return v.moderationHold ? { text: 'AI giữ lại', tone: 'warn' } : { text: 'Bị báo cáo', tone: 'danger' };
  if (v.moderationStatus === 'pending') return v.status === 'processing' || v.status === 'uploading' ? { text: 'Đang quét', tone: 'neutral' } : { text: 'Chưa kiểm duyệt', tone: 'neutral' };
  return null;
};
const TONE = { danger: 'bg-danger/10 text-danger', warn: 'bg-warn/15 text-warn', neutral: 'bg-surface-3 text-fg-muted' };
const isScanning = (v) => v.moderationStatus === 'pending' && ['processing', 'uploading'].includes(v.status);

/** "Hoạt động 5 phút trước" / "Hoạt động 03/11/2026" / "Chưa hoạt động" */
const lastSeenLabel = (at) => {
  if (!at) return 'Chưa hoạt động';
  const t = timeAgo(at);
  if (t === 'Vừa xong') return 'Hoạt động vừa xong';
  return /^\d+ (phút|giờ|ngày)$/.test(t) ? `Hoạt động ${t} trước` : `Hoạt động ${t}`;
};

const USER_FILTERS = [['', 'Tất cả'], ['online', 'Đang online'], ['active', 'Không bị khoá'], ['banned', 'Bị khoá'], ['verified', 'Tích xanh'], ['role:moderator', 'Kiểm duyệt viên'], ['role:admin', 'Quản trị']];
const VIDEO_FILTERS = [['', 'Tất cả'], ['mod:approved', 'Đang hiện'], ['mod:flagged', 'Chờ duyệt / bị báo cáo'], ['mod:pending', 'Chưa kiểm duyệt'], ['mod:removed', 'Đã gỡ'], ['status:deleted', 'Chủ đã xoá']];

export default function Admin() {
  const { user: me, isAdmin } = useAuth();
  const tabs = TABS.filter((t) => isAdmin || !t.adminOnly);
  const [tab, setTab] = useState('overview');
  const [inboxFilter, setInboxFilter] = useState('all');
  const [todoCount, setTodoCount] = useState(null);
  const [data, setData] = useState(null); // { items, page, totalPages, total } của tab bảng đang mở
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState({ users: '', videos: '', logs: { action: '', adminId: '' } });
  const [staff, setStaff] = useState([]);
  const [ask, setAsk] = useState(null);
  const reqId = useRef(0);

  // Badge "Kiểm duyệt" = tổng số việc đang chờ
  const loadTodo = useCallback(() => adminApi.getInbox({ type: 'all', limit: 1 }).then((r) => setTodoCount(r.counts.all ?? 0)).catch(() => {}), []);
  useEffect(() => { loadTodo(); }, [loadTodo]);
  const onInboxChanged = useCallback((counts) => setTodoCount(counts.all ?? 0), []);

  useEffect(() => { const t = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  const switchTab = (k) => { setTab(k); setPage(1); setSearch(''); setQuery(''); setData(null); };
  const goTo = (target) => {
    if (target === 'logs') return switchTab('logs');
    setInboxFilter(target);
    switchTab('moderation');
  };
  const setTabFilter = (v) => { setFilter((f) => ({ ...f, [tab]: v })); setPage(1); setData(null); };

  // Danh sách admin / kiểm duyệt viên cho bộ lọc nhật ký
  useEffect(() => {
    if (tab !== 'logs' || staff.length) return;
    Promise.all([adminApi.getUsers({ role: 'admin', limit: 100 }), adminApi.getUsers({ role: 'moderator', limit: 100 })])
      .then(([a, m]) => setStaff([...a.items, ...m.items]))
      .catch(() => {});
  }, [tab, staff.length]);

  const fetchTab = useCallback(() => {
    const f = filter[tab];
    switch (tab) {
      case 'users': return adminApi.getUsers({ page, search: query, ...(f.startsWith('role:') ? { role: f.slice(5) } : { status: f }) });
      case 'videos': return adminApi.getAdminVideos({
        page, search: query,
        ...(f.startsWith('mod:') ? { moderationStatus: f.slice(4) } : f.startsWith('status:') ? { status: f.slice(7) } : {}),
      });
      case 'logs': return adminApi.getAuditLogs({ page, action: f.action, adminId: f.adminId });
      default: return null;
    }
  }, [tab, page, query, filter]);

  const reload = useCallback(() => {
    const p = fetchTab();
    if (!p) return;
    const id = ++reqId.current;
    p.then((r) => id === reqId.current && setData(r))
      .catch((e) => { if (id === reqId.current) { setData({ items: [], page: 1, totalPages: 1, total: 0 }); toast.error(errMsg(e)); } });
  }, [fetchTab]);
  useEffect(() => { reload(); }, [reload]);

  const afterAction = (msg) => { toast(msg); reload(); loadTodo(); };
  const act = async (fn, msg) => { try { await fn(); afterAction(msg); } catch (e) { toast.error(errMsg(e)); } };

  // ── Thao tác ở bảng Người dùng / Video ──
  const banUser = (u) => setAsk({
    kind: 'ban', title: `Khoá @${u.username}?`, confirm: 'Khoá tài khoản', reasonHint: 'người bị khoá thấy khi đăng nhập',
    text: 'Tài khoản bị đăng xuất ngay. Toàn bộ video và bình luận của họ bị ẩn cho tới khi mở khoá.',
    run: async (reason) => { await adminApi.banUser(u._id, reason); afterAction('Đã khoá tài khoản'); },
  });
  const removeVideo = (v) => setAsk({
    kind: 'removeVideo', title: 'Gỡ video này?', confirm: 'Gỡ video', reasonHint: 'gửi kèm thông báo cho chủ video',
    text: `“${v.title}” của @${v.author.username} sẽ bị ẩn với mọi người. Chủ video nhận được thông báo.`,
    run: async (reason) => { await adminApi.removeVideo(v._id, reason); afterAction('Đã gỡ video'); },
  });
  const changeRole = (u, role) => {
    if (!confirm(`Đổi vai trò của @${u.username} thành "${ROLE_LABEL[role]}"?\n\n${role === 'user' ? 'Họ sẽ mất quyền vào trang kiểm duyệt.' : role === 'moderator' ? 'Họ sẽ duyệt được video, bình luận và báo cáo.' : 'Họ sẽ có toàn quyền quản trị, kể cả khoá tài khoản và đổi vai trò.'}`)) return;
    act(() => adminApi.changeRole(u._id, role), `Đã đổi vai trò thành ${ROLE_LABEL[role]}`);
  };

  const rows = data?.items;
  const tableTab = ['users', 'videos', 'logs'].includes(tab);
  const chips = tab === 'users' ? USER_FILTERS : tab === 'videos' ? VIDEO_FILTERS : null;
  const searchable = ['users', 'videos'].includes(tab);
  const logFilter = filter.logs;

  const videoTable = (list) => (
    <table className="w-full min-w-[760px] text-sm">
      <thead><tr className="border-b border-line"><Th>Video</Th><Th>Tác giả</Th><Th>Trạng thái</Th><Th className="text-right">Lượt xem</Th><Th /></tr></thead>
      <tbody>
        {list.map((v) => {
          const ml = modLabel(v);
          const scanning = isScanning(v);
          const deleted = v.status === 'deleted';
          return (
            <Row key={v._id}>
              <Td>
                <Link to={`/watch/${v._id}`} className="flex items-center gap-3 hover:text-brand-text">
                  <Thumb src={v.thumbnailUrl} />
                  <span className="line-clamp-2 max-w-[260px] font-semibold">{v.title}</span>
                </Link>
              </Td>
              <Td className="text-fg-muted">{v.author.username}</Td>
              <Td>
                <span className={`text-xs ${deleted || v.status === 'failed' ? 'text-danger' : 'text-fg-muted'}`}>{STATUS_LABEL[v.status] || v.status}</span>
                {ml && <span className={`ml-2 rounded-sm px-1.5 py-0.5 text-2xs font-semibold ${TONE[ml.tone]}`}>{ml.text}</span>}
                {v.authorBanned && <span className="ml-2 rounded-sm bg-surface-3 px-1.5 py-0.5 text-2xs font-semibold text-fg-muted">Chủ bị khoá</span>}
                {(v.removeReason || v.flagReason) && !deleted && <span className="block max-w-[240px] truncate text-xs text-fg-subtle">{v.removeReason || v.flagReason}</span>}
              </Td>
              <Td className="tabular text-right">{formatCount(v.viewCount)}</Td>
              <Td className="whitespace-nowrap text-right">
                <ActLink to={`/admin/videos/${v._id}/analytics`}>Phân tích</ActLink>
                {scanning ? <span className="px-3 text-xs text-fg-subtle">Chờ quét xong</span> : !deleted && (
                  <>
                    {v.moderationStatus !== 'approved' && <Act onClick={() => act(() => adminApi.approveVideo(v._id), v.moderationStatus === 'removed' ? 'Đã khôi phục video' : 'Đã duyệt video')}>{v.moderationStatus === 'removed' ? 'Khôi phục' : 'Duyệt'}</Act>}
                    {v.moderationStatus !== 'removed' && <Act danger onClick={() => removeVideo(v)}>Gỡ</Act>}
                  </>
                )}
              </Td>
            </Row>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <div className="mx-auto max-w-[1200px] px-4 pb-16 pt-6 lg:px-8 lg:pt-10">
      <h1 className="hidden text-2xl font-bold lg:block">{isAdmin ? 'Quản trị' : 'Kiểm duyệt'}</h1>

      <nav className="no-scrollbar flex gap-6 overflow-x-auto border-b border-line lg:mt-6" role="tablist">
        {tabs.map(({ key, label }) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => switchTab(key)} className={`tab shrink-0 ${tab === key ? 'tab-active' : ''}`}>
            {label}
            {key === 'moderation' && <Count n={todoCount} tone="danger" />}
          </button>
        ))}
      </nav>

      <div className="mt-6">
        {tab === 'overview' && <AdminOverview onGo={goTo} isAdmin={isAdmin} />}
        {tab === 'moderation' && <ModerationInbox filter={inboxFilter} onFilter={setInboxFilter} isAdmin={isAdmin} setAsk={setAsk} onChanged={onInboxChanged} />}
        {tab === 'ai' && <AdminAI />}
        {tab === 'stats' && <AdminAnalytics />}
      </div>

      {tableTab && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {chips?.map(([k, label]) => (
              <button key={k} onClick={() => setTabFilter(k)} className={`chip ${filter[tab] === k ? 'chip-active' : ''}`}>{label}</button>
            ))}
            {tab === 'logs' && (
              <>
                <select className="input !h-9 !w-auto text-sm" value={logFilter.action} onChange={(e) => setTabFilter({ ...logFilter, action: e.target.value })} aria-label="Lọc theo hành động">
                  <option value="">Mọi hành động</option>
                  {Object.entries(LOG_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <select className="input !h-9 !w-auto text-sm" value={logFilter.adminId} onChange={(e) => setTabFilter({ ...logFilter, adminId: e.target.value })} aria-label="Lọc theo người làm">
                  <option value="">Mọi người</option>
                  {staff.map((u) => <option key={u._id} value={u._id}>{u.username} · {ROLE_LABEL[u.role]}</option>)}
                </select>
              </>
            )}
            {searchable && (
              <label className="ml-auto flex h-9 w-full items-center gap-2 rounded bg-surface-2 px-3 text-fg-muted focus-within:ring-2 focus-within:ring-brand/30 sm:w-64">
                <Search size={16} />
                <input value={search} onChange={(e) => setSearch(e.target.value)} className="w-full bg-transparent text-sm text-fg outline-none placeholder:text-fg-subtle"
                  placeholder={tab === 'users' ? (isAdmin ? 'Tìm tên hoặc email' : 'Tìm tên người dùng') : 'Tìm tiêu đề hoặc người đăng'} />
              </label>
            )}
          </div>

          <div className="mt-4 overflow-x-auto pb-24">
            {rows == null ? (
              <div className="space-y-2">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="skeleton block h-12 rounded" />)}</div>
            ) : !rows.length ? (
              <p className="px-6 py-14 text-center text-fg-muted">{query ? 'Không tìm thấy kết quả.' : 'Không có dữ liệu.'}</p>
            ) : tab === 'users' ? (
              <table className="w-full min-w-[760px] text-sm">
                <thead><tr className="border-b border-line"><Th>Người dùng</Th><Th>Vai trò</Th><Th className="text-right">Follower</Th><Th>Trạng thái</Th><Th /></tr></thead>
                <tbody>
                  {rows.map((u, i) => {
                    const self = u._id === me?._id;
                    const menu = isAdmin && !self && [
                      !u.isVerified ? { label: 'Cấp tích xanh', icon: BadgeCheck, onClick: () => act(() => adminApi.verifyUser(u._id), 'Đã cấp tích xanh') }
                        : { label: 'Thu tích xanh', icon: BadgeCheck, onClick: () => act(() => adminApi.unverifyUser(u._id), 'Đã thu tích xanh') },
                      !u.bannedAt && u.role !== 'moderator' && { label: 'Đặt làm kiểm duyệt viên', icon: ShieldCheck, onClick: () => changeRole(u, 'moderator') },
                      !u.bannedAt && u.role !== 'admin' && { label: 'Đặt làm quản trị', icon: UserCog, onClick: () => changeRole(u, 'admin') },
                      u.role !== 'user' && { label: 'Hạ về người dùng', icon: ShieldOff, onClick: () => changeRole(u, 'user'), danger: true },
                    ];
                    return (
                      <Row key={u._id}>
                        <Td>
                          <Link to={`/profile/${u.username}`} className="flex items-center gap-3 hover:text-brand-text">
                            <Avatar user={u} size={34} />
                            <span><span className="flex items-center gap-1 font-semibold">{u.username}{u.isVerified && <BadgeCheck size={14} className="text-brand-text" />}</span>{u.email && <span className="text-xs text-fg-muted">{u.email}</span>}</span>
                          </Link>
                        </Td>
                        <Td className={u.role === 'user' ? 'text-fg-muted' : 'font-semibold'}>{ROLE_LABEL[u.role] || u.role}</Td>
                        <Td className="tabular text-right">{formatCount(u.followerCount || 0)}</Td>
                        <Td>
                          {u.bannedAt ? (
                            <span className="text-sm text-danger" title={u.banReason || undefined}>
                              <span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-danger" />Bị khoá · {timeAgo(u.bannedAt)}</span>
                              {u.banReason && <span className="block max-w-[200px] truncate text-xs text-fg-subtle">{u.banReason}</span>}
                            </span>
                          ) : u.isOnline ? (
                            <span className="inline-flex items-center gap-1.5 text-sm text-success"><span className="h-1.5 w-1.5 rounded-full bg-success" />Đang online</span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
                              <span className="h-1.5 w-1.5 rounded-full bg-fg-subtle" />
                              {lastSeenLabel(u.lastActiveAt || u.lastLoginAt)}
                            </span>
                          )}
                        </Td>
                        <Td className="whitespace-nowrap text-right">
                          {isAdmin && !self && u.role !== 'admin' && (u.bannedAt
                            ? <Act onClick={() => act(() => adminApi.unbanUser(u._id), 'Đã mở khoá — nội dung của họ hiện lại')}>Mở khoá</Act>
                            : <Act danger onClick={() => banUser(u)}>Khoá</Act>)}
                          {menu && (
                            <span className="inline-block align-middle">
                              <Menu items={menu} up={rows.length > 3 && i >= rows.length - 3} trigger={({ toggle }) => <button onClick={toggle} className="icon-btn !h-8 !w-8" aria-label={`Tuỳ chọn cho ${u.username}`}><MoreHorizontal size={17} /></button>} />
                            </span>
                          )}
                        </Td>
                      </Row>
                    );
                  })}
                </tbody>
              </table>
            ) : tab === 'logs' ? (
              <ul className="divide-y divide-line text-sm">
                {rows.map((l, i) => (
                  <li key={l._id || i} className="flex justify-between gap-4 px-3 py-3">
                    <span className="min-w-0">
                      <b className="font-semibold">{l.adminId?.username || 'admin'}</b> · {LOG_LABEL[l.action] || l.action}
                      {(l.details?.username || l.details?.title || l.details?.content) && (
                        <span className="ml-1 text-fg-muted">“{String(l.details.username || l.details.title || l.details.content).slice(0, 80)}”</span>
                      )}
                      {l.action === 'change_role' && <span className="ml-1 text-fg-muted">{ROLE_LABEL[l.details?.previousRole]} → {ROLE_LABEL[l.details?.role]}</span>}
                      {l.action === 'approve_video' && l.details?.dismissedReports > 0 && <span className="ml-1 text-fg-muted">· bỏ qua {l.details.dismissedReports} báo cáo</span>}
                      {l.action === 'approve_video' && l.details?.wasHeld && <span className="ml-1 text-fg-muted">· video AI đã giữ lại</span>}
                      {l.action === 'dismiss_report' && l.details?.reports > 0 && <span className="ml-1 text-fg-muted">· {l.details.reports} báo cáo {l.targetType === 'user' ? 'tài khoản' : 'bình luận'}</span>}
                      {l.details?.reason && <span className="block truncate text-xs text-fg-subtle">Lý do: {l.details.reason}</span>}
                    </span>
                    <span className="shrink-0 text-fg-subtle">{timeAgo(l.createdAt)}</span>
                  </li>
                ))}
              </ul>
            ) : videoTable(rows)}
          </div>
          {data && <div className="-mt-20"><Pager page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => { setPage(p); setData((d) => ({ ...d, items: null })); }} /></div>}
        </>
      )}

      <ReasonDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}
