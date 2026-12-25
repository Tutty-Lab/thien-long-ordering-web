# Kế hoạch nền tảng Multi-Tenant (Timmo Ordering)

> Tài liệu để làm tiếp vào ngày mai. Biến 1 trang đặt món của **một** tiệm (Thiên Long)
> thành **nền tảng cho nhiều tiệm** — mỗi tiệm có menu / đơn / khuyến mãi / cài đặt /
> thương hiệu riêng, khách timmo có tài khoản chung xem đơn xuyên thiết bị.

> **Cập nhật 25.12.2026:** Phase 0–3 đã xong, Phase 5 xong phần code (nhánh `feat/superadmin-gloriafood` ở cả hai repo). Database là **SQLite trong Durable Object của Cloudflare**, không dùng Postgres/MySQL: những chỗ dưới đây ghi neon, `scripts/migrate.ts`, `db/mysql` hay RLS không còn đúng. Migration nằm trong `worker/storage.ts`. Còn lại: xem mục 9 và 11.

Repo liên quan:
- `thien-long-frontend/` — React/Vite trên Cloudflare Pages: trang đặt món, trang chủ tiệm, bếp, superadmin.
- `thien-long-ordering-web/` — Cloudflare Worker + Durable Object SQLite, nhiều tiệm.

---

## 0. Đã xong trước khi có kế hoạch này

- **Trang Konto `/konto/`**: khách xem Bestellungen đặt từ trình duyệt này (localStorage) + endpoint công khai `?action=order&id=<uuid>` lấy trạng thái đơn (không trả PII). Có link "Xem đơn đã đặt" ở màn xác nhận.
- **Font Inter** (nạp đúng qua `@fontsource-variable/inter`, có subset tiếng Việt) thay cho system-ui; **mặc định tiếng Đức** vốn đã đúng (`src/i18n.ts` trả `de`).
- **Chữ mobile gọn lại** (breakpoint ≤600px) kiểu app booking.
- **Popup chi tiết món** (bấm vào món): ảnh lớn + mô tả + giá + **độ cay** (icon 🌶️ ngoài thẻ + giải thích mức 1–3 trong popup). *Hiện độ cay đang auto nhận diện chữ "scharf" trong mô tả — cần biến thành trường cài đặt thật (xem Phase 3).*

---

## 1. Kiến trúc chọn

**Mô hình "pool" (khuyên dùng):** 1 database dùng chung, mỗi dòng dữ liệu thuộc tiệm nào thì gắn cột `tenant_id`. Đơn giản, rẻ, dễ vận hành; cách ly bằng việc **mọi query đều lọc theo `tenant_id`** (+ hàng rào phụ Postgres RLS ở Phase cuối).

**Tenant = 1 tiệm**, có:
- `id` (uuid), `slug` (vd `thien-long`), `name`, trạng thái.
- `domain` / `subdomain` để resolve (vd `thienlong.de`, hoặc `thien-long.timmo.com.vn`).
- `branding` (JSON: logo, màu accent, địa chỉ, SĐT, giờ mở cửa, ngôn ngữ mặc định).
- `settings` (JSON: accepting on/off, lịch, chế độ pickup/table…).

**Resolve tiệm nào** (thứ tự ưu tiên):
1. Domain riêng (`Host` header) → map sang tenant.
2. Subdomain `*.timmo.com.vn`.
3. (Fallback dev/test) path `/t/<slug>/...` hoặc query `?tenant=<slug>`.

---

## 2. Thay đổi Database  *(Phase 0)*

Dùng `thien-long-ordering-web/scripts/migrate.ts` (đã có) để viết migration tăng dần, **an toàn theo 3 bước**: thêm cột nullable → backfill → set NOT NULL + index.

### Bảng mới `tenants`
```
id uuid PK, slug text UNIQUE, name text, domain text UNIQUE NULL,
branding jsonb, settings jsonb, active bool DEFAULT true, created_at timestamptz
```

### Thêm `tenant_id uuid` vào MỌI bảng thuộc về tiệm
- `menu_items`, `orders`, `promotions`
- `categories` (nguồn của `openCategoryNames()`), `option_groups` / options (`itemGroups`)
- `media` (`linkMedia`), bảng admin user/auth, bảng rate-limit/idempotency nếu cần tách.

