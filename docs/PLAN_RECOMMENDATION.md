# Kế hoạch: nâng cấp thuật toán gợi ý video (feed "Dành cho bạn")

Đọc file này ở đầu chat mới. **Chưa làm gì cho phần này** — chỉ là kế hoạch, để làm sau buổi bảo vệ.

## Bối cảnh

- **Ràng buộc:**
  - Không commit nếu người dùng chưa bảo.
  - Không deploy lên VM nếu người dùng chưa đồng ý rõ ràng. Cách deploy ghi trong memory `gcp-vm-deploy.md`.
  - Không xoá dữ liệu người dùng.
  - Test chạy bằng `npx jest --maxWorkers=2` trong `backend/`. Ngày 06/12/2026 cả bộ pass 944 test.
- **Nguyên tắc:** nâng cấp trên nền đang có, không viết lại. Mỗi thay đổi phải đo được (xem giai đoạn 1, mục 1.1). Giữ nguyên các thứ đang chạy tốt: xếp lại đa dạng, vị trí khám phá, nhóm lượt xem, "Không quan tâm".

## Hiện trạng (đã có, đang chạy)

| Phần | File | Tóm tắt |
|---|---|---|
| Feed | `backend/src/services/recommendation.service.js` | Lấy ứng viên → chấm điểm → xếp lại → lưu danh sách 400 id vào Redis 30 phút → cắt theo trang |
| Hồ sơ sở thích | `backend/src/services/interest.service.js` | Điểm theo **hashtag** và **tác giả**, học từ xem hết / like / lưu / chia sẻ / bình luận / lướt qua / tìm kiếm; giảm 2% mỗi ngày; hồ sơ mới học nhanh gấp đôi |
| Nhóm lượt xem | `backend/src/services/videoPool.service.js` | Video mới đi qua nhóm 0 → 1 → 2 → 3 ở mốc 50 / 500 / 5000 lượt xem nếu chất lượng ≥ 95% trung vị; kém thì dừng đẩy (nhóm −1) |

**Ứng viên (4 nguồn):** 300 video mới nhất · 200 video nhiều like nhất · 300 video có hashtag hợp sở thích · 100 video của người đang theo dõi.

**Điểm:**
- Có hồ sơ: `0.45·hợp sở thích + 0.30·chất lượng + 0.15·độ mới + 0.10·thân với tác giả`
- Khách / người mới: `0.60·chất lượng + 0.30·độ mới + 0.10·thân với tác giả`
- Chất lượng = tỉ lệ xem hết, % đã xem, like / lượt xem, (lưu + chia sẻ + bình luận) / lượt xem, có làm mượt Bayes.
- Độ mới: nửa đời 72 giờ.

## Điểm yếu cần sửa

