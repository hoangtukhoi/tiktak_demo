import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Clock, EyeOff, Flag, Heart, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import Avatar from '../common/Avatar';
import RichText from '../common/RichText';
import Menu from '../common/Menu';
import { getReplies, likeComment } from '../../api/video.api';
import { formatCount, timeAgo } from '../../utils/format';

/** Nhãn cho bình luận chưa hiện công khai — chỉ người viết nhìn thấy */
export function ModerationBadge({ status }) {
  if (status === 'pending') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-surface-2 px-1.5 py-0.5 text-2xs font-semibold text-fg-muted" title="Chỉ bạn thấy bình luận này cho tới khi được duyệt">
        <Clock size={11} /> Đang chờ duyệt
      </span>
    );
  }
  if (status === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-danger/10 px-1.5 py-0.5 text-2xs font-semibold text-danger" title="Bình luận vi phạm tiêu chuẩn cộng đồng nên chỉ bạn nhìn thấy">
        <EyeOff size={11} /> Đã bị ẩn
      </span>
    );
  }
  return null;
}

/**
 * canDelete(comment) -> bool ; onDelete(comment, { isReply }) -> Promise<bool đã xoá>
 * canReport(comment) -> bool ; onReport(comment): mở hộp thoại báo cáo
 * isMine(comment) -> bool ; onEdit(comment, text) -> Promise<bình luận đã sửa | null>
 * Trả lời một câu trả lời: server xếp nó dưới bình luận gốc (luồng chỉ 2 tầng)
 */
