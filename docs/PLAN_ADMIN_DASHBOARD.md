# Kế hoạch: sửa logic admin + xây lại dashboard quản trị

Đọc file này ở đầu chat mới. Code chưa được sửa gì cho phần này (mới đọc code, chưa động vào file).

## Bối cảnh

- Bản vẽ đã được duyệt: https://claude.ai/artifact/WKtywCFHCXBdeHVbhzn4qX
  - Có 4 màn: Main (Tổng quan), Moderation (Kiểm duyệt), AI, Stats (Thống kê). Mỗi màn là một file `project/*.dc.html`, đọc được bằng `read_file`.
  - Bản vẽ dùng đúng giao diện admin hiện tại: font Be Vietnam Pro, token màu trong `frontend/src/index.css`, các class `card` / `chip` / `tab` / `btn-*`, và các thành phần trong `frontend/src/components/analytics/Charts.jsx` (StatTile, RangeTabs, Panel, BarList, LineChart).
  - **Người dùng đã sửa một chỗ:** bộ chọn thời gian ở tab AI và Thống kê là **7 ngày / 30 ngày / Tùy chọn**, không còn 90 ngày. "Tùy chọn" mở ô chọn từ ngày đến ngày.
  - Số liệu trong bản vẽ chỉ là minh hoạ. Khi code phải lấy từ dữ liệu thật; chỉ số nào chưa có dữ liệu thì ẩn hoặc ghi "chưa có dữ liệu", không bịa số.
- **Ràng buộc:**
  - Không commit nếu người dùng chưa bảo.
  - Không deploy lên VM nếu người dùng chưa đồng ý rõ ràng. Cách deploy ghi trong memory `gcp-vm-deploy.md`.
  - Không xoá dữ liệu người dùng.
  - Test chạy bằng `npx jest --maxWorkers=2` trong `backend/`. Trước khi làm, cả bộ đã pass 917 test.

## Tab và phân quyền mới

Trang `frontend/src/pages/Admin/index.jsx` giữ tiêu đề "Quản trị" (hoặc "Kiểm duyệt" với kiểm duyệt viên) và tab gạch chân. Danh sách tab mới:

| Tab | Ai thấy | Ghi chú |
|---|---|---|
| Tổng quan | admin + mod | tab mặc định, thay cho hàng StatCard cũ ở đầu trang |
| Kiểm duyệt | admin + mod | gộp 3 tab Báo cáo, Video chờ duyệt, Bình luận; badge là tổng số việc |
| AI | admin | mới |
| Thống kê | admin | thay tab "Phân tích" (AdminAnalytics) |
| Người dùng | admin + mod | giữ nguyên |
| Video | admin + mod | giữ nguyên, sửa nhãn trạng thái |
| Nhật ký | admin | giữ nguyên, thêm bộ lọc |

## Giai đoạn 1: sửa lỗi logic admin (làm trước)

1. **Kết quả quét ghi đè quyết định của admin.**
   - Chỗ lỗi: `backend/src/jobs/transcodeVideo.job.js`, khoảng dòng 164–170 và 241. Lần chạy đầu ghi `moderationStatus` / `moderationHold` vô điều kiện, nên nếu admin đã duyệt hoặc gỡ video trong lúc đang quét thì bị đè.
   - Cách sửa: chỉ ghi kết quả quét khi `moderationStatus` vẫn là `'pending'`. Đặt điều kiện ngay trong filter của `findOneAndUpdate`, hoặc đọc lại video trước khi gộp `updates`. Nhánh `removed` (khoảng dòng 177) cũng phải theo quy tắc này.
2. **Staff xoá hẳn video của người khác mà không ghi nhật ký.**
   - Chỗ lỗi: `backend/src/services/video.service.js` hàm `deleteVideo`, khoảng dòng 321. Staff đang `findByIdAndDelete` bất kỳ video nào. Hàm này được gọi từ `DELETE /api/videos/:id`.
   - Cách sửa:
     - API này chỉ cho chủ video xoá. Chủ video xoá mềm (`status: 'deleted'`), kể cả khi chủ video là staff.
     - Staff muốn gỡ video thì dùng `DELETE /admin/videos/:id` (gỡ, có ghi nhật ký).
     - Người khác gọi xoá → 404 hoặc 403.
3. **Video chủ đã xoá vẫn còn báo cáo đang mở.**
   - Khi chủ xoá mềm, đóng các Report đang mở của video. Enum `resolution` trong `models/Report.js` chỉ có kept/removed, nên thêm giá trị `'deleted'` hoặc dùng `'removed'`.
   - Loại video `status: 'deleted'` khỏi: `getStats`, `getFlaggedVideos`, `getReports` (bỏ nhóm có video đã xoá, đếm total đúng) và hộp thư mới.
   - Xoá Caption và Subtitle của video khi xoá hẳn. Hiện chỉ xoá AudioTrack.
