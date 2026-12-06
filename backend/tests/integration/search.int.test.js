/**
 * Tìm kiếm cá nhân hoá (giai đoạn 3): xếp hạng theo sở thích, hashtag nhiều chữ, lịch sử, gợi ý,
 * khám phá, học sở thích từ tìm kiếm / lượt bấm.
 */
const request = require('supertest');
const app = require('../../src/app');
const SearchLog = require('../../src/models/SearchLog');
const UserInterest = require('../../src/models/UserInterest');
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

const GUEST = { 'X-Guest-Id': 'guest_search_0123456789' };
const search = (q, auth = {}, query = {}) => request(app).get('/api/videos/search').query({ q, ...query }).set(auth);
const MATURE = { viewCount: 100, likeCount: 10, watchStats: { views: 60, completes: 20, ratioSum: 30 } };

describe('GET /api/videos/search — xếp hạng', () => {
  test('cùng từ khoá: người thích ẩm thực thấy video ẩm thực trước, người thích xe thấy video xe trước', async () => {
    const { user: author } = await createUser();
    const food = await createVideo(author, { title: 'Review cực chất', hashtags: ['amthuc', 'food'], ...MATURE });
    const car = await createVideo(author, { title: 'Review cực chất', hashtags: ['xeco', 'oto'], ...MATURE });
    const foodie = await createUser();
    const driver = await createUser();
    await request(app).post('/api/feed/interests').set(foodie.auth).send({ topics: ['amthuc'] });
    await request(app).post('/api/feed/interests').set(driver.auth).send({ topics: ['xeco'] });
    expect((await search('review', foodie.auth)).body.data[0]._id).toBe(String(food._id));
    expect((await search('review', driver.auth)).body.data[0]._id).toBe(String(car._id));
  });

  test('từ khoá nhiều chữ khớp hashtag viết liền ("bún bò" → #búnbò) dù tiêu đề không có', async () => {
    const { user } = await createUser();
    const v = await createVideo(user, { title: 'Sáng nay ăn gì', hashtags: ['búnbò'] });
    expect((await search('bún bò')).body.data.map((x) => x._id)).toContain(String(v._id));
  });

  test('gõ "#meo": video có hashtag #meo xếp trước video chỉ có chữ "Mẹo" trong tiêu đề', async () => {
    const { user } = await createUser();
    // Video "mẹo" có chất lượng tốt hơn hẳn — vẫn phải xếp sau
    const tip = await createVideo(user, { title: 'Mẹo meo hay', hashtags: ['congnghe'], likeCount: 50, viewCount: 60, watchStats: { views: 50, completes: 40, ratioSum: 45 } });
    const cat = await createVideo(user, { title: 'Bé con', hashtags: ['meo'] });
    const ids = (await search('#meo')).body.data.map((v) => v._id);
    expect(ids).toEqual([String(cat._id), String(tip._id)]);
  });

  test('phân trang theo danh sách đã xếp: không trùng, không sót', async () => {
    const { user } = await createUser();
    await Promise.all(Array.from({ length: 15 }, (_, i) => createVideo(user, { title: `Phở ngon ${i}` })));
    const p0 = (await search('phở', {}, { limit: 10 })).body;
    const p1 = (await search('phở', {}, { limit: 10, cursor: p0.pagination.nextCursor })).body;
    const ids = [...p0.data, ...p1.data].map((v) => v._id);
    expect(new Set(ids).size).toBe(15);
    expect(p1.pagination.nextCursor).toBeNull();
  });

  test('video đã bấm "Không quan tâm" không hiện trong kết quả tìm kiếm', async () => {
    const { user: author } = await createUser();
    const a = await createVideo(author, { title: 'Mèo con dễ thương' });
    const b = await createVideo(author, { title: 'Mèo con nghịch' });
    const u = await createUser();
    await request(app).post(`/api/videos/${a._id}/not-interested`).set(u.auth);
    expect((await search('mèo', u.auth)).body.data.map((v) => v._id)).toEqual([String(b._id)]);
  });
});

