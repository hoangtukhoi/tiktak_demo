const path = require('path');
const os = require('os');
const fs = require('fs');
const fsp = require('fs/promises');
const { Worker } = require('bullmq');
const ffmpeg = require('fluent-ffmpeg');

const redis = require('../config/redis');
const Video = require('../models/Video');
const User = require('../models/User');
const storageService = require('../services/storage.service');
const notificationService = require('../services/notification.service');
const { moderateVideo } = require('../services/videoModeration.service');
const { emitToUser } = require('../sockets/notification.socket');
const { setProgress } = require('./queue');

const { queueAutoDubbing } = require('../services/autoDubbing.service');

// fluent-ffmpeg tự đọc biến môi trường FFMPEG_PATH / FFPROBE_PATH nếu ffmpeg
// không nằm trong PATH (Windows: VD C:\ffmpeg\bin\ffmpeg.exe).

// Cạnh ngắn tối đa của bản nén (720 = 720p). Đổi qua .env TRANSCODE_MAX_SIDE.
const MAX_SIDE = Number(process.env.TRANSCODE_MAX_SIDE) || 720;

let ffmpegAvailable = null;
async function checkFfmpeg() {
  if (ffmpegAvailable !== null) return ffmpegAvailable;
  ffmpegAvailable = await new Promise((resolve) => {
    ffmpeg.getAvailableFormats((err) => resolve(!err));
  });
  if (!ffmpegAvailable) {
    console.warn('[transcode] Không tìm thấy ffmpeg — video sẽ phát bằng file gốc (chậm). Cài ffmpeg hoặc đặt FFMPEG_PATH.');
  }
  return ffmpegAvailable;
}

function probe(file) {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(file, (err, data) => {
      if (err) return resolve(null);
      const vStream = data.streams?.find((s) => s.codec_type === 'video');
      // Video quay dọc trên điện thoại thường có rotate 90/270
      const rotation = Math.abs(Number(vStream?.tags?.rotate || vStream?.side_data_list?.[0]?.rotation || 0));
      const swap = rotation === 90 || rotation === 270;
      resolve({
        durationMs: Math.round((Number(data.format?.duration) || 0) * 1000),
        width: (swap ? vStream?.height : vStream?.width) || 0,
        height: (swap ? vStream?.width : vStream?.height) || 0,
        hasVideo: Boolean(vStream),
      });
    });
  });
}

/**
 * Nén về H.264/AAC, cạnh ngắn ≤ MAX_SIDE, `+faststart` để trình duyệt
 * phát được ngay khi mới tải vài trăm KB đầu (không phải chờ tải hết file).
 */
function transcodeMp4(input, output, onPercent) {
  // Giữ tỉ lệ, cạnh ngắn tối đa MAX_SIDE, kích thước chia hết cho 2 (yêu cầu của H.264)
  const scale =
    `scale='if(gte(iw,ih),-2,trunc(min(${MAX_SIDE},iw)/2)*2)':` +
    `'if(gte(iw,ih),trunc(min(${MAX_SIDE},ih)/2)*2,-2)'`;
  return new Promise((resolve, reject) => {
    ffmpeg(input)
      .outputOptions([
        '-map', '0:v:0',
        '-map', '0:a:0?',
        '-vf', scale,
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '24',
        '-profile:v', 'main',
        '-pix_fmt', 'yuv420p',
        '-maxrate', '2500k',
        '-bufsize', '5000k',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-ac', '2',
        '-movflags', '+faststart',
      ])
      .on('progress', (p) => p.percent && onPercent?.(Math.min(100, p.percent)))
      .on('end', resolve)
      .on('error', reject)
      .save(output);
  });
}

function extractThumbnail(input, folder) {
  return new Promise((resolve) => {
    ffmpeg(input)
      .screenshots({ timestamps: ['10%'], filename: 'thumb.jpg', folder, size: '540x?' })
      .on('end', () => resolve(path.join(folder, 'thumb.jpg')))
      .on('error', (err) => {
        console.warn('[ffmpeg] Thumbnail extraction failed:', err.message);
        resolve(null); // non-fatal
      });
  });
}

