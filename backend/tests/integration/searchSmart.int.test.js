/**
 * Tìm kiếm thông minh: không dấu, gõ dở, đủ mọi từ, tên tác giả, lời thoại, từ đồng nghĩa,
 * sửa lỗi gõ, theo ý nghĩa (vector), lập chỉ mục khi sửa video, thống kê tìm kiếm cho admin.
 */
const request = require('supertest');
const app = require('../../src/app');
const Video = require('../../src/models/Video');
const Caption = require('../../src/models/Caption');
const SearchLog = require('../../src/models/SearchLog');
const embedding = require('../../src/services/ai/embedding.service');
const searchIndex = require('../../src/services/searchIndex.service');
const engine = require('../../src/services/searchEngine.service');
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

const search = (q, auth = {}) => request(app).get('/api/videos/search').query({ q }).set(auth);
const ids = async (q) => (await search(q)).body.data.map((v) => v._id);

beforeEach(() => engine._resetVocab());
afterEach(() => jest.restoreAllMocks());

describe('khớp chữ', () => {
  let user;
  beforeEach(async () => { ({ user } = await createUser({ username: 'chefminh' })); });

  test('gõ không dấu vẫn ra video có dấu', async () => {
    const v = await createVideo(user, { title: 'Bún bò Huế chuẩn vị' });
    expect(await ids('bun bo hue')).toContain(String(v._id));
  });

  test('gõ dở từ cuối vẫn ra ("nau" → "Nấu ăn")', async () => {
    const v = await createVideo(user, { title: 'Nấu ăn cùng mẹ' });
    expect(await ids('nau')).toContain(String(v._id));
  });

  test('nhiều từ: phải có đủ các từ (không ra video chỉ có "bò")', async () => {
    const both = await createVideo(user, { title: 'Bún bò sáng nay' });
    const onlyBo = await createVideo(user, { title: 'Thịt bò nướng' });
    const r = await ids('bún bò');
    expect(r).toContain(String(both._id));
    expect(r).not.toContain(String(onlyBo._id));
  });

  test('khớp cả cụm xếp trên khớp rời', async () => {
    const apart = await createVideo(user, { title: 'Đá cầu và bóng chuyền' });
    const phrase = await createVideo(user, { title: 'Bóng đá Việt Nam' });
    expect((await ids('bóng đá')).slice(0, 2)).toEqual([String(phrase._id), String(apart._id)]);
  });

  test('gõ đúng dấu: "mèo" xếp trên "mẹo"', async () => {
    const tip = await createVideo(user, { title: 'Mẹo vặt' });
    const cat = await createVideo(user, { title: 'Mèo con' });
    expect((await ids('mèo')).slice(0, 2)).toEqual([String(cat._id), String(tip._id)]);
  });

  test('tìm theo tên tác giả', async () => {
    const v = await createVideo(user, { title: 'Một ngày bình thường' });
    expect(await ids('chefminh')).toContain(String(v._id));
  });

  test('tìm theo lời nói trong video (phụ đề)', async () => {
    const v = await createVideo(user, { title: 'Video không tên' });
    await Caption.create({ videoId: v._id, status: 'done', text: 'hôm nay mình hướng dẫn làm bánh flan' });
    await searchIndex.markStale({ _id: v._id });
    await searchIndex.sweep();
    expect(await ids('banh flan')).toContain(String(v._id));
  });

  test('từ đồng nghĩa / viết tắt: "đt" ra "điện thoại"', async () => {
    const v = await createVideo(user, { title: 'Review điện thoại mới' });
    expect(await ids('đt')).toContain(String(v._id));
  });

  test('video bị gỡ / riêng tư không hiện', async () => {
    const removed = await createVideo(user, { title: 'Phở Hà Nội', moderationStatus: 'removed' });
    const priv = await createVideo(user, { title: 'Phở Hà Nội', visibility: 'private' });
    const ok = await createVideo(user, { title: 'Phở Hà Nội' });
    const r = await ids('pho ha noi');
    expect(r).toEqual([String(ok._id)]);
    expect(r).not.toContain(String(removed._id));
    expect(r).not.toContain(String(priv._id));
  });
});

describe('sửa lỗi gõ', () => {
  test('0 kết quả → tự tìm theo từ đã sửa và báo lại', async () => {
    const { user } = await createUser();
    const v = await createVideo(user, { title: 'Bóng đá Việt Nam' });
    const res = await search('bonh đá');
    expect(res.body.pagination.correctedTo).toBe('bóng đá');
    expect(res.body.data.map((x) => x._id)).toContain(String(v._id));
  });

  test('có ít kết quả → giữ kết quả, gợi ý từ đúng', async () => {
    const { user } = await createUser();
    await createVideo(user, { title: 'Bóng đá Việt Nam' });
    await createVideo(user, { title: 'Bóng đá Thái Lan' });
    await createVideo(user, { title: 'Chuyện bonh' }); // khớp đúng chữ gõ sai
    const res = await search('bonh');
    expect(res.body.data).toHaveLength(1);
    expect(res.body.pagination.correctedTo).toBeNull();
    expect(res.body.pagination.suggestion).toBe('bóng');
  });

  test('không đoán bừa khi từ quá khác', async () => {
    const { user } = await createUser();
    await createVideo(user, { title: 'Bóng đá' });
    const res = await search('xyzqwe');
    expect(res.body.data).toHaveLength(0);
    expect(res.body.pagination.correctedTo).toBeNull();
  });
});

