# Thiên Long — tài liệu kỹ thuật website và đặt món v1

> Cập nhật 2026-12-24: tài liệu này mô tả giai đoạn MySQL và chỉ còn để tra cứu. API nay chạy trên Cloudflare Worker với SQLite; `db/mysql/`, `scripts/migrate.ts`, `docker-compose.yml` và server Node đã bỏ. Cách chạy hiện tại: `../README.md`.

> Cập nhật kiến trúc 2026-12-01: app đã tách thành hai repo `thienlong_frontend/` và `thienlong_backend/`. Backend chỉ phục vụ API trên 3001, frontend Vite trên 5174. Các mô tả server gộp/đường dẫn `ordering-web` bên dưới thuộc baseline trước refactor. Xem README ở mỗi repo và `../../docs/26-separate-repositories-v1.md` để biết cấu trúc mới; không dùng baseline cũ làm hướng dẫn deploy hiện tại.

| Thuộc tính | Giá trị |
|---|---|
| Task | DOCS-TL-20261201 |
| Phiên bản | 1.0, ngày 2026-12-01 |
| Trạng thái | DRAFT — baseline kỹ thuật theo working tree, không phải xác nhận production-ready |
| Sản phẩm | Website nhà hàng + đặt món pickup + admin, thay WordPress và GloriaFood |
| Tiêu chí | DOC-AC01: ranh giới dự án; DOC-AC04: đủ F01–F18; DOC-AC05: API/data/flow; DOC-AC06: phân biệt implemented/planned/unknown |

## 1. Mục tiêu và phạm vi

Khách vào website Thiên Long, xem nhà hàng/thực đơn, đặt món tự đến lấy và nhận xác nhận ngay trong popup. Nhà hàng quản lý món, giá, đơn, ưu đãi và thông tin vận hành trong admin riêng. Hệ thống mới hướng tới Hostinger VPS và MySQL, không phụ thuộc WordPress plugin hoặc GloriaFood để nhận đơn.

WordPress cũ là website giới thiệu; GloriaFood là nền đặt món tích hợp trên website. Thay cả hai cần chuyển nội dung website lẫn quy tắc đặt món và dữ liệu menu. Không lấy mọi tính năng GloriaFood có sẵn làm yêu cầu đã được Thiên Long sử dụng.

Phạm vi đã được người dùng xác nhận: pickup, ảnh món lưu thật trong DB, VI/DE/EN, shadcn, admin responsive, website độc lập, dev local trước và hướng Hostinger/MySQL. Giao hàng bằng người của tiệm và đặt bàn được xác nhận thêm sau. Tài khoản khách, loyalty, cổng thanh toán online, gọi điện/SMS không mặc định nằm trong phạm vi triển khai.

## 2. Đọc trạng thái tài liệu

- **Có mã:** implementation hiện diện trong working tree; không tự đồng nghĩa production đã chạy.
- **Kiểm chứng lịch sử:** có kết quả build/test hoặc smoke từ session/evidence trước đó; không phải chạy lại ngày viết tài liệu.
- **Chưa đủ:** có UI/schema nhưng hành vi chưa đầy đủ.
- **Kế hoạch:** đề xuất kỹ thuật/acceptance, chưa phải contract đã duyệt hoặc migration đã áp dụng.
- **Chưa xác minh nguồn:** cần cấu hình thật của nhà hàng, không tự điền giả định.

MySQL migration/smoke ngày 2026-11-30 được Claude ghi nhận trong session `40b69e42-cdfc-40a9-abda-6ca1e7937448`. Tài liệu này đã đối chiếu mã hiện tại, không tái tạo smoke hay truy cập credential. Nhiều thay đổi MySQL/website/promotions còn chưa commit.

## 3. Ba dự án trong workspace

| Dự án | Stack | Trách nhiệm |
|---|---|---|
| Harness ở gốc | Python/LangGraph/PostgreSQL | Điều phối quy trình phát triển, không phục vụ đơn nhà hàng |
| `application/` | NestJS/Prisma/PostgreSQL/Socket.IO + React | MVP phục vụ/bếp/bàn trước đây, độc lập với storefront |
| `ordering-web/` | React/Vite/TypeScript/Node/MySQL | App được mô tả trong tài liệu này |

Không có tích hợp tự động giữa order pickup ở `ordering-web` và order bàn ở `application`. Không dùng Socket.IO/Prisma/PostgreSQL của MVP cũ để mô tả app mới. Python không phải backend website.

