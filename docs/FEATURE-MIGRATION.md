# TL-MIGRATION-01 — Tính năng Thiên Long cần chuyển khỏi WordPress

Ngày khảo sát: 2026-11-30. Trạng thái: bản khảo sát, chưa phải danh sách cấu hình đã xác minh đầy đủ.

## Mục tiêu và giới hạn

Thay website WordPress và luồng đặt món bằng ứng dụng độc lập. Chuyển đúng tính năng Thiên Long đang sử dụng trên GloriaFood; việc một mục xuất hiện trong sidebar không chứng minh mục đó đang được bật. Phạm vi hiện được khách hàng xác định là đặt món tự đến lấy tại nhà hàng.

Không thay đổi cấu hình hệ thống cũ, không nhập đơn thử vào DB thật, không áp dụng migration hoặc triển khai trong đợt khảo sát này. Các tài liệu harness đã phê duyệt giữ nguyên.

## Nguồn và mức độ xác minh

- S1: nội dung menu-editor GloriaFood đã đọc được trong cuộc trò chuyện, tài khoản nhà hàng `acid=1311475`. Có danh mục, trạng thái ẩn và nhóm lựa chọn; chưa khảo sát từng món và từng tùy chọn.
- S2: ảnh trang `alert-call` do người dùng gửi. Xác minh có màn cấu hình gọi báo đơn; trường số điện thoại đang trống trên ảnh. Không chứng minh dịch vụ đã kích hoạt.
- S3: https://thienlongparadies.de/ — nội dung công khai đọc ngày 2026-11-30. Có trang giới thiệu, thực đơn, Impressum, nút đặt trực tuyến, gallery, giờ mở cửa và liên hệ.
- S4: mã nguồn app tại `src/`, `server/`, `api/`, `db/` ngày khảo sát. Có thay đổi chưa commit về khuyến mãi; bảo toàn các thay đổi này. Kiểm tra mã nguồn không chứng minh DB đã migrate hoặc tính năng đã chạy trên production.
- S5: yêu cầu trực tiếp của người dùng trong cuộc trò chuyện: pickup, lưu ảnh trong DB, dùng shadcn, hỗ trợ VI/DE/EN, quản lý món và đơn, ưu đãi trưa 10–15h.

Kết nối điều khiển browser tích hợp Codex hiện chưa khả dụng. Không xem các màn chưa truy cập được là đã khảo sát.

## Đối chiếu tính năng

| ID | Tính năng | Bằng chứng ở hệ thống cũ | App hiện tại | Việc cần làm / thông tin thiếu |
|---|---|---|---|---|
| F01 | Món, danh mục, ảnh, giá, mô tả | S1 có các nhóm món Việt, Thái, sushi, món trưa | Có CRUD món; danh mục mới chỉ thêm | Nhập đủ dữ liệu thật; sửa tên/mô tả/thứ tự danh mục; bảo toàn mã món |
| F02 | Ẩn/hiện cả danh mục | S1 có nhiều nhóm `Vom Menü ausgeblendet` | Chỉ tắt/bật từng món | Thêm trạng thái danh mục, áp dụng ở API menu và API tạo đơn |
| F03 | Lịch hiển thị món trưa | S1: `MITTAGSMENÜ 2`, nhãn `Only 10:00 - 15:00` | Chưa có lịch danh mục | Xác minh ngày trong tuần, rồi cấu hình theo Europe/Berlin; ngoài giờ không đặt được |
| F04 | Các menu trưa khác, menu mùa vụ | S1 có menu trưa 1–5, sushi trưa, Christmas, Summer; nhiều nhóm đang ẩn | Chưa có cơ chế danh mục theo lịch | Giữ trạng thái ẩn khi nhập; không tự kích hoạt hoặc suy ra lịch từ tên |
| F05 | Nhóm lựa chọn dùng lại | S1 có `Variationen & Zugaben`: lựa chọn thịt, đậu phụ, món khai vị, các nhóm menu | Giỏ chỉ có ID món và số lượng | Khảo sát từng nhóm: bắt buộc/tùy chọn, chọn một/nhiều, giới hạn, giá cộng thêm; lưu lựa chọn vào dòng đơn |
| F06 | Combo trưa kèm khai vị | S1 mô tả các lựa chọn súp, nem, salad; menu trưa 2 có thêm Sommerrollen | Chưa có lựa chọn trong luồng đặt | Liên kết nhóm lựa chọn theo từng menu; xác minh giá đã bao gồm hay cộng thêm |
| F07 | Giảm giá món / giảm giá giỏ | S5 yêu cầu; chưa đọc được cấu hình khuyến mãi thật | Có `sale_cents`; module mới có form nhiều loại nhưng engine chỉ tính `cart_percent`, `cart_amount` | Xác minh mức giảm, phạm vi, lịch, điều kiện và cộng dồn; không dùng seed minh họa làm cấu hình thật |
| F08 | Mã giảm giá, tặng món, mua một tặng một | Chưa xác minh Thiên Long dùng | Form cho chọn; engine bỏ qua `coupon_only`, `item_percent`, `bogo`, `free_item` | Chỉ triển khai nếu xác minh đang dùng; không công bố là đã hoạt động |
| F09 | Giờ mở cửa / nhận đơn | S3 có lịch công khai | Chỉ có thời gian chuẩn bị; chưa có lịch nhận đơn | Xác minh lịch online, nghỉ lễ, tạm ngừng nhận đơn; lịch công khai chưa chắc bằng lịch nhận đơn |
| F10 | Đặt trước và chọn giờ lấy | Sidebar GloriaFood có mục đặt trước, chưa xác minh bật | Chưa có giờ lấy trong payload đơn | Kiểm tra trạng thái và quy tắc trước khi đưa vào phạm vi |
| F11 | Nhận, chuẩn bị, sẵn sàng, hoàn tất/hủy | S5 yêu cầu vận hành pickup | Có trạng thái và polling 15 giây | Đối chiếu xác nhận đơn, thời gian hẹn, thông báo cho khách, xử lý từ chối |
| F12 | Âm thanh / cuộc gọi báo đơn | S2 có trang cấu hình, không xác minh kích hoạt | Chưa có tích hợp gọi điện | Xác minh kênh đang dùng; cuộc gọi cần nhà cung cấp, không thể thay bằng UI giả |
| F13 | Phương thức thanh toán và thuế | Chỉ thấy mục trong sidebar, chưa đọc cấu hình | Chưa có thanh toán online, cấu hình thuế | Xác minh tiền mặt/thẻ tại quầy, thanh toán online, giá có thuế; không mặc định Stripe/PayPal |
| F14 | Báo cáo | Sidebar có báo cáo; chưa xác minh các báo cáo đang dùng | Có tổng đơn và tổng đơn hoàn tất theo ngày Berlin | Xác minh kỳ báo cáo, xuất dữ liệu, doanh thu/thuế/khuyến mãi; không suy ra chỉ từ menu báo cáo |
| F15 | Website giới thiệu, gallery, liên hệ | S3 xác minh | App chủ yếu là storefront và admin | Chuyển nội dung nếu thay toàn bộ WordPress; giữ URL cũ hoặc redirect phù hợp |
| F16 | Trang pháp lý | S3 có Impressum | Chưa xác minh tương đương | Lấy nguyên văn nội dung đã được chủ nhà hàng duyệt; kiểm tra chính sách riêng tư/điều khoản cần chuyển |
| F17 | Đa ngôn ngữ | S5 yêu cầu VI/DE/EN | Có UI đa ngôn ngữ; menu mới chưa có trường bản dịch, dùng fallback | Lưu bản dịch cho dữ liệu menu thật; kiểm tra cả tùy chọn và receipt |
| F18 | Giao hàng / đặt bàn | Có mục sidebar nhưng chưa xác minh dùng | Có cả hai: tiệm tự giao theo mã bưu điện, đặt bàn kèm món | Mặc định tắt; chủ nhà hàng khai khu vực, phí và đơn tối thiểu rồi mới bật |

