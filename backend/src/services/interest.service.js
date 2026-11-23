/**
 * Hồ sơ sở thích (UserInterest cho tài khoản, GuestInterest cho khách) — học từ tương tác để
 * cá nhân hoá feed "Dành cho bạn".
 *
 * Mỗi tương tác cộng/trừ điểm cho các hashtag của video và cho tác giả:
 *   xem hết +3 · xem ≥ 50% +1 · lướt qua < 2s −1 · thích +2 · lưu +4 · chia sẻ +5 · bình luận +3
 *   "Không quan tâm" −5 · theo dõi tác giả +5 (chỉ tác giả)
 *   tìm từ khoá trùng hashtag +2 · bấm vào video từ kết quả tìm kiếm +3 (tác giả +1)
 * - Điểm cũ giảm dần: × 0.98 mỗi ngày → sở thích mới dần thay sở thích cũ.
 * - Hồ sơ mới (< 20 tín hiệu) học nhanh gấp đôi → sau 10–15 video feed đã khác rõ.
 * - Hashtag chung chung (#fyp, #xuhuong...) không mang thông tin chủ đề → bỏ qua.
 *
 * "owner" (chủ hồ sơ) là userId (ObjectId / string) hoặc { guestId } với khách.
 */
const mongoose = require('mongoose');
const UserInterest = require('../models/UserInterest');
const GuestInterest = require('../models/GuestInterest');
const { getTopic } = require('../utils/topics');

const GENERIC_TAGS = new Set([
  'fyp', 'foryou', 'foryoupage', 'fy', 'xuhuong', 'trending', 'trend', 'viral', 'tiktak', 'tiktok', 'tiktakbot', 'video',
]);

// search: từ khoá trùng hashtag · searchClick: bấm vào video từ trang kết quả tìm kiếm
const TAG_WEIGHTS = {
  complete: 3, half: 1, skip: -1, like: 2, unlike: -2, save: 4, unsave: -4, share: 5, comment: 3, notInterested: -5,
  search: 2, searchClick: 3,
};
const CREATOR_WEIGHTS = {
  complete: 1, half: 0.3, skip: -0.5, like: 1, unlike: -1, save: 2, unsave: -2, share: 2, comment: 2,
  follow: 5, unfollow: -5, notInterested: -3, searchClick: 1,
};

const DAILY_DECAY = 0.98;
const WARMUP_EVENTS = 20;
const WARMUP_BOOST = 2;
const MAX_TAGS = 150;
const MAX_CREATORS = 100;
const MAX_TAGS_PER_VIDEO = 8;
const MAX_HIDDEN = 300;
const TOPIC_SEED_SCORE = 5; // điểm cộng sẵn cho mỗi hashtag của chủ đề được chọn ở màn hình chào
const DAY_MS = 864e5;

// ─── Hàm thuần ──────────────────────────────────────────────────────────────