Các bước migration:
1. `ALTER TABLE ... ADD COLUMN tenant_id uuid;`
2. Backfill: tạo tenant `thien-long`, `UPDATE ... SET tenant_id = <id Thiên Long>` cho mọi dòng hiện có.
3. `ALTER COLUMN tenant_id SET NOT NULL;` + `CREATE INDEX` trên `tenant_id` và index tổng hợp hay dùng, vd `(tenant_id, category)`, `(tenant_id, created_at)`.
4. Khoá/unique scope theo tenant khi cần (vd slug danh mục unique theo `(tenant_id, name)`).

### Trường độ cay (nối tiếp việc hôm nay)
```
ALTER TABLE menu_items ADD COLUMN spice smallint NOT NULL DEFAULT 0;  -- 0..3
```
Frontend đã đọc `item.spice` sẵn (có thì ưu tiên, không thì mới đoán từ mô tả).

### Tài khoản khách (Phase 4)
```
customers(id uuid, email citext UNIQUE, name text, created_at)       -- xuyên tiệm = cấp platform
auth_tokens(token, customer_id, expires_at)                           -- magic-link/OTP
orders ADD COLUMN customer_id uuid NULL                               -- nối đơn với tài khoản
```

---

## 3. Backend `api/index.ts`  *(Phase 1 — thay đổi lớn nhất)*

1. **Middleware resolve tenant** đầu mỗi request: từ `Host`/subdomain/path → tải tenant (cache) → gắn vào context. Không ra tenant hợp lệ → 404.
2. **Mọi truy vấn lọc `WHERE tenant_id = ${tenant.id}`**; mọi INSERT set `tenant_id`.
   - Nên bọc 1 helper (vd `tdb(tenant)`), hoặc chí ít rà **từng** câu `sql\`\`` trong file (menu, image, orders POST/GET, promotions, admin-*). Đây là phần dễ sót nhất → phải soát kỹ.
3. **Auth admin theo tiệm**: bảng admin gắn `tenant_id`; session mang `tenant_id` + `role`. Thêm role **super-admin** (platform) xem/chỉnh mọi tiệm.
4. **Rate-limit** đổi key sang `tenant:bucket:ip` (sửa chỗ `recordHit`/`limit`).
5. `?action=order` (đã có) — thêm điều kiện tenant.
6. `?action=menu`, admin item CRUD — thêm `spice` vào SELECT/INSERT/UPDATE.
7. **Tài khoản khách** (Phase 4): `account-request` (gửi magic-link/OTP qua email), `account-verify` (đổi token lấy session), `my-orders` (đơn của customer đang đăng nhập, xuyên thiết bị/tiệm), `account-claim` (gộp đơn localStorage cũ vào tài khoản theo id).

---

## 4. Frontend storefront  *(Phase 2)*

- **Resolve tenant lúc boot** (domain/path) → fetch `?action=tenant` lấy branding/settings → set:
  - tên tiệm, địa chỉ, SĐT, giờ, logo;
  - **màu accent** → gán vào biến CSS `.order-menu { --om-accent … }` (hiện đang hardcode terracotta);
  - ngôn ngữ mặc định theo tiệm.
- Bỏ hardcode "Thiên Long" (`Storefront.tsx`, `landing-content.ts`) → đọc từ tenant.
- **Konto**: nếu đã đăng nhập timmo → gọi `my-orders` (server, xuyên thiết bị); chưa đăng nhập → vẫn fallback localStorage như hiện tại; có nút "Đăng nhập để xem mọi đơn".
- **Spice**: đã đọc `item.spice`; khi backend trả field thật thì bỏ (hoặc giữ) phần đoán chữ.

## 5. Admin  *(Phase 3)*

- Đăng nhập theo tiệm; super-admin có **bộ chọn tiệm**.
- **Trình sửa món**: thêm điều khiển **độ cay 0–3** (chọn số ớt) + lưu qua CRUD đã có.
- **Trình sửa thương hiệu/cài đặt tiệm**: tên, địa chỉ, giờ, màu, logo, bật/tắt nhận đơn, ngôn ngữ.
- Tạo/onboard tiệm mới.

## 6. Domain & triển khai  *(Phase 5)*

