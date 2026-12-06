/**
 * Phụ đề gốc: AI nhận diện ngôn ngữ người nói → lồng tiếng dịch từ đúng ngôn ngữ đó
 * (trước đây luôn coi là tiếng Việt nên video tiếng Anh không dịch được sang tiếng Việt).
 */
jest.mock('../../src/jobs/queue', () => ({
  dubbingQueue: { add: jest.fn(async () => ({ id: 'job-1' })) },
  transcodeQueue: { add: jest.fn(async () => ({ id: 'job-t' })) },
  setProgress: jest.fn(),
  getProgress: jest.fn(),
}));
jest.mock('../../src/services/ai/speechToText.service', () => ({ transcribe: jest.fn() }));
jest.mock('../../src/services/ai/translation.service', () => ({
  translateSegments: jest.fn(async (segs, from, to) => segs.map((s) => ({ ...s, translatedText: `[${from}->${to}] ${s.text}` }))),
}));
jest.mock('../../src/services/ai/textToSpeech.service', () => ({
  synthesizeSegments: jest.fn(async () => ({ buffer: Buffer.from('mp3'), format: 'mp3' })),
}));
jest.mock('../../src/services/storage.service', () => ({
  ...jest.requireActual('../../src/services/storage.service'),
  uploadBuffer: jest.fn(async (key) => `http://files/${key}`),
}));

const request = require('supertest');
const app = require('../../src/app');
const AudioTrack = require('../../src/models/AudioTrack');
const Caption = require('../../src/models/Caption');
const Subtitle = require('../../src/models/Subtitle');
const Video = require('../../src/models/Video');
const { dubbingQueue } = require('../../src/jobs/queue');
const { transcribe } = require('../../src/services/ai/speechToText.service');
const { translateSegments } = require('../../src/services/ai/translation.service');
const captionsService = require('../../src/services/captions.service');
const { runDubbingPipeline } = require('../../src/services/ai/dubbingPipeline.service');
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

const EN = {
  language: 'en', languageProbability: 0.97, duration: 6, model: 'small',
  text: 'Hello everyone. Welcome to my channel.',
  segments: [{ start: 0, end: 2.5, text: 'Hello everyone.' }, { start: 2.6, end: 5.8, text: 'Welcome to my channel.' }],
};

beforeEach(() => {
  dubbingQueue.add.mockClear();
  transcribe.mockReset();
  translateSegments.mockClear();
});