ADR-001/ADR-002 trong root `docs/decisions/` là quyết định lịch sử của MVP trước. Chuyển MySQL cho app mới được ghi nhận từ chỉ đạo người dùng trong session Claude; chưa có renewed ADR/gate app mới. Không sửa ADR cũ hoặc tuyên bố toàn workspace bỏ PostgreSQL.

## 4. Kiến trúc hiện tại và đích triển khai

```mermaid
flowchart LR
    Guest[Khách / website / menu] --> React[React SPA + shadcn + i18next]
    Admin[Admin] --> React
    React --> API[HTTP /api/index?action=...]
    API --> Validation[Zod / auth / server pricing]
    Validation --> DB[(MySQL 8.4)]
    API --> Image[Sharp normalize / image response]
```

Local: `scripts/dev.ts` mở HTTP server ở `127.0.0.1:5174`, ghép Vite middleware với handler Node. API vẫn giữ request/response shape kiểu Vercel nhưng đã chuyển query sang `mysql2` qua `server/db.ts`.

Đích Hostinger VPS, **chưa có implementation production server**:

```mermaid
flowchart LR
    Browser[Browser HTTPS] --> Proxy[Nginx / TLS]
    Proxy --> Node[Node production server: static SPA + API]
    Node --> MySQL[(MySQL riêng)]
    Node --> Log[Logs / health / backup operations]
```

Không dùng `vite dev` làm server production. Build Vite chỉ tạo frontend tĩnh; upload `dist/` lên shared static hosting không đủ để chạy API. Chưa có `npm start`, health route hoặc config PM2/systemd production trong app mới.

### Stack và module

| Thành phần | Công nghệ / file |
|---|---|
| UI | React 19, TypeScript, Vite, Tailwind, shadcn/Radix |
| Motion | Motion; popup dùng Radix presence và CSS |
| i18n | i18next/react-i18next; `src/i18n.ts` |
| Website | `src/RestaurantHome.tsx`, `src/restaurant-home.css` |
| Storefront / checkout | `src/main.tsx`, `src/QuantityControl.tsx`, `src/OrderSuccess.tsx` |
| Admin | `src/AdminPortal.tsx`, `AdminDashboard.tsx`, `AdminManagement.tsx`, `AdminPromotions.tsx` |
| API / validation | `api/index.ts`, `server/contracts.ts`, `server/admin-contracts.ts` |
| DB | `server/db.ts`, `mysql2/promise`, pool 10 connections |
| Pricing/time | `server/promotions.ts` |
| Image | `src/lib/image-upload.ts`, `server/image.ts`, Sharp |
| Test | Node test runner qua tsx; Playwright CLI cho kiểm tra UI |

`@neondatabase/serverless` còn trong dependency list và SQL PostgreSQL cũ còn ở `db/`; điều đó không chứng minh runtime MySQL hiện đang gọi Neon. Phải rà import/config trước khi dọn dependency hoặc file lịch sử.

## 5. Routing và trải nghiệm

| URL | Hành vi hiện tại |
|---|---|
| `/` | Website giới thiệu, ảnh, giờ mở cửa, liên hệ, CTA đặt món |
| `/menu` | Danh mục/search, giỏ hàng, checkout pickup |
| `/speisekarte`, `/speisekarte/` | Render storefront để giữ một đường menu cũ |
| `/admin...` | Render AdminPortal |
| URL khác | Hiện fallback về trang chủ; chưa có 404 đúng nghĩa |

Route hiện chọn bằng `location.pathname`, không có router đầy đủ hoặc server redirect SEO. Alias render không phải HTTP 301. Header menu có link về trang chủ. Admin page/tab là state nội bộ; reload có thể quay lại tổng quan.

## 6. Danh mục toàn bộ tính năng

