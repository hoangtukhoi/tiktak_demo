import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Clock, Maximize, Minimize, Play, VideoOff } from 'lucide-react';
import Spinner from '../common/Spinner';

/** Khi video chưa có nguồn phát: đang xử lý / lỗi / chưa có file */
export function VideoPlaceholder({ video, label, contain = false }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-[#161412] text-white/70">
      {video?.thumbnailUrl && <img src={video.thumbnailUrl} alt="" className={`absolute inset-0 h-full w-full ${contain ? 'object-contain' : 'object-cover'} opacity-40`}onError={(e) => (e.currentTarget.style.display = 'none')} />}
      {label && (
        <span className="relative flex flex-col items-center gap-2 px-6 text-center text-sm font-medium">
          {/xử lý/.test(label) ? <Clock size={28} strokeWidth={1.5} /> : <VideoOff size={28} strokeWidth={1.5} />}
          {label}
        </span>
      )}
    </div>
  );
}

const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;

/** Lớp hiển thị video. Trạng thái phát lấy từ useVideoPlayer (gọi ở VideoCard để dùng chung cho phụ đề/lồng tiếng). */
export default function VideoPlayer({ video, player, near }) {
  const { videoRef, attachRef, barRef, bind, paused, buffering, error, seek } = player;
  const trackRef = useRef(null);
  const boxRef = useRef(null);
  const playable = video.src && !error;
  const scrub = (e) => {
    const r = trackRef.current.getBoundingClientRect();
    seek((e.clientX - r.left) / r.width);
  };

  // Kích thước thật của video: lấy từ DB trước, cập nhật lại khi <video> nạp metadata
  const [dims, setDims] = useState(() => ({ w: video.width || 0, h: video.height || 0 }));
  useEffect(() => { setDims({ w: video.width || 0, h: video.height || 0 }); }, [video._id, video.width, video.height]);
  const landscape = dims.w > 0 && dims.h > 0 && dims.w > dims.h;

  const [isFs, setIsFs] = useState(false);
  useEffect(() => {
    const onChange = () => {
      const on = !!boxRef.current && fsElement() === boxRef.current;
      setIsFs(on);
      if (!on) try { screen.orientation?.unlock?.(); } catch { /* không hỗ trợ */ }
    };
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
    };
  }, []);

  const enterFullscreen = async (e) => {
    e.stopPropagation();
    const box = boxRef.current;
    const req = box?.requestFullscreen || box?.webkitRequestFullscreen;
    if (req) {
      try {
        await req.call(box);
        // Xoay ngang (Android/Chrome); trình duyệt không hỗ trợ thì bỏ qua
        await screen.orientation?.lock?.('landscape')?.catch(() => {});
        return;
      } catch { /* rơi xuống phương án iOS */ }
    }
    // iPhone Safari: chỉ cho thẻ <video> vào toàn màn hình (trình phát gốc tự xoay ngang)
    videoRef.current?.webkitEnterFullscreen?.();
  };
  const exitFullscreen = (e) => {
    e.stopPropagation();
    (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {});
  };

  const onLoadedMetadata = (e) => {
    const v = e.currentTarget;
    if (v.videoWidth && v.videoHeight) setDims({ w: v.videoWidth, h: v.videoHeight });
    bind.onLoadedMetadata?.(e);
  };

  return (
    <div ref={boxRef} className="absolute inset-0 bg-black">
      {playable && near ? (
        <video ref={attachRef} poster={video.thumbnailUrl || undefined}
          className={`absolute inset-0 h-full w-full ${landscape || isFs ? 'object-contain' : 'object-cover'}`}
          {...bind} onLoadedMetadata={onLoadedMetadata} />
      ) : (
        <VideoPlaceholder video={video} contain={landscape}
          label={error ? 'Không phát được video' : video.status && video.status !== 'ready' ? 'Video đang được xử lý' : !video.src ? 'Chưa có nguồn phát' : ''} />
      )}

      {/* Video ngang: nút "Toàn màn hình" ngay dưới khung video */}
      {playable && landscape && !isFs && (
        <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2" style={{ aspectRatio: `${dims.w} / ${dims.h}` }}>
          <button onClick={enterFullscreen} aria-label="Xem toàn màn hình" title="Xem toàn màn hình"
            className="pointer-events-auto absolute left-1/2 top-full z-20 mt-3 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-white/15 px-3.5 py-1.5 text-xs font-semibold text-white backdrop-blur transition-colors hover:bg-white/25">
            <Maximize size={14} /> Toàn màn hình
          </button>
        </div>
      )}
      {isFs && (
        <button onClick={exitFullscreen} aria-label="Thoát toàn màn hình" title="Thoát toàn màn hình"
          className="absolute left-4 top-4 z-30 grid h-10 w-10 place-items-center rounded-full bg-black/50 text-white transition-colors hover:bg-black/70">
          <Minimize size={18} />
        </button>
      )}

      <AnimatePresence>
        {paused && (
          <motion.div className="pointer-events-none absolute inset-0 grid place-items-center"
            initial={{ opacity: 0, scale: 1.2 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
            <Play size={64} fill="white" strokeWidth={0} className="text-white opacity-80 drop-shadow-lg" />
          </motion.div>
        )}
      </AnimatePresence>
      {buffering && !paused && playable && <div className="pointer-events-none absolute inset-0 grid place-items-center text-white/80"><Spinner size={34} /></div>}

      {playable && (
        <div ref={trackRef} className="group absolute inset-x-0 bottom-0 z-20 flex h-3 cursor-pointer items-end"
          onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); scrub(e); }}
          onPointerMove={(e) => e.buttons && scrub(e)} onClick={(e) => e.stopPropagation()}
          role="slider" aria-label="Tua video" aria-valuemin={0} aria-valuemax={100}>
          <div className="h-[2px] w-full bg-white/25 transition-all duration-150 group-hover:h-1">
            <div ref={barRef} className="h-full w-full origin-left scale-x-0 bg-white" />
          </div>
        </div>
      )}
    </div>
  );
}
