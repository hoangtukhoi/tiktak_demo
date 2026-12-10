# Kế hoạch: tìm kiếm video tốt hơn

Đọc file này ở đầu chat mới.

> **Trạng thái 07/12/2026: đã làm cả 4 giai đoạn, đã deploy, Atlas Search đang bật** — chi tiết trong `NHAT_KY.md` mục 07/12/2026.
> Khác kế hoạch: (1) không dùng synonyms của Atlas mà tự mở rộng từ khoá (`utils/searchSynonyms.js`) để chạy được cả bộ máy cơ bản;
> (2) trộn điểm khớp chữ + ý nghĩa bằng cộng điểm có giới hạn thay vì RRF, để giữ được độ liên quan tuyệt đối;
> (3) ngưỡng ý nghĩa là mức nổi trội (z-score) thay vì cosine cố định, vì model nhỏ cho điểm dồn sát nhau;
> (4) panel đo đặt ở tab AI thay vì tab Thống kê; (5) Atlas bắt buộc mọi từ phải khớp (mặc định chỉ cần 1 từ → quá nhiều kết quả lung tung). Liên quan: `docs/PLAN_RECOMMENDATION.md` (giai đoạn 2 dùng chung vector nội dung).

## Bối cảnh

- **Ràng buộc:** không commit nếu chưa được bảo; không deploy nếu chưa được đồng ý (cách deploy trong memory `gcp-vm-deploy.md`); không xoá dữ liệu người dùng; test chạy `npx jest --maxWorkers=2` trong `backend/` (06/12/2026: 944 test pass).
- **Người dùng phàn nàn:** "tìm kiếm khớp từ khó tìm quá".

## Hiện trạng

File `backend/src/services/search.service.js`:
- Ứng viên: chỉ mục `$text` của MongoDB trên `title`, `description`, `hashtags` (`backend/src/models/Video.js`) + video có đúng hashtag (gõ "bún bò" → tag `búnbò`).
- Điểm: `độ liên quan × (1 + 0.3·hợp sở thích + 0.3·chất lượng) + 0.1·độ mới`.
- Có lịch sử tìm kiếm, gợi ý theo tiền tố (hashtag + từ khoá phổ biến), học sở thích từ từ khoá và lượt bấm.

## Vì sao khó tìm

`$text` của MongoDB chỉ khớp **nguyên từ**:
1. **Không khớp tiền tố:** gõ dở "nau" không ra "nấu ăn", "meo" không ra "meow".
2. **Không chịu lỗi gõ:** "bong da" ra, nhưng "bóng đáa", "bonh đá" không ra gì.
3. **Bộ ngôn ngữ mặc định là tiếng Anh:** cắt đuôi từ và bỏ "từ dừng" kiểu tiếng Anh, không hợp tiếng Việt. Tiếng Việt là từ ghép nhiều âm tiết ("bún bò Huế") nhưng `$text` coi mỗi âm tiết là một từ rời và **nối bằng HOẶC** → gõ "bún bò" ra cả video chỉ có chữ "bò".
4. **Không tìm trong lời nói:** phụ đề Whisper (`Caption.text`) không được đưa vào chỉ mục.
5. **Không tìm theo tên tác giả** trong kết quả video.
6. **Không tìm theo ý nghĩa:** "món ăn đường phố" không ra video "bánh tráng nướng".
7. **Không có từ đồng nghĩa / viết tắt:** "ko" ≠ "không", "đt" ≠ "điện thoại", "football" ≠ "bóng đá".

---

## Giai đoạn 0 — sửa nhanh không cần hạ tầng mới (≈ nửa ngày)

Dùng khi chưa bật được Atlas Search, và làm **đường dự phòng** cho test / chạy local.

- Thêm trường `Video.searchText`: `title + hashtags + username tác giả + 300 ký tự phụ đề`, **chữ thường, bỏ dấu** (`normalize('NFD')` bỏ ký tự dấu, `đ → d`). Cập nhật khi tạo / sửa video, khi có phụ đề; script backfill cho video cũ.
- Tìm: tách từ khoá (cũng bỏ dấu) thành các từ; **mọi từ phải có mặt** (VÀ, không phải HOẶC); **từ cuối khớp tiền tố** (đang gõ dở). Dùng regex có neo đầu từ trên `searchText`, giới hạn ứng viên bằng `status/moderation` trước.
- Điểm liên quan: khớp cả cụm liền nhau > khớp đủ từ > khớp tiền tố; khớp trong tiêu đề / hashtag > mô tả > phụ đề.
- Kết quả = hợp của cách cũ (`$text`, hashtag) và cách mới, giữ công thức xếp hạng hiện tại.
- **Test:** "nau" ra "Nấu ăn"; "bun bo" chỉ ra video có cả "bún" và "bò"; tên tác giả ra video của họ; phụ đề ra video.
- Hạn chế: regex quét nhiều khi kho lớn (ổn với vài nghìn video), vẫn chưa chịu lỗi gõ.

## Giai đoạn 1 — Atlas Search (≈ 1–2 ngày, lợi nhất)

Đang dùng MongoDB Atlas nên có sẵn **Atlas Search** (Lucene), không cần thêm dịch vụ. Bản miễn phí cho tối đa 3 chỉ mục search.