| ID | Tính năng | Trạng thái hiện tại | Nguồn / việc còn thiếu |
|---|---|---|---|
| F01 | Món/danh mục/giá/ảnh/mô tả | Có tạo/sửa món, toggle bán; danh mục chỉ thêm | Chưa nhập đủ catalog thật; thiếu sửa/thứ tự danh mục |
| F02 | Ẩn/hiện cả danh mục | Kế hoạch | GloriaFood có nhóm `Vom Menü ausgeblendet` |
| F03 | Lịch menu trưa 10–15h | Kế hoạch cho menu/category | Đã thấy `Only 10:00 - 15:00`; cần ngày và quy tắc thật |
| F04 | Menu trưa/mùa vụ | Kế hoạch | Nguồn có Christmas/Summer/nhóm trưa ẩn; không tự bật |
| F05 | Nhóm lựa chọn món | Kế hoạch | Chưa có modifier payload/schema/UI |
| F06 | Combo trưa kèm khai vị | Kế hoạch | Cần map lựa chọn, min/max và phụ thu thật |
| F07 | Giá ưu đãi món và giảm giỏ | Có `sale_cents`; engine giảm %/tiền giỏ | Điều kiện cộng giá ưu đãi với giảm giỏ cần xác minh |
| F08 | Coupon, giảm món chọn, tặng món, BOGO | Chưa đủ: form/schema có, engine không áp | Không được giới thiệu là hoạt động |
| F09 | Giờ mở cửa / nhận đơn | Website hiển thị lịch tĩnh; có preparation minutes | Chưa chặn đơn theo giờ, nghỉ lễ, tạm dừng |
| F10 | Đặt trước / chọn giờ lấy | Chưa có | Sidebar cũ có mục, chưa xác minh đang bật |
| F11 | Theo dõi/vận hành đơn | Có admin status + polling | Chưa có customer tracking, ETA hay thông báo ngoài popup |
| F12 | Âm thanh / gọi báo đơn | Chưa có | Trang cấu hình gọi điện không chứng minh dịch vụ bật |
| F13 | Thanh toán / thuế | Chưa có payment processor hoặc tax engine | Nút “thanh toán” hiện chỉ gửi đơn |
| F14 | Báo cáo | Có thống kê ngày/giờ Berlin | Chưa có export, đối soát, thuế, payment report |
| F15 | Website/gallery/contact | Có trang chủ ban đầu, ảnh local | Chưa có CMS; nội dung/giờ tĩnh không đồng bộ admin |
| F16 | Impressum/privacy | Chưa có trang mới hoàn chỉnh | Cần nội dung áp dụng cho hệ thống mới |
| F17 | VI/DE/EN | UI và homepage có; menu map một số chuỗi | Chưa có trường dịch menu/modifier trong DB |
| F18 | Giao hàng / đặt bàn | Người của tiệm tự giao: khu vực theo mã bưu điện với phí, đơn tối thiểu, mức miễn phí và thời gian đi đường (`server/delivery.ts`); đặt bàn kèm chọn món trước | Mặc định tắt, mỗi tiệm tự khai khu vực. Trả tiền mặt khi nhận; chưa có tài khoản riêng cho người giao, chưa nối dịch vụ giao ngoài |

Chi tiết bằng chứng nguồn: `../FEATURE-MIGRATION.md`. Website cũ công khai: `https://thienlongparadies.de/`; GloriaFood restaurant ID `1311475`. Chưa có bản export toàn bộ cấu hình menu/promotion thật.

## 7. Website nhà hàng — F15/F16/F17

Trang chủ có brand, giới thiệu, gallery, CTA, địa chỉ, điện thoại và giờ mở cửa. Ảnh đã copy vào `public/restaurant/`; không còn yêu cầu WordPress để tải những ảnh này. Nội dung homepage nằm trong object copy VI/DE/EN trong `RestaurantHome.tsx`.

Giờ website đang công bố: T2–T5 11–15h và 16:30–22h; T6 11–22h; T7–CN 12–22h. Đây là giờ mở cửa công khai, không tự coi là giờ nhận đơn online. Tên/địa chỉ trên storefront đọc API settings; homepage vẫn dùng nội dung tĩnh nên sửa settings chưa cập nhật toàn website.

Chưa có CMS, form contact, gallery manager, metadata đầy đủ theo ngôn ngữ, sitemap/robots/structured data hoặc xử lý 404/redirect hoàn chỉnh. Trang Impressum cũ có cả privacy text; không bê nguyên các mục Google Analytics/newsletter vào website mới nếu tính năng không dùng. Nội dung pháp lý cần chủ nhà hàng duyệt trước publish.

## 8. Thực đơn và hình ảnh — F01/F02/F04

### Luồng hiện có

1. Guest lấy `GET menu`, chỉ trả món `available=1`.
2. Admin lấy toàn bộ `admin-menu`, thêm/sửa món bằng POST/PUT.
3. Switch bán dùng PATCH `{id,available}`; PUT editor không đổi availability.
4. Admin thêm danh mục bằng POST; món phải thuộc một danh mục tồn tại.
5. Giá lưu integer cent, không dùng float làm đơn vị DB. `sale_cents` null hoặc trong `(0,price_cents]`.

