/**
 * Comment Controller
 * Handles all comment-related HTTP operations: listing, creating, deleting, replying, and liking comments.
 */

const mongoose = require('mongoose');
const videoAccess = require('../utils/videoAccess');
const Comment = require('../models/Comment');
const Video = require('../models/Video');
const Like = require('../models/Like');
const commentService = require('../services/comment.service');
const moderationService = require('../services/commentModeration.service');
const { resolveMentions } = require('../utils/mentions');
const privacyService = require('../services/privacy.service');
const interest = require('../services/interest.service');
const { success, error, paginated } = require('../utils/apiResponse');

const MAX_COMMENT_LENGTH = 500;
const AUTHOR_FIELDS = 'username displayName avatarUrl isVerified';

/**
 * Bình luận nào người xem được thấy: bình luận công khai + bình luận của chính mình
 * (kể cả đang chờ duyệt / bị ẩn, để tác giả biết trạng thái).
 */
const visibleTo = (user) =>
  user ? { $or: [Comment.PUBLIC_FILTER, { userId: user._id }] } : Comment.PUBLIC_FILTER;

/**
 * Chỉ đọc được bình luận của video mà mình xem được
 * (video riêng tư / bạn bè / bản nháp / hẹn giờ / đã gỡ → như không tồn tại).
 */
async function canReadVideoComments(videoId, user) {
  const video = await Video.findById(videoId)
    .select('userId status visibility isPrivate isDraft scheduledAt moderationStatus moderationHold authorBanned')
    .lean();
  return videoAccess.canView(video, user?._id, user?.role);
}

/**
 * GET /comments/video/:videoId
 * Returns top-level comments (parentId = null) for a video using cursor-based pagination.
 * Populates author info and adds `isLiked` field when the requester is authenticated.
 */
exports.getComments = async (req, res) => {
  try {
    const { videoId } = req.params;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const { cursor } = req.query;

    if (!mongoose.Types.ObjectId.isValid(videoId)) {
      return error(res, 'Invalid videoId', 400);
    }
    if (!(await canReadVideoComments(videoId, req.user))) return error(res, 'Video not found', 404);

    // Build cursor query — fetch comments older than the cursor _id
    const query = {
      videoId,
      parentId: null,
      isDeleted: false,
      ...visibleTo(req.user),
    };
    const blocked = await privacyService.blockedIdSet(req.user?._id);
    if (blocked.size) query.userId = { $nin: [...blocked].map((id) => new mongoose.Types.ObjectId(id)) };
    if (cursor && mongoose.Types.ObjectId.isValid(cursor)) {
      query._id = { $lt: new mongoose.Types.ObjectId(cursor) };
    }

    const comments = await Comment.find(query)
      .sort({ _id: -1 })
      .limit(limit + 1) // fetch one extra to detect if there's a next page
      .populate('userId', AUTHOR_FIELDS)
      .lean();

    // Determine pagination metadata
    const hasMore = comments.length > limit;
    if (hasMore) comments.pop(); // remove the extra document

    // Attach isLiked flag for authenticated users
    if (req.user && comments.length > 0) {
      const commentIds = comments.map((c) => c._id);
      const likes = await Like.find({
        userId: req.user._id,
        targetId: { $in: commentIds },
        targetType: 'comment',
      }).select('targetId').lean();

      const likedSet = new Set(likes.map((l) => l.targetId.toString()));
      comments.forEach((c) => {
        c.isLiked = likedSet.has(c._id.toString());
      });
    } else {
      comments.forEach((c) => {
        c.isLiked = false;
      });
    }

    const nextCursor = hasMore ? comments[comments.length - 1]._id : null;

    return paginated(res, comments, { nextCursor, hasMore, limit });
  } catch (err) {
    console.error('[getComments]', err);
    return error(res, 'Failed to fetch comments', 500);
  }
};

/**
 * GET /comments/:id/replies
 * Returns paginated replies (children) for a given comment using cursor-based pagination.
 * Populates author info.
 */
