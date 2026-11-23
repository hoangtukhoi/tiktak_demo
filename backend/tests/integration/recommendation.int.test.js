/**
 * Feed "Dành cho bạn" cá nhân hoá (recommendation.service + interest.service)
 */
const request = require('supertest');
const app = require('../../src/app');
const Video = require('../../src/models/Video');
const UserInterest = require('../../src/models/UserInterest');
const redis = require('../helpers/fakeRedis');
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

const forYou = (auth = {}, query = {}) => request(app).get('/api/feed/for-you').query(query).set(auth);
const view = (auth, id, body) => request(app).post(`/api/videos/${id}/view`).set(auth).send(body);
const like = (auth, id) => request(app).post(`/api/videos/${id}/like`).set(auth);
const HOUR = 3600e3;

/** Kho video 2 chủ đề, mỗi chủ đề 6 video của 3 tác giả; đã có đủ lượt xem (không còn là "video mới") */
async function catalog() {
  const creators = await Promise.all(Array.from({ length: 6 }, () => createUser()));
  const make = (topic, i) =>
    createVideo(creators[(topic === 'meo' ? 0 : 3) + (i % 3)].user, {
      title: `${topic} ${i}`,
      hashtags: [topic, topic === 'meo' ? 'thucung' : 'oto', 'fyp'],
      viewCount: 100,
      likeCount: 10,
      watchStats: { views: 50, completes: 15, ratioSum: 25 },
      createdAt: new Date(Date.now() - (i + 1) * HOUR),
    });
  const meo = await Promise.all(Array.from({ length: 6 }, (_, i) => make('meo', i)));
  const xe = await Promise.all(Array.from({ length: 6 }, (_, i) => make('xe', i)));
  return { meo, xe };
}

describe('Hồ sơ sở thích', () => {
  test('xem hết + thích → cộng điểm hashtag chủ đề, bỏ tag chung chung (#fyp), cộng điểm tác giả', async () => {
    const viewer = await createUser();
    const { user: author } = await createUser();
    const v = await createVideo(author, { hashtags: ['meo', 'thucung', 'fyp'] });
    await view(viewer.auth, v._id, { watchTimeMs: 10000, completed: true });
    await like(viewer.auth, v._id);
    const p = await UserInterest.findOne({ userId: viewer.user._id }).lean();
    expect(p.tags.meo).toBeGreaterThan(0);
    expect(p.tags.thucung).toBeGreaterThan(0);
    expect(p.tags.fyp).toBeUndefined();
    expect(p.creators[String(author._id)]).toBeGreaterThan(0);
    expect(p.eventCount).toBe(2);
  });

  test('lướt qua < 2 giây → điểm âm; tự xem video của mình → không ghi', async () => {
    const viewer = await createUser();
    const { user: author } = await createUser();
    const v = await createVideo(author, { hashtags: ['xe'] });
    await view(viewer.auth, v._id, { watchTimeMs: 500 });
    expect((await UserInterest.findOne({ userId: viewer.user._id }).lean()).tags.xe).toBeLessThan(0);

    const own = await createVideo(viewer.user, { hashtags: ['tuxem'] });
    await view(viewer.auth, own._id, { watchTimeMs: 10000, completed: true });
    expect((await UserInterest.findOne({ userId: viewer.user._id }).lean()).tags.tuxem).toBeUndefined();
  });

  test('lượt xem cập nhật thống kê chất lượng của video (chủ video tự xem thì không)', async () => {
    const viewer = await createUser();
    const { user: author } = await createUser();
    const v = await createVideo(author);
    await view(viewer.auth, v._id, { watchTimeMs: 10000, completed: true });
    await view({}, v._id, { watchTimeMs: 5000 });
    const ws = (await Video.findById(v._id).lean()).watchStats;
    expect(ws.views).toBe(2);
    expect(ws.completes).toBe(1);
    expect(ws.ratioSum).toBeCloseTo(1.5, 5);
  });
});