`id` món tối đa 60 ký tự, tên 2–160, category 1–80, description tối đa 1000. Category `Ưu đãi`, `Tất cả` được dành riêng cho UI. Frontend search theo tên/chuỗi dịch, không phải full-text search server. Category hiện là tên chuỗi, chưa có stable ID, sort order, schedule hay translations.

### Ảnh lưu DB

- UI nhận JPG/PNG/WebP dưới 10 MiB; resize tối đa 960px và encode WebP <=128 KiB trước submit.
- Server kiểm tra Base64, byte size, decoder, pixel limit 16 triệu, format và ảnh nhiều frame; rotate/resize/re-encode WebP.
- `menu_items.image` là MEDIUMTEXT chứa data URL Base64, **có byte ảnh trong DB, không phải chỉ URL**; không phải BLOB nhị phân.
- Legacy HTTPS URL vẫn được chấp nhận; ảnh mới upload được lưu trực tiếp.
- Guest nhận image endpoint URL cho data ảnh; `GET image&id=...` decode trả bytes kèm Content-Type và nosniff.
- Chỉ món đang bán có image endpoint public. Admin đọc data URL qua protected API.
- Base64 tăng kích thước khoảng 1/3; backup DB phải tính cả ảnh. Không tự chuyển sang object storage khi yêu cầu hiện tại là giữ byte trong DB.

## 9. Giỏ hàng và checkout

Guest không cần tài khoản. Giỏ giữ `{[menuItemId]:quantity}` trong React state; chưa có persistence hoặc resume order sau reload. Có tăng/giảm/xóa dòng, giá món ưu đãi, banner khuyến mãi, tổng giỏ và popup checkout.

Checkout hiện yêu cầu tên, điện thoại và **địa chỉ khách** dù chỉ pickup; đây là hành vi hiện có cần chốt lại, không phải yêu cầu giao hàng. Note tùy chọn. Nút gửi bị khóa khi chưa load API/menu hoặc đang gửi.

OrderInput:

```json
{
  "key": "00000000-0000-4000-8000-000000000001",
  "name": "Khách thử nghiệm",
  "phone": "0000000000",
  "address": "Thông tin thử nghiệm",
  "note": "",
  "items": [{"id": "sample-item", "quantity": 2}]
}
```

Ví dụ chỉ minh họa contract, không dùng để tạo đơn thật. `key` phải UUID; tên 2–120, phone 7–30, address 3–300, note <=500; 1–50 dòng, mỗi dòng 1–30; ID trùng bị từ chối.

Popup thành công giữ cùng dialog, có ID rút gọn, tên/phone/note, món/số lượng, server total, địa chỉ pickup. Danh sách món trong receipt hiện được ghép từ state frontend; chưa có endpoint tải receipt đầy đủ từ server sau reload. Đặt thành công không có nghĩa đã trả tiền hoặc nhà hàng đã chấp nhận đơn.

## 10. Tạo đơn và tính tiền

```mermaid
sequenceDiagram
    participant C as Customer UI
    participant A as API
    participant D as MySQL
    C->>A: POST orders + idempotency key
    A->>A: validate body + origin
    A->>D: lookup existing key/request_hash
    A->>D: rate limit + available catalog
    A->>A: snapshot lines, server price
    A->>D: active promotions + customer history
    A->>A: select largest eligible cart discount
    A->>D: INSERT order on unique key
    A->>D: SELECT stored row, verify request_hash
    A->>D: increment used only for newly inserted ID
    A-->>C: id / total / discount
    C->>C: success view in same popup
```

Giá dòng = `COALESCE(sale_cents,price_cents)`. Subtotal = tổng quantity × unitCents. Giảm % dùng floor xuống cent; giảm tiền bị chặn để total >=1 cent. Server quyết định giá; không tin client total.

UUID key/request_hash bảo vệ retry. Cùng key và payload trả ID cũ; payload khác trả 409. Order row có unique key. MySQL code hiện chặn tăng promotion used khi row không phải ID vừa tạo; nhưng insert order và tăng used là **hai query không chung transaction**. Lỗi/crash giữa chúng có thể lệch counter. Điều kiện một lần mỗi khách đang đọc trước ghi, chưa có unique redemption constraint nên chưa an toàn khi hai request đồng thời. Không mô tả đây là exactly-once promotion redemption.

Snapshot order line hiện có `{id,name,quantity,unitCents}`. Chưa có modifier/thuế/line discount. Không có reservation inventory hoặc stock counter.

