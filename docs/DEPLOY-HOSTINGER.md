# Triển khai lên Hostinger (VPS, Node + MySQL)

> **Lưu ý:** phần MySQL/Hostinger trong tài liệu này đã cũ. API hiện chạy trên Cloudflare Worker với SQLite trong Durable Object; cách kiểm tra và phát hành: `../worker/README.md`.

Kiến trúc: một tiến trình Node phục vụ cả API (`/api/index`) và SPA đã build. Tham chiếu `docs/decisions/ADR-003-deployment-hostinger.md`.

## Build

- Frontend (`thienlong_frontend`): `npm ci && npm run build` → thư mục `dist/`.
- Backend (`thienlong_backend`): `npm ci && npm run build` → `dist/server/main.js`.

Đưa `thienlong_frontend/dist` lên VPS và trỏ `STATIC_DIR` vào nó.

## Biến môi trường (`.env.production` cạnh `dist/`, hoặc env hệ thống)

- `DATABASE_URL=mysql://user:pass@host:3306/db` — MySQL của Hostinger. MySQL 8 mặc định `caching_sha2_password`; ưu tiên TLS, hoặc liên kết tin cậy (`server/db.ts` đã bật `allowPublicKeyRetrieval`).
- `ADMIN_PASSWORD` (≥12 ký tự ở production), `SESSION_SECRET` (≥32 ký tự).
- `FRONTEND_ORIGIN` — origin công khai, ví dụ `https://thienlongparadies.de` (nhiều origin cách nhau bằng dấu phẩy).
- `STATIC_DIR` — đường dẫn tới thư mục `dist` của frontend (tương đối theo cwd hoặc tuyệt đối).
- `PORT` (mặc định 3001), `HOST` (đặt `0.0.0.0` sau reverse proxy).

## Migrate và chạy

```
npm run db:migrate   # chạy 001..004 trên MySQL production (đặt DATABASE_URL cho lệnh này)
STATIC_DIR=./public PORT=3001 node dist/server/main.js --production
```

Dùng pm2 hoặc systemd để giữ tiến trình; đặt reverse proxy (Nginx) kết thúc TLS và chuyển về `PORT`. Health check: `GET /health`, readiness: `GET /health/ready`.
