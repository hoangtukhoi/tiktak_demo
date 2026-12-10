import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const BACKEND = process.env.BACKEND_URL || 'http://localhost:5000';

const proxy = {
  '/api': BACKEND,
  '/socket.io': { target: BACKEND, ws: true },
  // Link chia sẻ ngắn /s/<id> (trang có khung xem trước cho Facebook/Messenger/Zalo)
  '^/s/[^/]+$': BACKEND,
};
// Cho phép mở qua Cloudflare Tunnel (link https://xxx.trycloudflare.com khi demo)
const allowedHosts = ['.trycloudflare.com'];

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  server: {
    // backend .env: FRONTEND_URL=http://localhost:3000 (CORS + Socket.IO)
    port: 3000,
    proxy,
    allowedHosts,
  },
  // npm run demo: bản đã build, nhanh hơn nhiều khi xem qua tunnel
  preview: { port: 3000, proxy, allowedHosts },
});