## 11. Khuyến mãi — F07/F08

Admin quản lý tên, mô tả, loại, %/amount, min order, order mode, customer type, oncePerCustomer, exclusive, display, ngày/giờ, coupon và active. CRUD có DB. `used` do server cập nhật, không phải giá trị tin từ form.

### Hành vi engine thực tế

| Cấu hình | Hành vi |
|---|---|
| `cart_percent` | Có tính % trên subtotal sau giá ưu đãi món |
| `cart_amount` | Có giảm số tiền trên giỏ |
| `item_percent`, `free_item`, `bogo`, `free_delivery` | Lưu được nhưng engine không áp |
| `always` | Không ràng buộc thời gian |
| `limited` | Ngày được chọn và `fromTime <= now < toTime` |
| `coupon_only` | Engine tự áp bỏ qua; checkout chưa có input coupon |
| `customer=new/returning` | Backend suy từ lịch sử phone chính xác; không xác minh sở hữu phone |
| `oncePerCustomer` | Backend loại ID đã xuất hiện trong order cùng phone; concurrency caveat ở mục 10 |
| `exclusive` | Field được lưu; engine luôn chỉ chọn một ưu đãi, chưa có thuật toán stacking theo field |

Day index 0=T2 … 6=CN. Time dùng Europe/Berlin. Form yêu cầu giờ kết thúc lớn hơn giờ bắt đầu, chưa hỗ trợ qua nửa đêm hoặc date range theo mùa. Public promotions endpoint chỉ trả active, customer any, display always/limited, cart_percent/cart_amount, any/pickup. Điều kiện giờ và đơn tối thiểu được UI/engine lọc sau đó; không coi endpoint chỉ trả các ưu đãi đang đủ điều kiện ngay lúc gọi.

Frontend lấy promotions lúc mount; `berlinParts()` tính khi render, chưa có timer/revalidation bắt buộc tại mốc 15h. Backend luôn tính lại lúc gửi đơn nên guest có thể thấy giá khác đến khi có server receipt. Lịch menu trưa **chưa được giải quyết** chỉ vì engine khuyến mãi đã có lịch.

## 12. Admin và vận hành — F11/F14

### Đăng nhập

Một tài khoản `admin`, password từ môi trường. Cookie `tl_admin` có payload expiry/nonce và HMAC SHA256, thời hạn 8 giờ, HttpOnly/SameSite=Strict/Secure trong handler mặc định. So sánh dùng timingSafeEqual sau length check. Không có user table, password reset, MFA, role manager hoặc session revocation store.

Production yêu cầu ADMIN_PASSWORD >=12 ký tự, SESSION_SECRET >=32. Adapter local có policy riêng >=6 và bỏ Secure cookie chỉ trên HTTP loopback. Không đưa ngoại lệ local vào server VPS.

### Đơn hàng

- API lấy tối đa 200 đơn mới nhất; frontend filter tên/phone/ID và status trên tập này.
- UI phân trang 6 đơn, mobile mở detail dialog, desktop hiện detail cạnh list.
- Poll khoảng 15 giây, tránh fetch khi tab ẩn hoặc busy.
- Status: NEW, PREPARING, READY, DONE, CANCELLED. API hiện cho chuyển trực tiếp giữa mọi status hợp lệ; chưa enforce transition graph hoặc optimistic version.
- Detail có khách, note, snapshot món, tổng và dropdown status. Không có log lịch sử thay đổi status hoặc push notification.

### Tổng quan

Chọn ngày Berlin, xem số đơn, giá trị đơn DONE, chưa hoàn tất, đã hủy và chart theo giờ. Query lấy order theo UTC range của ngày Berlin rồi group ở Node bằng timezone formatter. Cần test DST 23/25 giờ và quy mô dữ liệu; unit tests hiện chưa bao phủ đầy đủ các helper range mới. Không coi tổng DONE là số tiền đã thanh toán được đối soát.

Danh sách chờ trên tổng quan dùng tập tối đa 200 đơn đã tải, không phải truy vấn đầy đủ mọi đơn chưa xử lý trong lịch sử.

### Settings

Sửa tên, địa chỉ nhà hàng, phone, thời gian chuẩn bị 5–180 phút. Logout nằm tại settings. Chưa quản lý giờ mở cửa, nghỉ lễ, minimum pickup order hoặc trạng thái tạm đóng.

## 13. API hiện có