exports.getReplies = async (req, res) => {
  try {
    const { id } = req.params;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const { cursor } = req.query;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return error(res, 'Invalid comment id', 400);
    }
    const parent = await Comment.findById(id).select('videoId').lean();
    if (!parent || !(await canReadVideoComments(parent.videoId, req.user))) return error(res, 'Comment not found', 404);

    const query = { parentId: id, isDeleted: false, ...visibleTo(req.user) };
    const blocked = await privacyService.blockedIdSet(req.user?._id);
    if (blocked.size) query.userId = { $nin: [...blocked].map((uid) => new mongoose.Types.ObjectId(uid)) };
    if (cursor && mongoose.Types.ObjectId.isValid(cursor)) {
      query._id = { $lt: new mongoose.Types.ObjectId(cursor) };
    }

    const replies = await Comment.find(query)
      .sort({ _id: -1 })
      .limit(limit + 1)
      .populate('userId', AUTHOR_FIELDS)
      .lean();

    const hasMore = replies.length > limit;
    if (hasMore) replies.pop();

    // Attach isLiked for authenticated users
    if (req.user && replies.length > 0) {
      const replyIds = replies.map((r) => r._id);
      const likes = await Like.find({
        userId: req.user._id,
        targetId: { $in: replyIds },
        targetType: 'comment',
      }).select('targetId').lean();

      const likedSet = new Set(likes.map((l) => l.targetId.toString()));
      replies.forEach((r) => {
        r.isLiked = likedSet.has(r._id.toString());
      });
    } else {
      replies.forEach((r) => {
        r.isLiked = false;
      });
    }

    const nextCursor = hasMore ? replies[replies.length - 1]._id : null;

    return paginated(res, replies, { nextCursor, hasMore, limit });
  } catch (err) {
    console.error('[getReplies]', err);
    return error(res, 'Failed to fetch replies', 500);
  }
};

/**
 * POST /comments
 * Creates a new comment or reply.
 * Body: { videoId, content, parentId? }
 *
 * Side effects:
 *  - Increments video.commentCount
 *  - If reply, increments parent.replyCount
 *  - Sends new_comment notification to video owner
 *  - Sends mention notification to parent comment author (if this is a reply)
 */
exports.createComment = async (req, res) => {
  try {
    const { videoId, parentId } = req.body || {};
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';

    if (!videoId || !content) {
      return error(res, 'videoId and content are required', 400);
    }
    if (content.length > MAX_COMMENT_LENGTH) {
      return error(res, `Bình luận tối đa ${MAX_COMMENT_LENGTH} ký tự`, 400);
    }
    if (!mongoose.Types.ObjectId.isValid(videoId)) {
      return error(res, 'Invalid videoId', 400);
    }

    // Video phải tồn tại và người bình luận được phép xem nó
    // (video riêng tư / đã xoá / chưa xử lý xong / bị gỡ → 404 với người ngoài)
    const video = await Video.findById(videoId);
    if (!video) return error(res, 'Video not found', 404);
    const isOwner = String(video.userId) === String(req.user._id);
    const isStaff = ['admin', 'moderator'].includes(req.user.role);
    // Bản nháp / hẹn giờ chưa tới / video bạn bè (khi không phải bạn bè) → 404 với người ngoài
    if (!isOwner && !isStaff && !(await videoAccess.canView(video, req.user._id, req.user.role))) {
      return error(res, 'Video not found', 404);
    }
    if (video.status === 'deleted') return error(res, 'Video not found', 404);
    if (!video.allowComment) return error(res, 'Comments are disabled for this video', 403);
    // Cài đặt "Ai được bình luận video của tôi" + chặn
    const policy = await privacyService.commentPolicy(req.user, video.userId);
    if (!policy.allowed) return error(res, policy.reason, 403);

    // Validate parent comment if this is a reply
    let parentComment = null;
    if (parentId) {
      if (!mongoose.Types.ObjectId.isValid(parentId)) {
        return error(res, 'Invalid parentId', 400);
      }
      // Không trả lời được bình luận đang chờ duyệt / bị ẩn của người khác
      parentComment = await Comment.findOne({ _id: parentId, isDeleted: false, ...visibleTo(req.user) });
      if (!parentComment) return error(res, 'Parent comment not found', 404);
      // Không cho trả lời bình luận của video khác
      if (String(parentComment.videoId) !== String(video._id)) {
        return error(res, 'Parent comment belongs to another video', 400);
      }
    }
    // Trả lời một câu trả lời → vẫn xếp dưới bình luận gốc, nhưng nhớ đang trả lời ai (thông báo cho người đó)
    const rootId = parentComment ? parentComment.parentId || parentComment._id : null;

    // Kiểm duyệt tự động + tìm người được tag (chạy song song)
    const [verdict, mentions] = await Promise.all([
      moderationService.moderate(content),
      resolveMentions(content, { excludeIds: [req.user._id] }),
    ]);

    const comment = await Comment.create({
      videoId,
      userId: req.user._id,
      content,
      parentId: rootId,
      replyToId: parentComment ? parentComment._id : null,
      mentions,
      moderationStatus: verdict.status,
      moderation: { score: verdict.score, label: verdict.label, source: verdict.source },
    });
    // Bình luận bị ẩn ngay (độc hại) thì không tính là quan tâm tới chủ đề
    if (verdict.status !== 'rejected') await interest.recordSignal(req.user._id, video, 'comment');

    // Chỉ bình luận được hiện công khai mới tăng bộ đếm và gửi thông báo.
    // Bình luận chờ duyệt sẽ làm việc này khi admin duyệt (admin.controller.approveComment).
    if (verdict.status === 'approved') {
      await commentService.publish(comment, {
        video,
        actor: req.user,
        parentComment: parentComment ? parentComment.toObject() : null,
      });
    }

    // Populate author info before returning
    await comment.populate('userId', AUTHOR_FIELDS);

    const message = {
      approved: 'Comment created',
      pending: 'Bình luận đang chờ kiểm duyệt',
      rejected: 'Bình luận đã bị ẩn vì có thể vi phạm tiêu chuẩn cộng đồng',
    }[verdict.status];
    return success(res, comment, 201, message);
  } catch (err) {
    console.error('[createComment]', err);
    return error(res, 'Failed to create comment', 500);
  }
};