4. **Lệch múi giờ.** `newUsersToday` trong `getStats` (`admin.controller.js` dòng 102) dùng nửa đêm theo giờ máy chủ, mà VM chạy UTC. Dùng `startOfLocalDay` trong `analytics.service.js` (đã export qua `_internals`, theo giờ Asia/Ho_Chi_Minh).
5. **Video AI giữ lại và video bị báo cáo lẫn vào nhau.**
   - `moderationHold: true` nghĩa là AI giữ lại, video đang ẩn. `flagged` mà không hold nghĩa là bị báo cáo, video vẫn hiển thị.
   - Hiện điểm NSFW (`video.moderation.score`).
   - Thêm bộ lọc "Đang quét" (`moderationStatus: 'pending'`, `status: 'processing'`).
   - Phần này làm luôn trong hộp thư ở giai đoạn 3.

Các lỗi nhỏ, làm khi tiện:

6. Duyệt bình luận (`reviewComment` với `approved`) phải đóng các ContentReport đang mở của bình luận đó (resolution `'dismissed'`).
7. Nhật ký: bấm "Giữ video" khi video có báo cáo thì ghi rõ là bỏ qua báo cáo. Thêm bộ lọc theo hành động và người làm (API đã hỗ trợ `?action=&adminId=`).
8. Chặn tạo lồng tiếng và phụ đề cho video đã bị gỡ (`dubbing.controller.js` requestDubbing / requestCaptions → 409).
9. Bật lại `ModerationBanner` (đang bị comment trong `Admin/index.jsx`). Nên đưa sang tab AI, khung kiểm duyệt bình luận.
10. Nhãn trạng thái tiếng Việt ở tab Video. Ẩn nút Duyệt/Gỡ khi video đang quét.

Hoãn lại, chưa làm: admin hạ quyền được admin khác; khoá tài khoản không trừ `commentCount`.

Thêm test cho mục 1, 2, 3, 4 trong `backend/tests/integration/` (theo mẫu `videoModeration.int.test.js` và `captions.int.test.js`).

## Giai đoạn 2: Tổng quan (`GET /admin/overview`, admin + mod)

Trả về:

- **todo:** mỗi loại gồm số lượng và thời điểm của mục cũ nhất (`oldestAt`):
  - `heldVideos`: `moderationHold: true`, `moderationStatus: 'flagged'`, chưa xoá;
  - `pendingComments`;
  - `openReports`: tổng video + bình luận + tài khoản, chỉ tính video chưa xoá;
  - `scanning`.
- **today:** so với hôm qua, theo giờ VN: người dùng mới, người dùng hoạt động, video mới, lượt xem, bản lồng tiếng (AudioTrack `done` tạo trong ngày). Dùng lại `metric()` / `pctChange()` trong `analytics.service`.
- **models:** gọi `aiClient.health()` (`backend/src/services/ai/aiClient.js`). AI service đã trả trạng thái từng model, kể cả `whisper_multilingual_loaded`; kiểm duyệt bình luận lấy từ `moderationService.status()`. Lỗi hoặc timeout thì trả `unavailable`, không được làm hỏng cả endpoint.
- **queues:** `transcodeQueue.getJobCounts('waiting','active','failed')` và tương tự cho `dubbingQueue` (`backend/src/jobs/queue.js`). Job phụ đề nằm chung queue `video-dubbing` với tên job `'caption'`, nên tách bằng `getJobs` theo `name`, hoặc ghi chung là "Lồng tiếng + phụ đề". Lỗi 24 giờ: đếm job failed có `finishedOn` trong 24 giờ qua.
- **recentLogs:** 6 AuditLog mới nhất, populate `adminId`. Với kiểm duyệt viên chỉ trả hành động kiểm duyệt (không có ban/role).
- Nên cache 15–30 giây bằng hàm `cached()` trong analytics.service, hoặc Redis.

Frontend: component mới `frontend/src/components/admin/AdminOverview.jsx`:

- 4 thẻ "Việc cần làm", mỗi thẻ có nút "Xử lý" chuyển sang tab Kiểm duyệt với bộ lọc tương ứng;
- 5 StatTile so với hôm qua;
- Panel "Sức khoẻ hệ thống": ô trạng thái kiểu `StatusStat` cho model, bảng hàng đợi;
- Panel "Hoạt động gần đây";
- tự làm mới mỗi 30 giây.

## Giai đoạn 3: Kiểm duyệt (`GET /admin/inbox`, admin + mod)

