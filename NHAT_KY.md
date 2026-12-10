# Nhật ký công việc — TikTak

Ghi lại những gì đã làm theo từng ngày (mới nhất ở trên cùng).
Mỗi lần làm thêm, thêm một mục ngày mới theo mẫu ở cuối file.

> Ngày của các mục trước 03/11/2026 được suy ra từ thời điểm sửa file trong dự án nên có thể lệch vài giờ.

---

## 07/12/2026 (Thứ Hai)

### Test tải bằng k6 — đã chạy, báo cáo ở `loadtest/REPORT-2026-12-07.md`
- **Kết quả:** chịu tốt **~50 người dùng cùng lúc** (p95 0,69 giây, 0% lỗi). 75 người: không lỗi nhưng p95 1,9 giây (tìm kiếm 3 giây). Thông lượng chững ở ~22–25 request/giây.
- **Nút thắt là MongoDB Atlas M0**, không phải VM: CPU VM ~5% ở mức 75 người; mỗi truy vấn tới Atlas ~37 ms, M0 giới hạn số thao tác / giây. Cách nâng (chưa làm): Atlas M10, cache Redis phần đọc lặp lại, giảm truy vấn feed / tìm kiếm.
- Mức 100 người bị nhiễu: có người dùng thật tải video lên trong lúc test (CPU lên 50–86%).
- Đã dọn dữ liệu giả (6.264 lượt xem — đã trả lại số lượt xem 109 video, 749 lịch sử tìm kiếm, 313 hồ sơ khách, 356 khoá Redis) và **đã xoá `LOADTEST_KEY`** khỏi `.env` trên VM.
- Thêm `PROFILE=level` (giữ đúng `VUS` người trong 2 phút) vào kịch bản.

#### Chuẩn bị test tải
- `loadtest/k6-tiktak.js`: mô phỏng khách lướt feed (gửi lượt xem, mở bình luận), tìm kiếm, xem trang cá nhân. Không tải file video, không tải lên / lồng tiếng / bình luận / thích. 4 mức: `smoke`, `load` (50 người), `stress` (25 → 500, tự dừng khi lỗi ≥ 1% hoặc p95 ≥ 1 giây), `spike` (0 → 300 trong 30 giây). Hướng dẫn: `loadtest/README.md`.
- Backend: `LOADTEST_KEY` trong `.env` (≥ 16 ký tự) + header `X-Loadtest-Key` → bỏ qua giới hạn chung và giới hạn đếm view (`rateLimit.middleware.js`); không đặt thì không có tác dụng. Test: `tests/unit/middlewares/loadTestKey.test.js`.
- `src/scripts/cleanLoadTest.js`: dọn lượt xem giả (trả lại viewCount / watchStats), lịch sử tìm kiếm, hồ sơ khách `loadtest_*`, cache Redis. Mặc định chỉ xem, `--apply` mới dọn.
- Cả bộ test: 967 pass.
- Đã deploy `rateLimit.middleware.js` + `cleanLoadTest.js` lên VM (backup `.env` cũ ở `~/backups/backend-env-*`).

### Sửa: tìm người dùng — đã theo dõi rồi vẫn hiện nút "Theo dõi"
- `GET /users/search` không trả `isFollowing` nên nút luôn ở trạng thái chưa theo dõi sau khi tải lại. Giờ trả kèm `isFollowing` khi đã đăng nhập (`user.controller.js` → `searchUsers`). Thêm test trong `searchSmart.int.test.js`. Đã deploy.

### Tìm kiếm thông minh hơn (làm theo `docs/PLAN_SEARCH.md`, cả 4 giai đoạn)
- **Lỗi cũ:** chỉ mục `$text` của MongoDB chỉ khớp nguyên từ, cài đặt tiếng Anh, nối các từ bằng HOẶC → gõ dở không ra, gõ sai không ra, "bún bò" ra cả video chỉ có chữ "bò", không tìm được theo tên tác giả hay lời nói trong video.
- **Chỉ mục mới trên Video** (`services/searchIndex.service.js`): `searchText` (tiêu đề + hashtag + tác giả + mô tả + 300 ký tự phụ đề, chữ thường, bỏ dấu), `captionText`, `authorName`, vector nội dung `embedding`.
  - Lưu / tạo video → tính ngay (hook trong `models/Video.js`). Sửa bằng update, có phụ đề mới, đổi username → đánh dấu, vòng quét mỗi phút (`server.js`) làm lại. Video cũ tự được lập chỉ mục ở lần quét đầu.
- **Khớp chữ** (`services/searchEngine.service.js`), 2 bộ máy chọn bằng `SEARCH_ENGINE`:
  - `basic` (mặc định, chạy mọi nơi kể cả test): gõ không dấu vẫn ra, từ cuối khớp kiểu gõ dở, **phải có đủ các từ**, khớp cả cụm xếp trên, gõ đúng dấu ("mèo") xếp trên chữ trùng khi bỏ dấu ("mẹo"), tìm được theo tên tác giả và lời nói trong video.
  - `atlas`: Atlas Search (bỏ dấu bằng icuFolding, chịu lỗi gõ 1 ký tự, autocomplete). Lỗi thì tự quay về `basic` 5 phút. Chỉ mục định nghĩa ở `src/search/atlasIndexes.js`, tạo bằng `node src/scripts/createSearchIndexes.js`. **Chưa tạo trên Atlas, chưa bật.**
  - Từ đồng nghĩa / viết tắt: `utils/searchSynonyms.js` ("đt" → "điện thoại", "bóng đá" ↔ "football"…). Tránh từ một âm tiết dễ trùng khi bỏ dấu (mèo/mẹo, chó/cho).
- **Sửa lỗi gõ:** dưới 3 kết quả → so với từ vựng (tiêu đề, hashtag, từ khoá phổ biến). 0 kết quả thì tự tìm theo từ đã sửa ("bonh đá" → "bóng đá", trang hiện "Đang hiện kết quả cho …"); có ít kết quả thì gợi ý "Có phải bạn muốn tìm …".
- **Tìm theo ý nghĩa:** ai-service thêm `POST /embed` (`app/embed.py`, model `intfloat/multilingual-e5-small`, 384 chiều, CPU). Backend tạo vector cho video trong vòng quét, vector từ khoá cache Redis 1 ngày.
  - Model nhỏ cho điểm cosine dồn sát nhau (~0.78–0.88) nên **không dùng ngưỡng cố định**: chỉ lấy video nổi trội so với mặt bằng (z ≥ 1.5 và cao hơn trung bình ≥ 0.03). Thử trên 16 video mẫu: 14/15 từ khoá ra đúng, từ khoá không liên quan thì không ra gì.
  - Kết quả chỉ khớp ý nghĩa tối đa 8 video và chỉ thêm khi khớp chữ ra dưới 5 video; khớp cả chữ lẫn ý nghĩa thì được cộng điểm.
  - AI service tắt → bỏ qua phần này, tìm theo chữ vẫn chạy.
- **Học từ hành vi:** video hay được bấm khi tìm một từ khoá (≥ 5 lượt tìm trong 30 ngày) được cộng tới 25% độ liên quan. `SearchLog` lưu thêm 20 kết quả đầu, bộ máy, từ đã sửa, số kết quả theo ý nghĩa.
- **Trang quản trị, tab AI:** panel "Tìm kiếm": % không ra kết quả, % có bấm, vị trí trung bình video được bấm, số lần tự sửa lỗi gõ, từ khoá tìm nhiều / không ra gì / có kết quả mà không ai bấm, số video đã có vector.
- **Trang tìm kiếm:** thông báo sửa lỗi gõ, tự tải thêm kết quả khi cuộn; mở video từ kết quả rồi lướt tới cuối cũng tự tải tiếp.
- **Đổi hành vi có chủ ý:** tìm nhiều từ giờ phải khớp đủ các từ → sửa dữ liệu 1 test gợi ý cũ (`search.int.test.js`) cho đúng.
- Test: thêm `tests/integration/searchSmart.int.test.js` (19 test). Cả bộ: 963 test pass.
- Biến môi trường mới: backend `SEARCH_ENGINE`, `SEARCH_SEMANTIC`, `SEARCH_SEMANTIC_MIN/Z/GAP`; ai-service `AI_EMBEDDING_MODEL`, `AI_EMBEDDING_MAX_LENGTH` (đã ghi trong `.env.example`).
- **Đã deploy, đã bật Atlas Search** (`SEARCH_ENGINE=atlas` trong `.env` trên VM). Backup trước khi deploy: `~/backups/pre-search-20261206-173519.tgz` (giờ VM là UTC).
  - ai-service tải model vector lần đầu, `/embed` chạy được. 124 video đã có chỉ mục; 115 có vector, 9 video tiêu đề rác không tạo vector.
  - Đã tạo 2 chỉ mục trên Atlas: `video_search`, `video_vector` (READY).
