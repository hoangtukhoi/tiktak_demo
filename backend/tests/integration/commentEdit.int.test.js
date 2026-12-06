/** Trả lời một câu trả lời (luồng 2 tầng) và sửa bình luận của chính mình */
jest.mock('../../src/services/commentModeration.service', () => {
  const real = jest.requireActual('../../src/services/commentModeration.service');
  return { ...real, moderate: jest.fn(async () => ({ status: 'approved', score: 0.01, label: 'clean', source: 'model' })) };
});

const request = require('supertest');
const app = require('../../src/app');
const Video = require('../../src/models/Video');
const Comment = require('../../src/models/Comment');
const Notification = require('../../src/models/Notification');
const moderation = require('../../src/services/commentModeration.service');
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

const post = (auth, body) => request(app).post('/api/comments').set(auth).send(body);
const edit = (auth, id, content) => request(app).patch(`/api/comments/${id}`).set(auth).send({ content });
const verdict = (status, score) => moderation.moderate.mockResolvedValueOnce({ status, score, label: 'x', source: 'model' });

let owner; let a; let b; let video;
beforeEach(async () => {
  [owner, a, b] = [await createUser(), await createUser(), await createUser()];
  video = await createVideo(owner.user);
});

describe('trả lời một câu trả lời', () => {
  test('xếp dưới bình luận gốc, replyCount của gốc +1, người được trả lời nhận thông báo', async () => {
    const root = (await post(owner.auth, { videoId: video._id, content: 'gốc' })).body.data;
    const r1 = (await post(a.auth, { videoId: video._id, content: 'trả lời 1', parentId: root._id })).body.data;
    const res = await post(b.auth, { videoId: video._id, content: `@${a.user.username} đồng ý`, parentId: r1._id });
    expect(res.status).toBe(201);
    expect(String(res.body.data.parentId)).toBe(String(root._id));
    expect(String(res.body.data.replyToId)).toBe(String(r1._id));
    expect((await Comment.findById(root._id)).replyCount).toBe(2);
    expect((await Comment.findById(r1._id)).replyCount).toBe(0);
    // a nhận đúng 1 thông báo "trả lời" (không bị thêm thông báo tag)
    const toA = await Notification.find({ userId: a.user._id }).lean();
    expect(toA.map((n) => n.payload.context)).toEqual(['reply']);
    const replies = (await request(app).get(`/api/comments/${root._id}/replies`)).body.data;
    expect(replies).toHaveLength(2);
  });
});

describe('PATCH /api/comments/:id', () => {
  let c;
  beforeEach(async () => {
    c = (await post(a.auth, { videoId: video._id, content: 'ban đầu' })).body.data;
  });

  test('người viết sửa được → nội dung mới, có editedAt', async () => {
    const res = await edit(a.auth, c._id, 'đã sửa');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ content: 'đã sửa' });
    expect(res.body.data.editedAt).toBeTruthy();
  });

  test('người khác, kể cả chủ video, không sửa được → 403', async () => {
    expect((await edit(b.auth, c._id, 'x')).status).toBe(403);
    expect((await edit(owner.auth, c._id, 'x')).status).toBe(403);
  });

  test('nội dung rỗng / quá dài → 400', async () => {
    expect((await edit(a.auth, c._id, '   ')).status).toBe(400);
    expect((await edit(a.auth, c._id, 'a'.repeat(501))).status).toBe(400);
  });

  test('sửa thành nội dung vi phạm → bị ẩn, trừ bộ đếm; sửa lại sạch → hiện lại', async () => {
    expect((await Video.findById(video._id)).commentCount).toBe(1);
    verdict('rejected', 0.97);
    expect((await edit(a.auth, c._id, 'nội dung xấu')).body.data.moderationStatus).toBe('rejected');
    expect((await Video.findById(video._id)).commentCount).toBe(0);
    verdict('approved', 0.02);
    expect((await edit(a.auth, c._id, 'nội dung sạch')).body.data.moderationStatus).toBe('approved');
    expect((await Video.findById(video._id)).commentCount).toBe(1);
  });

  test('bình luận bị người kiểm duyệt ẩn → không sửa được', async () => {
    await Comment.updateOne({ _id: c._id }, { moderationStatus: 'rejected', 'moderation.reviewedBy': owner.user._id });
    expect((await edit(a.auth, c._id, 'lách')).status).toBe(409);
  });
});