/**
 * DELETE /comments/:id
 * Soft-deletes a comment by setting isDeleted = true.
 * Only the comment author may delete their own comment.
 * Decrements video.commentCount (top-level) or parent.replyCount (reply).
 */
exports.deleteComment = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return error(res, 'Invalid comment id', 400);
    }

    const comment = await Comment.findOne({ _id: id, isDeleted: false });
    if (!comment) return error(res, 'Comment not found', 404);

    // Tác giả, chủ video hoặc admin/moderator mới được xoá
    const isAuthor = comment.userId.toString() === req.user._id.toString();
    const isStaff = ['admin', 'moderator'].includes(req.user.role);
    let isVideoOwner = false;
    if (!isAuthor && !isStaff) {
      isVideoOwner = Boolean(await Video.exists({ _id: comment.videoId, userId: req.user._id }));
    }
    if (!isAuthor && !isStaff && !isVideoOwner) {
      return error(res, 'Forbidden', 403);
    }

    // Soft delete nguyên tử: 2 request xoá cùng lúc thì chỉ 1 request được giảm bộ đếm
    const { modifiedCount } = await Comment.updateOne({ _id: id, isDeleted: false }, { isDeleted: true });
    if (!modifiedCount) return error(res, 'Comment not found', 404);

    // Lúc hiện công khai, cả comment gốc lẫn reply đều +1 commentCount của video,
    // nên lúc xoá cũng -1 (không cho xuống âm). Bình luận chờ duyệt / bị ẩn chưa từng được đếm.
    if (commentService.isPublicStatus(comment.moderationStatus)) {
      await commentService.applyCounters(comment, -1);
    }

    return success(res, null, 200, 'Comment deleted');
  } catch (err) {
    console.error('[deleteComment]', err);
    return error(res, 'Failed to delete comment', 500);
  }
};

/**
 * PATCH /comments/:id   Body: { content }
 * Chỉ người viết sửa được. Nội dung mới được kiểm duyệt lại như lúc đăng:
 *  - đang công khai mà nội dung mới bị chặn → ẩn / chờ duyệt (trừ bộ đếm)
 *  - đang chờ duyệt / bị model ẩn mà nội dung mới sạch → hiện lại (cộng bộ đếm)
 * Bình luận đã bị người kiểm duyệt ẩn thì không sửa được (tránh lách quyết định của người duyệt).
 * Không gửi lại thông báo cho người được tag.
 */
