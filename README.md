# thienlong_backend

> **Lưu ý:** phần MySQL/Hostinger trong tài liệu này đã cũ. API hiện chạy trên Cloudflare Worker với SQLite trong Durable Object; cách kiểm tra và phát hành: `worker/README.md`.

API Node.js/TypeScript, MySQL 8.4, Zod và Sharp. Process chỉ phục vụ HTTP API, không có Vite/React và không phục vụ frontend.

Yêu cầu Node >=22, npm; Docker chỉ cần khi chạy MySQL local. Repo có package.json/lockfile, tests, migrations và Git riêng. Lịch sử Git/origin cũ được giữ; chưa tạo repo GitHub mới hay push.

## Local

```powershell
npm ci
# Operator chuẩn bị .env.development.local theo .env.example.
npm run db:up
npm run db:migrate
npm run dev
```

API: http://127.0.0.1:3001 ; liveness: `/health`; DB readiness: `/health/ready`. Migration là thao tác ghi DB, cần kiểm tra đúng môi trường trước khi chạy. Dev server không tự migrate.

```powershell
npm run build
npm test
```

Build ra `dist/api` và `dist/server`. Các endpoint `/api/index?action=...` giữ tương thích. API cho phép frontend origin rõ ràng qua FRONTEND_ORIGIN; không dùng `*` với cookie. Dev chỉ bind loopback, password policy local >=6; production >=12, cookie Secure.

## Production Hostinger VPS

1. Cài production dependencies trong repo backend: `npm ci --omit=dev` sau khi build ở môi trường build, hoặc `npm ci && npm run build` trên máy build.
2. Copy build `dist/`, package.json/lockfile và chuẩn bị `.env.production` bằng operator/secret manager.
3. `.env.production` phải có DATABASE_URL MySQL, ADMIN_PASSWORD >=12 ký tự, SESSION_SECRET >=32 và FRONTEND_ORIGIN là public origin chính xác.
4. `npm start` chạy compiled API với production policy. Mặc định loopback 3001; chạy dưới service manager, reverse proxy HTTPS vào API.
5. Frontend deploy `dist` của repo frontend riêng; không copy source frontend vào backend.

`db/` và `scripts/migrate.ts` cần mang theo nếu chạy migration tại VPS; migration hiện chạy qua tsx nên cần dev tooling hoặc migration job riêng. Không giả định `npm ci --omit=dev` chạy được `db:migrate`.

Không dùng `tsx watch` hoặc Vite để phục vụ production. Graceful shutdown chờ request hoàn tất, đóng pool, có deadline 10 giây. Cấu hình TLS MySQL, backup/restore và service manager cần hoàn tất trước cutover.

## Deploy hai process qua Nginx

```nginx
server {
    # Mẫu phần routing; operator cấu hình listen 443, certificate và domain thực tế.
    root /var/www/thienlong_frontend/dist;
    index index.html;
    client_max_body_size 256k;

    location /api/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

Đây là routing mẫu, chưa phải cấu hình TLS triển khai thực tế. Không mở port MySQL ra Internet. Không gửi env thật vào frontend build, tài liệu hoặc Git.