- Wildcard DNS `*.timmo.com.vn` + TLS; hoặc domain riêng cho từng tiệm → map vào bảng `tenants.domain`.
- Cloudflare Worker route theo host.
- Onboard **tiệm thứ 2** để kiểm chứng cách ly dữ liệu (acceptance test quan trọng nhất).

---

## 7. Cần cài / thiết lập

- **Migration**: dùng `scripts/migrate.ts` sẵn có (raw SQL). Không cần thêm ORM.
- **Email provider** cho magic-link/OTP tài khoản khách: vd **Resend** hoặc **Postmark** (thêm API key vào secret Worker). *Chỉ cần khi làm Phase 4.*
- **Secret/env** (wrangler): giữ cấp platform; tránh secret theo từng tiệm nếu được.
- **DNS wildcard + chứng chỉ** trên Cloudflare (Phase 5).
- Không phát sinh thư viện frontend mới cho multi-tenant (chỉ dùng cái đã có).

## 8. Bảo mật & tuân thủ (bắt buộc lưu ý)

- **Cách ly tenant** là rủi ro #1: lọc `tenant_id` ở *mọi* query. Hàng rào phụ: bật **Postgres RLS** (row-level security) theo `tenant_id` ở Phase cuối để chặn rò rỉ do lỡ quên filter.
- **Tài khoản khách**: ưu tiên **magic-link/OTP** (không lưu mật khẩu) → an toàn hơn; rate-limit gửi mail; token hết hạn ngắn.
- **GDPR (khách Đức)**: trang **Impressum/Datenschutz theo từng tiệm**; đồng ý cookie; dữ liệu đơn/khách xử lý tối thiểu.
- **Allergene**: KHÔNG tự đoán từ mô tả (an toàn sức khoẻ/pháp lý). Nếu cần → thêm trường cấu trúc `allergens` do tiệm nhập, hiển thị trong popup. (Độ cay đoán tạm được vì không phải vấn đề an toàn.) → **Đã có:** chủ tiệm khai ở trang "Dị ứng & phụ gia", khách đọc khi mở món; món chưa khai thì khách được nhắc hỏi quán.

---

## 9. Thứ tự làm (phases)

| Phase | Nội dung | Ghi chú |
|------|----------|---------|
| **0 ✅ XONG** | Bảng `tenants` + cột `tenant_id` (11 bảng, backfill Thiên Long) + cột `spice` | Chạy ở DO SQLite (`worker/storage.ts` migration **v8**). API trả `spice`, frontend đọc field (fallback nhận diện chữ). Đã verify. |
| **1 ✅ XONG** | Backend: chọn tiệm theo tên miền hoặc `?tenant=`, lọc theo tiệm ở mọi query, đăng nhập riêng từng tiệm | `tenant_id` bắt buộc và có khoá ngoại ở 15 bảng; `scripts/check-tenants.ts` kiểm tra hai tiệm không thấy dữ liệu của nhau |
| **2 ✅ XONG** | Trang khách theo tiệm: tên, màu, logo, ngôn ngữ, phần cho Google | Có ngay từ khung hình đầu (`functions/_middleware.ts`) |
| **3 ✅ XONG** | Trang chủ tiệm trên điện thoại, màn hình bếp, superadmin tạo tiệm và chép menu | Theo tính năng GloriaFood |
| **4** | Tài khoản khách timmo + Konto xuyên thiết bị | Chưa làm, cần chọn dịch vụ gửi email |
| **5 (xong phần code)** | Tên miền riêng cho từng tiệm | Còn phải thêm tên miền vào Cloudflare. RLS không có trong SQLite |

---

## 10. Tham khảo & học theo (GloriaFood + mã nguồn mở)