### Chỉ mục `video_search` trên `videos`

| Trường | Kiểu | Ghi chú |
|---|---|---|
| `title` | `string` (analyzer tùy chỉnh) + `autocomplete` (edgeGram 2–15) | analyzer: `standard` tokenizer + `lowercase` + `icuFolding` (bỏ dấu) |
| `hashtags` | `string` + `autocomplete` | |
| `description` | `string` | |
| `captionText` | `string` | trường mới: 1000 ký tự đầu phụ đề gốc, cập nhật khi có phụ đề |
| `authorName` | `string` + `autocomplete` | trường mới: username tác giả, cập nhật khi đổi tên |
| `status`, `moderationStatus`, `visibility`, `isPrivate`, `isDraft` | `token` | để lọc trong `$search` |

Lưu định nghĩa chỉ mục vào `backend/src/search/video_search.index.json`, script `backend/src/scripts/createSearchIndex.js` tạo bằng `createSearchIndexes`.

### Truy vấn

`$search` dạng `compound`:
- `should`:
  - `phrase` trên `title` (boost 5) — khớp cả cụm
  - `text` trên `title` (boost 3), `hashtags` (boost 4), `authorName` (boost 2), `description` (boost 1), `captionText` (boost 1), có `fuzzy: { maxEdits: 1, prefixLength: 1 }` cho từ ≥ 4 ký tự
  - `autocomplete` trên `title` / `hashtags` / `authorName` cho từ cuối (đang gõ dở)
- `filter`: các điều kiện của `access.publicMatch()` + `moderationStatus` như hiện tại
- `minimumShouldMatch: 1`, lấy `searchScore` qua `$meta`, 300 ứng viên → đưa vào công thức xếp hạng cá nhân hoá đang có (thay `textScore`).

**Dự phòng:** biến `.env` `SEARCH_ENGINE=atlas|basic`; test và local dùng `basic` (giai đoạn 0). Atlas lỗi → tự rơi về `basic`, ghi log.

### Từ đồng nghĩa / viết tắt

Atlas Search hỗ trợ **synonyms** từ một collection: tạo `search_synonyms` với các nhóm như `ko, không, k`, `đt, điện thoại`, `bóng đá, football, đá bóng`, `mèo, meow, cat`. Admin sửa được sau này (tab Cài đặt trong trang quản trị — chưa cần làm ngay).

### "Có phải bạn muốn tìm…"

Khi ít hơn 3 kết quả: chạy lại với `fuzzy maxEdits: 2` và gợi ý từ khoá phổ biến gần nhất (từ `SearchLog`, khoảng cách Levenshtein ≤ 2) → frontend hiện "Có phải bạn muốn tìm **…**".

## Giai đoạn 2 — tìm theo ý nghĩa (dùng chung với feed)

- Dùng vector nội dung video trong `PLAN_RECOMMENDATION.md` mục 2.1 (`multilingual-e5-small`, lưu `Video.embedding`).
- Từ khoá → vector qua `POST /embed` của ai-service (cache Redis theo từ khoá 1 ngày).
- `$vectorSearch` lấy 100 video gần nhất, **trộn với kết quả từ khoá bằng RRF** (Reciprocal Rank Fusion: `điểm = Σ 1/(60 + hạng)`), rồi mới áp công thức cá nhân hoá.
- Lợi: "món ăn đường phố" ra "bánh tráng nướng"; tìm bằng tiếng Anh ra video tiếng Việt cùng nội dung (model đa ngôn ngữ).

## Giai đoạn 3 — học từ hành vi tìm kiếm

- `SearchLog` đã có `clicks`. Tính **tỉ lệ bấm theo (từ khoá, video)** trong 30 ngày; cộng điểm nhẹ cho video hay được bấm với từ khoá đó.
- Từ khoá có 0 kết quả hoặc 0 lượt bấm → hiện trong trang quản trị (tab Thống kê) để biết người dùng tìm gì mà không thấy.
- Đo: tỉ lệ tìm có ít nhất 1 lượt bấm, vị trí trung bình của video được bấm, tỉ lệ 0 kết quả — trước và sau mỗi giai đoạn.

---

## Thứ tự làm đề xuất

1. Giai đoạn 0 (nhanh, sửa đúng phàn nàn "khó tìm", làm luôn đường dự phòng)
2. Giai đoạn 1 (chịu lỗi gõ, tiền tố, từ đồng nghĩa — khác biệt lớn nhất)
3. Giai đoạn 3 phần đo lường (để biết các bước sau có tốt lên không)
4. Giai đoạn 2 (làm cùng lúc với vector nội dung của feed)

## Rủi ro / lưu ý

- Atlas Search chỉ chạy trên Atlas, không chạy trong mongodb-memory-server của test → bắt buộc giữ đường `basic`.
- Chỉ mục search của Atlas cập nhật trễ vài giây sau khi ghi; video vừa đăng có thể chưa tìm thấy ngay.
- `captionText` và `authorName` là dữ liệu chép lại: đổi username / phụ đề phải cập nhật theo (đặt trong service đổi tên và job phụ đề).
- Video bị gỡ / riêng tư phải lọc ngay trong `$search` (filter), không chỉ sau khi lấy ra, để không lộ số lượng.
