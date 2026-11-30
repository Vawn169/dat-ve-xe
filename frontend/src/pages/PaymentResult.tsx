import { Result } from 'antd';
import { Link, useSearchParams } from 'react-router-dom';

/** Trang VNPay chuyển về sau khi thanh toán (backend đã xử lý kết quả rồi chuyển hướng tới đây) */
export function PaymentResult() {
  const [params] = useSearchParams();
  const status = params.get('status');
  const code = params.get('code') ?? '';
  if (status === 'success') {
    return (
      <Result
        status="success"
        title="Thanh toán thành công!"
        subTitle={`Mã vé ${code}. Vé điện tử đã được gửi qua email.`}
        extra={<Link className="btn-primary" to="/ve-cua-toi">Xem vé của tôi</Link>}
      />
    );
  }
  if (status === 'refund') {
    return (
      <Result
        status="info"
        title="Đã nhận tiền, đang chờ hoàn tiền"
        subTitle={`Đơn ${code} không dùng được khoản thanh toán này (ghế không còn, đơn đã hủy hoặc đã thanh toán trước đó). Tiền sẽ được hoàn lại, vui lòng không thanh toán lại.`}
        extra={<Link className="btn-primary" to={`/ho-tro?ve=${code}`}>Liên hệ hỗ trợ</Link>}
      />
    );
  }
  return (
    <Result
      status="warning"
      title="Thanh toán chưa thành công"
      subTitle="Bạn có thể thanh toán lại trong mục Vé của tôi trước khi đơn hết hạn."
      extra={<Link className="btn-primary" to="/ve-cua-toi">Về vé của tôi</Link>}
    />
  );
}
