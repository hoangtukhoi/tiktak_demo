const express = require('express');
const router = express.Router();
const searchController = require('../controllers/search.controller');
const { optionalAuth } = require('../middlewares/auth.middleware');

// Lịch sử / gợi ý tìm kiếm — tài khoản hoặc khách có X-Guest-Id
router.get('/history', optionalAuth, searchController.getHistory);
router.delete('/history', optionalAuth, searchController.clearHistory);
router.get('/suggest', optionalAuth, searchController.suggest);
router.get('/discover', optionalAuth, searchController.discover);

module.exports = router;
