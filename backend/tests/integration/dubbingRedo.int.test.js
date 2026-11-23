/**
 * POST /api/dubbing/request với force=true — tạo lại bản lồng tiếng đã xong (VD bản cũ không có tiếng).
 */
jest.mock('../../src/jobs/queue', () => ({
  dubbingQueue: { add: jest.fn(async () => ({ id: 'job-1' })) },
  transcodeQueue: { add: jest.fn(async () => ({ id: 'job-t' })) },
  setProgress: jest.fn(),
  getProgress: jest.fn(),
}));

const request = require('supertest');
const app = require('../../src/app');
const AudioTrack = require('../../src/models/AudioTrack');
const { dubbingQueue } = require('../../src/jobs/queue');
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

const ask = (auth, body) => request(app).post('/api/dubbing/request').set(auth).send(body);

describe('Tạo lại bản lồng tiếng', () => {
  let owner; let video;
  beforeEach(async () => {
    dubbingQueue.add.mockClear();
    owner = await createUser();
    video = await createVideo(owner.user);
    await AudioTrack.create({ videoId: video._id, targetLang: 'en', sourceLang: 'vi', status: 'done', audioUrl: 'http://x/old.mp3' });
  });

  test('không có force → trả bản đã có, không xếp job mới', async () => {
    const res = await ask(owner.auth, { videoId: video._id, targetLang: 'en' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('done');
    expect(dubbingQueue.add).not.toHaveBeenCalled();
  });

  test('force=true → xếp job mới, track về pending', async () => {
    const res = await ask(owner.auth, { videoId: video._id, targetLang: 'en', force: true });
    expect(res.status).toBe(202);
    expect(res.body.data.status).toBe('pending');
    expect(dubbingQueue.add).toHaveBeenCalledTimes(1);
    expect((await AudioTrack.findOne({ videoId: video._id, targetLang: 'en' })).status).toBe('pending');
    expect(await AudioTrack.countDocuments({ videoId: video._id })).toBe(1);
  });

  test('force=true khi đang xử lý → không xếp thêm job', async () => {
    await AudioTrack.updateOne({ videoId: video._id, targetLang: 'en' }, { status: 'translating' });
    const res = await ask(owner.auth, { videoId: video._id, targetLang: 'en', force: true });
    expect(res.status).toBe(202);
    expect(dubbingQueue.add).not.toHaveBeenCalled();
  });

  test('người khác dùng force → 403', async () => {
    const other = await createUser();
    const res = await ask(other.auth, { videoId: video._id, targetLang: 'en', force: true });
    expect(res.status).toBe(403);
    expect(dubbingQueue.add).not.toHaveBeenCalled();
  });
});
