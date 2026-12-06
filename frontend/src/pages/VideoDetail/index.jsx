import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, BadgeCheck, BarChart3, ChevronDown, ChevronUp, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import VideoCard from '../../components/video/VideoCard';
import EditVideoDialog from '../../components/video/EditVideoDialog';
import CommentList from '../../components/comment/CommentList';
import Avatar from '../../components/common/Avatar';
import RichText from '../../components/common/RichText';
import Menu from '../../components/common/Menu';
import FollowButton from '../../components/common/FollowButton';
import useAuth from '../../hooks/useAuth';
import { useIsDesktop } from '../../hooks/useMedia';
import { deleteVideo, getVideo, loadProfilePage, playableIdsOf } from '../../api/video.api';
import { errMsg } from '../../api/axiosClient';
import { formatCount, timeAgo } from '../../utils/format';
import { VISIBILITY } from '../../utils/constants';

export default function VideoDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const wide = useIsDesktop();
  const { user, isAdmin, isStaff } = useAuth();
  const nav = useLocation().state;
  const viewSource = nav?.from || 'direct'; // profile | search | direct
  // Mở từ lưới video (trang cá nhân, tìm kiếm) → lướt lên / xuống trong lưới đó
  const [queue, setQueue] = useState(() => ({ list: Array.isArray(nav?.list) ? nav.list : [], more: nav?.more || null }));
  const playlist = queue.list;
  const pos = playlist.indexOf(id);
  const fetching = useRef(false);

  // Còn ≤ 2 video là hết danh sách → tải trang kế của lưới (giống lướt TikTok)
  useEffect(() => {
    const m = queue.more;
    if (pos < 0 || pos < playlist.length - 3 || !m?.source || m.cursor == null || fetching.current) return;
    fetching.current = true;
    loadProfilePage(m.source, m.cursor)
      .then((r) => {
        const add = playableIdsOf(r.videos).filter((x) => !playlist.includes(x));
        setQueue((q) => ({ list: [...q.list, ...add], more: { ...m, cursor: r.nextCursor ?? null } }));
      })
      .catch(() => setQueue((q) => ({ ...q, more: null })))
      .finally(() => { fetching.current = false; });
  }, [pos, playlist.length, queue.more]); // eslint-disable-line react-hooks/exhaustive-deps
  // Bản đầy đủ của từng video (getVideo) — tải trước video liền trên / liền dưới để lướt mượt
  const [details, setDetails] = useState({});
  const [errors, setErrors] = useState({});
  const video = details[id] || null;
  const error = errors[id] || '';
  const [comments, setComments] = useState(0);
  const [editing, setEditing] = useState(false);
  const mine = video && user?._id === video.author._id;
  const scroller = useRef(null);
  const live = useRef({});
  live.current = { pos, playlist, nav, queue };

  const want = pos < 0 ? [id] : [playlist[pos], playlist[pos + 1], playlist[pos - 1]].filter(Boolean);
  useEffect(() => {
    want.forEach((vid) => {
      if (details[vid] || errors[vid] || live.current[`f:${vid}`]) return;
      live.current[`f:${vid}`] = true;
      getVideo(vid).then((v) => setDetails((m) => ({ ...m, [vid]: v })))
        .catch((e) => setErrors((m) => ({ ...m, [vid]: e.response?.status === 404 ? 'Video không tồn tại hoặc đã bị xoá.' : errMsg(e) })));
    });
  }, [want.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (video) setComments(video.commentCount); }, [id, video]);

  const back = () => (history.length > 1 ? navigate(-1) : navigate('/'));

  // Lướt bằng cuộn có snap như trang chủ; video nào chiếm màn hình thì đổi URL sang video đó.
  // replace: nút Quay lại vẫn về đúng trang lưới, không phải bấm lại qua từng video
  const go = (dir) => scroller.current?.scrollBy({ top: dir * scroller.current.clientHeight, behavior: 'smooth' });
  const inList = pos >= 0;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!inList || !el) return undefined;
    el.scrollTop = live.current.pos * el.clientHeight; // mở đúng video đã bấm, không chạy hiệu ứng
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (!e.isIntersecting) return;
      const { pos: cur, playlist: pl, nav: st, queue: q } = live.current;
      const i = Number(e.target.dataset.index);
      if (i !== cur && pl[i]) navigate(`/watch/${pl[i]}`, { replace: true, state: { ...st, list: q.list, more: q.more } });
    }), { root: el, threshold: 0.6 });
    el.querySelectorAll('[data-index]').forEach((x) => io.observe(x));
    return () => io.disconnect();
  }, [inList, playlist.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!inList) return undefined;
    const onKey = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.querySelector('[role=dialog]')) return;
      if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); go(1); }
      if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); go(-1); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [inList]);
  const remove = async () => {
    if (!confirm('Xoá video này? Không thể hoàn tác.')) return;
    try { await deleteVideo(video._id); toast('Đã xoá video'); navigate(`/profile/${user.username}`); } catch (e) { toast.error(errMsg(e)); }
  };

  const skeleton = <div className="flex h-full justify-center lg:py-5"><div className="skeleton h-full w-full lg:aspect-[9/16] lg:w-auto lg:rounded-xl" /></div>;
  // Chỉ video đang xem + video kế tiếp có thẻ <video> (giống trang chủ)
  const slot = (vid, active, near) => {
    const v = details[vid];
    if (v) {
      return (
        <VideoCard video={v} active={active} near={near} layout="detail" source={viewSource} key={v._id + (v.updatedAt || '')}
          onCommentsInline={wide ? () => document.querySelector('#comment-panel input')?.focus() : undefined} />
      );
    }
    if (errors[vid]) return <div className="grid h-full place-items-center px-6 text-center text-white/80"><p>{errors[vid]}</p></div>;
    return skeleton;
  };

  // Chủ video → trang Phân tích của mình; admin → bản phân tích dành cho quản trị
  const analyticsUrl = video && (mine && !isAdmin ? `/analytics/video/${video._id}` : isStaff ? `/admin/videos/${video._id}/analytics` : null);

  if (error && !inList) {
    return (
      <div className="grid h-full place-items-center px-6 text-center">
        <div><p className="text-lg font-bold">Không xem được video</p><p className="mt-1 text-fg-muted">{error}</p><Link to="/" className="btn-outline mt-5">Về bảng tin</Link></div>
      </div>
    );
  }

  return (
    <div className="flex h-full">
      <div className="relative min-w-0 flex-1 bg-black lg:bg-surface-2">
        <button onClick={back} className="absolute left-3 top-3 z-30 grid h-10 w-10 place-items-center rounded-full bg-black/40 text-white hover:bg-black/60" aria-label="Quay lại"><ArrowLeft size={20} /></button>
        {analyticsUrl && (
          <Link to={analyticsUrl} className="absolute left-16 top-3 z-30 inline-flex h-10 items-center gap-1.5 rounded-full bg-black/40 px-4 text-sm font-semibold text-white hover:bg-black/60">
            <BarChart3 size={16} /> Phân tích
          </Link>
        )}
        {pos >= 0 && playlist.length > 1 && (
          <div className="absolute right-4 top-1/2 z-30 hidden -translate-y-1/2 flex-col gap-2 lg:flex">
            <button onClick={() => go(-1)} disabled={pos === 0} className="btn-secondary !h-11 !w-11 !rounded-full !p-0 disabled:opacity-40" aria-label="Video trước"><ChevronUp size={22} /></button>
            <button onClick={() => go(1)} disabled={pos >= playlist.length - 1} className="btn-secondary !h-11 !w-11 !rounded-full !p-0 disabled:opacity-40" aria-label="Video sau"><ChevronDown size={22} /></button>
          </div>
        )}
        {inList ? (
          <div ref={scroller} className="no-scrollbar h-full snap-y snap-mandatory overflow-y-scroll overscroll-contain">
            {playlist.map((vid, i) => (
              <div key={vid} data-index={i} className="h-full snap-start snap-always">
                {Math.abs(i - pos) <= 1 && slot(vid, i === pos, i === pos || i === pos + 1)}
              </div>
            ))}
          </div>
        ) : slot(id, true, true)}
      </div>

      {wide && (
        <aside id="comment-panel" className="flex w-[420px] shrink-0 flex-col border-l border-line bg-surface">
          {video ? (
            <>
              <div className="border-b border-line p-5">
                <div className="flex items-center gap-3">
                  <Link to={`/profile/${video.author.username}`} className="flex min-w-0 flex-1 items-center gap-3">
                    <Avatar user={video.author} size={44} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1 truncate font-bold">{video.author.username}{video.author.isVerified && <BadgeCheck size={15} className="text-brand-text" />}</span>
                      <span className="text-sm text-fg-muted">{timeAgo(video.createdAt)}</span>
                    </span>
                  </Link>
                  {mine ? (
                    <Menu trigger={({ toggle }) => <button onClick={toggle} className="icon-btn" aria-label="Tuỳ chọn video"><MoreHorizontal size={20} /></button>}
                      items={[{ label: 'Chỉnh sửa', icon: Pencil, onClick: () => setEditing(true) }, { label: 'Phân tích', icon: BarChart3, onClick: () => navigate(analyticsUrl) }, { label: 'Xoá video', icon: Trash2, onClick: remove, danger: true }]} />
                  ) : !isAdmin && <FollowButton user={video.author} size="sm" />}
                </div>
                <h1 className="mt-4 text-md font-bold"><RichText text={video.title} mentions={video.mentions} /></h1>
                {video.description && <p className="mt-1 whitespace-pre-wrap text-base text-fg-muted"><RichText text={video.description} mentions={video.mentions} /></p>}
                {video.hashtags.length > 0 && <p className="mt-1 flex flex-wrap gap-x-2 text-base font-semibold">{video.hashtags.map((t) => <Link key={t} to={`/search?q=%23${t}`} className="hover:underline">#{t}</Link>)}</p>}
                <p className="tabular mt-3 text-sm text-fg-muted">
                  {formatCount(video.viewCount)} lượt xem · {formatCount(video.likeCount)} lượt thích · {formatCount(comments)} bình luận
                  {mine && video.visibility !== 'public' && <> · {VISIBILITY.find(([v]) => v === video.visibility)?.[1]}</>}
                </p>
              </div>
              <div className="min-h-0 flex-1">
                <CommentList videoId={video._id} videoOwnerId={video.author._id} policy={video.commentPolicy} allowComment={video.allowComment !== false} onCountChange={(d) => setComments((c) => c + d)} />
              </div>
            </>
          ) : <div className="space-y-3 p-5"><span className="skeleton block h-11 w-48 rounded" /><span className="skeleton block h-5 w-full rounded" /><span className="skeleton block h-5 w-2/3 rounded" /></div>}
        </aside>
      )}
      {mine && <EditVideoDialog video={video} open={editing} onClose={() => setEditing(false)} onSaved={(v) => setDetails((m) => ({ ...m, [video._id]: { ...m[video._id], ...v, author: m[video._id].author, updatedAt: Date.now() } }))} />}
    </div>
  );
}