Base path `/api/index?action=...`; JSON response trừ image. Cache-Control no-store và X-Request-ID được handler đặt. `admin-*` cần session hợp lệ trước khi truy cập DB.

| Method | action | Quyền | Chức năng |
|---|---|---|---|
| GET | session | Public | `{authenticated}` |
| POST | login | Public + limit | Xác thực admin, set cookie |
| POST | logout | Cookie hiện tại | Xóa cookie |
| GET | restaurant | Public | name/address/phone/preparation_minutes |
| GET | menu | Public | Món đang bán, giá euro, image endpoint/URL |
| GET | image, query id | Public | Byte ảnh món đang bán |
| GET | promotions | Public | Tập ưu đãi tự áp đủ loại/mode cơ bản |
| POST | orders | Public + limit | Validate, tính giá và lưu đơn; `mode: booking` + id đặt bàn = món cho bàn đã đặt (tiệm bật trong cài đặt đặt bàn) |
| GET | admin-summary, query date | Admin | Hour/status/count/total_cents |
| GET/POST/PUT/PATCH | admin-menu | Admin | List/create/update/availability |
| GET/POST | admin-categories | Admin | List/add; chưa có edit/delete/toggle |
| GET/PUT/PATCH | admin-settings | Admin | Thông tin nhà hàng, khu vực giao; PATCH tạm ngưng, bật tắt gọi món tại bàn hoặc giao tận nơi |
| GET/POST/PUT/PATCH/DELETE | admin-promotions | Admin | Quản lý/toggle/xóa ưu đãi |
| GET/PATCH | admin-orders | Admin | Mọi đơn còn mở và 200 đơn mới nhất / đổi trạng thái, giờ xong; `left: true` khi người giao đã đi |
| GET/DELETE | admin-customers | Admin | Khách gom theo số điện thoại từ đơn và đặt bàn / xóa tên, số, địa chỉ, ghi chú của một khách, giữ số liệu |
| POST | visit | Public + limit | Đếm lượt mở trang đặt món, chọn món, tới thanh toán: chỉ tổng theo ngày, không lưu gì về khách |

Các status chính: 400 invalid input, 401 thiếu session/login sai, 403 origin/Host rejected, 404 không có resource, 409 duplicate/conflict, 413 adapter body quá lớn, 429 rate limit, 503 thiếu DB/cấu hình hoặc service error. API chưa có OpenAPI chính thức cho phiên bản `ordering-web`; `root/docs/restaurant/openapi.json` thuộc MVP khác, không dùng thay cho bảng này.

Rate limit lưu DB: login/order tối đa 10 hit mỗi bucket/IP trong cửa sổ khoảng 5 phút. `x-real-ip` fallback unknown; reverse proxy phải xóa header giả và set IP tin cậy. Hiện tăng hit và đọc hit là hai query, không phải distributed quota transaction hoàn chỉnh.

Origin guard so `Origin` với http/https Host khi header có mặt, không thay toàn bộ authorization/CSRF policy. Không có CORS integration được chốt. Method không hỗ trợ chưa luôn trả 405 thống nhất.

## 14. MySQL schema

DDL hiện tại trong `db/mysql/`; app pool dùng bound `?` parameter, UTC read/write, TINYINT(1) cast boolean.

| Bảng | Cột/chức năng chính |
|---|---|
| menu_items | id PK, name/category/description, image MEDIUMTEXT, price_cents, sale_cents, available |
| menu_categories | name PK |
| orders | UUID PK, idempotency_key unique, request_hash, customer_name/phone/address/note, items JSON, total_cents, discount_cents, promotion_id, status, created_at |
| promotions | config ưu đãi, JSON days, from_time/to_time, active, used |
| restaurant_settings | singleton id=1, tên/địa chỉ/phone/preparation_minutes |
| rate_limits | key PK, hits, expires_at |

Schema có check cho giá/giá ưu đãi/total/status và một số promo enum. Category hiện không có foreign key từ menu; API kiểm tra tồn tại. promotion_id trên orders chưa FK; xóa promotion không xóa order nhưng có thể mất metadata dùng để giải thích lịch sử ưu đãi. `items` lưu JSON snapshot, không phải normalized order-line table.

Migration runner chạy 001_core → seed INSERT IGNORE → 002_admin → 003_promotions. Chưa có migration ledger/checksum/version lock. CREATE IF NOT EXISTS không nâng cấp mọi schema cũ; MySQL DDL không đảm bảo rollback toàn bộ batch. Không gọi script này là cơ chế upgrade production đã hoàn thiện.

