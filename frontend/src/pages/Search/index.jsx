import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Clock, Hash, SpellCheck, X } from 'lucide-react';
import Avatar from '../../components/common/Avatar';
import FollowButton from '../../components/common/FollowButton';
import SearchField from '../../components/search/SearchField';
import { VideoTile, playableIds } from '../../components/video/VideoCard';
import { clearSearchHistory, getForYouFeed, getSearchDiscover, searchVideos } from '../../api/video.api';
import { searchUsers } from '../../api/auth.api';
import { formatCount } from '../../utils/format';
import useInfiniteScroll from '../../hooks/useInfiniteScroll';

/** more: { source, cursor } — mở video rồi lướt tới cuối thì tải tiếp kết quả */
function Grid({ videos, more }) {
  if (videos === null) return <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <span key={i} className="skeleton aspect-[3/4] rounded-md" />)}</div>;
  const ids = playableIds(videos);
  return <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-4">{videos.map((v, i) => <VideoTile key={v._id} video={v} index={i} from="search" list={ids} more={more} />)}</div>;
}

/** Server đã sửa lỗi gõ (0 kết quả) hoặc gợi ý từ đúng hơn */
function Correction({ q, correctedTo, suggestion }) {
  const navigate = useNavigate();
  const go = (term) => navigate(`/search?q=${encodeURIComponent(term)}`);
  if (correctedTo) {
    return (
      <p className="mb-4 flex flex-wrap items-center gap-x-1.5 text-sm text-fg-muted">
        <SpellCheck size={16} className="text-brand-text" /> Đang hiện kết quả cho <b className="text-fg">{correctedTo}</b>
        <span>· Không có video nào cho “{q}”</span>
      </p>
    );
  }
  if (suggestion) {
    return (
      <p className="mb-4 flex flex-wrap items-center gap-x-1.5 text-sm text-fg-muted">
        <SpellCheck size={16} className="text-brand-text" /> Có phải bạn muốn tìm
        <button onClick={() => go(suggestion)} className="font-semibold text-brand-text hover:underline">{suggestion}</button>?
      </p>
    );
  }
  return null;
}

function UserRow({ u }) {
  return (
    <li className="flex items-center gap-3 rounded py-2.5">
      <Link to={`/profile/${u.username}`} className="flex min-w-0 flex-1 items-center gap-3">
        <Avatar user={u} size={52} badge />
        <span className="min-w-0">
          <span className="block truncate font-semibold">{u.username}</span>
          <span className="block truncate text-sm text-fg-muted">{formatCount(u.followerCount || 0)} người theo dõi{u.bio ? ` · ${u.bio}` : ''}</span>
        </span>
      </Link>
      <FollowButton user={u} size="sm" />
    </li>
  );
}

/** Hàng chip hashtag (cuộn ngang trên điện thoại, xuống dòng trên máy tính) */
function TagRow({ title, tags }) {
  if (!tags?.length) return null;
  return (
    <section className="mt-5">
      <h2 className="text-sm font-bold text-fg-muted">{title}</h2>
      <div className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4 lg:mx-0 lg:flex-wrap lg:px-0">
        {tags.map((t) => <Link key={t} to={`/search?q=%23${encodeURIComponent(t)}`} className="chip shrink-0"><Hash size={14} className="text-fg-muted" />{t}</Link>)}
      </div>
    </section>
  );
}

