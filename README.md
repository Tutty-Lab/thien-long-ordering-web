# thienlong_backend

API của nền tảng đặt món nhiều tiệm. API chạy trên Cloudflare Worker, dữ liệu nằm trong SQLite của một Durable Object. Repo này không có giao diện: trang web, trang quản trị, bếp và superadmin ở repo frontend.

Cần Node >= 22 và npm. Không cần Docker hay database riêng.

## Chạy trên máy

Tạo file `.dev.vars` với ba biến dưới đây (Git bỏ qua file này):

| Biến | Dùng để |
| --- | --- |
| `ADMIN_PASSWORD` | Mật khẩu đầu tiên của Thiên Long. Về sau vẫn phải giữ nguyên, vì nó được trộn vào mã băm của mọi mật khẩu quản trị |
| `SESSION_SECRET` | Ký phiên đăng nhập. Chuỗi ngẫu nhiên, ít nhất 32 ký tự |
| `PROVISION_SECRET` | Khoá vào superadmin. Chuỗi ngẫu nhiên, ít nhất 32 ký tự |

```bash
npm ci
npx wrangler dev --local --ip 127.0.0.1 --port 3001
```

API ở `http://127.0.0.1:3001/api/index?action=...`. Thêm `&tenant=<slug>` để chọn tiệm; không có thì API chọn theo tên miền. Tên miền chưa gắn với tiệm nào thì nhận lỗi 404. Riêng máy của bạn, `pages.dev`, `workers.dev` và các tên miền của Thiên Long mở Thiên Long.

- Sửa code thì Worker tự nạp lại. Sửa `.dev.vars` thì phải chạy lại lệnh.
- Migration trong `worker/storage.ts` tự chạy mỗi khi Worker khởi động. Viết xong hẳn và thử trên bản sao của database rồi mới lưu file.

## Kiểm tra

```bash
npm run build        # kiểm tra kiểu
npm test             # unit test
npm run test:worker  # build Worker rồi chạy cả luồng trên database tạm, gồm nâng cấp từ database cũ
```

## Trong repo có gì

| Chỗ | Nội dung |
| --- | --- |
| `api/index.ts` | Nhận yêu cầu, kiểm tra đăng nhập, gọi đúng phần xử lý |
| `server/` | Đơn hàng, thực đơn, cài đặt tiệm, bếp, đặt bàn, báo đơn, superadmin |
| `worker/` | Worker, Durable Object và migration |
| `db/seed/` | Thực đơn gốc của Thiên Long |

Worker thay `server/db.ts` bằng `worker/storage.ts` và `server/image.ts` bằng `worker/image.ts` khi build (`worker/build.mjs`). Bản trong `server/` chỉ còn dùng để kiểm tra kiểu và chạy test.

Phát hành: `worker/README.md`. Kế hoạch nhiều tiệm và việc còn lại: `docs/KE-HOACH-MULTI-TENANT.md`. Các file khác trong `docs/` là tài liệu của những giai đoạn trước (Vercel, MySQL, Hostinger), giữ lại để tra cứu.
