/** Kiểm duyệt hình ảnh video: ngưỡng quyết định, lấy khung hình, phương án dự phòng */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../../src/services/ai/aiClient', () => ({ isMock: jest.fn(() => false), postQuick: jest.fn() }));
// ffmpeg giả: ghi ra 10 "khung hình"
jest.mock('fluent-ffmpeg', () => () => {
  const on = {};
  const cmd = {
    outputOptions: () => cmd,
    on: (event, fn) => { on[event] = fn; return cmd; },
    save: (pattern) => {
      for (let i = 1; i <= 10; i += 1) require('fs').writeFileSync(pattern.replace('%06d', String(i).padStart(6, '0')), `f${i}`);
      on.end();
    },
  };
  return cmd;
});

const aiClient = require('../../../src/services/ai/aiClient');
const svc = require('../../../src/services/videoModeration.service');

const ENV = ['VIDEO_MODERATION_MODE', 'VIDEO_MODERATION_FALLBACK', 'VIDEO_REVIEW_THRESHOLD', 'VIDEO_REJECT_THRESHOLD', 'VIDEO_REJECT_RATIO'];
let workDir;

beforeEach(() => {
  ENV.forEach((k) => delete process.env[k]);
  aiClient.isMock.mockReturnValue(false);
  aiClient.postQuick.mockReset();
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmod-'));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => fs.rmSync(workDir, { recursive: true, force: true }));

const scores = (bad, total, value = 0.95) => Array.from({ length: total }, (_, i) => (i < bad ? value : 0.01));

describe('decide', () => {
  test.each([
    ['mọi ảnh sạch', scores(0, 8), 'approved'],
    ['1 ảnh ngay dưới ngưỡng', scores(1, 8, 0.59), 'approved'],
    ['1 ảnh đúng ngưỡng nghi ngờ', scores(1, 8, 0.6), 'flagged'],
    ['nhiều ảnh vi phạm nhưng dưới 75%', scores(5, 8), 'flagged'],
    ['đúng 75% ảnh vi phạm', scores(6, 8), 'removed'],
    ['mọi ảnh ngay dưới ngưỡng chặn', scores(8, 8, 0.89), 'flagged'],
  ])('%s → %s', (_, list, expected) => expect(svc.decide(list).status).toBe(expected));

  test('semi: không tự chặn', () => {
    process.env.VIDEO_MODERATION_MODE = 'semi';
    expect(svc.decide(scores(8, 8)).status).toBe('flagged');
  });
});

describe('lấy khung hình', () => {
  test.each([[1000, 4], [8000, 1], [60000, 0.5], [320000, 0.1], [0, 0.5], [undefined, 0.5]])('%s ms → %s khung/giây', (ms, fps) =>
    expect(svc.frameRate(ms)).toBeCloseTo(fps));

  test('pickEvenly trải đều cả danh sách', () => {
    expect(svc.pickEvenly([1, 2, 3], 5)).toEqual([1, 2, 3]);
    expect(svc.pickEvenly([0, 1, 2, 3, 4, 5, 6, 7], 4)).toEqual([0, 2, 4, 6]);
  });
});

describe('moderateVideo', () => {
  const run = (extra) => svc.moderateVideo({ source: 'a.mp4', workDir, durationMs: 10000, ...extra });

  test('gửi khung hình cho AI service và trả kết quả', async () => {
    aiClient.postQuick.mockResolvedValue({ scores: scores(1, 10) });
    expect(await run()).toMatchObject({ status: 'flagged', score: 0.95, source: 'model' });
    const [url, body] = aiClient.postQuick.mock.calls[0];
    expect(url).toBe('/moderate/video');
    expect(Buffer.from(body.frames[0], 'base64').toString()).toBe('f1');
  });

  test('ảnh bìa tự chọn được quét cùng', async () => {
    const cover = path.join(workDir, 'cover');
    await require('sharp')({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).png().toFile(cover);
    aiClient.postQuick.mockResolvedValue({ scores: [...scores(0, 10), 0.99] });
    expect((await run({ loadCover: async () => cover })).status).toBe('flagged');
    expect(aiClient.postQuick.mock.calls[0][1].frames).toHaveLength(11);
  });

  test.each([
    ['AI service tắt', () => aiClient.postQuick.mockRejectedValue(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), {}],
    ['kết quả thiếu điểm', () => aiClient.postQuick.mockResolvedValue({ scores: [0.1] }), {}],
    ['thiếu ffmpeg', () => {}, { source: null }],
    ['không tải được ảnh bìa', () => {}, { loadCover: async () => { throw new Error('x'); } }],
  ])('%s → chờ duyệt; FALLBACK=allow → cho qua', async (_, setup, extra) => {
    setup();
    expect(await run(extra)).toMatchObject({ status: 'flagged', source: 'none' });
    process.env.VIDEO_MODERATION_FALLBACK = 'allow';
    expect(await run(extra)).toMatchObject({ status: 'approved', source: 'none' });
  });

  test('mode=off hoặc AI_MOCK → không quét', async () => {
    aiClient.isMock.mockReturnValue(true);
    expect((await run()).status).toBe('approved');
    aiClient.isMock.mockReturnValue(false);
    process.env.VIDEO_MODERATION_MODE = 'off';
    expect((await run()).status).toBe('approved');
    expect(aiClient.postQuick).not.toHaveBeenCalled();
  });
});