- **Tham số:** `?type=all|held|videoReports|comments|contentReports|scanning&page=&search=`.
- **Gộp các nguồn:**
  - video AI giữ;
  - video bị báo cáo, gom theo video giống `getReports`;
  - bình luận chờ duyệt;
  - báo cáo bình luận và tài khoản, giống `listContentReports`.
- **Mỗi mục trả về:** `{ kind, id, waitingSince, visible, title, author, reason, reasonCounts, reports, score, scoreSource, thumbnailUrl, video }`. Sắp xếp theo `waitingSince` tăng dần, cũ nhất lên đầu.
- **Phân trang:** cách đơn giản là lấy tối đa N mục mỗi nguồn (ví dụ 200), gộp, sắp xếp rồi cắt trang trong bộ nhớ. Dữ liệu đồ án nhỏ nên chấp nhận được. Trả thêm `counts` cho từng chip lọc.
- **Thao tác:** dùng lại endpoint đang có (approve/remove video, approve/reject comment, dismiss reports, ban user) và `ReasonDialog`. Đảm bảo mọi thao tác đóng hết báo cáo của nội dung đó (xem mục 6).
- **Frontend:** `frontend/src/components/admin/ModerationInbox.jsx`.
  - Chip lọc có đếm số, ô tìm kiếm, phân trang.
  - Mỗi dòng theo bản vẽ: ảnh thu nhỏ hoặc avatar, nhãn loại việc (AI giữ lại, Báo cáo video…), nhãn hiển thị (Đang ẩn / Vẫn hiển thị), "chờ X", tiêu đề, tác giả, `ReportSummary`, `ScoreBar`, nút thao tác bên phải.
  - Dùng lại `ReportSummary`, `ScoreBar`, `Act`, `Thumb` đang nằm trong `Admin/index.jsx`. Nên tách chúng ra `components/admin/parts.jsx`.
- **Dọn code:** xoá 3 tab cũ khỏi `Admin/index.jsx`. Giữ API cũ để không gãy test.

## Giai đoạn 4: AI (`GET /admin/analytics/ai?days=7|30` hoặc `?from=YYYY-MM-DD&to=YYYY-MM-DD`, chỉ admin)

Cách tính khoảng thời gian dùng chung với giai đoạn 5:

- Mở rộng `parseRange` / `windowOf` trong `analytics.service.js` để nhận `from`/`to` theo giờ VN, giới hạn tối đa 366 ngày.
- Kỳ trước là khoảng liền trước, cùng độ dài.

Số liệu cần trả:

- **NSFW video**, từ các Video tạo trong kỳ có `moderation.source`:
  - đếm cho qua (`approved`, không hold), giữ lại (hold hoặc từng hold), tự gỡ (`removed` do AI, `flagReason` từ quét);
  - **tỉ lệ đảo quyết định:** đếm AuditLog `approve_video` với `details.previousStatus: 'flagged'` của video từng bị hold, chia cho tổng số video bị hold; và số video AI cho qua nhưng sau đó bị `remove_video`;
  - ngưỡng lấy từ cấu hình `videoModeration.service`.
- **Bình luận**, từ Comment tạo trong kỳ:
  - đếm theo `moderation.source` (model / keyword);
  - histogram 10 khoảng của `moderation.score`;
  - số bị tự ẩn (`rejected` mà không có `reviewedBy`);
  - số bị đảo lại: AuditLog `approve_comment` có `details.previousStatus` là `rejected` hoặc `pending`, chia cho tổng số bị chặn;
  - ngưỡng từ `moderationService.status()`.
- **Lồng tiếng**, từ AudioTrack tạo trong kỳ:
  - đếm theo cặp `sourceLang → targetLang`;
  - tỉ lệ `done` / `failed`;
  - thời gian xử lý trung vị (`updatedAt − createdAt` của bản `done`);
  - top lý do lỗi: gom `error`, cắt chuỗi về dạng chuẩn.
- **Phụ đề**, từ collection Caption:
  - độ phủ: số video ready có Caption `done` / tổng video ready;
  - số Caption `none` (không lời thoại);
  - phân bố `lang`;
  - số có `langProbability < 0.6`, kèm danh sách video để bấm "Xem danh sách".

Frontend: `components/admin/AdminAI.jsx`:

- dùng `RangeTabs` với lựa chọn 7 ngày / 30 ngày / Tùy chọn;
- "Tùy chọn" mở popover có 2 ô `<input type="date">`. Viết thành component `DateRangePicker` để dùng chung với Thống kê;
- 4 Panel như bản vẽ, biểu đồ dùng `BarList` và màu `COLORS.series` trong Charts.jsx.

## Giai đoạn 5: Thống kê (mở rộng `GET /admin/analytics`, chỉ admin)

**Dựa trên code có sẵn:**