describe('theo ý nghĩa (vector nội dung)', () => {
  // Vector giả 3 chiều: ẩm thực ≈ [1,0,0], thể thao ≈ [0,1,0]
  const vec = (t) => (/ăn|đường phố|bánh|food/i.test(t) ? [1, 0, 0] : /bóng|sport/i.test(t) ? [0, 1, 0] : [0, 0, 1]);

  test('"món ăn đường phố" ra video "bánh tráng nướng" dù không trùng chữ nào', async () => {
    jest.spyOn(embedding, 'embedTexts').mockImplementation(async (texts) => texts.map(vec));
    jest.spyOn(embedding, 'embedQuery').mockImplementation(async (q) => vec(q));
    const { user } = await createUser();
    const food = await createVideo(user, { title: 'Bánh tráng nướng Đà Lạt' });
    const ball = await createVideo(user, { title: 'Bóng chuyền bãi biển' });
    await searchIndex.sweep();
    expect((await Video.findById(food._id).select('+embedding')).embedding).toEqual([1, 0, 0]);
    const r = await ids('món ăn đường phố');
    expect(r).toContain(String(food._id));
    expect(r).not.toContain(String(ball._id));
  });

  test('điểm dồn sát nhau (model nhỏ): chỉ lấy video nổi trội, không lấy cả đám na ná', async () => {
    // query = [1,0]; video có cosine s → vector [s, √(1−s²)]
    const at = (s) => [s, Math.sqrt(1 - s * s)];
    const sims = { 'Hướng dẫn trang điểm': 0.88, 'Nấu cơm': 0.8, 'Đá bóng': 0.81, 'Đi chợ': 0.79, 'Ngủ trưa': 0.8, 'Học bài': 0.805, 'Tưới cây': 0.795, 'Rửa xe': 0.8, 'Đọc sách': 0.81 };
    jest.spyOn(embedding, 'embedTexts').mockImplementation(async (texts) => texts.map((t) => at(sims[t.split('\n')[0]] ?? 0.8)));
    jest.spyOn(embedding, 'embedQuery').mockResolvedValue([1, 0]);
    const { user } = await createUser();
    const vids = {};
    for (const title of Object.keys(sims)) vids[title] = await createVideo(user, { title });
    await searchIndex.sweep();
    expect(await ids('makeup tutorial')).toEqual([String(vids['Hướng dẫn trang điểm']._id)]);
  });

  test('AI service tắt → vẫn tìm theo chữ bình thường', async () => {
    jest.spyOn(embedding, 'embedQuery').mockResolvedValue(null);
    const { user } = await createUser();
    const v = await createVideo(user, { title: 'Bánh tráng nướng' });
    expect(await ids('banh trang')).toContain(String(v._id));
  });
});

describe('lập chỉ mục khi sửa video', () => {
  test('đổi tiêu đề → tìm theo tiêu đề mới, không còn ra theo tiêu đề cũ', async () => {
    const { user, auth } = await createUser();
    const v = await createVideo(user, { title: 'Tiêu đề cũ kỹ' });
    await request(app).patch(`/api/videos/${v._id}`).set(auth).send({ title: 'Hoàng hôn Đà Nẵng' }).expect(200);
    await searchIndex.refreshVideo(v._id); // hook đã gọi nền; gọi lại để chắc chắn xong trước khi tìm
    expect(await ids('hoang hon')).toContain(String(v._id));
    expect(await ids('cu ky')).not.toContain(String(v._id));
  });

  test('đổi username → tìm được video theo tên mới', async () => {
    const { user, auth } = await createUser({ username: 'tenmoi_cu' });
    const v = await createVideo(user, { title: 'Clip vui' });
    await request(app).patch('/api/users/me').set(auth).send({ username: 'tenmoi_moi' }).expect(200);
    await searchIndex.sweep();
    expect(await ids('tenmoi_moi')).toContain(String(v._id));
  });
});

describe('ghi lại để đo', () => {
  test('lưu kết quả đầu, bộ máy dùng, từ đã sửa', async () => {
    const { user } = await createUser();
    const v = await createVideo(user, { title: 'Bóng đá Việt Nam' });
    await search('bonh đá');
    const log = await SearchLog.findOne({ norm: 'bonh đá' }).lean();
    expect(log.engine).toBe('basic');
    expect(log.correctedTo).toBe('bóng đá');
    expect(log.results.map(String)).toEqual([String(v._id)]);
  });

  test('admin xem được thống kê tìm kiếm', async () => {
    const { user } = await createUser();
    await createVideo(user, { title: 'Bóng đá' });
    const g = { 'X-Guest-Id': 'guest_stats_0123456789' };
    await search('bong da', g);
    await search('khongcogi', g);
    const admin = await createUser({ role: 'admin' });
    const res = await request(app).get('/api/admin/analytics/ai').set(admin.auth).expect(200);
    const s = res.body.data.search;
    expect(s.total).toBe(2);
    expect(s.noResult).toBe(1);
    expect(s.zeroQueries.map((x) => x.query)).toContain('khongcogi');
    expect(s.index).toMatchObject({ engine: 'basic' });
  });
});

describe('tìm người dùng', () => {
  test('kèm isFollowing → nút "Theo dõi" hiện đúng sau khi tải lại', async () => {
    const { user: alice } = await createUser({ username: 'alice_dev' });
    await createUser({ username: 'alice_cook' });
    const me = await createUser();
    await request(app).post(`/api/users/${alice._id}/follow`).set(me.auth).expect(200);
    const res = await request(app).get('/api/users/search').query({ q: 'alice' }).set(me.auth).expect(200);
    const byName = Object.fromEntries(res.body.data.map((u) => [u.username, u.isFollowing]));
    expect(byName).toEqual({ alice_dev: true, alice_cook: false });
  });
});