1. **Chỉ hiểu nội dung qua hashtag.** Video không có hashtag hoặc chỉ có tag chung (#fyp, #xuhuong…) thì phần "hợp sở thích" bằng 0. Tiêu đề, mô tả và phụ đề Whisper (`Caption.text`) chưa được dùng.
2. **Phản ứng chậm trong một lần lướt.** Danh sách tính một lần, giữ 30 phút. Lướt bỏ liền 5 video cùng chủ đề thì các trang sau vẫn xếp theo điểm cũ.
3. **"Xem hết" thiên vị video ngắn.** Video 8 giây dễ xem hết hơn video 60 giây nên điểm chất lượng cao hơn không công bằng.
4. **Nguồn "phổ biến" theo tổng like từ trước tới nay.** Video cũ chiếm chỗ mãi, video đang lên nhanh không được ưu tiên.
5. **Không đo được thuật toán.** Không ghi video nào được gợi ý ở vị trí nào, nên đổi trọng số xong không biết feed tốt hơn hay kém đi.
6. **Chưa dùng ngôn ngữ.** TikTak có lồng tiếng và phụ đề đa ngôn ngữ nhưng feed không biết người xem nghe tiếng gì.

---

## Giai đoạn 1 — rẻ, hiệu quả ngay (≈ 1–2 ngày)

### 1.1 Ghi lượt hiển thị + đo chất lượng feed (làm đầu tiên)

- **Model mới `FeedImpression`:** `{ viewer (userId | guestId), videoId, position, algo (vd 'v1', 'v2-session'), sessionId, createdAt }`, TTL 60 ngày.
  - Ghi theo lô trong `getForYouFeed` khi trả trang (một `insertMany`, không chặn response: lỗi chỉ `console.warn`).
- **Nối với `ViewEvent`** theo `(viewer, videoId)` trong khoảng 30 phút sau lượt hiển thị để tính:
  - tỉ lệ xem hết, tỉ lệ lướt qua (< 2 giây), % thời lượng xem trung bình
  - tỉ lệ like / lưu / chia sẻ trên lượt hiển thị
  - các số trên theo vị trí (1–5, 6–10, 11–20, 21+) và theo `algo`
- **A/B:** `algo` chọn theo băm `userId|guestId` → nhóm ổn định. Bật bằng biến `.env` `FEED_AB="v1:50,v2:50"`; mặc định 100% bản hiện tại.
- **Trang quản trị:** thêm panel "Gợi ý video" vào tab AI (`frontend/src/components/admin/AdminAI.jsx`), lấy từ `aiAnalytics.service.js`. Hiện so sánh giữa các `algo` nếu có A/B.
- **Test:** ghi đủ lượt hiển thị khi cuộn 3 trang; nhóm A/B ổn định cho cùng người; chỉ số tính đúng trên dữ liệu giả.

### 1.2 Xếp lại theo phiên lướt

- Mỗi lần tải trang ≥ 1, **chấm lại phần chưa trả** của danh sách trong Redis (chỉ khoảng 60 id kế tiếp, không dựng lại cả danh sách).
- **Tín hiệu phiên** (lưu Redis `feed:session:<viewer>`, TTL 30 phút, cập nhật khi ghi lượt xem trong `ViewEvent`):
  - lướt qua 2 video cùng chủ đề liên tiếp → hạ chủ đề đó `−0.15` trong phiên
  - xem hết / xem lại nhiều vòng → `+0.1` cho chủ đề và tác giả trong phiên
- Tín hiệu phiên chỉ cộng vào điểm lúc xếp, không ghi thẳng vào hồ sơ dài hạn (hồ sơ dài hạn vẫn học như cũ).
- **Test:** lướt bỏ 2 video #nauan → trang sau ít #nauan hơn; không lặp video giữa các trang.

### 1.3 Chất lượng chia theo độ dài video

- Nhóm độ dài theo `durationMs`: `< 15s`, `15–30s`, `30–60s`, `> 60s`.
- Job chạy cùng `videoPool` tính **trung vị tỉ lệ xem hết và % đã xem của từng nhóm** (cache Redis 1 giờ).
- `qualityScore` so với trung vị nhóm thay cho mốc cố định 60% xem hết.
- Thêm tín hiệu **xem lại** (cần ghi số vòng lặp: thêm `loops` vào `ViewEvent`, frontend gửi kèm khi rời video). Xem ≥ 2 vòng tính như "xem hết" + 1.
- `videoPool.service.js` dùng cùng `qualityScore` nên tự hưởng lợi; chạy lại test `videoPool`.

### 1.4 Nguồn "Đang lên" thay "Phổ biến"

- Thay pool `{ likeCount: -1, viewCount: -1 }` bằng video có **tốc độ tăng** cao:
  `(lượt xem 24 giờ qua + 3·like 24 giờ qua) / (lượt xem 24 giờ trước đó + 10)`, chỉ xét video ≤ 14 ngày tuổi.
- Tính bằng aggregate trên `ViewEvent` + `Like`, cache Redis 10 phút (một danh sách chung cho mọi người).
- Vẫn giữ một pool nhỏ (50) "phổ biến mọi thời" để kho ít video vẫn đủ ứng viên.

### 1.5 Ưu tiên theo ngôn ngữ (điểm riêng của TikTak)

- **Ngôn ngữ của người xem:** tiếng hay nghe nhất từ `ViewEvent.audioLang` (đã ghi từ 06/12/2026) + ngôn ngữ giao diện / `Accept-Language`. Lưu vào hồ sơ sở thích: `langs: { vi: 12.3, en: 2.1 }`, giảm dần như tag.
- **Điểm ngôn ngữ của video:**
  - `sourceLang` trùng ngôn ngữ chính của người xem → `+0.05`
  - có bản lồng tiếng (`dubLangs`) đúng ngôn ngữ người xem → `+0.05`
  - không trùng và không có lồng tiếng / phụ đề → `−0.05`
- Không loại hẳn video khác ngôn ngữ — chỉ nghiêng nhẹ.

---

## Giai đoạn 2 — hiểu nội dung bằng AI (≈ 2–3 ngày, lợi nhất)

### 2.1 Vector nội dung cho mỗi video

- **ai-service:** thêm endpoint `POST /embed` `{ texts: string[] } → { vectors: number[][] }`.
  - Model đa ngôn ngữ nhỏ chạy CPU: `intfloat/multilingual-e5-small` (384 chiều) qua `sentence-transformers`.
  - Thêm vào `ai-service/requirements.txt`, cấu hình trong `ai-service/app/config.py`.
- **Văn bản đưa vào:** `title + description + hashtags + 500 ký tự đầu của phụ đề gốc (Caption.text)`.
- **Khi nào tạo:** sau khi có phụ đề gốc (hoặc ngay sau transcode nếu video không có lời thoại). Thêm job BullMQ `embedVideo`; sửa tiêu đề / mô tả thì tạo lại.
- **Lưu:** `Video.embedding: [Number]` (384 số), `embeddingAt`. Script `backend/src/scripts/backfillEmbeddings.js` chạy cho video cũ.

### 2.2 Vector sở thích của người xem

- `UserInterest.embedding` / `GuestInterest.embedding` = trung bình có trọng số vector các video đã **xem hết (×3) / like (×2) / lưu (×4) / chia sẻ (×5)**; "Không quan tâm" trừ (×−3). Cập nhật dần mỗi tín hiệu (trung bình trượt), giảm dần cùng `DAILY_DECAY`.

### 2.3 Nguồn ứng viên thứ 5 + điểm tương đồng

- **Atlas Vector Search** (có sẵn trên MongoDB Atlas đang dùng): tạo index `video_embedding` trên `Video.embedding` (cosine), lọc sẵn `status`, `moderationStatus`, `visibility`.
- Thêm pool `similar`: 200 video gần vector người xem nhất (`$vectorSearch`).
- Điểm hợp sở thích mới = `0.5·hashtag + 0.5·cosine(video, người xem)` → video không có hashtag vẫn được hiểu.
- **Dự phòng khi chạy test / chạy local không có Atlas:** tính cosine trong Node trên tập ứng viên đã lấy (không có pool `similar`).

### 2.4 Dùng lại vector

- "Video liên quan" ở trang xem video.
- Tìm kiếm theo ý nghĩa trong `search.service.js` (trộn với tìm theo từ khoá).

---

## Giai đoạn 3 — khi đã có nhiều người dùng

- **"Người xem video này cũng thích…" (item-item):** job ban đêm đếm cặp video cùng được một người xem hết / like trong 30 ngày, giữ top 50 video liên quan mỗi video (`VideoNeighbor`). Pool ứng viên: hàng xóm của 10 video người xem thích gần nhất.
- **Học trọng số:** khi `FeedImpression` đủ khoảng vài chục nghìn dòng, huấn luyện hồi quy logistic / LightGBM dự đoán `xem hết` và `like` từ các đặc trưng đang có (điểm hashtag, cosine, chất lượng, độ mới, tác giả, ngôn ngữ, vị trí). Thay công thức tay `0.45/0.30/0.15/0.10`. So bằng A/B ở mục 1.1.

---

## Thứ tự làm đề xuất

1. **1.1** (đo trước, mọi thứ sau so được với bản hiện tại)
2. **1.3, 1.4** (sửa lệch điểm, ít rủi ro)
3. **1.2** (feed phản ứng nhanh — người dùng cảm nhận rõ nhất)
4. **1.5**
5. **Giai đoạn 2**
6. Giai đoạn 3 chỉ khi đủ dữ liệu.

## Rủi ro / lưu ý

- `FeedImpression` tăng nhanh: dùng TTL index, ghi theo lô, không ghi cho bot (`src/scripts/bot.js`).
- Model embedding thêm khoảng 500 MB RAM cho ai-service trên VM; kiểm tra RAM trước (Whisper đã chiếm phần lớn).
- Atlas Vector Search cần tạo index trên giao diện Atlas hoặc qua API; bản Atlas miễn phí giới hạn số index.
- Mọi thay đổi trọng số đều đi qua A/B, không đổi thẳng cho 100% người dùng.
