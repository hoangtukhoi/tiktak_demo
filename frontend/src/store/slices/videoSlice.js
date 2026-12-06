import { create } from 'zustand';
import { persist } from 'zustand/middleware';

const useVideoStore = create(persist(
  (set) => ({
    // Trình duyệt chặn autoplay có tiếng -> mặc định tắt tiếng, người dùng bật 1 lần là nhớ
    isMuted: true,
    volume: 0.8,
    currentVideoId: null,
    // Phụ đề: bật 1 lần thì các video sau cũng hiện (như TikTok)
    captionsOn: false,
    toggleMute: () => set((s) => ({ isMuted: !s.isMuted })),
    setVolume: (v) => set({ volume: v }),
    setCurrentVideoId: (id) => set({ currentVideoId: id }),
    setCaptionsOn: (on) => set({ captionsOn: on }),
  }),
  { name: 'video-prefs', partialize: (s) => ({ isMuted: s.isMuted, volume: s.volume, captionsOn: s.captionsOn }) }
));

export default useVideoStore;
