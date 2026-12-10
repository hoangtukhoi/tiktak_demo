# Test tải TikTak bằng k6

Kết quả lần đo gần nhất: [`REPORT-2026-12-07.md`](REPORT-2026-12-07.md) — chịu tốt ~50 người dùng cùng lúc, nút thắt là MongoDB Atlas M0.

Đo xem web chịu được bao nhiêu người dùng cùng lúc. Kịch bản `k6-tiktak.js` mô phỏng **khách chưa đăng nhập** dùng web như người thật:

1. Mở trang, lấy feed "Dành cho bạn", xem 3–5 video (mỗi video 2–6 giây), gửi lượt xem, đôi khi mở bình luận, đôi khi lướt sang trang feed thứ 2.
2. 50% số lượt: tìm kiếm (gợi ý khi gõ → tìm video → tìm người dùng).
3. 40% số lượt: mở trang cá nhân của tác giả và trang chi tiết video.

**Không** tải file video / ảnh (tốn băng thông R2 và GCP), **không** tải lên, lồng tiếng, bình luận, thích — những phần đó ghi dữ liệu thật hoặc chạy model AI nặng làm treo cả máy.

## 1. Cài k6 (máy của bạn, không phải VM)

```powershell
winget install k6 --source winget
```

Chạy k6 từ máy khác VM: chạy trên chính VM thì k6 tranh CPU với web → kết quả sai.

## 2. Bật khoá vượt giới hạn tần suất trên VM

Mọi người dùng ảo đi ra từ 1 IP nên giới hạn chung (1000 request / 15 phút / IP) chặn ngay. Đặt một khoá bí mật để request của k6 được bỏ qua giới hạn:

```bash
ssh -i F:\keys\tiktak tiktak@34.87.167.72
cd /srv/tiktak/backend
echo "LOADTEST_KEY=$(openssl rand -hex 16)" >> .env && grep LOADTEST_KEY .env
sudo systemctl restart tiktak-backend
```

Chỉ request gửi đúng header `X-Loadtest-Key` mới được bỏ qua; khoá < 16 ký tự bị bỏ qua. **Test xong xoá dòng `LOADTEST_KEY` khỏi `.env` rồi khởi động lại backend.**

## 3. Chạy

Từ thư mục gốc dự án (`f:\tiktak`):

```powershell
$k = "khoá-vừa-tạo"
# Kiểm tra kịch bản (5 người, 1 phút, không ghi gì vào DB)
k6 run -e PROFILE=smoke -e VIEWS=false -e LOADTEST_KEY=$k loadtest/k6-tiktak.js
# Tải bình thường: 50 người trong 5 phút
k6 run -e PROFILE=load -e LOADTEST_KEY=$k loadtest/k6-tiktak.js
# Tìm ngưỡng: 25 → 50 → 100 → … → 500 người, mỗi mức 2 phút; vượt ngưỡng thì tự dừng
k6 run -e PROFILE=stress -e LOADTEST_KEY=$k loadtest/k6-tiktak.js
# Đột biến: 0 → 300 người trong 30 giây
k6 run -e PROFILE=spike -e LOADTEST_KEY=$k loadtest/k6-tiktak.js
# Đo đúng một mức: giữ VUS người trong 2 phút
k6 run -e PROFILE=level -e VUS=75 -e LOADTEST_KEY=$k loadtest/k6-tiktak.js
```

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `BASE_URL` | `https://34-87-167-72.sslip.io` | Địa chỉ web |
| `PROFILE` | `load` | `smoke` · `load` · `stress` · `spike` · `level` |
| `VUS` | `50` | Số người dùng cố định khi `PROFILE=level` |
| `LOADTEST_KEY` | — | Khoá ở bước 2. Thiếu → nhiều lỗi 429 (đếm ở chỉ số `rate_limited_429`) |
| `VIEWS` | `true` | `false` = không gửi lượt xem → không ghi gì vào DB |
| `P95_MS` | `1000` | Ngưỡng độ trễ p95 để coi là "còn chịu được" |

Kết quả in ra màn hình và lưu ở `loadtest/results/<thời gian>-<profile>.{txt,json}`.

## 4. Đọc kết quả

- **Còn chịu được** = lỗi (`http_req_failed`) < 1% **và** 95% request trả lời dưới 1 giây (`http_req_duration p(95)`).
- **stress:** k6 tự dừng khi vượt ngưỡng (sau 1 phút ở mức đó). Mức người dùng cuối cùng chạy trọn 2 phút mà không vượt = **số người dùng tối đa**. Xem `vus` trong log tại thời điểm dừng.
- Xem độ trễ từng loại request ở các dòng `{name:feed}`, `{name:search}`… — loại nào chậm nhất là nút thắt.
- Chỉ số `rate_limited_429` > 0 → khoá ở bước 2 chưa đúng / chưa khởi động lại backend.

Trong lúc chạy, theo dõi trên VM:

```bash
htop                                              # CPU / RAM
journalctl -u tiktak-backend -f | grep -i error   # lỗi backend
```

và trang **Metrics** của cluster trên MongoDB Atlas. Atlas bản miễn phí (M0) giới hạn ~500 kết nối và số thao tác mỗi giây — rất có thể nghẽn trước VM.

## 5. Dọn dữ liệu sau khi test

Khách ảo có mã bắt đầu bằng `loadtest_`. Trên VM:

```bash
cd /srv/tiktak/backend
node src/scripts/cleanLoadTest.js          # xem sẽ dọn gì
node src/scripts/cleanLoadTest.js --apply  # dọn thật
```

Xoá lượt xem giả và trả lại `viewCount` / `watchStats` của từng video, xoá lịch sử tìm kiếm, hồ sơ sở thích khách và cache feed / tìm kiếm trong Redis. Không trả lại được nhóm lượt xem (`poolLevel`) nếu vòng xét mỗi 10 phút đã đổi nhóm video trong lúc test. Muốn tránh hẳn → chạy với `-e VIEWS=false`.

## Lưu ý

- Chạy lúc không demo: ở mức cao web sẽ chậm / lỗi thật với người đang dùng.
- Mỗi người dùng ảo có hồ sơ khách riêng nên feed được tính riêng (đúng như người thật) — đây là request nặng nhất.
- Dư tiền dùng thử GCP: kịch bản không tải video nên băng thông ra ngoài rất nhỏ (chỉ JSON).