- **Sửa sau khi thử trên dữ liệu thật:**
  - Atlas mặc định chỉ cần khớp 1 từ và cho sai 1 ký tự cả với từ ngắn → "bong da" ra 50 video lung tung. Đổi thành **mọi từ phải khớp**; chịu lỗi gõ chỉ với từ ≥ 4 ký tự; video chỉ khớp nhờ lỗi gõ có độ liên quan tối đa 0.5.
  - Nhiều video mẫu có tiêu đề là mã / tên file (`8b563ff9-…_all_131`) hoặc chỉ là số → vector của chúng gây nhiễu. Giờ bỏ phần vô nghĩa trước khi tạo vector; không còn chữ có nghĩa thì không tạo vector (`embeddingHash = 'none'`).
  - Quyết định có sửa lỗi gõ hay không: chỉ đếm kết quả khớp chắc chắn (độ liên quan > 0.5), không đếm kết quả chỉ khớp nhờ lỗi gõ.
- **Hạn chế còn lại:** từ gõ sai có nhiều cách sửa cách đều nhau thì chọn từ phổ biến hơn trong kho video (VD "bonh da" → "bình da" vì kho có nhiều video "bình yên" hơn "bóng đá"). Model vector nhỏ đôi khi ghép sai ý (thử: "đồ công nghệ" ra video sửa xe máy).

## 06/12/2026 (Chủ Nhật)

### Bình luận: trả lời câu trả lời, sửa, menu "…"
- Nút **Trả lời** có cả ở câu trả lời; server vẫn giữ luồng 2 tầng (xếp dưới bình luận gốc, lưu `replyToId` = người được trả lời, thông báo gửi đúng người đó).
- Menu **…** trên mỗi bình luận: của mình → Sửa / Xoá; của người khác → Báo cáo (chủ video và quản trị vẫn có thêm Xoá).
- `PATCH /comments/:id`: chỉ người viết sửa được, chấm kiểm duyệt lại nội dung mới, hiện "đã sửa"; bình luận đã bị người kiểm duyệt ẩn thì không sửa được.
- Thời gian chuyển mã trung vị đo bằng trường mới `Video.processedAt` thay vì `updatedAt` (trước đó bị đội lên vì mọi lần cập nhật video đều đổi `updatedAt`); video cũ không có số đo.

### Làm lại trang quản trị (theo bản vẽ đã duyệt)
- Tab mới: **Tổng quan** (việc cần làm, hôm nay so với hôm qua, sức khoẻ model AI + hàng đợi, hoạt động gần đây, tự làm mới 30 giây) · **Kiểm duyệt** (một hộp thư gộp video AI giữ lại, báo cáo video, bình luận chờ duyệt, báo cáo bình luận / tài khoản, video đang quét; cũ nhất lên đầu) · **AI** (quét NSFW, kiểm duyệt bình luận, lồng tiếng, phụ đề gốc) · **Thống kê** (thay tab Phân tích). Giữ Người dùng, Video, Nhật ký.
- Khoảng thời gian 7 ngày / 30 ngày / **Tùy chọn** (từ ngày → đến ngày, giờ VN, tối đa 366 ngày); so với kỳ liền trước cùng độ dài; biểu đồ có đường kỳ trước nét đứt; xuất CSV.
- Chỉ số mới: giữ chân sau 7 ngày, lướt qua trong 3 giây đầu, lượt xem / người xem, người xem nghe bản nào (ghi `audioLang`, `captionsOn` vào ViewEvent từ hôm nay), bản lồng tiếng theo ngày, dung lượng dùng thêm, thời gian xử lý báo cáo trung vị, % thay đổi hashtag.
- API mới: `GET /admin/overview`, `/admin/inbox`, `/admin/analytics/ai`, `/admin/analytics/export`; `/admin/analytics` nhận `from`/`to`.
- File: `services/adminInbox.service.js`, `adminOverview.service.js`, `aiAnalytics.service.js`; frontend `components/admin/*`.

### Lỗi đã sửa
- **Video đã gỡ vẫn hiện ở Top video** (và hashtag thịnh hành, gợi ý hashtag khi tìm kiếm): `publicMatch()` không loại `moderationStatus: 'removed'` → thêm vào `publicMatch` (giống `isLive`). Top video bỏ cả video đã xoá / AI đang giữ / chủ bị khoá; Top creator bỏ tài khoản bị khoá.
- Kết quả quét NSFW ghi đè quyết định admin đưa ra trong lúc đang quét → chỉ ghi khi video còn `pending` (điều kiện nằm trong filter của update).
- Admin / kiểm duyệt viên xoá hẳn video người khác qua `DELETE /api/videos/:id` mà không ghi nhật ký → API này chỉ cho chủ video (xoá mềm); staff dùng "Gỡ video".
- Video chủ đã xoá vẫn còn báo cáo mở, vẫn đếm trong thống kê / hàng chờ → xoá thì đóng báo cáo (`resolution: 'deleted'`), mọi bộ đếm và danh sách bỏ video đã xoá.
- "Người dùng mới hôm nay" tính theo nửa đêm UTC → theo giờ Việt Nam.
- Duyệt bình luận không đóng báo cáo của bình luận đó; chặn lồng tiếng / phụ đề cho video đã gỡ; nhật ký ghi rõ "Giữ video" là bỏ qua bao nhiêu báo cáo; bộ lọc nhật ký theo hành động và người làm; nhãn trạng thái tiếng Việt ở tab Video, ẩn nút Duyệt/Gỡ khi video đang quét; bật lại khung trạng thái kiểm duyệt bình luận (tab AI).
- Thêm 21 test (`adminDashboard.int.test.js`), toàn bộ 938 test qua.

### Còn tồn đọng
- Chưa làm: admin hạ quyền được admin khác; khoá tài khoản không trừ `commentCount`.
- Thời gian quét NSFW từng video chưa được ghi nên tab AI chưa có "quét trung vị".

---

## 04/12/2026 (Thứ Sáu)

### Kiểm duyệt hình ảnh video (NSFW) tự động
Trước đây video xử lý xong là `approved` luôn, model NSFW đã tải về nhưng chưa có code dùng.
- Worker quét video **trước khi nén**: 8–32 khung hình + ảnh bìa tự chọn → `POST /moderate/video` (ai-service, model `Falconsai/nsfw_image_detection`). 3 mức: cho qua / **chờ duyệt** (≥ 1 khung ≥ 0.6: vẫn nén nhưng ẩn) / **chặn** (≥ 75% khung ≥ 0.9: không nén, không lồng tiếng).
- AI service tắt / lỗi / thiếu ffmpeg → video vào hàng chờ duyệt. Khi dev / demo có thể đặt `VIDEO_MODERATION_FALLBACK=allow` trong `backend/.env`.
- Cờ mới `Video.moderationHold`: video bị giữ lại chỉ chủ video và admin xem được. Video bị gắn cờ do báo cáo vẫn xem được như trước.
- Admin duyệt video bị giữ → video hiện ra, nén nếu chưa nén, rồi mới báo người được tag và lồng tiếng. Chủ video nhận thông báo khi bị chờ duyệt / được duyệt / bị chặn.
- Sửa `upload.controller`: lưu video vào DB trước khi đưa vào hàng đợi (worker có thể đọc trước khi ảnh bìa tự chọn được lưu).
- Đo trên 100 video mẫu (đều sạch): 98 cho qua, 2 chờ duyệt do nhận nhầm (cận mặt, bàn tay), 0 bị chặn. Luật ban đầu "2 khung ≥ 0.9 là chặn" chặn nhầm video cận mặt nên đổi thành 75%.
- File: `ai-service/app/nsfw.py`, backend `services/videoModeration.service.js`, `jobs/transcodeVideo.job.js`. Thêm 26 test, toàn bộ 909 test qua.

### Còn tồn đọng
- Chưa đo khả năng phát hiện video vi phạm thật (cần bộ ảnh / video đã gán nhãn).
- Video đăng trước ngày này chưa được quét.
- Chưa thử trang Tải lên trên trình duyệt.

---

## 21/11/2026 (Thứ Bảy)