describe('API phụ đề gốc', () => {
  let owner; let video;
  beforeEach(async () => {
    owner = await createUser();
    video = await createVideo(owner.user, { originalUrl: 'http://files/v.mp4', hlsUrl: 'http://files/720p.mp4' });
  });

  test('chưa có → missing; khách yêu cầu tạo → xếp 1 job, gọi lại không xếp trùng', async () => {
    let res = await request(app).get(`/api/dubbing/captions/${video._id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('missing');

    res = await request(app).post(`/api/dubbing/captions/${video._id}`);
    expect(res.status).toBe(202);
    expect(res.body.data.status).toBe('pending');
    expect(dubbingQueue.add).toHaveBeenCalledWith('caption', { videoId: String(video._id) });

    await request(app).post(`/api/dubbing/captions/${video._id}`);
    expect(dubbingQueue.add).toHaveBeenCalledTimes(1);
  });

  test('tạo lại (force) chỉ chủ video; video đang chờ kiểm duyệt thì không tạo', async () => {
    await Caption.create({ videoId: video._id, status: 'done', lang: 'vi', segments: [{ start: 0, end: 1, text: 'x' }] });
    const stranger = await createUser();
    expect((await request(app).post(`/api/dubbing/captions/${video._id}`).set(stranger.auth).send({ force: true })).status).toBe(403);
    const res = await request(app).post(`/api/dubbing/captions/${video._id}`).set(owner.auth).send({ force: true });
    expect(res.status).toBe(202);
    expect(dubbingQueue.add).toHaveBeenCalledTimes(1);

    const held = await createVideo(owner.user, { moderationHold: true });
    expect((await request(app).post(`/api/dubbing/captions/${held._id}`).set(owner.auth)).status).toBe(409);
    expect((await request(app).post(`/api/dubbing/captions/${held._id}`)).status).toBe(404); // người khác: không thấy video
  });

  test('nhận dạng xong: lưu ngôn ngữ + lời thoại, cập nhật ngôn ngữ gốc của video', async () => {
    transcribe.mockResolvedValue(EN);
    await captionsService.generateCaptions(video._id);

    // Không có người đăng chọn ngôn ngữ → để AI tự nhận diện (language = null)
    expect(transcribe).toHaveBeenCalledWith('http://files/720p.mp4', null);
    const res = await request(app).get(`/api/dubbing/captions/${video._id}`);
    expect(res.body.data).toMatchObject({
      status: 'done', lang: 'en', langName: 'English', langSupported: true,
      segments: [{ start: 0, end: 2.5, text: 'Hello everyone.' }, { start: 2.6, end: 5.8, text: 'Welcome to my channel.' }],
    });
    expect((await Video.findById(video._id).lean()).sourceLang).toBe('en');
    expect(await Subtitle.countDocuments({ videoId: video._id, lang: 'en' })).toBe(1);
  });

  test('bản lồng tiếng cũ dịch nhầm từ tiếng Việt → đánh dấu thất bại để tạo lại; nhận diện không chắc thì giữ nguyên', async () => {
    await AudioTrack.create({ videoId: video._id, sourceLang: 'vi', targetLang: 'ja', status: 'done' });
    transcribe.mockResolvedValue({ ...EN, languageProbability: 0.4 });
    await captionsService.generateCaptions(video._id);
    expect((await AudioTrack.findOne({ videoId: video._id }).lean()).status).toBe('done');
    expect((await Video.findById(video._id).lean()).sourceLang).toBe('vi');

    transcribe.mockResolvedValue(EN);
    await captionsService.generateCaptions(video._id);
    const t = await AudioTrack.findOne({ videoId: video._id }).lean();
    expect(t.status).toBe('failed');
    expect(t.error).toMatch(/English/);
  });

  test('video không có lời thoại → none, yêu cầu lồng tiếng bị từ chối', async () => {
    transcribe.mockResolvedValue({ ...EN, text: '', segments: [] });
    await captionsService.generateCaptions(video._id);
    expect((await Caption.findOne({ videoId: video._id }).lean()).status).toBe('none');
    const res = await request(app).post('/api/dubbing/request').set(owner.auth).send({ videoId: video._id, targetLang: 'en' });
    expect(res.status).toBe(409);
  });

  test('người đăng tự chọn ngôn ngữ lúc tải lên → dùng ngôn ngữ đó, không nhận diện', async () => {
    const manual = await createVideo(owner.user, { originalUrl: 'http://files/m.mp4', sourceLang: 'ja', sourceLangManual: true });
    transcribe.mockResolvedValue({ ...EN, language: 'ja', languageProbability: 1 });
    await captionsService.generateCaptions(manual._id);
    expect(transcribe).toHaveBeenCalledWith('http://files/m.mp4', 'ja');
  });
});

describe('Lồng tiếng dùng ngôn ngữ đã nhận diện', () => {
  let owner; let video;
  beforeEach(async () => {
    owner = await createUser();
    video = await createVideo(owner.user, { originalUrl: 'http://files/v.mp4', hlsUrl: 'http://files/720p.mp4', durationMs: 6000 });
  });

  test('video tiếng Anh → dịch sang tiếng Việt từ "en" (trình duyệt gửi sourceLang sai cũng bỏ qua)', async () => {
    let res = await request(app).post('/api/dubbing/request').set(owner.auth).send({ videoId: video._id, targetLang: 'vi', sourceLang: 'vi' });
    expect(res.status).toBe(202);

    transcribe.mockResolvedValue(EN);
    const track = await runDubbingPipeline(res.body.data.trackId);
    expect(transcribe).toHaveBeenCalledTimes(1); // nhận dạng 1 lần, lưu thành phụ đề gốc
    expect(translateSegments).toHaveBeenCalledWith(expect.any(Array), 'en', 'vi');
    expect(track).toMatchObject({ status: 'done', sourceLang: 'en', targetLang: 'vi' });
    expect(track.segments[0].text).toBe('[en->vi] Hello everyone.');
    expect((await Caption.findOne({ videoId: video._id }).lean()).status).toBe('done');

    // Ngôn ngữ thứ 2: dùng lại phụ đề gốc, không nhận dạng lại
    res = await request(app).post('/api/dubbing/request').set(owner.auth).send({ videoId: video._id, targetLang: 'ja' });
    await runDubbingPipeline(res.body.data.trackId);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(translateSegments).toHaveBeenLastCalledWith(expect.any(Array), 'en', 'ja');
  });

  test('chọn đúng ngôn ngữ gốc → 400; job đã xếp trước khi biết ngôn ngữ thì thất bại với lý do rõ', async () => {
    const res = await request(app).post('/api/dubbing/request').set(owner.auth).send({ videoId: video._id, targetLang: 'en' });
    expect(res.status).toBe(202); // chưa nhận diện xong → vẫn nhận
    transcribe.mockResolvedValue(EN);
    await expect(runDubbingPipeline(res.body.data.trackId)).rejects.toThrow(/không cần dịch/);

    const again = await request(app).post('/api/dubbing/request').set(owner.auth).send({ videoId: video._id, targetLang: 'en', force: true });
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/ngôn ngữ gốc/);
  });
});