- `buildAdmin` trong `analytics.service.js` (khoảng dòng 195) đã có:
  - summary + so với kỳ trước, chuỗi theo ngày;
  - watch quality, top videos (`adminTopVideos`), top creators, hashtags;
  - moderation (`adminModeration`), pipeline (`adminPipeline`).
- Frontend hiện tại: `components/analytics/AdminAnalytics.jsx`.

**Thay đổi:**

1. **Khoảng thời gian:**
   - Nhận `from`/`to` (Tùy chọn) ngoài `days`. RangeTabs có 7 / 30 / Tùy chọn. Bộ nhớ đệm phải đặt khoá theo khoảng ngày.
   - Bản hiện tại có 7/30/90 ngày. Theo bản vẽ người dùng đã sửa thì bỏ 90 ngày.
2. **Chuỗi theo ngày:** thêm "Bản lồng tiếng" (AudioTrack `done` theo ngày) và đường kỳ trước (nét đứt) trong `LineChart`. Kiểm tra LineChart có hỗ trợ series nét đứt không; nếu không thì thêm prop.
3. **KPI:** thêm "Giữ chân sau 7 ngày" = trong số người dùng đăng ký từ 8–14 ngày trước, tỉ lệ có ViewEvent (`viewerId`) hoặc `lastActiveAt` ≥ ngày đăng ký + 7. Dữ liệu không đủ thì ẩn ô.
4. **Chất lượng xem:**
   - thời gian xem trung bình, tỉ lệ xem hết, lượt xem / người xem: đã có trong `watchStats()`;
   - "Lướt qua trong 3 giây đầu" = tỉ lệ ViewEvent có `watchTimeMs < 3000`.
5. **"Người xem nghe bản nào":** cần ghi thêm dữ liệu.
   - Thêm `audioLang` (null = gốc, hoặc mã ngôn ngữ của bản lồng tiếng) và `captionsOn` (Boolean) vào `models/ViewEvent.js`.
   - Frontend gửi 2 trường này trong request ghi lượt xem: tìm chỗ gọi API view trong `frontend/src/api/video.api.js` / `VideoCard.jsx`. Giá trị lấy từ `dub` đang chọn và `captionsOn` trong `videoSlice`.
   - Backend nhận và validate ở controller ghi view.
   - Dữ liệu cũ không có trường này thì tính là âm thanh gốc và không bật phụ đề. Trên UI ghi rõ "từ ngày X".
6. **Video nổi bật:** thêm cột "Xem hết" (từ watch stats) và "Bản lồng tiếng" (AudioTrack `done` theo video).
7. **Hashtag:** thêm % thay đổi so với kỳ trước.
8. **Tải lên và xử lý:** đã có trong `adminPipeline`. Thêm dung lượng tăng thêm = tổng `sizeBytes` của video tạo trong kỳ.
9. **Báo cáo theo lý do:** đã có trong `adminModeration`. Thêm thời gian xử lý trung vị = `resolvedAt − createdAt` của Report và ContentReport.
10. **Xuất CSV:**
    - `GET /admin/analytics/export?days=|from=&to=` trả CSV chuỗi theo ngày (ngày, người dùng mới, người dùng hoạt động, video mới, lượt xem, tương tác, bản lồng tiếng) và top video.
    - Đặt `Content-Disposition` cho file tải về, thêm BOM UTF-8 để Excel đọc được tiếng Việt.
11. **Chuyển khung:** khung "Trạng thái kiểm duyệt" chuyển sang tab AI, khung "Hàng đợi" chuyển sang Tổng quan.

## Thứ tự làm và kiểm tra

1. Giai đoạn 1 + test, chạy cả bộ jest.
2. Giai đoạn 2, rồi 3, rồi 4, rồi 5. Mỗi giai đoạn:
   - thêm route vào `backend/src/routes/admin.routes.js`;
   - thêm API ở frontend `frontend/src/api/admin.api.js` hoặc `analytics.api.js`;
   - thêm mock trong `frontend/src/api/mock.js` nếu chế độ mock đang dùng cho các endpoint admin;
   - viết integration test cho endpoint mới;
   - chạy `npx vite build` để bắt lỗi biên dịch.
3. Cập nhật `README.md` / `NHAT_KY.md` nếu dự án đang ghi nhật ký thay đổi ở đó.
4. Báo người dùng và hỏi trước khi deploy lên VM. Khi deploy:
   - loại `.env` ra khỏi gói tar;
   - backend dùng `npm install --omit=dev`;
   - frontend chạy `npx vite build`;
   - restart `tiktak-backend` (và `tiktak-ai` nếu có đổi).

Việc còn treo từ trước, nhắc người dùng:

- chạy `npm run captions:backfill` trên VM: chưa được duyệt;
- đổi IP VM sang IP tĩnh;
- đổi mật khẩu admin mặc định;
- tắt VM khi không dùng.
