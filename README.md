# PokéVault TCG Dex v3.1 (Final QA Edition - EN / JP)

Ứng dụng PWA cá nhân quản lý và quét thẻ bài Pokémon bản Tiếng Anh (EN) và Tiếng Nhật (JP) trên điện thoại Android.

## Đã hoàn tất kiểm thử Giao diện & Chức năng (v3.1)
1. **Khi mở ứng dụng**: Tự động khởi tạo IndexedDB (kèm cơ chế dự phòng bộ nhớ nếu trình duyệt khóa storage), nạp 4 thẻ mẫu EN/JP, tự kiểm tra mạng Online/Offline và đồng bộ ngầm không chặn thao tác.
2. **Khi nhập thông tin**: Cỡ chữ ô nhập chuẩn `16px` chống nhảy/zoom khung hình trên di động, tích hợp nút xóa nhanh `×`, tự trượt ẩn thanh điều hướng đáy khi bàn phím ảo bật lên, hộp thoại Pokédex thêm phiên bản in có sẵn 6 nút chọn nhanh (*Poké Ball Mirror, Master Ball Mirror, Promo Stamp...*), và khử hoàn toàn xung đột khi gõ/chuyển tab liên tục.
3. **Khi xem hình thẻ Full-Art**: Hiển thị tức thì ảnh thẻ nét thấp đã nạp sẵn rồi tự nâng lên ảnh HD ở hậu cảnh (không còn hiện tượng nháy ảnh thẻ cũ hay vỡ khung dọc), tự đóng bằng nút Back của Android.
4. **Quét ảnh & Camera**: Tách riêng nút **📷 Chụp nét** (mở thẳng camera gốc chống lóa) và **🖼️ Chọn từ Thư viện** (chọn ảnh có sẵn trong máy), tự tắt camera khi ẩn tab để tiết kiệm pin.