export default function CommentItem({ comment: initial, canDelete, onDelete, canReport, onReport, isMine, onEdit, onReply, requireAuth, depth = 0, onRemoved }) {
  const [edited, setEdited] = useState(null); // bản sửa mới nhất — đè lên dữ liệu gốc
  const comment = edited ? { ...initial, ...edited } : initial;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [liked, setLiked] = useState(comment.isLiked);
  const [count, setCount] = useState(comment.likeCount);
  const [replies, setReplies] = useState(null);
  const hidden = comment.moderationStatus !== 'approved';

  // Có trả lời mới (replyCount tăng) khi danh sách đang mở -> tải lại
  useEffect(() => { if (replies) getReplies(comment._id).then(setReplies).catch(() => {}); }, [comment.replyCount]); // eslint-disable-line react-hooks/exhaustive-deps

  const like = async () => {
    if (!requireAuth('Đăng nhập để thích bình luận')) return;
    setLiked((l) => !l); setCount((c) => c + (liked ? -1 : 1));
    try { const r = await likeComment(comment._id); if (r && typeof r.isLiked === 'boolean') { setLiked(r.isLiked); setCount(r.likeCount ?? count); } }
    catch { setLiked(liked); setCount(comment.likeCount); }
  };

  const remove = async () => {
    const ok = await onDelete(comment, { isReply: depth > 0 });
    if (ok && depth) onRemoved?.(comment);
  };

  const startEdit = () => { setDraft(comment.text); setEditing(true); };
  const save = async () => {
    const text = draft.trim();
    if (!text || saving) return;
    if (text === comment.text) { setEditing(false); return; }
    setSaving(true);
    const c = await onEdit(comment, text);
    setSaving(false);
    if (c) { setEdited({ text: c.text, mentions: c.mentions, editedAt: c.editedAt, moderationStatus: c.moderationStatus }); setEditing(false); }
  };

  const mine = isMine?.(comment);
  // Của mình: sửa + xoá. Của người khác: báo cáo (chủ video / quản trị vẫn được xoá)
  const menu = [
    mine && { label: 'Sửa', icon: Pencil, onClick: startEdit },
    !mine && !hidden && canReport?.(comment) && { label: 'Báo cáo', icon: Flag, onClick: () => onReport(comment) },
    canDelete?.(comment) && { label: 'Xoá', icon: Trash2, onClick: remove, danger: true },
  ].filter(Boolean);

  const size = depth ? 28 : 36;
  return (
    <motion.li layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className={`group flex gap-3 py-3 ${hidden ? 'opacity-75' : ''}`}>
      <Link to={`/profile/${comment.user.username}`}><Avatar user={comment.user} size={size} /></Link>
      <div className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <Link to={`/profile/${comment.user.username}`} className="text-sm font-semibold text-fg-muted hover:text-fg">{comment.user.username}</Link>
          <ModerationBadge status={comment.moderationStatus} />
          {menu.length > 0 && !editing && (
            <span className="ml-auto">
              <Menu
                items={menu}
                trigger={({ open, toggle }) => (
                  <button onClick={toggle} aria-label="Tuỳ chọn bình luận" aria-expanded={open}
                    className={`-my-1 grid h-7 w-7 place-items-center rounded-full text-fg-subtle transition hover:bg-surface-2 hover:text-fg ${open ? 'bg-surface-2 text-fg' : ''}`}>
                    <MoreHorizontal size={17} />
                  </button>
                )}
              />
            </span>
          )}
        </span>
        {editing ? (
          <div className="mt-1">
            <textarea
              value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} rows={2} autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
                if (e.key === 'Escape') setEditing(false);
              }}
              className="input !h-auto min-h-[60px] w-full resize-y !py-2 text-base"
            />
            <div className="mt-1.5 flex items-center justify-end gap-2 text-xs">
              <span className="mr-auto tabular text-fg-subtle">{draft.length}/500</span>
              <button onClick={() => setEditing(false)} className="rounded-full px-3 py-1.5 font-semibold text-fg-muted hover:bg-surface-2 hover:text-fg">Huỷ</button>
              <button onClick={save} disabled={!draft.trim() || saving} className="btn-primary !h-auto !rounded-full !px-4 !py-1.5 !text-xs disabled:opacity-50">{saving ? 'Đang lưu…' : 'Lưu'}</button>
            </div>
          </div>
        ) : (
          <p className="whitespace-pre-wrap break-words text-base leading-snug"><RichText text={comment.text} mentions={comment.mentions} /></p>
        )}
        <div className="mt-1 flex items-center gap-4 text-xs text-fg-muted">
          <span>{timeAgo(comment.createdAt)}{comment.editedAt && <span title={`Đã sửa ${timeAgo(comment.editedAt)}`}> · đã sửa</span>}</span>
          {!hidden && !editing && <button onClick={() => onReply(comment)} className="font-semibold hover:text-fg">Trả lời</button>}
        </div>
        {!depth && comment.replyCount > 0 && !replies && (
          <button onClick={() => getReplies(comment._id).then(setReplies).catch(() => setReplies([]))} className="mt-2 flex items-center gap-2 text-xs font-semibold text-fg-muted hover:text-fg">
            <span className="h-px w-6 bg-line" /> Xem {comment.replyCount} câu trả lời
          </button>
        )}
        {replies?.length > 0 && (
          <ul>
            {replies.map((r) => (
              <CommentItem key={r._id} comment={r} canDelete={canDelete} onDelete={onDelete} canReport={canReport} onReport={onReport} isMine={isMine} onEdit={onEdit} onReply={onReply} requireAuth={requireAuth} depth={1}
                onRemoved={(x) => setReplies((rs) => rs.filter((y) => y._id !== x._id))} />
            ))}
          </ul>
        )}
      </div>
      {!hidden && (
        <button onClick={like} aria-label="Thích bình luận" aria-pressed={liked}
          className={`flex w-8 flex-col items-center gap-0.5 pt-1 ${liked ? 'text-[#FF3B4E]' : 'text-fg-subtle hover:text-fg'}`}>
          <Heart size={17} fill={liked ? 'currentColor' : 'none'} strokeWidth={liked ? 0 : 1.75} />
          <span className="tabular text-2xs">{formatCount(Math.max(0, count))}</span>
        </button>
      )}
    </motion.li>
  );
}