### Chuẩn tính năng/luồng: **GloriaFood / FoodBooking** (làm theo)
GloriaFood là hệ đặt món miễn phí cho nhà hàng — đúng mô hình mình muốn. Luồng/tính năng của họ để bám theo:
- **Đặt món dạng overlay** mở từ nút trên website (mình đã làm kiểu này — trang `/online-bestellen` + popup món).
- **Loại đơn**: giao hàng, **mang đi/pickup**, **ăn tại bàn (dine-in)**, **đặt bàn (reservation)**, **đặt trước / order-for-later**.
- **Menu editor kéo-thả**: ảnh, nhiều cỡ phần (sizes), **topping/add-on**, giá theo cỡ. → Đây là mẫu cho trang quản trị của chủ tiệm (gồm cả mục **độ cay** mình thêm).
- **Nhận đơn thời gian thực**: app báo đơn, bấm **Accept** (có đồng hồ ~3 phút), đặt giờ pickup/giao; **auto-accept** theo giờ định sẵn (họ yêu cầu máy in/được tích hợp).
- **Khu vực giao hàng** + đơn tối thiểu; **đa chi nhánh (multi-location)** ← trùng với multi-tenant của mình.
- **Thống kê**/heatmap, xuất danh sách khách; panel tự quản cho chủ.
- *Lưu ý:* GloriaFood là phần mềm đóng (không mã nguồn mở) → **học UX/luồng/tính năng**, KHÔNG sao chép code hay nhái thương hiệu.

### Mã nguồn mở để đọc code (ưu tiên giấy phép dễ dùng)
| Dự án | Repo / stack | Giấy phép | Học phần nào |
|------|--------------|-----------|--------------|
| **TastyIgniter** ⭐ | `github.com/tastyigniter/TastyIgniter` — Laravel 11 / PHP 8.3 (+ ext *TastyIgniter Local*) | **MIT** (v3+) | **Sát GloriaFood nhất** + **đa chi nhánh**: mô hình dữ liệu menu/option/location, luồng đặt món, **trang quản trị chủ tiệm**, đặt bàn. Khác ngôn ngữ → học *thiết kế & schema*, không bê code. |
| **Medusa** ⭐ | `github.com/medusajs/medusa` — Node/**TypeScript**, admin React | **MIT** | **Cùng ngôn ngữ với mình** → tái dùng *mẫu code* tốt nhất: **cart/checkout**, module hoá, **sales channels** (gần với multi-tenant cấp tài khoản), admin panel. |
| **Vendure** | Node/TypeScript, admin React | open-core / GPL (kiểm tra) | Mô hình **channels = tách tenant** trong 1 cài đặt; auth/phân quyền xuyên admin+store. Cẩn trọng giấy phép khi tái dùng code. |
| **Enatega** | React Native + Node + GraphQL | mã nguồn mở (kiểm tra) | White-label **giao hàng**, **tài khoản khách**, app tài xế/nhà hàng. |
| **OFOS** | PHP (kiểu Just-Eat) | dual (OSL-3.0/Commercial) | Marketplace nhiều nhà hàng; đọc tham khảo, lưu ý license. |

**Khuyến nghị:** lấy **TastyIgniter** làm *bản thiết kế tính năng/schema* (vì bám GloriaFood + đa chi nhánh, MIT), và **Medusa** làm *mẫu code checkout/admin* (vì cùng TypeScript, MIT). Tránh bê code từ dự án GPL/đóng.

**Nguồn:**
- [GloriaFood — Online Ordering System](https://www.gloriafood.com/online-ordering-system-for-restaurants) · [Order-taking app](https://gloriafood.com/order-taking-app-for-restaurants) · [Self-management panel (press)](https://gloriafood.com/product-launch-press-release)
- [TastyIgniter (GitHub)](https://github.com/tastyigniter/TastyIgniter) · [Laravel News giới thiệu](https://laravel-news.com/tastyigniter-open-source-restaurant-software)
- [Medusa (GitHub)](https://github.com/medusajs/medusa) · [Vendure features](https://vendure.io/product/features)
- [Capterra — Free & open-source food ordering](https://www.capterra.com/resources/free-online-food-ordering-software/) · [Enatega](https://enatega.com/)

---

## 11. Việc còn treo khác
- **Cần bạn chọn:** dịch vụ gửi email (tài khoản khách, thư xác nhận), SMS, cổng thanh toán (`thien-long-frontend/PAYMENTS-DE.md`), có giao hàng hay không và khu vực nào.
- **Trước khi bật nhận đơn cho một tiệm:** đặt giờ nhận đơn, số điện thoại, Impressum và Datenschutz của tiệm, khai dị ứng và phụ gia cho từng món.
- Dev backend đang **bật nhận đặt chỗ (reservation) + lịch 11:00–15:00** cho Thiên Long do thao tác nhầm trước đó (chưa revert). Cần quyết định giữ hay tắt.
- Trang `/konto` chỉ theo thiết bị cho tới khi xong Phase 4.