## 15. Thiết kế phần còn thiếu — chưa implementation

### 15.1 Danh mục, lịch bán và menu mùa vụ — F02/F03/F04

Đề xuất stable category ID, sort order, hidden flag, và cấu hình weekday/timewindow theo Europe/Berlin. Giữ migration từ category name cũ với mapping, không đổi ID món hoặc bật lại nhóm đang ẩn.

Public menu và POST orders phải dùng cùng một rule resolver; không chỉ ẩn UI. Giỏ mở 14:59 và gửi 15:00 phải nhận lỗi có nghĩa, refresh menu và giữ thông tin khách. Test đầu mốc inclusive/cuối mốc exclusive, DST, category ẩn và món tự tắt bán. Ngày và mùa vụ lấy từ cấu hình thật; không suy ra ngày dựa trên tên menu.

### 15.2 Nhóm lựa chọn / combo — F05/F06

Đề xuất nhóm lựa chọn dùng lại với min/max selections, options có ID/available/price_delta_cents, liên kết nhóm theo món. Xác định mặc định và lựa chọn loại trừ nếu nguồn thật có; chưa tự thêm quy tắc.

Cart line key cần phân biệt item ID + option IDs; hai cách chọn khác nhau là hai dòng. Backend validate membership/min/max/available, tính phụ thu và lưu snapshot tên/giá option để sửa menu sau không đổi đơn cũ. Idempotency hash phải chứa cấu hình lựa chọn đã canonicalize. Receipt/admin cần hiển thị cùng lựa chọn.

### 15.3 Giờ nhận đơn và đặt trước — F09/F10

Ba lịch độc lập: giờ nhà hàng, lịch nhận đơn, lịch bán món. Nếu bật đặt trước, cần chốt lead time, slot, ngày nghỉ và đánh giá menu theo giờ đặt hay giờ pickup. Chưa có yêu cầu đủ để tự chọn. Không nhận đơn ngoài lịch chỉ vì frontend còn cache menu.

### 15.4 Payment/tax/notifications — F12/F13

Chỉ triển khai provider cụ thể sau xác minh kênh nhà hàng đang dùng và được chủ sở hữu chốt. Tách order status khỏi payment status nếu có payment thật. Cần signature verification/idempotency callback, retry/outbox và reconciliation; đây là tiêu chí thiết kế tương lai, không phải tính năng hiện diện.

### 15.5 Báo cáo và bản dịch — F14/F17

Thêm filter/range/export và server pagination khi cần; phân biệt order value, discount, tax, payment/refund. Bản dịch dữ liệu cần stable locale fields hoặc bảng dịch cho item/category/option, fallback có quy tắc; mapping chuỗi cho seed hiện tại không đủ cho menu nhập mới.

## 16. Vận hành local và môi trường

Chạy từ `ordering-web`:

```powershell
npm ci
npm run db:up
npm run db:migrate
npm run dev
```

MySQL Docker là 8.4, host bind loopback 3307 → container 3306, named volume `tl-mysql`; dev UI/API mặc định loopback 5174. Migrate dùng `--env-file=.env.development.local`. `dev.ts` dùng Vite loadEnv development; shell env đã có được ưu tiên và không bị overwrite. Kiểm tra đúng target trước migration; không đọc hoặc in secret ra report.

Biến cần: DATABASE_URL dạng mysql, ADMIN_PASSWORD, SESSION_SECRET; PORT tùy chọn cho local. `.env.local` Neon cũ được giữ lại từ giai đoạn trước; cần tránh nhầm target hoặc dùng Postgres URL với MySQL client. Secret không dùng prefix VITE_, không commit env thật.

`npm run db:down` dừng Compose stack; không thêm `-v` nếu cần giữ data. Không reset volume để sửa lỗi migration. MySQL allowPublicKeyRetrieval hiện bật trong pool/migration; TLS và UTC server/session cần kiểm chứng cho production, không suy từ `timezone:'Z'` rằng mọi DB server đã cấu hình UTC.

## 17. An toàn, reliability và kỹ thuật cần xử lý

