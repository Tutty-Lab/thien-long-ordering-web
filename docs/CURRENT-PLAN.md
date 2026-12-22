# Kế hoạch hiện tại — Thiên Long

## Cập nhật 2026-12-01: hai repo độc lập

- `thienlong_frontend`: React/Vite, website/menu/admin UI, Git/package/lockfile riêng.
- `thienlong_backend`: Node API/MySQL, Git/package/lockfile riêng; giữ lịch sử Git cũ.
- Backend 3001, frontend 5174; HTTP proxy lúc dev, reverse proxy khi production. Không có shared source hoặc npm workspace.
- Đã thêm production API build/start, health/readiness, origin allowlist và graceful shutdown. Còn cấu hình VPS/service/TLS/backup và cutover thật.
- Build cả hai repo qua; frontend 3 test, backend 20 test qua. Docker/MySQL hiện không chạy nên live DB readiness trả 503; không tái chạy migrate/smoke trên DB thật.

Các phần dưới là baseline trước khi tách repo. README từng repo và `docs/26-separate-repositories-v1.md` ở workspace cha là hướng dẫn vận hành mới.

Nguồn cập nhật: session Claude Code `40b69e42-cdfc-40a9-abda-6ca1e7937448`, đọc trực tiếp từ Claude project history ngày 2026-12-01.

## Đã xong

- Phase 0: MySQL 8.4 local qua Docker.
- Migration MySQL 001–003, seed menu, image roundtrip WebP.
- API menu, restaurant, promotions, order pickup.
- Order idempotency, server price, promotion 10% smoke test.
- Website `/`, đặt món `/menu`, admin `/admin`.
- Build production, typecheck, 22 unit tests.

## Đang làm tiếp

### Phase 1 — Chạy trên Hostinger VPS

- Node production server phục vụ `dist/` và `/api` trong một process.
- `npm run start`, health check, graceful shutdown.
- PM2/systemd/nginx guide.
- Environment production và backup/restore MySQL.

### Phase 2 — Tính năng GloriaFood cần chuyển

- Ẩn/hiện danh mục.
- Lịch menu trưa 10:00–15:00 theo Europe/Berlin; backend chặn đặt ngoài lịch.
- Nhóm lựa chọn món: bắt buộc/tùy chọn, một/nhiều, phụ thu, snapshot vào đơn.
- Combo trưa và lựa chọn khai vị.
- Bản dịch dữ liệu menu VI/DE/EN.

### Phase 3 — Cutover WordPress

- Hoàn thiện Impressum, Datenschutz, redirect URL cũ.
- Nhập dữ liệu menu thật từ GloriaFood.
- Kiểm thử mobile/desktop, đơn, khuyến mãi, backup.
- Chỉ deploy và trỏ domain sau phê duyệt.

## Kiến trúc đã chốt

- App nhà hàng: `ordering-web` — React/TypeScript/Vite/Node/MySQL.
- Harness Python ở repo gốc: dự án riêng theo `AGENTS.md`, không phải backend nhà hàng.
- Không xóa `application`, `src`, `tests`, `migrations`, `pyproject.toml`, `uv.lock` của harness.

## Dọn workspace

Các cache/build có thể dọn khi công cụ cho phép: root `.pytest_cache`, `.ruff_cache`, `dist`; app `ordering-web/dist`, `.playwright-cli`, `output`. Giữ `evidence/`, ảnh website, migration và source.