/** "Tìm kiếm gần đây": bấm để tìm lại, X để xoá 1 mục, "Xoá tất cả" */
function History({ items, onRemove, onClear }) {
  if (!items?.length) return null;
  return (
    <section className="mt-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-fg-muted">Tìm kiếm gần đây</h2>
        <button onClick={onClear} className="text-sm font-semibold text-fg-muted hover:text-fg">Xoá tất cả</button>
      </div>
      <ul className="mt-1">
        {items.map((h) => (
          <li key={h} className="flex items-center gap-3">
            <Link to={`/search?q=${encodeURIComponent(h)}`} className="flex min-w-0 flex-1 items-center gap-3 py-2 hover:text-brand-text">
              <Clock size={17} strokeWidth={1.75} className="shrink-0 text-fg-muted" />
              <span className="truncate">{h}</span>
            </Link>
            <button onClick={() => onRemove(h)} className="icon-btn !h-8 !w-8" aria-label={`Xoá "${h}" khỏi lịch sử`}><X size={16} /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Search() {
  const [params] = useSearchParams();
  const q = params.get('q') || '';
  const [tab, setTab] = useState('top');
  const [videos, setVideos] = useState(null);
  const [res, setRes] = useState({ next: null, correctedTo: null, suggestion: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [users, setUsers] = useState(null);
  const [discover, setDiscover] = useState(null);

  useEffect(() => { setTab('top'); }, [q]);
  useEffect(() => {
    let alive = true;
    setVideos(null); setUsers(null); setRes({ next: null, correctedTo: null, suggestion: null });
    if (!q) {
      // Khám phá: lịch sử + hashtag hợp sở thích / xu hướng, lưới video lấy từ feed "Dành cho bạn"
      getSearchDiscover().then((r) => alive && setDiscover(r)).catch(() => alive && setDiscover(null));
      getForYouFeed().then((v) => alive && setVideos(v)).catch(() => alive && setVideos([]));
      return () => { alive = false; };
    }
    // Video: giữ "#" để backend ưu tiên đúng hashtag; người dùng: bỏ #/@
    searchVideos(q).then((r) => {
      if (!alive) return;
      setVideos(r.videos);
      setRes({ next: r.nextCursor, correctedTo: r.correctedTo, suggestion: r.suggestion });
    }).catch(() => alive && setVideos([]));
    searchUsers(q.replace(/^[#@]/, '')).then((u) => alive && setUsers(u)).catch(() => alive && setUsers([]));
    return () => { alive = false; };
  }, [q]);

  // Cuộn gần cuối → tải thêm kết quả
  const more = useCallback(async () => {
    if (!q || loadingMore || res.next == null) return;
    setLoadingMore(true);
    try {
      const r = await searchVideos(q, res.next);
      setVideos((vs) => [...(vs || []), ...r.videos.filter((v) => !(vs || []).some((x) => x._id === v._id))]);
      setRes((s) => ({ ...s, next: r.nextCursor }));
    } catch { setRes((s) => ({ ...s, next: null })); }
    setLoadingMore(false);
  }, [q, loadingMore, res.next]);
  const sentinel = useInfiniteScroll(more, q && res.next != null && !loadingMore && tab !== 'users');

  const removeHistory = (h) => {
    setDiscover((d) => d && { ...d, history: d.history.filter((x) => x !== h) });
    clearSearchHistory(h).catch(() => {});
  };
  const clearAll = () => {
    setDiscover((d) => d && { ...d, history: [] });
    clearSearchHistory().catch(() => {});
  };

  return (
    <div className="mx-auto max-w-[1080px] px-4 pb-16 pt-4 lg:px-8 lg:pt-8">
      <div className="lg:hidden"><SearchField autoFocus={!q} /></div>

      {!q ? (
        <>
          <h1 className="mt-6 text-xl font-bold lg:mt-0 lg:text-2xl">Khám phá</h1>
          <History items={discover?.history} onRemove={removeHistory} onClear={clearAll} />
          <TagRow title="Dành cho bạn" tags={discover?.forYouTags} />
          <TagRow title="Xu hướng" tags={discover?.trendingTags} />
          <div className="mt-6"><Grid videos={videos} /></div>
        </>
      ) : (
        <>
          <h1 className="sr-only">Kết quả cho {q}</h1>
          <nav className="mt-4 flex gap-6 border-b border-line lg:mt-0" role="tablist">
            {[['top', 'Hàng đầu'], ['users', 'Người dùng'], ['videos', 'Video']].map(([k, label]) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`tab ${tab === k ? 'tab-active' : ''}`}>{label}</button>
            ))}
          </nav>
          <div className="mt-5">
            {tab !== 'videos' && (users === null ? <div className="space-y-3">{[0, 1].map((i) => <span key={i} className="skeleton block h-14 rounded" />)}</div>
              : users.length > 0 && (
                <section className={tab === 'top' ? 'mb-6' : ''}>
                  {tab === 'top' && <h2 className="mb-1 text-md font-bold">Tài khoản</h2>}
                  <ul className="divide-y divide-line">{(tab === 'top' ? users.slice(0, 3) : users).map((u) => <UserRow key={u._id} u={u} />)}</ul>
                  {tab === 'top' && users.length > 3 && <button onClick={() => setTab('users')} className="mt-1 text-sm font-semibold text-brand-text hover:underline">Xem tất cả {users.length} tài khoản</button>}
                </section>
              ))}
            {tab !== 'users' && (
              <section>
                {tab === 'top' && videos?.length > 0 && <h2 className="mb-3 text-md font-bold">Video</h2>}
                <Correction q={q} correctedTo={res.correctedTo} suggestion={res.suggestion} />
                <Grid videos={videos} more={{ source: { tab: 'search', q }, cursor: res.next }} />
                {res.next != null && (
                  <div ref={sentinel} className="mt-6 flex justify-center py-2">
                    {loadingMore && <span className="h-6 w-6 animate-spin rounded-full border-2 border-line border-t-fg-muted" aria-label="Đang tải" />}
                  </div>
                )}
              </section>
            )}
            {videos?.length === 0 && users?.length === 0 && (
              <div className="py-16 text-center"><p className="text-md font-semibold">Không có kết quả cho “{q}”</p><p className="mt-1 text-fg-muted">Thử từ khoá ngắn hơn hoặc một hashtag khác.</p></div>
            )}
            {tab === 'users' && users?.length === 0 && videos?.length !== 0 && <p className="py-12 text-center text-fg-muted">Không tìm thấy tài khoản nào.</p>}
            {tab === 'videos' && videos?.length === 0 && users?.length !== 0 && <p className="py-12 text-center text-fg-muted">Không tìm thấy video nào.</p>}
          </div>
        </>
      )}
    </div>
  );
}