describe('Học sở thích từ tìm kiếm', () => {
  test('từ khoá trùng hashtag của kết quả → hashtag đó được cộng điểm', async () => {
    const { user: author } = await createUser();
    await createVideo(author, { title: 'Bé mèo', hashtags: ['meo', 'thucung'] });
    const u = await createUser();
    await search('meo', u.auth);
    const p = await UserInterest.findOne({ userId: u.user._id }).lean();
    expect(p.tags.meo).toBeGreaterThan(0);
    expect(p.tags.thucung).toBeUndefined(); // chỉ hashtag trùng từ khoá
  });

  test('bấm vào video từ kết quả (source=search) → điểm mạnh hơn + ghi vào lịch sử tìm kiếm', async () => {
    const { user: author } = await createUser();
    const v = await createVideo(author, { title: 'Bé mèo', hashtags: ['meo', 'thucung'] });
    const u = await createUser();
    await search('bé mèo', u.auth);
    await request(app).post(`/api/videos/${v._id}/view`).set(u.auth).send({ watchTimeMs: 3000, source: 'search' });
    const p = await UserInterest.findOne({ userId: u.user._id }).lean();
    expect(p.tags.thucung).toBeGreaterThan(0);
    const log = await SearchLog.findOne({ userId: u.user._id }).lean();
    expect(log.clicks.map(String)).toEqual([String(v._id)]);
  });
});

describe('Lịch sử tìm kiếm', () => {
  test('mới nhất trước, gộp từ khoá trùng; xoá 1 / xoá hết', async () => {
    const u = await createUser();
    for (const q of ['phở', 'Bún Bò', 'phở', 'cơm tấm']) await search(q, u.auth);
    const hist = async () => (await request(app).get('/api/search/history').set(u.auth)).body.data;
    expect(await hist()).toEqual(['cơm tấm', 'phở', 'Bún Bò']); // "phở" tìm lại sau "Bún Bò" → lên trước
    await request(app).delete('/api/search/history').query({ q: 'bún bò' }).set(u.auth);
    expect(await hist()).toEqual(['cơm tấm', 'phở']);
    await request(app).delete('/api/search/history').set(u.auth);
    expect(await hist()).toEqual([]);
  });

  test('từ khoá Unicode tổ hợp (NFD) được chuẩn hoá → trùng với bản dựng sẵn (NFC)', async () => {
    const u = await createUser();
    await search('phở'.normalize('NFD'), u.auth);
    await search('cơm', u.auth);
    await search('phở', u.auth);
    expect((await request(app).get('/api/search/history').set(u.auth)).body.data).toEqual(['phở', 'cơm']);
  });

  test('khách có mã có lịch sử riêng; khách không mã → rỗng', async () => {
    await search('trà sữa', GUEST);
    expect((await request(app).get('/api/search/history').set(GUEST)).body.data).toEqual(['trà sữa']);
    expect((await request(app).get('/api/search/history')).body.data).toEqual([]);
  });
});

describe('Gợi ý & khám phá', () => {
  test('gõ "me" → hashtag bắt đầu bằng "me" + từ khoá nhiều người tìm + lịch sử của mình', async () => {
    const { user: author } = await createUser();
    // Tìm nhiều từ phải khớp đủ các từ → tiêu đề có cả "mèo" lẫn "con" để "meo con" có kết quả
    await createVideo(author, { title: 'Mèo con', hashtags: ['meo', 'fyp'] });
    await createVideo(author, { title: 'Mèo con 2', hashtags: ['meo', 'meme'] });
    const [a, b, me] = await Promise.all([createUser(), createUser(), createUser()]);
    await search('meo con', a.auth);
    await search('meo con', b.auth);
    await search('meme hay', me.auth);
    const s = (await request(app).get('/api/search/suggest').query({ q: 'me' }).set(me.auth)).body.data;
    expect(s.hashtags.map((h) => h.tag)).toEqual(['meo', 'meme']);
    expect(s.history).toEqual(['meme hay']);
    expect(s.queries).toContain('meo con');
    expect(s.queries).not.toContain('meme hay'); // đã có ở lịch sử
  });

  test('ô trống → chỉ lịch sử', async () => {
    const u = await createUser();
    await search('phở', u.auth);
    expect((await request(app).get('/api/search/suggest').set(u.auth)).body.data).toEqual({ history: ['phở'], queries: [], hashtags: [] });
  });

  test('khám phá: hashtag hợp sở thích + xu hướng (bỏ tag chung chung như #fyp)', async () => {
    const { user: author } = await createUser();
    await createVideo(author, { hashtags: ['xeco', 'fyp'] });
    await createVideo(author, { hashtags: ['amthuc', 'fyp'] });
    const u = await createUser();
    await request(app).post('/api/feed/interests').set(u.auth).send({ topics: ['amthuc'] });
    const d = (await request(app).get('/api/search/discover').set(u.auth)).body.data;
    expect(d.forYouTags).toContain('amthuc');
    expect(d.trendingTags).toContain('xeco');
    expect(d.trendingTags).not.toContain('fyp');
    expect(d.trendingTags).not.toContain('amthuc'); // đã có ở "Dành cho bạn"
  });
});