## Giờ đang công bố trên website

Nguồn S3; đây là giờ mở cửa, không tự động áp dụng làm lịch nhận đơn:

- T2–T5: 11:00–15:00 và 16:30–22:00.
- T6: 11:00–22:00.
- T7–CN: 12:00–22:00.

Lịch menu trưa 10:00–15:00 là cấu hình khác. Cần xác minh hành vi khi menu hiển thị trước giờ nhận đơn, tránh ghép hai lịch thành một.

## Thứ tự triển khai đề xuất

1. Chốt dữ liệu xuất từ GloriaFood: danh mục/món/nhóm lựa chọn, lịch, ưu đãi thực tế. Giữ dữ liệu hệ thống cũ làm nguồn đối chiếu.
2. F01–F06: danh mục, ẩn/hiện, lịch món trưa, nhóm lựa chọn và giá server tính.
3. F07–F09: chỉ bật loại khuyến mãi có engine hoàn chỉnh; lịch mở cửa và trạng thái nhận đơn.
4. F10–F14: bổ sung quy trình vận hành được xác minh đang dùng.
5. F15–F17: nội dung website, pháp lý, bản dịch, chuyển URL rồi kiểm thử trước khi thay WordPress.

## Tiêu chí nghiệm thu bắt buộc

- AC01: dữ liệu nhập có đối chiếu số lượng danh mục/món/lựa chọn; nhóm đang ẩn không tự xuất hiện.
- AC02: lịch dùng Europe/Berlin, có kiểm thử mùa hè/mùa đông và biên bắt đầu/kết thúc. API tạo đơn từ chối món ngoài lịch dù giỏ đã mở trước đó.
- AC03: bắt buộc lựa chọn được kiểm tra cả frontend/backend; server tính giá phụ thu và snapshot lựa chọn vào đơn. Hai biến thể khác nhau không bị gộp thành một dòng.
- AC04: giảm giá khớp server, receipt, admin và báo cáo; retry cùng idempotency key không tăng lượt dùng nhiều lần. Không công bố loại ưu đãi chưa được hỗ trợ.
- AC05: giờ mở cửa, lịch món và lịch ưu đãi cấu hình độc lập; không nhận đơn trái quy tắc đã chốt.
- AC06: giao diện dùng các primitive shadcn hiện có, kiểm tra mobile/desktop và VI/DE/EN.
- AC07: kiểm thử trên DB riêng, migration có bằng chứng; không dùng DB thật để tạo đơn test. Chỉ cutover/deploy khi được chủ sở hữu cho phép.

## Thông tin còn chặn khảo sát đầy đủ

Cần truy cập đọc được cấu hình GloriaFood, hoặc bản xuất cấu hình/menu do chủ tài khoản cung cấp. Cụ thể: chi tiết F03/F05/F07/F09/F10/F12/F13/F14. Ảnh sidebar và danh sách tính năng chung của GloriaFood không đủ để kết luận Thiên Long đang dùng các mục đó.