### Tool tải + đăng video mẫu (100 video, 10 chủ đề)
- `npm run seed:videos` (`backend/src/scripts/seedVideos.js`): tải video miễn phí bản quyền từ **Pixabay** (Pexels đã ngừng cấp key mới, vẫn hỗ trợ nếu có sẵn key), video ngang tự cắt giữa thành khung dọc 720x1280 bằng ffmpeg, rồi đăng qua API thật (`POST /api/upload`) → chạy đúng luồng transcode.
- 10 chủ đề: du lịch, ẩm thực, thú cưng, thể thao, thiên nhiên, công nghệ, thời trang, âm nhạc, xe cộ, đời sống. Mỗi chủ đề 1 tài khoản creator riêng (lưu `backend/.seed-accounts.json`). Mỗi video có tiêu đề, mô tả tiếng Việt, 8–12 hashtag (tag chủ đề + tag xoay vòng + 1–2 tag gốc của Pixabay + #fyp/#xuhuong), ghi công tác giả.
- Chạy lại an toàn: trạng thái tải/đăng lưu ở `backend/seed-videos/manifest.json`. Tuỳ chọn `download` / `upload`, `--per-topic`, `--topics`, `--no-crop`... (`--help`).
- Cần `PIXABAY_API_KEY` trong `backend/.env`. Đã đăng đủ 100/100 video lên DB.
- Lỗi gặp khi chạy: (1) tải bị treo vì `fetch` không có thời gian chờ → thêm timeout (tìm 20 giây, tải 3 phút); (2) nodemon restart backend mỗi lần tool ghi file `.json` trong `backend/` → thêm `backend/nodemon.json` (chỉ theo dõi `src/`, bỏ `src/scripts/`), tool tự chờ + thử lại khi backend đang khởi động lại; (3) giới hạn 20 upload/giờ → đọc được từ `UPLOAD_RATE_LIMIT` trong `.env`.

### Feed "Dành cho bạn" cá nhân hoá — giai đoạn 1
Trước đây mọi người thấy cùng một feed (xếp theo like/view/comment + giảm theo thời gian), không dùng thời gian xem, không loại video đã xem. Giờ feed chạy theo 3 bước: lấy ứng viên → chấm điểm cá nhân → xếp lại.
- **Hồ sơ sở thích** (`models/UserInterest.js`, `services/interest.service.js`): mỗi tương tác cộng/trừ điểm cho hashtag của video và cho tác giả — xem hết +3, xem ≥ 50% +1, lướt qua < 2 giây −1, thích +2, lưu +4, chia sẻ +5, bình luận +3, theo dõi +5 (tác giả); bỏ thích / bỏ lưu / bỏ theo dõi thì trừ lại. Điểm cũ giảm × 0.98/ngày; hồ sơ mới (< 20 tín hiệu) học nhanh gấp đôi; bỏ qua tag chung chung (#fyp, #xuhuong, #viral...) và tương tác với video của chính mình. Đã nối vào: lượt xem, thích, lưu, chia sẻ, bình luận (trừ bình luận bị chặn), theo dõi / bỏ theo dõi.
- **Chất lượng video** (`Video.watchStats`: số lượt xem có ghi thời gian, số lượt xem hết, tổng tỉ lệ đã xem — cập nhật trong `recordView`): chấm bằng tỉ lệ (xem hết/lượt xem, thích/lượt xem, lưu+chia sẻ+bình luận/lượt xem) có làm mượt Bayes → video ít lượt xem không được điểm ảo, video cũ nhiều like không còn luôn thắng.
- **Điểm** (`services/recommendation.service.js`): có hồ sơ (≥ 3 tín hiệu) = 0.45·hợp sở thích + 0.30·chất lượng + 0.15·độ mới + 0.10·thân với tác giả (đang theo dõi = tối đa); khách / người mới = 0.60·chất lượng + 0.30·độ mới + 0.10·tác giả.
- **Ứng viên**: 300 video mới nhất + 200 video nhiều tương tác + 300 video có hashtag hợp 15 sở thích mạnh nhất + 100 video của người đang theo dõi.
- **Xếp lại**: không 2 video cùng tác giả liền nhau; mỗi 10 video tối đa 4 video cùng chủ đề; vị trí khám phá dành cho video mới (< 20 lượt xem, < 7 ngày) — hồ sơ còn mới 3/10 vị trí, quen rồi (≥ 50 tín hiệu) 1/10. Video đã xem trong 7 ngày và video của chính mình xuống cuối (không bỏ hẳn vì kho video còn ít).
- **Phân trang theo phiên**: trang 0 tính sẵn danh sách tối đa 400 id đã xếp hạng, lưu Redis `feed:foryou:<userId|guest>` (30 phút); các trang sau cắt từ danh sách → không lặp / sót khi điểm thay đổi giữa 2 lần cuộn; hết danh sách thì tính đợt tiếp. Trang 0 dùng lại danh sách nếu mới tính trong `FEED_CACHE_TTL` (60 giây). API và frontend không đổi (cursor vẫn là số trang).
- Thuật toán cũ giữ lại ở `videoService.getForYouFeedLegacy` để so sánh / A-B test sau này.
- `npm run rebuild:reco` (`scripts/rebuildRecommendation.js`): dựng lại `watchStats` và hồ sơ sở thích từ lịch sử có sẵn (ViewEvent, Like, SavedVideo, ShareEvent, Comment, Follow), áp theo đúng thứ tự thời gian; `--dry-run` để xem trước. Đã chạy trên DB: 34 video có lượt xem, 6 hồ sơ, 131 tín hiệu.
- Index mới `ViewEvent { viewerId, createdAt }` (tra video đã xem).
- Test: `tests/integration/recommendation.int.test.js` (8 test: ghi hồ sơ, thống kê xem, feed khác nhau theo sở thích, video đã xem xuống cuối, không 2 video cùng tác giả liền nhau, video mới được chèn vào vị trí khám phá, phân trang không trùng/sót); 18 test feed cũ vẫn qua. Test unit `video.service.test.js` mock thêm `interest.service` (không có DB thật → bị treo). Toàn bộ 857 test qua.
- Kiểm tra trên dữ liệu thật: feed khách xen kẽ đủ 10 chủ đề; feed của @alice_dev (thích ẩm thực) có 4/10 video ẩm thực ở đầu, còn lại là âm nhạc + vị trí khám phá.

### Feed "Dành cho bạn" — giai đoạn 2: cold start
- **Màn hình "Bạn thích xem gì?"** (`frontend/src/components/feed/InterestPicker.jsx`, hiện ở trang chủ tab "Dành cho bạn"): chọn chủ đề trong 10 chủ đề (`backend/src/utils/topics.js`) → mỗi hashtag của chủ đề được cộng sẵn +5 trong hồ sơ, feed tính lại ngay. Backend quyết định có hỏi hay không (`GET /api/feed/interests` → `shouldAsk`: chưa từng chọn / bỏ qua và < 3 tương tác) nên người mới đăng ký và khách lần đầu đều được hỏi, chọn hoặc bỏ qua rồi thì không hỏi lại. API: `GET /api/feed/topics`, `POST /api/feed/interests { topics }` (mảng rỗng = bỏ qua).
- Người mới đã chọn chủ đề (chưa có tương tác nào) được tính là có hồ sơ → feed dùng điểm hợp sở thích ngay.
- **Hồ sơ cho khách**: frontend tạo mã khách ngẫu nhiên (`frontend/src/utils/guest.js`, localStorage) và gửi header `X-Guest-Id` khi chưa đăng nhập (axios + `recordView`). Backend lưu hồ sơ khách ở collection `GuestInterest` (tự xoá sau 30 ngày không hoạt động), lượt xem của khách ghi `ViewEvent.guestId` để biết khách đã xem gì. Khách không có mã (chặn localStorage) vẫn dùng feed chung như cũ.
- **Gộp hồ sơ khi đăng nhập / đăng ký / đăng nhập Google**: sở thích, tác giả yêu thích, video đã ẩn của khách được cộng vào tài khoản, hồ sơ khách bị xoá, feed của tài khoản tính lại (`interest.mergeGuest`, `auth.controller`).
- **Khách / người mới chưa có sở thích**: mỗi 10 video tối đa 2 video cùng chủ đề (trước là 4) → lướt 10 video đầu đã thấy gần đủ các chủ đề.
- **"Không quan tâm"** (`POST /api/videos/:id/not-interested`, tài khoản hoặc khách có mã): hashtag của video −5, tác giả −3, video vào danh sách ẩn (`hidden`, 300 video gần nhất) → không bao giờ gợi ý lại. Frontend: nút con mắt gạch chéo cạnh nút báo cáo (máy tính) / mục "Không quan tâm" trong bảng Chia sẻ (điện thoại), chỉ ở feed "Dành cho bạn"; bấm xong video biến khỏi danh sách, video sau trượt lên. Báo cáo video cũng ẩn video đó khỏi feed của người báo cáo.
- **Nhóm lượt xem cho video mới** (`services/videoPool.service.js`, `jobs/videoPool.job.js`, trường `Video.poolLevel`): video mới ở nhóm 0, được chèn vào vị trí khám phá cho tới khi đủ 50 lượt xem → so điểm chất lượng với mặt bằng chung (trung vị các video ≥ 20 lượt xem): đạt ≥ 95% → nhóm 1 (tiếp tục khám phá tới 500 lượt) → nhóm 2 (5000) → nhóm 3; không đạt → −1 (dừng đẩy, điểm feed −0.15). Job chạy trong tiến trình API mỗi 10 phút (`VIDEO_POOL_INTERVAL_MIN`), ngưỡng đổi bằng `POOL_STEPS` (worker không kết nối MongoDB nên không đặt ở worker).
- Test: `tests/integration/recommendationColdStart.int.test.js` (13 test: chủ đề, hỏi / bỏ qua / chọn sở thích, chọn "Xe cộ" → video xe lên đầu ngay, giới hạn 2/10 cho khách, hồ sơ khách + mã sai định dạng, gộp khi đăng nhập, "Không quan tâm" + quyền, báo cáo ẩn video, xét nhóm lượt xem, video dừng đẩy xếp sau); toàn bộ 870 test backend qua. Frontend build thành công; kiểm tra trên backend thật: `/feed/topics`, `shouldAsk` (khách có mã → có, không mã → không), feed khách xen kẽ chủ đề, job xét nhóm chạy không lỗi.
- Chưa thử giao diện trên trình duyệt (màn hình chọn sở thích, nút "Không quan tâm").

### Tìm kiếm cá nhân hoá — giai đoạn 3
Trước đây kết quả tìm video xếp theo thời gian đăng (không theo độ liên quan), không có lịch sử, trang Khám phá tự đếm hashtag từ 20 video của feed.
- **Xếp hạng kết quả** (`services/search.service.js`): điểm = độ liên quan × (1 + 0.3·hợp sở thích + 0.3·chất lượng) + 0.1·độ mới. Độ liên quan = điểm `$text` / điểm cao nhất; video có đúng hashtag đang tìm = 1 (gõ "#tag") hoặc 0.9 (gõ "tag"). Từ khoá nhiều chữ khớp hashtag viết liền ("bún bò" → #búnbò). Cùng từ khoá, người thích ẩm thực và người thích xe thấy thứ tự khác nhau. Video đã bấm "Không quan tâm" không hiện. Danh sách đã xếp lưu Redis 60 giây theo (người tìm, từ khoá) → phân trang không trùng / sót.
- Lỗi phát hiện khi thử trên dữ liệu thật: chỉ mục `$text` của MongoDB bỏ qua dấu nên "#meo" khớp cả tiêu đề "**Mẹo** công nghệ hay" → khi gõ "#tag" mà có video mang đúng hashtag, video chỉ khớp chữ bị giảm nửa độ liên quan.
- **Lịch sử tìm kiếm** (model `SearchLog`, tự xoá sau 180 ngày; tài khoản theo `userId`, khách theo `guestId`): ghi mỗi lượt tìm mới (bỏ qua tìm lại cùng từ khoá trong 10 phút), số kết quả, video được bấm vào từ trang kết quả (trong 30 phút). Từ khoá được chuẩn hoá Unicode NFC (bộ gõ tổ hợp gửi "ở" thành "o" + dấu → vẫn gộp đúng).
- **Học sở thích từ tìm kiếm**: từ khoá trùng hashtag của 20 kết quả đầu → hashtag đó +2; bấm vào video từ trang kết quả (lượt xem `source = "search"`) → hashtag của video +3, tác giả +1.
- **API** (`/api/search`, tài khoản hoặc khách có mã): `GET /history` (10 từ khoá gần nhất, không trùng), `DELETE /history?q=` (xoá 1 / xoá hết — chỉ ẩn khỏi lịch sử, vẫn tính vào thống kê), `GET /suggest?q=` (lịch sử khớp + từ khoá nhiều người khác nhau tìm trong 30 ngày + hashtag bắt đầu bằng chữ đang gõ kèm số video), `GET /discover` (lịch sử + hashtag hợp sở thích + hashtag xu hướng 7 ngày, bỏ tag chung chung như #fyp).
- **Frontend**: ô tìm kiếm mới có gợi ý (`components/search/SearchField.jsx`) dùng cho sidebar máy tính và trang Tìm kiếm trên điện thoại — bấm vào ô trống hiện "Tìm kiếm gần đây" (có nút xoá từng mục), gõ chữ hiện gợi ý (chờ 200 ms sau phím cuối), phím ↑/↓/Enter/Esc. Trang Khám phá: "Tìm kiếm gần đây" (+ "Xoá tất cả"), hàng hashtag "Dành cho bạn" và "Xu hướng". Tìm video giữ dấu "#" (trước đây bị bỏ) để backend biết đang tìm theo hashtag.
- Test: `tests/integration/search.int.test.js` (13 test: xếp hạng theo sở thích, hashtag nhiều chữ, "#meo" ưu tiên đúng hashtag, phân trang, ẩn video "Không quan tâm", học từ từ khoá + lượt bấm, lịch sử + xoá, NFC, lịch sử khách, gợi ý, khám phá); test unit `searchVideos` sửa theo logic mới. Toàn bộ 883 test backend qua, frontend build thành công. Thử trên backend thật: gợi ý "du" → #dulich (8 video), khám phá ra hashtag xu hướng, "biển" ra 8 video, "#meo" đúng thứ tự (dữ liệu thử đã xoá).
- Chưa thử giao diện trên trình duyệt (ô gợi ý, trang Khám phá).

### Lỗi: từ video thứ 3 trong feed không phát được
- Đã loại trừ phía server: mọi URL trong feed (cả feed khách lẫn feed cá nhân hoá của tài khoản) đều tải được (HTTP 206), file chuẩn H.264 720x1280 (ffprobe).
- Nguyên nhân nghi ngờ (chưa tái hiện được trên trình duyệt): S3 (`s3.ap-southeast-2.amazonaws.com`) chỉ chạy **HTTP/1.1** (đã kiểm tra ALPN) và mọi file dùng chung 1 host (URL kiểu path-style) → trình duyệt chỉ mở 6 kết nối cùng lúc. Feed giữ 3 thẻ `<video>` (trước / đang xem / sau); video đã lướt qua vẫn giữ kết nối tải dở, cộng ảnh bìa → hết kết nối, video thứ 3 trở đi bị treo.
- Sửa: `frontend/src/pages/Home/index.jsx` chỉ tạo thẻ `<video>` cho video đang xem + video kế tiếp; video đã lướt qua bị gỡ thẻ → hủy phần đang tải, trả kết nối.
- Nếu vẫn lỗi: đưa video qua CloudFront (HTTP/2, nhiều luồng trên 1 kết nối, gần người xem hơn) hoặc đổi URL sang kiểu virtual-hosted (`bucket.s3.region.amazonaws.com`) để mỗi bucket là 1 host riêng.

### Còn tồn đọng
- Thử giao diện giai đoạn 2–3 trên trình duyệt: màn hình chọn sở thích, nút "Không quan tâm", ô gợi ý tìm kiếm, trang Khám phá.
- Xác nhận lỗi "video thứ 3 không phát" đã hết sau khi giảm số thẻ `<video>`.
- Bot (`npm run bot`) đang xem video ngẫu nhiên → chưa thể hiện được hiệu quả cá nhân hoá; nên cho mỗi bot "gu" riêng theo `PERSONAS`.
- Ghi hồ sơ sở thích là đọc–sửa–ghi: 2 tương tác cùng lúc của 1 người có thể làm mất 1 tín hiệu (chấp nhận được ở quy mô hiện tại).

## 13/11/2026 (Thứ Sáu)

### Lồng tiếng chậm sau khi gắn PhoWhisper — tăng tốc ai-service
- `/tts` là `async def` nhưng bên trong gọi `asyncio.run` → báo lỗi "cannot be called from a running event loop". Ba endpoint `/transcribe`, `/translate`, `/tts` giờ chạy trong luồng phụ (`run_in_threadpool`): sửa lỗi trên, đồng thời không còn chặn `/health` và `/moderate/comments` trong lúc xử lý video.
- Whisper trên CPU: beam 5 → 1 (`AI_WHISPER_BEAM_SIZE`), tắt `condition_on_previous_text`, chỉ cho thử lại 1 lần khi kết quả bị nghi lỗi (mặc định tới 6 lần), số luồng theo số nhân (`AI_WHISPER_CPU_THREADS`).
- NLLB trên CPU: beam 4 → 2 (`AI_TRANSLATION_NUM_BEAMS`), chặn độ dài sinh ra theo độ dài câu gốc, gom lô theo độ dài, `inference_mode`.
- edge-tts: đọc 4 đoạn cùng lúc (`AI_TTS_CONCURRENCY`) thay vì từng đoạn một.
- Nạp sẵn Whisper + NLLB lúc khởi động, chạy nền (`AI_PRELOAD_MODELS`). Log thời gian từng bước ("Nhận dạng xong… mất Xs", "Dịch xong…", "Đọc xong…") để biết bước nào chậm.
- Chưa đo được trên máy thật (ai-service đang tắt lúc kiểm tra); mới chạy thử luồng xử lý bằng model giả.
- ai-service tự thoát không báo lỗi lúc nạp NLLB (nghi hết RAM: bản PyTorch cần 3–5 GB) → `translate.py` hỗ trợ thêm bản CTranslate2 int8 (~0,7 GB RAM): đặt `AI_TRANSLATION_MODEL` là repo Hub có chữ "ct2" hoặc thư mục có `model.bin`. Đã so khớp token đầu ra CT2 với PyTorch trên model nhỏ tự tạo; chưa chạy với NLLB thật.
- `docker-compose.yml`: ai-service chuyển sang profile `ai` (không tự chạy cùng `docker compose up`) vì chạy trong WSL làm hết RAM; mặc định chạy trực tiếp trên Windows.

### Phụ đề / lồng tiếng lệch thời gian với PhoWhisper
- Nguyên nhân 1: PhoWhisper (fine-tune) không sinh mốc thời gian → cả video chỉ ra 1 đoạn dài. `stt.py` bật `word_timestamps`, tự chia câu theo dấu câu / khoảng ngừng / độ dài (`split_words`, cấu hình `AI_WHISPER_WORD_TIMESTAMPS`, `AI_SUBTITLE_MAX_SECONDS`, `AI_SUBTITLE_MAX_WORDS`).
- Nguyên nhân 2: giao diện không dùng mốc thời gian, chỉ tô chữ theo tỉ lệ thời lượng video. `AudioTrack.segments` lưu từng câu dịch kèm start/end; `VideoCard` hiện đúng câu đang nói. Bản lồng tiếng cũ (không có segments) vẫn hiện kiểu cũ → cần bấm "Tạo lại".
- Thêm nút "Tạo lại" bản lồng tiếng (`force: true` ở `POST /dubbing/request`, chỉ chủ video / admin), nâng `edge-tts` lên bản 7 (bản 6.1.12 bị từ chối kết nối → file im lặng), `/tts` báo lỗi khi không đọc được đoạn nào, SSE tiến trình upload lấy token còn hạn (tránh 401).
- Chưa chạy với PhoWhisper thật: mốc thời gian từng từ của model này chính xác đến đâu cần kiểm tra trên máy.

## 12/11/2026 (Thứ Năm)

### Kiểm duyệt bình luận bằng model NLP — 3 mức
- Mặc định `COMMENT_MODERATION_MODE=auto`: điểm < 0.5 → hiện ngay; 0.5–0.85 → **chờ admin duyệt** (chỉ người viết thấy, có nhãn "Đang chờ duyệt"); ≥ 0.85 → **ẩn luôn** (nằm ở mục "Đã ẩn", admin khôi phục được). Ngưỡng đổi trong `backend/.env`.
- Cắm model: chép vào `ai-service/moderation_model/` (thư mục HuggingFace `save_pretrained()` hoặc file `.pkl`/`.joblib` của scikit-learn) rồi khởi động lại `ai-service`, không cần cấu hình thêm. Kiểm tra bằng `python scripts/check_moderation.py` (in nhãn, điểm và mức xử lý của câu mẫu).
- Chưa có model / AI service tắt → tự dùng bộ lọc từ khoá (chỉ đưa vào hàng chờ, không tự ẩn). Trang Quản trị → Bình luận có dòng báo đang chấm bằng model hay từ khoá (`GET /admin/moderation/status`).
- File: `ai-service/app/moderation.py`, `scripts/check_moderation.py`, `README.md`; backend `services/commentModeration.service.js`.

### Vá quyền xem + giới hạn tần suất
- Bình luận / trả lời, bản lồng tiếng: người không xem được video (riêng tư, bạn bè, nháp) thì 404.
- Lượt xem / chia sẻ không còn tăng trên bản nháp, video riêng tư, video đã gỡ.
- Tiến trình tải lên (`/upload/:jobId/progress`) phải đăng nhập.
- Giới hạn riêng theo tài khoản: bình luận 12/phút, theo dõi 30/phút, thích-lưu-đăng lại 90/phút, báo cáo 10/10 phút (`*_RATE_LIMIT` trong `.env`).

### Quản trị
- **Khoá tài khoản** → ẩn toàn bộ video và bình luận của người đó (cờ `authorBanned`), mở khoá thì hiện lại. Khoá phải xác nhận và nhập lý do; người bị khoá thấy lý do khi đăng nhập.
- **Thông báo cho chủ nội dung** khi video bị gỡ / được khôi phục, bình luận bị ẩn (kèm lý do) — loại thông báo `moderation`, mục "Hệ thống" trong Hoạt động.
- **Phân trang, tìm kiếm, lọc** ở các tab Người dùng, Video, Bình luận, Nhật ký; ô tổng quan thêm người dùng mới hôm nay, tổng lượt xem.
- **Vai trò**: admin đổi vai trò (người dùng ↔ kiểm duyệt viên ↔ quản trị), thu lại tích xanh. **Kiểm duyệt viên** vào được trang Kiểm duyệt (báo cáo, video, bình luận) nhưng không khoá tài khoản, không đổi vai trò, không xem nhật ký / phân tích hệ thống, không thấy email.
- **Báo cáo bình luận và tài khoản**: nút báo cáo ở từng bình luận và trong menu "⋯" của hồ sơ; tab Báo cáo chia Video / Bình luận / Tài khoản, có "Không vi phạm", "Ẩn bình luận", "Khoá tài khoản". Model mới `ContentReport`.
- Test: thêm `tests/integration/moderationAdmin.int.test.js`. Tổng **831/831**.

### Đổi mật khẩu
- Viết nốt `changePassword` trong `controllers/user.controller.js` (`PATCH /users/me/change-password`): kiểm tra mật khẩu mới 6–128 ký tự, khác mật khẩu cũ; gọi `authService.changePassword`; trả cặp token mới, các thiết bị khác bị đăng xuất. Tài khoản Google chưa có mật khẩu thì không cần mật khẩu hiện tại.
- Test: `tests/integration/changePassword.int.test.js` (6 test). Tổng **837/837**.

### Notebook train model kiểm duyệt (Kaggle)
- `ai-service/notebooks/train_moderation_vihsd.ipynb`: fine-tune `vinai/phobert-base-v2` trên ViHSD (clean / offensive / hate), tách từ bằng pyvi, trọng số lớp chống lệch dữ liệu, dừng sớm theo macro-F1; in bảng chọn ngưỡng + đề xuất `COMMENT_REVIEW_THRESHOLD` / `COMMENT_REJECT_THRESHOLD`; đẩy model + tokenizer lên HuggingFace.
- Model cảm xúc `hoangkkk/phobert-v2-vietnamese-sentiment` (tích cực / tiêu cực) không dùng để kiểm duyệt: câu chê bình thường bị coi là vi phạm.
- `ai-service` tự tách từ theo `word_segmenter` trong `config.json` của model (thêm `pyvi` vào `requirements.txt`, biến `AI_MODERATION_WORD_SEGMENTER`); `/health` và `check_moderation.py` hiện bộ tách từ đang dùng.
- `docker-compose.yml`: truyền `HF_TOKEN` cho repo model private. `.gitignore`: bỏ qua `ai-service/*.zip`.

### Trạng thái hoạt động thật (trang Quản trị → Người dùng)
- Trước: cột trạng thái luôn ghi "Hoạt động" cho mọi tài khoản chưa bị khoá (nghĩa là "không bị khoá", không phải đang online).
- Thêm `User.lastActiveAt` + `services/presence.service.js`: ghi khi có request đã đăng nhập (tối đa 1 lần/phút/người) và khi mở / đóng kết nối Socket.IO.
- "Đang online" = đang mở kết nối realtime hoặc hoạt động trong 5 phút gần nhất. API admin trả thêm `isOnline`, có bộ lọc `status=online`.
- Giao diện: Đang online / Hoạt động N phút trước / Chưa hoạt động; chip "Hoạt động" đổi tên thành "Không bị khoá", thêm chip "Đang online".
- Hồ sơ công khai không trả `lastActiveAt`. Test: `presence.int.test.js` (8 test, có kiểm tra người mới đăng ký không có tích xanh).

### Còn tồn đọng
- Nhánh model HuggingFace mới chạy thử với model nhỏ tự tạo (nạp + tách từ đúng); chưa chạy với model PhoBERT thật.

---

## 09/11/2026 (Thứ Hai)

### Gộp giao diện mới của Trung (nhánh `master`, commit `3e16c07`)
- Lấy giao diện mới làm nền: theme sáng/tối (màu `--brand` đỏ cam, font Be Vietnam Pro), Sidebar mới, trang **Hoạt động** (`/inbox`), Upload mới (ảnh bìa, ai được xem, hẹn giờ, bản nháp, gắn thẻ, lồng tiếng), sửa video (`EditVideoDialog`), `Menu`, `Logo`, `useMedia`.
- Gắn lại các tính năng của mình vào giao diện mới:
  - Video: thanh âm lượng kéo được, nút báo cáo (máy tính) + báo cáo/đăng lại trong bảng Chia sẻ, dòng "… đã đăng lại", tag `@tên` thành link, đo thời gian xem thật (`source`), chia sẻ chỉ tính 1 lần / tài khoản.
  - Báo cáo dùng hộp thoại của Trung nhưng gửi đúng mã lý do backend (`spam`, `violence`…).
  - Bình luận: gõ `@` gợi ý tag, nhãn "Đang chờ duyệt / Đã bị ẩn", chủ video + admin xoá được, khoá bình luận theo quyền riêng tư.
  - Hồ sơ: tab Video / Đăng lại / Đã thích / Đã lưu / Bản nháp (có phân trang), ghim video, nút Phân tích + Quyền riêng tư, chặn qua menu "⋯", danh sách người theo dõi (có tìm kiếm, khoá theo quyền riêng tư), sửa hồ sơ đầy đủ (tên hiển thị, đổi username, liên kết, cắt ảnh đại diện).
  - Nút theo dõi: "Theo dõi lại" / "Bạn bè".
  - Admin: tab Phân tích, Báo cáo, Video chờ duyệt, Bình luận (điểm AI), Người dùng, Video, Nhật ký — theo kiểu bảng của Trung.
  - Đăng nhập Google, trang Phân tích, Cài đặt quyền riêng tư (đổi sang màu/thành phần mới), admin không có hồ sơ/phân tích cá nhân.
  - Hoạt động: thêm loại thông báo "Đăng lại".
  - Sửa lỗi video thứ 3 trở đi trong feed không phát (VideoPlayer dùng `attachRef`).
- Bản cũ của các file bị thay được sao lưu ở `_backup/frontend-truoc-merge-2026-11-09/` (đã thêm `_backup/` vào `.gitignore`).
- `components/video/ReportSheet.jsx` không còn dùng nữa (thay bằng hộp thoại báo cáo trong `ShareSheet.jsx`) → xoá được.

### Backend cho giao diện mới
- `POST /users/:id/follow` = theo dõi (gọi lại vẫn giữ nguyên), `DELETE /users/:id/follow` = bỏ theo dõi; nhận cả id lẫn username; trả `{ isFollowing, followerCount }`.
- `POST /upload` nhận thêm: ảnh bìa `thumbnail` (≤ 5 MB, transcode không ghi đè), `visibility` (public / friends / private), `isDraft`, `scheduledAt` (≤ 30 ngày), `mentions` (mảng id, gộp với `@tên` trong mô tả, theo quyền "Ai được tag"), `allowDuet`, `sourceLang`, `autoCaption`, `dubLangs`.
- Model `Video`: `visibility`, `isDraft`, `scheduledAt`, `customThumbnail`, `sourceLang`, `autoCaption`, `dubLangs`; `isPrivate` tự đồng bộ = `visibility !== 'public'`.
- Luật "ai được xem" gom về `utils/videoAccess.js`: bản nháp và video hẹn giờ chưa tới giờ chỉ chủ thấy; video **bạn bè** chỉ chủ + người theo dõi lẫn nhau thấy (trang video, hồ sơ, feed Đang theo dõi, bình luận, lưu, báo cáo).
- Video hẹn giờ: tới giờ thì tự gửi thông báo tag (server chạy kiểm tra mỗi phút). Lồng tiếng tự động các ngôn ngữ đã chọn khi video xử lý xong / khi đăng bản nháp (`services/autoDubbing.service.js`).
- `GET /users/me/drafts`; `GET /users/:id/videos?sort=popular`; `likeTotal` trên hồ sơ; `author.isFollowing` trên video; `PATCH /videos/:id` nhận `visibility`, `isDraft` (nút "Đăng ngay" cho bản nháp).
- Sửa lỗi: sửa tiêu đề video làm mất người được gắn thẻ bằng ô "Gắn thẻ".
- Test: thêm `tests/integration/newUi.int.test.js` (17 test), sửa test theo dõi. Tổng **800/800** test chạy qua.

### Còn tồn đọng
- Xoá tay `frontend/src/components/video/ReportSheet.jsx`.
- Model phân loại bình luận đã train: cần đường dẫn + loại model để cắm vào `ai-service/moderation_model`.

---

## 08/11/2026 (Chủ Nhật)

### Báo cáo video
- Nút **Báo cáo** (lá cờ) ở góc video trên máy tính, và mục "Báo cáo video" trong bảng Chia sẻ (cả điện thoại).
- 10 lý do (spam, khiêu dâm, bạo lực, quấy rối, thù ghét, nguy hiểm, tin sai, an toàn trẻ em, bản quyền, khác) + mô tả thêm ≤ 300 ký tự.
- Không báo cáo được video của chính mình / video riêng tư; mỗi người 1 lần / video.
- Báo cáo có trạng thái `open` → `resolved`. Admin "Giữ video" hoặc "Gỡ video" thì đóng hết báo cáo, `reportCount` về 0; cần đủ 3 báo cáo **mới** (đổi qua `REPORT_FLAG_THRESHOLD`) thì video mới bị gắn cờ lại.
- Admin có tab **Báo cáo**: gom theo video, đếm theo lý do, xem ghi chú của người báo cáo.
- File: backend `models/Report.js`, `services/video.service.js`, `controllers/video.controller.js`, `controllers/admin.controller.js` (`GET /admin/reports`); frontend `components/video/ReportSheet.jsx` (mới), `VideoCard.jsx`, `ShareSheet.jsx`, `pages/Admin`.

### Admin không còn trang hồ sơ / phân tích cá nhân
- Sidebar, thanh dưới (điện thoại) và menu tài khoản của admin chỉ còn **Quản trị**.
- Admin vào `/profile/<mình>` hoặc `/analytics...` → tự chuyển về `/admin`. Admin vẫn xem được hồ sơ người khác và phân tích bất kỳ video nào.
- Admin không có nút lưu video và nút báo cáo (đã có công cụ kiểm duyệt).
- File: `layout/Sidebar.jsx`, `BottomNav.jsx`, `Header.jsx`, `routes/PrivateRoute.jsx` (thêm `notRole`), `AppRouter.jsx`, `pages/Profile`, `pages/VideoDetail`.

### Tag tên (@username)
- Gõ `@` trong ô bình luận hoặc mô tả video (trang Tải lên) → gợi ý người dùng, ưu tiên người mình theo dõi; ↑/↓, Enter/Tab để chọn. Trả lời bình luận tự điền `@tên`.
- Tag hiện thành link tới hồ sơ (chỉ với người có thật); `#hashtag` trong chú thích cũng thành link tìm kiếm.
- Người được tag nhận thông báo "đã nhắc đến bạn trong một bình luận / trong video". Tối đa 10 tag / nội dung; bỏ qua chính mình, người bị khoá, email.
- Mỗi người nhận tối đa 1 thông báo cho 1 bình luận (trả lời > được tag > bình luận mới).
- Tag trong mô tả video: thông báo gửi khi video xử lý xong và công khai; sửa mô tả chỉ báo cho người **mới** được tag.
- File: backend `utils/mentions.js` (mới), `services/comment.service.js` (mới), `controllers/comment.controller.js`, `upload.controller.js`, `jobs/transcodeVideo.job.js`, `GET /users/mention-suggest`; frontend `components/common/MentionInput.jsx`, `RichText.jsx` (mới), `CommentInput.jsx`, `CommentItem.jsx`, `pages/Upload`.

### Lưu video (giống TikTok)
- Nút **Lưu** (bookmark) trong cột hành động, có bộ đếm `saveCount`.
- Tab **Đã lưu** (có khoá) trên hồ sơ của chính mình — người khác không xem được (`GET /users/me/saved`).
- Feed, tìm kiếm, hồ sơ, chi tiết video đều trả `isSaved` và `isLiked` đúng với người xem (trước đây feed luôn trả `isLiked=false`). Cờ được gắn sau khi đọc cache feed nên không lẫn giữa người dùng.
- Admin xoá hẳn video → xoá luôn bản ghi đã lưu.
- File: backend `models/SavedVideo.js` (mới), `video.service.js` (`toggleSave`, `getSavedVideos`, `attachViewerFlags`), `POST /videos/:id/save`; frontend `ActionButtons.jsx`, `VideoCard.jsx`, `pages/Profile`.

### Thông báo trượt
- Có thông báo mới → thẻ trượt vào từ góc phải: ảnh đại diện, biểu tượng loại thông báo, nội dung, ảnh video; bấm để mở, vuốt sang phải hoặc ✕ để tắt, thanh thời gian 5 giây.
- **Sửa lỗi không nhận thông báo realtime:** socket bắt tay bằng access token (sống 15 phút). Token hết hạn → server từ chối và Socket.IO **không tự thử lại**, nên sau 15 phút (hoặc khi mở lại trang với token cũ) không còn nhận thông báo. Giờ socket luôn lấy token mới nhất, và khi bị từ chối thì làm mới token rồi kết nối lại.
- Socket.IO dùng chung quy tắc CORS với API (cho mọi localhost khi dev).
- File: frontend `components/common/NotificationToast.jsx` (mới), `services/socket.service.js`, `api/notification.api.js`; backend `server.js`.

### Kiểm duyệt bình luận tự động / bán tự động
- Bình luận mới được chấm điểm vi phạm 0–1:
  - Model phân loại bình luận chạy trong `ai-service` (`POST /moderate/comments`), hỗ trợ model HuggingFace hoặc scikit-learn.
  - AI service chưa chạy / chưa cắm model → bộ lọc từ khoá chửi tục (chỉ đưa vào hàng chờ, không tự ẩn).
- `COMMENT_MODERATION_MODE`: `off` | `semi` (mặc định: điểm ≥ 0,5 → chờ admin duyệt) | `auto` (thêm: model chấm ≥ 0,85 → tự ẩn).
- Bình luận chờ duyệt / bị ẩn: chỉ tác giả thấy (có nhãn), không tăng bộ đếm, chưa gửi thông báo. Admin duyệt → mới tăng bộ đếm và gửi thông báo.
- Admin có tab **Bình luận**: lọc Chờ duyệt / Đã ẩn / Đã duyệt, thanh điểm vi phạm, nút Hiện / Ẩn, ghi nhật ký. 2 admin bấm cùng lúc không làm lệch bộ đếm.
- Chủ video và admin xoá được bình luận trên video (trước đây chỉ tác giả).
- Sửa lỗi: API danh sách bình luận chưa đọc token nên `isLiked` của bình luận luôn sai.
- File: backend `services/commentModeration.service.js` (mới), `models/Comment.js`, `controllers/admin.controller.js`, `routes/comment.routes.js`; ai-service `app/moderation.py` (mới), `main.py`, `config.py`; frontend `pages/Admin`, `CommentList.jsx`, `CommentItem.jsx`.

### Thanh kéo âm lượng
- Nút âm lượng ở góc video thành thanh kéo: máy tính rê chuột vào để hiện thanh, bấm biểu tượng để bật/tắt tiếng; điện thoại chạm lần 1 mở thanh, chạm lần 2 bật/tắt tiếng, tự thu lại sau 2,5 giây.
- Kéo về 0 = tắt tiếng; kéo lên = bật lại. Dùng được phím ←/→ khi thanh đang được chọn. Âm lượng được nhớ cho mọi video và áp dụng cả cho bản lồng tiếng AI.
- File: `components/video/VolumeControl.jsx` (mới), `VideoCard.jsx`.

### Bot giả lập người dùng (test / demo)
- Script `npm run bot` (thư mục `backend`): tạo tài khoản bot rồi gọi API thật để xem video (có thời gian xem, xem hết), thích, bình luận, trả lời, tag tên, lưu, chia sẻ, theo dõi, thỉnh thoảng báo cáo và đăng video.
- Mỗi bot có sở thích (hashtag) riêng; xem càng lâu càng dễ tương tác. Tự giữ dưới giới hạn tốc độ của backend (90 lượt xem/phút).
- Tham số hay dùng: `--bots 10 --minutes 30`, `--target <username>` (dồn tương tác vào video của 1 tài khoản để xem thông báo trượt), `--upload-dir <thư mục>` hoặc `--generate-videos 3` (tạo video mẫu bằng ffmpeg), `--toxic 0.1` (thử kiểm duyệt bình luận). Xem hết: `npm run bot -- --help`.
- Chỉ chạy với backend localhost (trừ khi thêm `--allow-remote`). Tài khoản bot lưu ở `backend/.bot-accounts.json` (đã thêm vào .gitignore), tên dạng `botlinh01`.
- File: `backend/src/scripts/bot.js` (mới), `backend/package.json`.

### Giới hạn chia sẻ: 1 tài khoản / 1 lượt / video
- Lỗi: bấm "Sao chép" liên tục làm số chia sẻ nhảy lên xuống. Nguyên nhân: giao diện tự +1 mỗi lần bấm rồi bị ghi đè bằng số cũ, còn server thì cộng thật mỗi lần (spam được).
- Giờ mỗi tài khoản chỉ được tính **1 lượt chia sẻ cho 1 video** (khách chưa đăng nhập: 1 lượt / IP / 24 giờ). Chia sẻ lại vẫn chạy bình thường nhưng không tăng bộ đếm, không ghi thêm thống kê. Bấm liên tục cùng lúc cũng chỉ tính 1 (khoá Redis `SET NX`, dự phòng bằng `ShareEvent`).
- API trả thêm `counted` (true = lượt được tính). Giao diện không tự cộng nữa mà hiển thị đúng số server trả về.
- File: backend `services/video.service.js` (`recordShare`), `controllers/video.controller.js`; frontend `components/video/VideoCard.jsx`, `api/mock.js`. Thêm 5 test → tổng 745 test đều đạt.

### Tab "Đã tim" và "Đăng lại" + tính năng đăng lại
- Hồ sơ có 4 tab: **Video**, **Đăng lại** (ai cũng xem được), **Đã tim** và **Đã lưu** (có khoá — chỉ chủ tài khoản xem).
- **Đăng lại**: bấm Chia sẻ → "Đăng lại" (bấm lần nữa để huỷ). Không đăng lại được video của chính mình / video riêng tư; admin không có nút này. Chủ video nhận thông báo "đã đăng lại video của bạn" (mỗi người tối đa 1 lần/ngày để không bị spam khi bật/tắt liên tục).
- Người theo dõi mình thấy video đăng lại trong feed **Đang theo dõi** (xếp theo thời điểm đăng lại, không lặp video), và ở mọi nơi xem video đều có dòng **"🔁 @tên đã đăng lại"** ở góc dưới bên trái (kèm ảnh đại diện; nhiều người thì "@a và N người khác").
- API mới: `POST /videos/:id/repost`, `GET /users/:username/reposts`, `GET /users/me/liked`; video trả thêm `repostCount`, `isReposted`, `repostedBy`, `repostedByCount`.
- Bot test cũng biết đăng lại.
- File: backend `models/Repost.js` (mới), `services/video.service.js` (`toggleRepost`, `getFollowingFeed`, `attachRepostInfo`, `getUserReposts`, `getLikedVideos`), `controllers/video.controller.js`, `user.controller.js`, routes; frontend `VideoCard.jsx`, `ShareSheet.jsx`, `pages/Profile`, `api/video.api.js`, `NotificationToast.jsx`. Thêm 8 test → tổng **753 test** đều đạt.

### Quyền riêng tư — đợt 1
- **Danh sách Người theo dõi / Đang theo dõi**: bấm vào số trên hồ sơ để mở. Có 2 tab, tìm theo tên, nút Theo dõi / Theo dõi lại / Bạn bè (rê chuột để Bỏ theo dõi), nhãn "Bạn bè" (theo dõi lẫn nhau), "Theo dõi bạn". Trên hồ sơ của mình có nút **xoá người theo dõi** (họ không được báo).
- Hồ sơ người khác giờ có nút **Theo dõi** (trước đây chưa có) và menu "⋯" (sao chép link, chặn).
- **Trang Cài đặt → Quyền riêng tư** (`/settings/privacy`, mở từ menu tài khoản hoặc nút khiên trên hồ sơ), lưu ngay khi đổi:
  - Ai xem được: danh sách người theo dõi, đang theo dõi, đăng lại (Mọi người / Bạn bè / Chỉ mình tôi); video đã thích (Mọi người / Chỉ mình tôi — mặc định chỉ mình tôi).
  - Ai được bình luận video của tôi (Mọi người / Người theo dõi / Bạn bè / Không ai); ai được tag tôi (Mọi người / Người tôi theo dõi / Không ai); cho phép người khác đăng lại video của tôi; hiện tài khoản trong tìm kiếm và gợi ý tag.
  - Mục bị ẩn vẫn hiện con số kèm 🔒, mở ra thấy "Danh sách này đã được ẩn". Ô bình luận hiện lý do khi không được bình luận.
- **Chặn người dùng**: tự bỏ theo dõi 2 chiều; người bị chặn không thấy hồ sơ / video (404), không bình luận, theo dõi, đăng lại, tag; hai bên không nhận thông báo của nhau; video, bình luận, kết quả tìm kiếm của người bị chặn biến mất khỏi phía mình. Danh sách tài khoản đã chặn + bỏ chặn trong trang Quyền riêng tư.
- Mọi giới hạn kiểm tra ở backend (gọi thẳng API cũng bị chặn); admin/moderator vẫn xem được mọi thứ.
- Sửa thêm: tìm kiếm người dùng / video trước đây không đọc token nên cờ "đã thích" sai; "Lượt thích" trên hồ sơ giờ lấy tổng từ server.
- API mới: `GET /users/:username/followers|following|liked`, `DELETE /users/me/followers/:userId`, `POST|DELETE /users/:username/block`, `GET /users/me/blocked`, `GET|PATCH /users/me/privacy`. Hồ sơ trả thêm `access`, `followsYou`, `isFriend`, `isBlocked`; video trả `canRepost`, `commentPolicy`.
- File: backend `models/Block.js` (mới), `services/privacy.service.js` (mới), `models/User.js` (`privacy`), `controllers/user.controller.js`, `comment.controller.js`, `video.controller.js`, `services/video.service.js`, `notification.service.js`, `utils/mentions.js`, routes; frontend `pages/Settings/Privacy.jsx` (mới), `components/profile/FollowListSheet.jsx` (mới), `components/common/FollowButton.jsx` (mới), `api/user.api.js` (mới), `pages/Profile`, `CommentList.jsx`, `VideoCard.jsx`, `Header.jsx`, `AppRouter.jsx`.
- Thêm 25 test (`tests/integration/privacy.int.test.js`) → tổng **778 test** đều đạt.
- Đợt 2 (chưa làm): lọc bình luận theo từ khoá tự đặt, tài khoản riêng tư (duyệt yêu cầu theo dõi).

### Ghim video lên đầu hồ sơ
- Trên hồ sơ của mình, rê chuột vào video → nút 📌 **Ghim** / **Bỏ ghim**. Tối đa 3 video (ghim thêm sẽ báo cần bỏ ghim video khác trước).
- Video ghim luôn nằm đầu tab Video (ghim sau đứng trước) với nhãn đỏ **"Đã ghim"**, mọi người xem hồ sơ đều thấy; phân trang không lặp video. Xoá video thì tự bỏ ghim.
- API: `POST /videos/:id/pin` (chỉ chủ video); video trả thêm `pinnedAt`.
- File: backend `models/Video.js` (`pinnedAt`), `services/video.service.js` (`togglePin`, `getUserVideos`), `controllers/video.controller.js`, `routes/video.routes.js`; frontend `components/video/VideoCard.jsx` (`VideoTile`), `pages/Profile`, `api/video.api.js`. Thêm 3 test → tổng 781 test đều đạt.

### Kiểm thử
- Thêm 68 test (`tests/integration/features.int.test.js`, `tests/unit/utils/mentionsAndModeration.test.js`), sửa 3 test cũ theo hành vi mới → tổng **740 test đều đạt**.

### Còn tồn đọng
- **Cắm model phân loại bình luận**: chép model vào `ai-service/moderation_model/`, đặt `AI_MODERATION_MODEL_PATH` (xem `ai-service/README.md`, mục "Kiểm duyệt bình luận"). Kiểm tra `GET :8002/health` có `moderation_loaded: true`.
- Nếu lúc train có tiền xử lý riêng (tách từ PhoBERT, bỏ dấu…), sửa `_preprocess` trong `ai-service/app/moderation.py` cho giống.
- Thêm các biến `COMMENT_MODERATION_*`, `REPORT_FLAG_THRESHOLD` vào `backend/.env` (mẫu trong `.env.example`).

---

## 03/11/2026 (Thứ Ba)

### Chuyển sang database và lưu trữ thật
- Chuyển MongoDB từ Docker local lên **MongoDB Atlas**: dùng cluster Free `tiktak` có sẵn trong Project 0, bật lại vì đang bị tạm dừng.
- Chuyển nơi lưu video/ảnh từ MinIO sang **AWS S3**, region **Sydney (ap-southeast-2)**.
  - Gói Free plan của AWS chỉ cho dùng một region: $100 credit, hết hạn 03/05/2027.
  - Tạo 3 bucket `tiktak-videos-hoangvu`, `tiktak-thumbnails-hoangvu`, `tiktak-audio-hoangvu`, bật đọc công khai bằng bucket policy, tạo IAM user riêng cho backend.
- Redis vẫn chạy bằng Docker, nên vẫn phải mở Docker Desktop.
- Đã so sánh các lựa chọn: MongoDB vs PostgreSQL, AWS S3 vs Cloudflare R2 vs Backblaze B2.

### Sửa lỗi frontend
- Bấm vào video hoặc người dùng từ trang tìm kiếm chỉ hiện màn hình đen.
  - Nguyên nhân: hiệu ứng thanh trượt `layoutId` ở tab "Video / Người dùng" làm kẹt hiệu ứng chuyển trang.
  - File sửa: `pages/Search/index.jsx`, `pages/Admin/index.jsx`, `routes/AppRouter.jsx`.

### Kiểm thử (Jest)
- Thêm **434 unit test** và **188 integration test** (API thật + MongoDB chạy trong bộ nhớ). Tổng **622 test đều đạt**.
- Lệnh chạy: `npm test`, `npm run test:unit`, `npm run test:integration`, `npm run test:coverage`.
- Phân tích giá trị biên và trường hợp đặc biệt nằm ở `backend/tests/TESTCASES.md`.
- **Lỗi tìm được nhờ test và đã sửa:**
  - Refresh token trùng nhau khi đăng nhập trong cùng 1 giây; đăng nhập/làm mới phiên cùng lúc bị lỗi 500.
  - Bình luận được vào video riêng tư, đã xoá hoặc bị gỡ của người khác; bình luận quá dài hoặc toàn khoảng trắng trả lỗi 500; trả lời được bình luận của video khác.
  - Bấm theo dõi/bỏ theo dõi liên tục làm bộ đếm bị âm hoặc lệch; xoá bình luận 2 lần cùng lúc trừ 2.
  - `?limit=-1` trả về toàn bộ dữ liệu.
  - Đăng ký được cả `ALICE` lẫn `alice`; tài khoản Google đăng nhập bằng mật khẩu bị lỗi 500.
  - Tab phân tích `constructor` / `__proto__` trả dữ liệu rác hoặc lỗi 500.

### Đăng nhập Google
- Nút **"Tiếp tục với Google"** ở trang Đăng nhập và Đăng ký. Nút tự ẩn khi backend chưa có `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
- Luồng: `/api/auth/google` → Google → `/api/auth/google/callback` → trang `/auth/callback` của frontend.
  - Token không đi trên URL. Backend chỉ gửi một mã dùng **1 lần, sống 60 giây**; frontend đổi mã đó lấy token.
  - Có cookie `state` chống giả mạo đăng nhập.
- Tạo tài khoản mới:
  - Username sinh tự động từ email (bỏ dấu, chỉ còn chữ/số/`_`, trùng thì thêm `_2`).
  - Lấy tên hiển thị và ảnh đại diện từ Google; không gắn tích xanh.
- Email đã có tài khoản thường → tự liên kết Google vào tài khoản đó, **chỉ khi Google xác nhận email**.
- File: backend `config/passport.js`, `services/auth.service.js`, `controllers/auth.controller.js`, `routes/auth.routes.js`; frontend `pages/Login`, `pages/Register`, `pages/AuthCallback` (mới), `hooks/useAuth.js`, `api/auth.api.js`.

### Chia sẻ video
- Bảng chia sẻ mới: **Messenger, Facebook, Zalo, X, Telegram, WhatsApp, Email**, sao chép link, và nút "Khác" (bảng chia sẻ của điện thoại).
  - Messenger/Zalo trên máy tính: tự sao chép link rồi mở messenger.com / chat.zalo.me (hai nơi này không có link chia sẻ công khai).
- Link chia sẻ ngắn **`/s/<id>`**: trang có ảnh bìa + tiêu đề (Open Graph) để Facebook/Messenger/Zalo hiện khung xem trước, rồi tự chuyển sang `/watch/<id>`.
  - Video riêng tư/đã xoá không bị lộ tiêu đề.
- Thống kê lượt chia sẻ ghi theo từng mạng (`ShareEvent.method`).
- File: frontend `components/video/ShareSheet.jsx` (mới), `VideoCard.jsx`, `vite.config.js` (proxy `/s/*`); backend `routes/share.routes.js` (mới), `models/ShareEvent.js`, `app.js`.
- Thêm 50 test (Google + chia sẻ) → tổng **672 test** đều đạt.

### Còn tồn đọng
- **Cần tạo OAuth Client trên Google Cloud Console** rồi điền vào `backend/.env` thì nút Google mới hiện (xem `backend/.env.example`).
- Link chia sẻ chỉ hiện ảnh xem trước khi web chạy trên tên miền thật; khi đó đặt `PUBLIC_URL` và `FRONTEND_URL`.
- Video "can 5 lai" **chưa được nén 720p** (vẫn là file gốc 77 MB) nên mở chậm. Cần xem log backend dòng `[transcode] Encode failed`.
- Lỗi nhỏ chỉ ghi nhận, chưa sửa (chi tiết trong `TESTCASES.md`):
  - Client tự báo `completed: true` vẫn được tính là xem hết.
  - Nhập `instagram.com` không kèm đường dẫn bị hiểu thành tên tài khoản.
  - Chưa có quy tắc độ mạnh mật khẩu.
- Nên thêm `coverage/` vào `.gitignore`.

---

## 01/11/2026 (Chủ Nhật)

### Hồ sơ người dùng
- Form sửa hồ sơ thêm tên hiển thị, username (đổi tối đa 30 ngày/lần, không trùng tên hệ thống) và liên kết Website / Instagram / YouTube.
- Ảnh đại diện: tải ảnh lên thay cho nhập URL, có **xem trước + cắt/căn chỉnh**. Sửa lỗi không kéo được ảnh khi căn chỉnh.

### Trang phân tích dữ liệu (không gồm phần lồng tiếng/AI)
- **Admin:** tổng quan hệ thống, video/creator nổi bật, hashtag, kiểm duyệt, hàng đợi xử lý video.
- **Cá nhân**, theo kiểu TikTok Studio:
  - 4 tab Tổng quan / Nội dung / Người xem / Followers.
  - Khoảng thời gian 7 / 28 / 60 / 365 ngày.
  - Giờ hoạt động của người xem; "người xem của bạn cũng xem".
- **Từng video:** thời gian xem, tỷ lệ xem hết, đường giữ chân người xem, nguồn lượt xem, nhận xét tự động.
- **So sánh 2–3 video**; admin xem được phân tích của bất kỳ video nào.
- Ghi thêm sự kiện: lượt xem (`ViewEvent`), xem hồ sơ, chia sẻ, theo dõi. Script `npm run seed:analytics` để tạo dữ liệu mẫu.

---

## 26/10/2026 (Thứ Hai)

### Rà soát và hợp nhất code
- Kiểm tra cấu trúc backend; pull nhánh `master`.
- Merge `master` vào nhánh `backend`, xung đột thì giữ phiên bản của Trung2k4.
- Sửa backend cho khớp frontend mới.

### Sửa lỗi backend
- Bảo mật: chặn tài khoản bị khoá; ẩn email trên hồ sơ công khai; khoá nội bộ cho endpoint của pipeline; escape regex khi tìm kiếm; CORS theo `FRONTEND_URL`.
- Xoá video chuyển sang xoá mềm (`deleted`), dọn dữ liệu liên quan.
- Phân trang feed và danh sách video thống nhất theo số trang.

### Tốc độ tải video
- Nén video về **720p H.264 + faststart** khi upload.
- Cache feed "Dành cho bạn" bằng Redis; cache trình duyệt cho file video/ảnh.
- Script `npm run retranscode` để nén lại các video cũ.

### Upload và lồng tiếng
- Sửa lỗi upload xong không xem được (403): bucket MinIO chưa mở quyền đọc công khai.
- Sửa service lồng tiếng: thêm `ai-service` (FastAPI: faster-whisper, NLLB-200, edge-tts) vào docker-compose; thêm chế độ giả lập `AI_MOCK`.

---

## Mẫu cho lần sau

```markdown
## DD/MM/YYYY (Thứ ...)

### <Nhóm việc>
- Việc đã làm — file liên quan
- Lỗi đã sửa: nguyên nhân → cách sửa

### Còn tồn đọng
- ...
```