/** Tải ảnh bìa người đăng tự chọn về để kiểm duyệt cùng khung hình */
async function downloadCover(video, workDir) {
  if (!video.customThumbnail || !video.thumbnailUrl) return null;
  const key = storageService.keyFromUrl(video.thumbnailUrl, storageService.BUCKETS.THUMBNAILS);
  if (!key) throw new Error('không đọc được ảnh bìa');
  return storageService.downloadToFile(storageService.BUCKETS.THUMBNAILS, key, path.join(workDir, 'cover'));
}

/** Báo cho chủ video kết quả kiểm duyệt tự động */
const notifyModeration = (video, context, reason) =>
  notificationService
    .createNotification(video.userId, 'moderation', {
      context,
      videoId: video._id,
      excerpt: String(video.title || '').slice(0, 120),
      reason: reason || undefined,
    })
    .catch((err) => console.warn('[transcode] moderation notify failed:', err.message));

async function processTranscodeJob(job) {
  const { videoId, sourceKey, sourceBucket } = job.data;
  const video = await Video.findById(videoId);
  if (!video) throw new Error(`Không tìm thấy video ${videoId}`);
  if (video.status === 'deleted') return { videoId, status: 'deleted' };

  // stage: 'review' khi đang kiểm duyệt (trang Tải lên dùng để hiện đúng bước)
  const report = async (percent, message, stage = 'process') => {
    const p = Math.round(percent);
    await job.updateProgress(p);
    await setProgress(job.id, { status: 'processing', stage, percent: p, message, videoId });
    emitToUser(video.userId, 'transcode:progress', { videoId, percent: p, message });
  };

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tiktak-transcode-'));

  try {
    if (video.status !== 'ready') await Video.findByIdAndUpdate(videoId, { status: 'processing' });
    await report(5, 'Đang chuẩn bị xử lý video');

    // Chạy lại (retry hoặc script retranscode) trên video đã ready thì không kiểm duyệt lại
    const firstTime = video.status !== 'ready';
    const updates = {};
    let modUpdates = null; // kết quả quét (moderationStatus / hold / flagReason)
    let thumbnailUrl = video.thumbnailUrl || null;
    let localSource = null;
    let meta = null;

    if ((await checkFfmpeg()) && sourceKey) {
      await report(10, 'Đang tải file video để xử lý');
      localSource = path.join(workDir, 'source' + (path.extname(sourceKey) || '.mp4'));
      await storageService.downloadToFile(sourceBucket || storageService.BUCKETS.VIDEOS, sourceKey, localSource);

      await report(15, 'Đang đọc thông tin video');
      meta = await probe(localSource);
      if (meta && !meta.hasVideo) throw new Error('File tải lên không có luồng video');
    }

    // ── Kiểm duyệt hình ảnh trước khi nén ──
    let verdict = null;
    if (firstTime) {
      await report(20, 'Đang quét nội dung video', 'review');
      verdict = await moderateVideo({
        source: localSource,
        workDir,
        durationMs: meta?.durationMs,
        loadCover: () => downloadCover(video, workDir),
      });
      // Điểm quét luôn được lưu (để thống kê), còn kết quả kiểm duyệt chỉ áp khi chưa ai quyết định
      updates.moderation = { score: verdict.score, source: verdict.source };
      modUpdates = {
        moderationStatus: verdict.status,
        moderationHold: verdict.status !== 'approved',
        flagReason: verdict.reason,
      };
      // Admin đã duyệt / gỡ video trong lúc đang quét → giữ quyết định của admin
      const fresh = await Video.findById(videoId).select('moderationStatus').lean();
      if (fresh && fresh.moderationStatus !== 'pending') {
        modUpdates = null;
        verdict = { ...verdict, status: fresh.moderationStatus, overridden: true };
      }
    }

    if (verdict?.status === 'removed' && modUpdates) {
      // Bị chặn → không nén, không lồng tiếng. Vẫn để 'ready' như video admin gỡ để admin xem lại và khôi phục được.
      // Điều kiện moderationStatus 'pending' nằm ngay trong filter: admin bấm đúng lúc này thì quyết định của admin thắng.
      const blocked = await Video.findOneAndUpdate(
        { _id: videoId, status: { $ne: 'deleted' }, moderationStatus: 'pending' },
        { ...updates, ...modUpdates, status: 'ready', processedAt: new Date() }
      );
      if (blocked) {
        if (blocked.status !== 'ready') {
          await User.findByIdAndUpdate(video.userId, { $inc: { videoCount: 1 } });
          await notifyModeration(video, 'video_removed', verdict.reason);
        }
        await setProgress(job.id, { status: 'completed', percent: 100, message: 'Video vi phạm tiêu chuẩn cộng đồng', videoId });
        return { videoId, status: 'removed' };
      }
      modUpdates = null; // admin vừa quyết định → xử lý tiếp như bình thường
    }

    if (localSource) {
      await report(25, 'Đang tạo ảnh bìa');
      // Ảnh bìa người đăng tự chọn thì giữ nguyên
      const thumbLocal = video.customThumbnail && thumbnailUrl ? null : await extractThumbnail(localSource, workDir);
      if (thumbLocal && fs.existsSync(thumbLocal)) {
        thumbnailUrl = await storageService.uploadFile(
          `${videoId}/thumb-${Date.now()}.jpg`,
          thumbLocal,
          storageService.BUCKETS.THUMBNAILS,
          storageService.IMMUTABLE_CACHE
        );
      }

      await report(30, `Đang nén video ${MAX_SIDE}p`);
      const outLocal = path.join(workDir, 'out.mp4');
      try {
        let lastPct = -1;
        await transcodeMp4(localSource, outLocal, (pct) => {
          // Chỉ báo khi tăng ≥ 3% để không spam Redis/socket
          if (pct - lastPct < 3) return;
          lastPct = pct;
          // 30% → 85% dành cho bước nén; không await để không chặn ffmpeg
          report(30 + pct * 0.55, `Đang nén video ${MAX_SIDE}p (${Math.round(pct)}%)`).catch(() => {});
        });
        await report(88, 'Đang lưu bản đã nén');
        updates.hlsUrl = await storageService.uploadFile(
          `${videoId}/${MAX_SIDE}p-${Date.now()}.mp4`,
          outLocal,
          storageService.BUCKETS.VIDEOS,
          storageService.IMMUTABLE_CACHE
        );
        const outMeta = await probe(outLocal);
        const outStat = await fsp.stat(outLocal);
        Object.assign(updates, {
          durationMs: outMeta?.durationMs || meta?.durationMs || 0,
          width: outMeta?.width || meta?.width || 0,
          height: outMeta?.height || meta?.height || 0,
          sizeBytes: outStat.size,
        });
      } catch (encErr) {
        // Nén lỗi → vẫn cho video lên sóng bằng file gốc
        console.warn('[transcode] Encode failed, fallback to original:', encErr.message);
        if (meta) Object.assign(updates, { durationMs: meta.durationMs, width: meta.width, height: meta.height });
      }
    }

    if (!updates.hlsUrl) updates.hlsUrl = video.hlsUrl || video.originalUrl;
    if (!thumbnailUrl) thumbnailUrl = `https://picsum.photos/seed/${videoId}/540/960`;
    updates.thumbnailUrl = thumbnailUrl;

    await report(95, 'Đang cập nhật trạng thái');

    // Video lần đầu sẵn sàng: đặt ready + kết quả kiểm duyệt + tăng videoCount (một lần).
    // Chạy lại (retry hoặc script retranscode) chỉ cập nhật URL/metadata,
    // không đụng tới moderationStatus (tránh "gỡ cờ" video đang bị flag/removed).
    // Kết quả quét chỉ ghi khi video vẫn 'pending' (điều kiện trong filter). Admin đã quyết định
    // trong lúc quét → filter không khớp → ghi lại phần còn lại, giữ nguyên quyết định của admin.
    const base = firstTime ? { ...updates, status: 'ready', processedAt: new Date() } : updates;
    let prev = null;
    if (modUpdates) {
      prev = await Video.findOneAndUpdate(
        { _id: videoId, status: { $ne: 'deleted' }, moderationStatus: 'pending' },
        { ...base, ...modUpdates }
      );
    }
    if (!prev) prev = await Video.findOneAndUpdate({ _id: videoId, status: { $ne: 'deleted' } }, base);
    if (prev && prev.status !== 'ready') {
      await User.findByIdAndUpdate(video.userId, { $inc: { videoCount: 1 } });
    }
    // Trạng thái kiểm duyệt thật sau khi ghi (có thể là quyết định của admin)
    const after = prev ? await Video.findById(videoId).select('moderationStatus moderationHold').lean() : null;

    await report(100, 'Xử lý video hoàn tất');
    await setProgress(job.id, {
      status: 'completed',
      percent: 100,
      message: 'Hoàn tất',
      videoId,
      url: updates.hlsUrl,
      thumbnailUrl,
    });

    if (prev && prev.status !== 'ready' && after?.moderationStatus === 'removed') {
      // Admin đã gỡ trong lúc quét → không báo "sẵn sàng", không lồng tiếng
    } else if (prev && prev.status !== 'ready' && after?.moderationHold) {
      // Chờ admin duyệt: thông báo cho người được tag và lồng tiếng chạy sau khi duyệt (admin.controller)
      await notifyModeration(video, 'video_pending');
    } else if (prev && prev.status !== 'ready') {
      await notificationService
        .createNotification(video.userId, 'video_ready', {
          videoId: video._id,
          videoThumbnail: thumbnailUrl,
          message: `Video "${video.title}" của bạn đã xử lý xong và sẵn sàng hiển thị!`,
        })
        .catch(() => {});
      // Báo cho những người được tag trong mô tả (chỉ khi video công khai)
      const readyVideo = await Video.findById(videoId).lean();
      if (readyVideo) {
        await require('../services/video.service')
          .notifyVideoMentions(readyVideo)
          .catch((err) => console.warn('[transcode] mention notify failed:', err.message));
      }
      // Phụ đề gốc: nhận diện ngôn ngữ + lời thoại. Xếp hàng TRƯỚC lồng tiếng để bản dịch dùng lại.
      // Người đăng tắt "Tạo phụ đề tự động" và không chọn lồng tiếng → chỉ tạo khi người xem bật phụ đề.
      if (readyVideo && (readyVideo.autoCaption || readyVideo.dubLangs?.length)) {
        await require('../services/captions.service')
          .queueCaptions(readyVideo)
          .catch((err) => console.warn('[transcode] queue captions failed:', err.message));
      }
      // Lồng tiếng tự động các ngôn ngữ đã chọn lúc tải lên (bản nháp thì chờ tới khi đăng)
      if (readyVideo?.dubLangs?.length && !readyVideo.isDraft) {
        await queueAutoDubbing(readyVideo).catch((err) => console.warn('[transcode] auto dubbing failed:', err.message));
      }
    }

    return { videoId, status: 'ready', url: updates.hlsUrl };
  } catch (err) {
    console.error(`[transcode] Job ${job.id} failed:`, err.message);
    // Chỉ đánh dấu failed nếu video chưa từng ready (không làm hỏng video đang phát)
    await Video.updateOne(
      { _id: videoId, status: { $nin: ['ready', 'deleted'] } },
      { status: 'failed', flagReason: err.message }
    );
    await setProgress(job.id, { status: 'failed', percent: 100, message: err.message, videoId });
    emitToUser(video.userId, 'transcode:progress', {
      videoId,
      percent: 100,
      status: 'failed',
      message: err.message,
    });
    throw err;
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

let workerInstance = null;

function startTranscodeWorker() {
  if (workerInstance) return workerInstance;
  workerInstance = new Worker('video-transcode', processTranscodeJob, {
    connection: redis,
    // Nén video tốn CPU → mặc định 1 job một lúc
    concurrency: Number(process.env.TRANSCODE_CONCURRENCY) || 1,
    // Video dài có thể nén vài phút → tăng thời gian khoá job
    lockDuration: 10 * 60 * 1000,
  });

  workerInstance.on('completed', (job) => {
    console.log(`[Worker] Job transcode ${job.id} hoàn tất`);
  });

  workerInstance.on('failed', (job, err) => {
    console.error(`[Worker] Job transcode ${job?.id} thất bại:`, err.message);
  });

  return workerInstance;
}

module.exports = {
  startTranscodeWorker,
  processTranscodeJob,
  transcodeMp4,
  probe,
};
