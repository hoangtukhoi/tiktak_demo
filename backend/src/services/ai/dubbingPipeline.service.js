const AudioTrack = require('../../models/AudioTrack');
const Video = require('../../models/Video');
const storageService = require('../storage.service');
const notificationService = require('../notification.service');
const { emitToUser } = require('../../sockets/notification.socket');
const { translateSegments } = require('./translation.service');
const { synthesizeSegments } = require('./textToSpeech.service');
const { langLabel, buildVtt, saveSubtitle } = require('./subtitle.service');
const captionsService = require('../captions.service');

/**
 * Pipeline lồng tiếng:
 *   phụ đề gốc (captions.service: Whisper tự nhận diện ngôn ngữ + nhận dạng lời thoại;
 *               đã có sẵn thì dùng lại, chưa có thì nhận dạng ngay)
 *     → NLLB dịch từng segment TỪ ngôn ngữ đã nhận diện  (AI /translate)
 *     → phụ đề VTT bản dịch                               (backend tự tạo)
 *     → edge-tts đọc bản dịch, khớp thời lượng             (AI /tts)
 *     → upload mp3 lên storage; frontend phát audio này thay tiếng gốc
 */
exports.runDubbingPipeline = async (audioTrackId, onProgress) => {
  const track = await AudioTrack.findById(audioTrackId);
  if (!track) throw new Error('AudioTrack not found');
  const video = await Video.findById(track.videoId);
  if (!video) throw new Error('Video not found');

  const report = async (status, percent, message) => {
    track.status = status;
    await track.save();
    onProgress?.(percent, message);
    emitToUser(video.userId, 'dubbing:progress', {
      trackId: String(track._id),
      videoId: String(video._id),
      targetLang: track.targetLang,
      status,
      progress: percent,
      message,
    });
  };

  try {
    if (!captionsService.mediaUrlOf(video)) throw new Error('Video này không có file MP4 để lồng tiếng (video mẫu dạng HLS chưa hỗ trợ)');

    // 1. Phụ đề gốc: nhận diện ngôn ngữ + lời thoại (dùng lại nếu đã có)
    await report('transcribing', 10, 'Đang nhận dạng lời thoại');
    const caption = await captionsService.ensureCaption(video);
    if (caption.status === 'none' || !caption.segments?.length) throw new Error('Video không có lời thoại để dịch');
    const sourceLang = caption.lang;
    if (!captionsService.CODES.includes(sourceLang)) {
      throw new Error(`Chưa hỗ trợ dịch từ ngôn ngữ của video (${sourceLang || 'không xác định'})`);
    }
    if (sourceLang === track.targetLang) throw new Error(`Video đã nói ${langLabel(sourceLang)}, không cần dịch sang chính nó`);
    const segments = caption.segments.map((s) => ({ start: s.start, end: s.end, text: s.text }));
    track.sourceLang = sourceLang;
    track.transcript = caption.text;
    if (caption.model) track.modelVersion = caption.model;
    await track.save();

    // 2. Dịch
    await report('translating', 40, `Đang dịch từ ${langLabel(sourceLang)} sang ${langLabel(track.targetLang)}`);
    const translated = await translateSegments(segments, sourceLang, track.targetLang);
    track.translatedText = translated.map((s) => s.translatedText).join(' ');
    track.segments = translated
      .filter((s) => s.translatedText)
      .map((s) => ({ start: s.start, end: Math.max(s.end, s.start + 0.5), text: s.translatedText }));
    track.subtitleUrl = await saveSubtitle(video._id, track.targetLang, translated, 'translatedText');
    await track.save();

    // 3. Đọc bản dịch
    await report('synthesizing', 65, 'Đang tổng hợp giọng nói');
    const totalSec = (video.durationMs || 0) / 1000 || segments[segments.length - 1].end;
    const tts = await synthesizeSegments(translated, track.targetLang, totalSec);
    if (tts.buffer) {
      track.audioUrl = await storageService.uploadBuffer(
        `${video._id}/dubbed/${track.targetLang}-${Date.now()}.${tts.format}`,
        tts.buffer,
        tts.format === 'mp3' ? 'audio/mpeg' : undefined,
        storageService.BUCKETS.AUDIO,
        storageService.IMMUTABLE_CACHE
      );
    }

    track.error = null;
    await report('done', 100, 'Hoàn tất');
    await Video.findByIdAndUpdate(video._id, { $addToSet: { audioTracks: track._id } });

    await notificationService
      .createNotification(video.userId, 'dubbing_done', {
        videoId: video._id,
        videoThumbnail: video.thumbnailUrl,
        message: `Video của bạn đã có bản lồng tiếng ${langLabel(track.targetLang)}`,
      })
      .catch(() => {});

    return track;
  } catch (err) {
    track.status = 'failed';
    track.error = err.message;
    await track.save();
    emitToUser(video.userId, 'dubbing:progress', {
      trackId: String(track._id),
      videoId: String(video._id),
      targetLang: track.targetLang,
      status: 'failed',
      progress: 100,
      message: err.message,
    });
    throw err;
  }
};

exports.buildVtt = buildVtt;