exports.updateComment = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return error(res, 'Invalid comment id', 400);
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (!content) return error(res, 'Nội dung không được để trống', 400);
    if (content.length > MAX_COMMENT_LENGTH) return error(res, `Bình luận tối đa ${MAX_COMMENT_LENGTH} ký tự`, 400);

    const before = await Comment.findOne({ _id: id, isDeleted: false }).lean();
    if (!before) return error(res, 'Comment not found', 404);
    if (String(before.userId) !== String(req.user._id)) return error(res, 'Bạn chỉ sửa được bình luận của mình', 403);
    if (before.moderationStatus === 'rejected' && before.moderation?.reviewedBy) {
      return error(res, 'Bình luận đã bị người kiểm duyệt ẩn nên không sửa được', 409);
    }
    if (content === before.content) {
      const same = await Comment.findById(id).populate('userId', AUTHOR_FIELDS);
      return success(res, same, 200, 'Không có thay đổi');
    }

    const [verdict, mentions] = await Promise.all([
      moderationService.moderate(content),
      resolveMentions(content, { excludeIds: [req.user._id] }),
    ]);
    const { status } = verdict;

    // Cập nhật có điều kiện: tránh đổi bộ đếm 2 lần khi admin duyệt đúng lúc này
    const updated = await Comment.findOneAndUpdate(
      { _id: id, isDeleted: false, moderationStatus: before.moderationStatus },
      {
        $set: {
          content,
          mentions,
          editedAt: new Date(),
          moderationStatus: status,
          moderation: { score: verdict.score, label: verdict.label, source: verdict.source, reviewedBy: null, reviewedAt: null },
        },
      },
      { new: true }
    );
    if (!updated) return error(res, 'Bình luận vừa được thay đổi, tải lại rồi thử lại', 409);

    const wasPublic = commentService.isPublicStatus(before.moderationStatus);
    const nowPublic = commentService.isPublicStatus(status);
    if (wasPublic && !nowPublic) await commentService.applyCounters(updated, -1);
    else if (!wasPublic && nowPublic) await commentService.applyCounters(updated, +1);

    await updated.populate('userId', AUTHOR_FIELDS);
    const message = {
      approved: 'Đã sửa bình luận',
      pending: 'Bình luận đã sửa đang chờ kiểm duyệt',
      rejected: 'Bình luận đã sửa bị ẩn vì có thể vi phạm tiêu chuẩn cộng đồng',
    }[status];
    return success(res, updated, 200, message);
  } catch (err) {
    console.error('[updateComment]', err);
    return error(res, 'Failed to update comment', 500);
  }
};

/**
 * POST /comments/:id/like
 * Toggles a like on a comment.
 * - If the user has already liked it, removes the like and decrements likeCount.
 * - If not, creates a like and increments likeCount.
 */
exports.likeComment = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return error(res, 'Invalid comment id', 400);
    }

    const comment = await Comment.findOne({ _id: id, isDeleted: false, ...Comment.PUBLIC_FILTER });
    if (!comment) return error(res, 'Comment not found', 404);

    // Check if the user already liked this comment
    const existingLike = await Like.findOne({
      userId: req.user._id,
      targetId: id,
      targetType: 'comment',
    });

    if (existingLike) {
      // Unlike: remove the like document and decrement counter
      await existingLike.deleteOne();
      await Comment.updateOne({ _id: id, likeCount: { $gt: 0 } }, { $inc: { likeCount: -1 } });
      return success(res, { liked: false }, 200, 'Comment unliked');
    }

    // Like: create the like document and increment counter
    await Like.create({
      userId: req.user._id,
      targetId: id,
      targetType: 'comment',
    });
    await Comment.findByIdAndUpdate(id, { $inc: { likeCount: 1 } });

    return success(res, { liked: true }, 200, 'Comment liked');
  } catch (err) {
    // Handle race-condition duplicate key errors gracefully
    if (err.code === 11000) {
      return success(res, { liked: true }, 200, 'Comment already liked');
    }
    console.error('[likeComment]', err);
    return error(res, 'Failed to toggle like', 500);
  }
};

/**
 * POST /comments/:id/report — báo cáo bình luận vi phạm.
 * Body: { reason, note? }. Mỗi người 1 lần / bình luận; không báo cáo bình luận của chính mình.
 */
exports.reportComment = async (req, res) => {
  try {
    const ContentReport = require('../models/ContentReport');
    const { id } = req.params;
    const { reason, note } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(id)) return error(res, 'Invalid comment id', 400);
    if (!ContentReport.CONTENT_REPORT_REASONS.includes(reason)) return error(res, 'Lý do báo cáo không hợp lệ', 400);
    if (note !== undefined && note !== null && typeof note !== 'string') return error(res, 'note phải là chuỗi', 400);
    if (typeof note === 'string' && note.trim().length > 300) return error(res, 'Mô tả tối đa 300 ký tự', 400);

    // Chỉ báo cáo được bình luận đang hiện công khai trên video mình xem được
    const comment = await Comment.findOne({ _id: id, isDeleted: false, ...Comment.PUBLIC_FILTER }).select('userId videoId').lean();
    if (!comment || !(await canReadVideoComments(comment.videoId, req.user))) return error(res, 'Comment not found', 404);
    if (String(comment.userId) === String(req.user._id)) return error(res, 'Không thể báo cáo bình luận của chính bạn', 400);

    try {
      await ContentReport.create({
        targetType: 'comment',
        targetId: comment._id,
        targetUserId: comment.userId,
        videoId: comment.videoId,
        reporterId: req.user._id,
        reason,
        note: (note || '').trim(),
      });
    } catch (err) {
      if (err.code === 11000) return error(res, 'Bạn đã báo cáo bình luận này rồi', 409);
      throw err;
    }
    return success(res, null, 201, 'Report submitted');
  } catch (err) {
    console.error('[reportComment]', err);
    return error(res, 'Failed to report comment', 500);
  }
};