/** Hashtag mang thông tin chủ đề của video (bỏ tag chung chung, chuẩn hoá làm khoá MongoDB an toàn) */
function topicTags(hashtags) {
  const out = [];
  for (const raw of hashtags || []) {
    const t = String(raw).toLowerCase().replace(/^#/, '').replace(/[.$]/g, '_').trim().slice(0, 50);
    if (t && !GENERIC_TAGS.has(t) && !out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_TAGS_PER_VIDEO);
}

function emptyProfile(now = new Date()) {
  return { tags: {}, creators: {}, hidden: [], eventCount: 0, decayedAt: now, onboardedAt: null };
}

/** Nhân toàn bộ điểm với hệ số suy giảm theo số ngày từ lần tính trước */
function decay(profile, now = new Date()) {
  const days = (now - new Date(profile.decayedAt || now)) / DAY_MS;
  if (days > 0.01) {
    const f = DAILY_DECAY ** days;
    for (const map of [profile.tags, profile.creators]) {
      for (const k of Object.keys(map)) map[k] *= f;
    }
  }
  profile.decayedAt = now;
  return profile;
}

/** Giữ `max` mục có |điểm| lớn nhất, bỏ mục gần 0 */
function prune(map, max) {
  const entries = Object.entries(map).filter(([, v]) => Math.abs(v) >= 0.05);
  entries.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  return Object.fromEntries(entries.slice(0, max).map(([k, v]) => [k, Math.round(v * 1000) / 1000]));
}

/**
 * Áp 1 tín hiệu vào hồ sơ (hàm thuần — dùng chung cho request và script dựng lại hồ sơ).
 * @param {object} profile  { tags, creators, eventCount, decayedAt } — bị sửa trực tiếp
 * @param {{ hashtags?: string[], userId?: any }} video  userId = tác giả (ObjectId hoặc đã populate)
 * @param {string} action   complete | half | skip | like | unlike | save | unsave | share | comment
 *                          | notInterested | follow | unfollow
 * @returns {boolean} có thay đổi hay không
 */
function applySignal(profile, video, action, now = new Date()) {
  const tagDelta = TAG_WEIGHTS[action] || 0;
  const creatorDelta = CREATOR_WEIGHTS[action] || 0;
  if (!tagDelta && !creatorDelta) return false;
  decay(profile, now);
  const boost = profile.eventCount < WARMUP_EVENTS ? WARMUP_BOOST : 1;
  if (tagDelta) {
    for (const t of topicTags(video?.hashtags)) profile.tags[t] = (profile.tags[t] || 0) + tagDelta * boost;
  }
  const creatorId = video?.userId?._id || video?.userId;
  if (creatorDelta && creatorId) {
    const k = String(creatorId);
    profile.creators[k] = (profile.creators[k] || 0) + creatorDelta * boost;
  }
  profile.tags = prune(profile.tags, MAX_TAGS);
  profile.creators = prune(profile.creators, MAX_CREATORS);
  profile.eventCount += 1;
  return true;
}

/** Loại tín hiệu từ 1 lượt xem */
function viewAction({ watchedRatio = 0, watchTimeMs = 0, completed = false }) {
  if (completed) return 'complete';
  if (watchedRatio >= 0.5) return 'half';
  if (watchTimeMs < 2000 && watchedRatio < 0.25) return 'skip';
  return null;
}

// ─── Đọc / ghi theo chủ hồ sơ ───────────────────────────────────────────────

const isGuest = (owner) => Boolean(owner && typeof owner === 'object' && !(owner instanceof mongoose.Types.ObjectId) && owner.guestId);
const modelOf = (owner) => (isGuest(owner) ? GuestInterest : UserInterest);
const filterOf = (owner) => (isGuest(owner) ? { guestId: owner.guestId } : { userId: owner });
/** userId của chủ hồ sơ (khách → null) — để bỏ qua tương tác với video của chính mình */
const ownerUserId = (owner) => (owner && !isGuest(owner) ? String(owner) : null);

/** Hồ sơ hiện tại (đã tính suy giảm tới bây giờ); chưa có → hồ sơ rỗng; không có chủ → null */
async function getProfile(owner, now = new Date()) {
  if (!owner) return null;
  const doc = await modelOf(owner).findOne(filterOf(owner)).lean();
  if (!doc) return emptyProfile(now);
  return decay(
    {
      tags: { ...doc.tags },
      creators: { ...doc.creators },
      hidden: (doc.hidden || []).map(String),
      eventCount: doc.eventCount || 0,
      decayedAt: doc.decayedAt,
      onboardedAt: doc.onboardedAt || null,
    },
    now
  );
}

async function saveProfile(owner, profile) {
  const set = {
    tags: profile.tags,
    creators: profile.creators,
    hidden: (profile.hidden || []).slice(0, MAX_HIDDEN),
    eventCount: profile.eventCount,
    decayedAt: profile.decayedAt,
    onboardedAt: profile.onboardedAt || null,
  };
  if (isGuest(owner)) set.expiresAt = new Date(Date.now() + GuestInterest.GUEST_TTL_DAYS * DAY_MS);
  await modelOf(owner).updateOne(filterOf(owner), { $set: set }, { upsert: true });
}

/**
 * Ghi 1 tín hiệu. Không bao giờ ném lỗi (lỗi chỉ ghi log) để không làm hỏng thao tác chính
 * (thích, lưu, xem...). Bỏ qua tương tác với video của chính mình.
 */
async function recordSignal(owner, video, action) {
  try {
    if (!owner || !video) return;
    const creatorId = video.userId?._id || video.userId;
    const me = ownerUserId(owner);
    if (creatorId && me && String(creatorId) === me) return;
    const profile = await getProfile(owner);
    if (!applySignal(profile, video, action)) return;
    await saveProfile(owner, profile);
  } catch (err) {
    console.warn('[interest] Ghi tín hiệu lỗi:', err.message);
  }
}

/** "Không quan tâm": trừ điểm chủ đề + tác giả, ẩn hẳn video này khỏi feed */
async function markNotInterested(owner, video) {
  const profile = await getProfile(owner);
  applySignal(profile, video, 'notInterested');
  const id = String(video._id);
  profile.hidden = [id, ...profile.hidden.filter((x) => x !== id)].slice(0, MAX_HIDDEN);
  await saveProfile(owner, profile);
}

/**
 * Màn hình chào: cộng sẵn điểm cho hashtag của các chủ đề được chọn (mảng rỗng = bỏ qua).
 * Đánh dấu đã hỏi để không hiện lại. Trả về các chủ đề hợp lệ đã lưu.
 */
async function chooseTopics(owner, topicKeys = []) {
  const topics = [...new Set(topicKeys.map(String))].map(getTopic).filter(Boolean).slice(0, 10);
  const profile = await getProfile(owner);
  for (const t of topics) {
    for (const tag of t.tags) profile.tags[tag] = (profile.tags[tag] || 0) + TOPIC_SEED_SCORE;
  }
  profile.tags = prune(profile.tags, MAX_TAGS);
  profile.onboardedAt = new Date();
  await saveProfile(owner, profile);
  return topics.map((t) => t.key);
}

/** Có nên hỏi sở thích không: chưa từng chọn / bỏ qua, và chưa có mấy tương tác */
async function shouldAskTopics(owner) {
  if (!owner) return false;
  const p = await getProfile(owner);
  return !p.onboardedAt && p.eventCount < 3;
}

/**
 * Khách đăng nhập / đăng ký → gộp hồ sơ khách vào tài khoản rồi xoá hồ sơ khách.
 * Không ném lỗi (đăng nhập vẫn thành công nếu gộp lỗi).
 */
async function mergeGuest(guestId, userId) {
  try {
    if (!guestId || !userId) return;
    const guest = await getProfile({ guestId });
    if (!guest.eventCount && !guest.onboardedAt) return;
    const user = await getProfile(userId);
    const add = (a, b) => {
      for (const [k, v] of Object.entries(b)) a[k] = (a[k] || 0) + v;
      return a;
    };
    user.tags = prune(add(user.tags, guest.tags), MAX_TAGS);
    // Khách tự xem video của chính tài khoản này (trước khi đăng nhập) thì bỏ
    delete guest.creators[String(userId)];
    user.creators = prune(add(user.creators, guest.creators), MAX_CREATORS);
    user.hidden = [...new Set([...guest.hidden, ...user.hidden])].slice(0, MAX_HIDDEN);
    user.eventCount += guest.eventCount;
    user.onboardedAt = user.onboardedAt || guest.onboardedAt;
    await saveProfile(userId, user);
    await GuestInterest.deleteOne({ guestId });
  } catch (err) {
    console.warn('[interest] Gộp hồ sơ khách lỗi:', err.message);
  }
}

module.exports = {
  GENERIC_TAGS,
  TAG_WEIGHTS,
  CREATOR_WEIGHTS,
  WARMUP_EVENTS,
  TOPIC_SEED_SCORE,
  topicTags,
  emptyProfile,
  applySignal,
  viewAction,
  getProfile,
  recordSignal,
  markNotInterested,
  chooseTopics,
  shouldAskTopics,
  mergeGuest,
};
