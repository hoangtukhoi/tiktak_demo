/**
 * Feed "Dành cho bạn" — giai đoạn 2: chọn sở thích, hồ sơ khách (X-Guest-Id) + gộp khi đăng nhập,
 * "Không quan tâm", nhóm lượt xem cho video mới.
 */
const request = require('supertest');
const app = require('../../src/app');
const Video = require('../../src/models/Video');
const UserInterest = require('../../src/models/UserInterest');
const GuestInterest = require('../../src/models/GuestInterest');
const ViewEvent = require('../../src/models/ViewEvent');
const { evaluatePools } = require('../../src/services/videoPool.service');
const redis = require('../helpers/fakeRedis');
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

const GUEST = { 'X-Guest-Id': 'guest_0123456789abcdef' };
const HOUR = 3600e3;
const forYou = (headers = {}, query = {}) => request(app).get('/api/feed/for-you').query(query).set(headers);
const topicsOf = (res) => res.body.data.map((v) => v.hashtags[0]);
const MATURE = { viewCount: 100, likeCount: 10, watchStats: { views: 60, completes: 20, ratioSum: 30 } };

/** 2 chủ đề (thú cưng / xe cộ), mỗi chủ đề 6 video của 3 tác giả, đã qua giai đoạn thử nghiệm */
async function catalog() {
  const creators = await Promise.all(Array.from({ length: 6 }, () => createUser()));
  const make = (topic, i) =>
    createVideo(creators[(topic === 'thucung' ? 0 : 3) + (i % 3)].user, {
      hashtags: topic === 'thucung' ? ['thucung', 'meo'] : ['xeco', 'oto'],
      ...MATURE,
      createdAt: new Date(Date.now() - (i + 1) * HOUR),
    });
  const pets = await Promise.all(Array.from({ length: 6 }, (_, i) => make('thucung', i)));
  const cars = await Promise.all(Array.from({ length: 6 }, (_, i) => make('xeco', i)));
  return { pets, cars };
}

describe('Chọn sở thích (màn hình chào)', () => {
  test('GET /feed/topics → 10 chủ đề', async () => {
    const res = await request(app).get('/api/feed/topics');
    expect(res.body.data).toHaveLength(10);
    expect(res.body.data[0]).toEqual(expect.objectContaining({ key: expect.any(String), name: expect.any(String), emoji: expect.any(String) }));
  });

  test('khách không mã → không hỏi, không lưu được; khách có mã → hỏi 1 lần', async () => {
    expect((await request(app).get('/api/feed/interests')).body.data.shouldAsk).toBe(false);
    expect((await request(app).post('/api/feed/interests').send({ topics: ['xeco'] })).status).toBe(400);
    expect((await request(app).get('/api/feed/interests').set(GUEST)).body.data.shouldAsk).toBe(true);
    const saved = await request(app).post('/api/feed/interests').set(GUEST).send({ topics: ['xeco', 'khongco'] });
    expect(saved.body.data.topics).toEqual(['xeco']); // chủ đề lạ bị bỏ
    expect((await request(app).get('/api/feed/interests').set(GUEST)).body.data.shouldAsk).toBe(false);
  });

  test('bỏ qua (mảng rỗng) → không hỏi lại', async () => {
    const u = await createUser();
    expect((await request(app).get('/api/feed/interests').set(u.auth)).body.data.shouldAsk).toBe(true);
    await request(app).post('/api/feed/interests').set(u.auth).send({ topics: [] });
    expect((await request(app).get('/api/feed/interests').set(u.auth)).body.data.shouldAsk).toBe(false);
  });

  test('người mới chọn "Xe cộ" → video xe lên đầu feed ngay (chưa có tương tác nào)', async () => {
    await catalog();
    const u = await createUser();
    await request(app).post('/api/feed/interests').set(u.auth).send({ topics: ['xeco'] });
    expect(topicsOf(await forYou(u.auth, { limit: 3 }))).toEqual(['xeco', 'xeco', 'xeco']);
  });

  test('khách / người mới chưa có sở thích: mỗi 10 video tối đa 2 cùng chủ đề', async () => {
    const creators = await Promise.all(Array.from({ length: 14 }, () => createUser()));
    let i = 0;
    const make = (tag, stats) => createVideo(creators[i++].user, { hashtags: [tag], ...stats });
    // Chủ đề "hot" chất lượng vượt trội → không giới hạn sẽ chiếm 4 vị trí đầu
    const great = { viewCount: 100, likeCount: 40, watchStats: { views: 80, completes: 70, ratioSum: 75 } };
    await Promise.all([1, 2, 3, 4].map(() => make('hot', great)));
    await Promise.all(['a', 'b', 'c', 'd', 'e'].flatMap((t) => [make(t, MATURE), make(t, MATURE)]));
    const first10 = topicsOf(await forYou({}, { limit: 10 }));
    expect(first10.filter((t) => t === 'hot').length).toBeLessThanOrEqual(2);
  });
});