describe('GET /api/feed/for-you — cá nhân hoá', () => {
  test('người thích mèo thấy video mèo ở đầu feed, người thích xe thấy video xe', async () => {
    const { meo, xe } = await catalog();
    const catFan = await createUser();
    const carFan = await createUser();
    for (const v of meo.slice(0, 3)) {
      await view(catFan.auth, v._id, { watchTimeMs: 10000, completed: true });
      await like(catFan.auth, v._id);
    }
    for (const v of xe.slice(0, 3)) {
      await view(carFan.auth, v._id, { watchTimeMs: 10000, completed: true });
      await like(carFan.auth, v._id);
    }
    await redis.flushall();
    const top = async (u) => (await forYou(u.auth, { limit: 3 })).body.data.map((v) => v.hashtags[0]);
    expect(await top(catFan)).toEqual(['meo', 'meo', 'meo']);
    expect(await top(carFan)).toEqual(['xe', 'xe', 'xe']);
  });

  test('video đã xem trong 7 ngày xuống cuối feed', async () => {
    const { meo } = await catalog();
    const viewer = await createUser();
    await view(viewer.auth, meo[0]._id, { watchTimeMs: 3000 });
    await redis.flushall();
    const ids = (await forYou(viewer.auth)).body.data.map((v) => v._id);
    expect(ids).toHaveLength(12);
    expect(ids[ids.length - 1]).toBe(String(meo[0]._id));
  });

  test('không có 2 video cùng tác giả đứng liền nhau', async () => {
    const a = await createUser();
    const b = await createUser();
    // Tác giả A có video điểm cao hơn hẳn → không xếp lại thì A sẽ chiếm 5 vị trí đầu
    await Promise.all(Array.from({ length: 5 }, () => createVideo(a.user, { likeCount: 50, viewCount: 60, watchStats: { views: 40, completes: 30, ratioSum: 35 } })));
    await Promise.all(Array.from({ length: 5 }, () => createVideo(b.user, { viewCount: 60, watchStats: { views: 40, completes: 2, ratioSum: 8 } })));
    const authors = (await forYou()).body.data.map((v) => v.userId._id);
    for (let i = 1; i < authors.length; i += 1) expect(authors[i]).not.toBe(authors[i - 1]);
  });

  test('video mới (chưa đủ lượt xem) được chèn vào vị trí khám phá dù điểm thấp', async () => {
    const creators = await Promise.all(Array.from({ length: 4 }, () => createUser()));
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        createVideo(creators[i % 4].user, {
          title: `cu ${i}`,
          likeCount: 40,
          viewCount: 100,
          watchStats: { views: 80, completes: 60, ratioSum: 70 },
          createdAt: new Date(Date.now() - 2 * HOUR),
        })
      )
    );
    const fresh = await createVideo(creators[0].user, { title: 'moi', createdAt: new Date(Date.now() - 100 * HOUR) });
    const ids = (await forYou()).body.data.map((v) => v._id);
    // Video mới, cũ hơn và ít tương tác hơn tất cả → không có khám phá sẽ đứng cuối (vị trí 12)
    expect(ids.indexOf(String(fresh._id))).toBeLessThan(10);
  });

  test('phân trang theo danh sách đã xếp: video mới đăng giữa chừng không làm trùng / sót', async () => {
    const { user } = await createUser();
    await Promise.all(Array.from({ length: 15 }, () => createVideo(user)));
    const p0 = (await forYou({}, { limit: 10 })).body;
    await createVideo(user, { likeCount: 999 }); // điểm cao nhất, đăng sau khi đã lướt trang 0
    const p1 = (await forYou({}, { limit: 10, cursor: p0.pagination.nextCursor })).body;
    const ids = [...p0.data, ...p1.data].map((v) => v._id);
    expect(ids).toHaveLength(15);
    expect(new Set(ids).size).toBe(15);
    expect(p1.pagination.nextCursor).toBeNull();
  });
});
