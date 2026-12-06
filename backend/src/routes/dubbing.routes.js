const express = require('express');
const router = express.Router();
const dubbingController = require('../controllers/dubbing.controller');
const { authenticate, optionalAuth } = require('../middlewares/auth.middleware');
router.post('/request', authenticate, dubbingController.requestDubbing);
router.get('/languages', dubbingController.getSupportedLanguages);
router.get('/health', dubbingController.getAiHealth);
// optionalAuth: bản lồng tiếng của video riêng tư / bạn bè chỉ người xem được video mới lấy được
router.get('/:trackId/status', optionalAuth, dubbingController.getDubbingStatus);
router.get('/video/:videoId', optionalAuth, dubbingController.getVideoTracks);
// Phụ đề gốc (ngôn ngữ AI nhận diện + lời thoại). Khách xem được video cũng xem / yêu cầu tạo được.
router.get('/captions/:videoId', optionalAuth, dubbingController.getCaptions);
router.post('/captions/:videoId', optionalAuth, dubbingController.requestCaptions);
module.exports = router;