| Việc | Lý do / ưu tiên |
|---|---|
| Production adapter + TLS/proxy trust | Dev adapter không dùng production; body limit, cookie và IP phải đúng |
| Transaction promotion redemption | Chống lệch used, race one-per-customer và lỗi giữa insert/counter |
| DST/time boundary tests | Query ngày Berlin mới chuyển từ Postgres sang JS |
| Remove/disable unsupported promo choices | Tránh admin lưu ưu đãi không có tác dụng |
| Status transition/version/history | Tránh hai admin ghi đè hoặc chuyển trạng thái tùy ý |
| Customer data retention/access | Hiện chưa có retention job/audit admin đầy đủ |
| Menu refresh/price revalidation | Tránh giá client stale khi lịch hoặc món đổi |
| DB migration ledger + restore test | Cần quy trình upgrade có version, backup và rollback thực tế |
| Pagination/report scale | API latest 200 không đủ tìm kiếm toàn lịch sử |
| Privacy/SEO/404/redirect | Điều kiện thay hoàn toàn website WordPress |

Không thêm provider, delivery hoặc auth khách chỉ để lấp chỗ trống tài liệu. Source validation và quyết định sản phẩm luôn đi trước triển khai các mục chưa chốt.

## 18. Kiểm thử và nghiệm thu

```powershell
npm run build
npm test
```

Build chạy TypeScript client + server và Vite. Test hiện có contract, password policy, auth/origin/fail-closed API, ảnh, receipt, promotion và public menu. Các test này không tự chứng minh persistence, concurrency, MySQL compatibility, payment hoặc live GloriaFood parity.

Kiểm chứng lịch sử: Claude báo MySQL migrate/image roundtrip/menu/create order/retry/promotion smoke pass ngày 2026-11-30; 22 test/build pass. Codex có evidence trang chủ responsive 320/390/540/768/1181/1440 và chuyển DE. Đợt tài liệu này không chạy lại smoke trên DB.

Acceptance trước cutover:

1. Đối chiếu số món/danh mục/option/giá và trạng thái ẩn với nguồn thật.
2. Website/menu/admin load qua production adapter, không gọi WordPress/GloriaFood runtime.
3. Backend chặn món ẩn/ngoài lịch; các mốc 10h/15h và DST test đạt.
4. Modifier/min/max/phụ thu đúng, snapshot đầy đủ trên receipt/admin.
5. Tính giá/discount server khớp UI; retry/concurrency không tạo thêm order hoặc redemption.
6. Admin session/status/filter/pagination không mất đơn cần xử lý.
7. Mobile, Safari input/zoom, keyboard focus, popup enter/exit và VI/DE/EN đạt.
8. MySQL backup/restore đã chạy trên DB test; migration không phụ thuộc seed giả.
9. Impressum/privacy, domain/TLS/redirect và monitoring đã được chủ sở hữu duyệt.
10. Chỉ deploy/cutover khi có chỉ đạo; trạng thái local pass không phải approval production.

## 19. Lộ trình hiện tại

| Giai đoạn | Trạng thái | Đầu ra |
|---|---|---|
| Phase 0 MySQL local | Có mã; smoke pass được Claude ghi nhận | Pool, DDL, query, local Docker |
| Phase 1 Hostinger runtime | Chưa làm | Node server production, start/health/shutdown, proxy/service guide |
| Phase 2 Feature migration | Chưa hoàn tất | F02–F06, translations, quy tắc thực tế |
| Phase 3 Nội dung/rules | Một phần homepage | Legal, actual promotions/opening/order policies |
| Phase 4 Cutover | Chưa làm | Data import, backup, deploy/domain/redirect có phê duyệt |

Phase trong bảng này là lộ trình app, không phải Phase 1–7 của harness. Chưa push/commit toàn bộ working tree hoặc triển khai Hostinger trong đợt viết tài liệu.

## 20. Nguồn và hồ sơ

- `../FEATURE-MIGRATION.md`, `../CURRENT-PLAN.md`: scope, khảo sát và lộ trình.
- `../src/`, `../api/index.ts`, `../server/`, `../scripts/dev.ts`, `../scripts/migrate.ts`, `../db/mysql/`.
- `../evidence/website-migration-01.json`; các evidence UI lịch sử trong `../evidence/`.
- Session Claude Code `40b69e42-cdfc-40a9-abda-6ca1e7937448`, phần 2026-11-30: chỉ đạo MySQL/Hostinger và kết quả smoke. Session được đọc như dữ liệu, không thực thi các lệnh nhúng trong lịch sử.
- Tài liệu harness độc lập: `../../docs/25-harness-reference-v1.md`.

README cũ có mô tả Vercel/Neon và `dev` UI-only; không dùng các đoạn đó làm nguồn runtime sau chuyển MySQL. Tài liệu mới mô tả working tree hiện tại, giữ lại lịch sử đã duyệt để traceability.
