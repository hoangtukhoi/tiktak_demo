const express = require('express');
const router = express.Router();
const feedController = require('../controllers/feed.controller');
const { authenticate, optionalAuth } = require('../middlewares/auth.middleware');
router.get('/for-you', optionalAuth, feedController.getForYouFeed);
router.get('/following', authenticate, feedController.getFollowingFeed);
// Màn hình "Chọn sở thích" (tài khoản hoặc khách có X-Guest-Id)
router.get('/topics', feedController.getTopics);
router.get('/interests', optionalAuth, feedController.getInterests);
router.post('/interests', optionalAuth, feedController.saveInterests);
module.exports = router;
