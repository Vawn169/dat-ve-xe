import { Link } from 'react-router-dom';

/**
 * Trang công khai (không cần đăng nhập) hướng dẫn xóa tài khoản.
 * Google Play yêu cầu ứng dụng có tài khoản phải có một đường dẫn web như thế này.
 */
export function DeleteAccountInfo() {
  document.title = 'Xóa tài khoản – Đặt vé xe khách';
  return (
    <div className="container section legal-page">
      <h1>Xóa tài khoản ĐặtVéXe</h1>
      <p>Trang này hướng dẫn cách xóa tài khoản trên website và ứng dụng ĐặtVéXe, những dữ liệu bị xóa và những dữ liệu được giữ lại.</p>

      <h2>Cách xóa trên website</h2>
      <ol>
        <li>
          Đăng nhập, mở <Link to="/tai-khoan">Tài khoản</Link>, chọn mục <b>Xóa tài khoản</b>.
        </li>
        <li>Nhập mật khẩu, đánh dấu “Tôi hiểu tài khoản sẽ bị xóa vĩnh viễn”, bấm <b>Xóa tài khoản</b>.</li>
      </ol>

      <h2>Cách xóa trên ứng dụng Android</h2>
      <ol>
        <li>Mở ứng dụng, đăng nhập, vào <b>Tài khoản</b> và chọn <b>Xóa tài khoản</b>.</li>
        <li>Nhập mật khẩu và xác nhận.</li>
      </ol>
      <p>
        Tài khoản đăng nhập bằng Google hoặc Facebook mà chưa đặt mật khẩu: dùng <Link to="/quen-mat-khau">Quên mật khẩu</Link> để đặt mật khẩu trước, sau đó xóa như trên.
      </p>

      <h2>Điều kiện</h2>
      <p>Chỉ xóa được khi tài khoản không còn vé chưa đi, đơn đang chờ thanh toán hoặc khoản tiền đang chờ hoàn. Hãy hủy vé hoặc đợi chuyến đi và việc hoàn tiền xong rồi xóa.</p>

      <h2>Dữ liệu bị xóa ngay</h2>
      <ul>
        <li>Họ tên, email, số điện thoại của tài khoản và liên kết đăng nhập Google/Facebook.</li>
        <li>Danh sách hành khách thường đi đã lưu.</li>
        <li>Lịch sử trò chuyện với trợ lý tự động.</li>
        <li>Mã đặt lại mật khẩu, mã đăng nhập chưa dùng.</li>
        <li>Số điện thoại trong các yêu cầu hỗ trợ đã gửi.</li>
      </ul>
      <p>Sau khi xóa, mọi phiên đăng nhập trên các thiết bị bị đăng xuất. Việc xóa không khôi phục được. Email cũ có thể dùng để đăng ký tài khoản mới.</p>

      <h2>Dữ liệu được giữ lại</h2>
      <ul>
        <li>
          Các đơn vé cũ (mã vé, chuyến, ghế, số tiền, trạng thái thanh toán và hoàn tiền) được giữ để nhà xe đối soát doanh thu. Tên, số điện thoại, email người liên hệ và tên hành khách trên các đơn này đã bị xóa, nên đơn không còn gắn được với bạn.
        </li>
        <li>Nội dung đánh giá chuyến đi và nội dung yêu cầu hỗ trợ đã gửi, hiển thị dưới tên “Tài khoản đã xóa”.</li>
      </ul>
      <p>Hiện hệ thống chưa tự động xóa các dữ liệu đã ẩn danh này sau một thời hạn; chúng được giữ cho tới khi nhà xe xóa.</p>

      <h2>Không đăng nhập được?</h2>
      <p>
        Gửi yêu cầu tại trang <Link to="/ho-tro">Hỗ trợ</Link> (không cần đăng nhập): ghi số điện thoại liên hệ, tiêu đề “Xóa tài khoản” và email đã đăng ký. Nhân viên sẽ liên hệ xác minh chủ tài khoản trước khi xóa.
      </p>
    </div>
  );
}