describe('Hồ sơ khách (X-Guest-Id)', () => {
  test('khách xem video → ghi hồ sơ khách + lượt xem có guestId; feed của khách học theo', async () => {
    const { cars } = await catalog();
    for (const v of cars.slice(0, 3)) {
      await request(app).post(`/api/videos/${v._id}/view`).set(GUEST).send({ watchTimeMs: 10000, completed: true });
    }
    const g = await GuestInterest.findOne({ guestId: GUEST['X-Guest-Id'] }).lean();
    expect(g.tags.oto).toBeGreaterThan(0);
    expect(await ViewEvent.countDocuments({ guestId: GUEST['X-Guest-Id'] })).toBe(3);
    await redis.flushall();
    expect(topicsOf(await forYou(GUEST, { limit: 3 }))).toEqual(['xeco', 'xeco', 'xeco']);
    // Khách khác (không mã) vẫn thấy feed chung
    expect(topicsOf(await forYou({}, { limit: 4 }))).toEqual(expect.arrayContaining(['thucung']));
  });

  test('mã khách sai định dạng → coi như khách không mã', async () => {
    const { cars } = await catalog();
    await request(app).post(`/api/videos/${cars[0]._id}/view`).set({ 'X-Guest-Id': 'ngan' }).send({ watchTimeMs: 10000, completed: true });
    expect(await GuestInterest.countDocuments()).toBe(0);
  });

  test('đăng nhập kèm mã khách → gộp sở thích vào tài khoản, xoá hồ sơ khách', async () => {
    const { cars } = await catalog();
    await request(app).post(`/api/videos/${cars[0]._id}/view`).set(GUEST).send({ watchTimeMs: 10000, completed: true });
    await request(app).post('/api/feed/interests').set(GUEST).send({ topics: ['xeco'] });
    const { user } = await createUser();
    const login = await request(app).post('/api/auth/login').set(GUEST).send({ email: user.email, password: 'User@123456' });
    expect(login.status).toBe(200);
    const p = await UserInterest.findOne({ userId: user._id }).lean();
    expect(p.tags.oto).toBeGreaterThan(5);
    expect(p.onboardedAt).toBeTruthy();
    expect(await GuestInterest.countDocuments()).toBe(0);
  });
});

describe('"Không quan tâm"', () => {
  test('video bị loại khỏi feed, chủ đề bị trừ điểm', async () => {
    const { pets } = await catalog();
    const u = await createUser();
    const res = await request(app).post(`/api/videos/${pets[0]._id}/not-interested`).set(u.auth);
    expect(res.status).toBe(200);
    const p = await UserInterest.findOne({ userId: u.user._id }).lean();
    expect(p.tags.meo).toBeLessThan(0);
    expect(p.hidden.map(String)).toContain(String(pets[0]._id));
    await redis.flushall();
    const ids = (await forYou(u.auth)).body.data.map((v) => v._id);
    expect(ids).toHaveLength(11);
    expect(ids).not.toContain(String(pets[0]._id));
  });

  test('khách có mã dùng được; khách không mã / video của mình → 400; video không tồn tại → 404', async () => {
    const { pets } = await catalog();
    expect((await request(app).post(`/api/videos/${pets[0]._id}/not-interested`).set(GUEST)).status).toBe(200);
    expect((await request(app).post(`/api/videos/${pets[0]._id}/not-interested`)).status).toBe(400);
    const owner = await createUser();
    const own = await createVideo(owner.user);
    expect((await request(app).post(`/api/videos/${own._id}/not-interested`).set(owner.auth)).status).toBe(400);
    expect((await request(app).post('/api/videos/507f1f77bcf86cd799439011/not-interested').set(owner.auth)).status).toBe(404);
  });

  test('báo cáo video → không gợi ý lại video đó', async () => {
    const { pets } = await catalog();
    const u = await createUser();
    await request(app).post(`/api/videos/${pets[1]._id}/report`).set(u.auth).send({ reason: 'spam' });
    await redis.flushall();
    expect((await forYou(u.auth)).body.data.map((v) => v._id)).not.toContain(String(pets[1]._id));
  });
});

describe('Nhóm lượt xem cho video mới', () => {
  test('đủ lượt xem: tốt → lên nhóm, kém → dừng đẩy; chưa đủ → giữ nguyên', async () => {
    const { user } = await createUser();
    // Mặt bằng: 5 video trung bình
    await Promise.all(Array.from({ length: 5 }, () => createVideo(user, { ...MATURE, poolLevel: 3 })));
    const good = await createVideo(user, { viewCount: 60, likeCount: 15, watchStats: { views: 55, completes: 30, ratioSum: 40 } });
    const bad = await createVideo(user, { viewCount: 60, likeCount: 0, watchStats: { views: 55, completes: 1, ratioSum: 5 } });
    const young = await createVideo(user, { watchStats: { views: 10, completes: 0, ratioSum: 1 } });
    const r = await evaluatePools();
    expect(r).toMatchObject({ promoted: 1, stopped: 1 });
    expect((await Video.findById(good._id)).poolLevel).toBe(1);
    expect((await Video.findById(bad._id)).poolLevel).toBe(-1);
    expect((await Video.findById(young._id)).poolLevel).toBe(0);
  });

  test('video bị dừng đẩy xếp sau video tương đương đang bình thường', async () => {
    const a = await createUser();
    const b = await createUser();
    const normal = await createVideo(a.user, { ...MATURE, poolLevel: 3 });
    const stopped = await createVideo(b.user, { ...MATURE, poolLevel: -1 });
    const ids = (await forYou()).body.data.map((v) => v._id);
    expect(ids.indexOf(String(normal._id))).toBeLessThan(ids.indexOf(String(stopped._id)));
  });
});
