/**
 * Chạy xét nhóm lượt xem video (services/videoPool.service.js) định kỳ trong tiến trình API (server.js —
 * worker không kết nối MongoDB). Chu kỳ: VIDEO_POOL_INTERVAL_MIN phút (mặc định 10), chạy 1 lần lúc khởi động.
 */
const { evaluatePools } = require('../services/videoPool.service');

function startVideoPoolScheduler() {
  const minutes = Math.max(1, Number(process.env.VIDEO_POOL_INTERVAL_MIN) || 10);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await evaluatePools();
      if (r.promoted || r.stopped) {
        console.log(`[video-pool] mặt bằng ${r.baseline.toFixed(3)} · lên nhóm ${r.promoted} · dừng đẩy ${r.stopped}`);
      }
    } catch (err) {
      console.error('[video-pool] Lỗi xét nhóm lượt xem:', err.message);
    } finally {
      running = false;
    }
  };
  tick();
  const timer = setInterval(tick, minutes * 60 * 1000);
  timer.unref?.();
  return timer;
}

module.exports = { startVideoPoolScheduler };
