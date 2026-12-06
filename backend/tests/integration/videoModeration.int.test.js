/** Kiểm duyệt video tự động: worker áp kết quả quét, quyền xem, admin duyệt lại */
jest.mock('../../src/services/videoModeration.service', () => ({ moderateVideo: jest.fn() }));
// Không có ffmpeg → worker bỏ qua bước nén, test chạy nhanh và không cần file thật
jest.mock('fluent-ffmpeg', () => ({ getAvailableFormats: (cb) => cb(new Error('no ffmpeg')) }));

const request = require('supertest');
const app = require('../../src/app');
const Video = require('../../src/models/Video');
const User = require('../../src/models/User');
const AudioTrack = require('../../src/models/AudioTrack');
const Notification = require('../../src/models/Notification');
const storage = require('../../src/services/storage.service');
const { transcodeQueue } = require('../../src/jobs/queue');
const { moderateVideo } = require('../../src/services/videoModeration.service');
const { processTranscodeJob } = require('../../src/jobs/transcodeVideo.job');
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

let owner; let other; let admin; let tagged; let video;
const URL = 'https://cdn.test/videos/a.mp4';

beforeEach(async () => {
  jest.clearAllMocks();
  [owner, other, admin, tagged] = [await createUser(), await createUser(), await createUser({ role: 'admin' }), await createUser()];
  video = await createVideo(owner.user, {
    status: 'processing', moderationStatus: 'pending', originalUrl: URL, hlsUrl: URL, dubLangs: ['en'],
    mentions: [{ userId: tagged.user._id, username: tagged.user.username }],
  });
});

const run = async (status, extra = {}) => {
  moderateVideo.mockResolvedValue({ status, score: 0.9, reason: status === 'approved' ? null : 'lý do', source: 'model', ...extra });
  await processTranscodeJob({ id: 'j1', data: { videoId: String(video._id), sourceKey: 'a.mp4' }, updateProgress: jest.fn() });
  return Video.findById(video._id).lean();
};
const view = async (u) => (await request(app).get(`/api/videos/${video._id}`).set(u.auth)).status;
const profile = async (u) => (await request(app).get(`/api/users/${owner.user._id}/videos`).set(u.auth)).body.data;
const contexts = async (u) => (await Notification.find({ userId: u.user._id }).sort('_id').lean()).map((n) => n.payload.context || n.type);
const approve = () => request(app).post(`/api/admin/videos/${video._id}/approve`).set(admin.auth);

test('an toàn → đăng, báo người được tag, lồng tiếng', async () => {
  expect(await run('approved')).toMatchObject({ status: 'ready', moderationStatus: 'approved', moderationHold: false });
  expect(await view(other)).toBe(200);
  expect(await contexts(tagged)).toEqual(['video']);
  expect(await AudioTrack.countDocuments()).toBe(1);
});

test('nghi ngờ → chỉ chủ video và admin xem được; admin duyệt xong mới hiện, báo tag và lồng tiếng', async () => {
  expect(await run('flagged')).toMatchObject({ status: 'ready', moderationStatus: 'flagged', moderationHold: true, flagReason: 'lý do' });
  expect([await view(other), await view(owner), await view(admin)]).toEqual([404, 200, 200]);
  expect(await profile(other)).toHaveLength(0);
  expect(await contexts(tagged)).toEqual([]);
  expect(await AudioTrack.countDocuments()).toBe(0);
  const dub = await request(app).post('/api/dubbing/request').set(owner.auth).send({ videoId: video._id, targetLang: 'en' });
  expect(dub.status).toBe(409);
  const queue = await request(app).get('/api/admin/videos/flagged').set(admin.auth);
  expect(queue.body.data).toHaveLength(1);

  expect((await approve()).status).toBe(200);
  expect(await view(other)).toBe(200);
  expect(await profile(other)).toHaveLength(1);
  expect(await contexts(tagged)).toEqual(['video']);
  expect(await AudioTrack.countDocuments()).toBe(1);
  expect(await contexts(owner)).toEqual(['video_pending', 'video_approved']);
});

test('vi phạm → chặn, không lồng tiếng; admin khôi phục thì nén lại', async () => {
  expect(await run('removed')).toMatchObject({ status: 'ready', moderationStatus: 'removed', moderationHold: true, hlsUrl: URL });
  expect(await view(other)).toBe(404);
  expect(await AudioTrack.countDocuments()).toBe(0);
  expect((await User.findById(owner.user._id)).videoCount).toBe(1);

  storage.keyFromUrl.mockReturnValueOnce('a.mp4');
  await approve();
  expect(transcodeQueue.add).toHaveBeenCalledWith('transcode', expect.objectContaining({ videoId: String(video._id), sourceKey: 'a.mp4' }));
  expect(await view(other)).toBe(200);
  expect(await contexts(owner)).toEqual(['video_removed', 'video_restored']);
});

test('chạy lại trên video đã ready → không quét lại, giữ nguyên trạng thái', async () => {
  await Video.updateOne({ _id: video._id }, { status: 'ready', moderationStatus: 'removed' });
  expect((await run('approved')).moderationStatus).toBe('removed');
  expect(moderateVideo).not.toHaveBeenCalled();
});

test('video bị gắn cờ do báo cáo vẫn xem được như trước', async () => {
  await Video.updateOne({ _id: video._id }, { status: 'ready', moderationStatus: 'flagged' });
  expect(await view(other)).toBe(200);
});
