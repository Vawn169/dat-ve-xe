import { App as AntApp, ConfigProvider, Result, Spin } from 'antd';
import viVN from 'antd/locale/vi_VN';
import dayjs from 'dayjs';
import 'dayjs/locale/vi';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, browsingAsCustomer, useAuth } from './auth';
import { NotifyBridge } from './notify';
import { ChatWidget } from './components/ChatWidget';
import { Footer, Header } from './components/Header';
import { Home } from './pages/Home';
import './styles.css';

dayjs.locale('vi');

// Trang quản trị chỉ tải khi có người mở (lazy load): khách xem web không phải tải phần code này
const AdminShell = lazy(() => import('./components/AdminShell'));

// Các trang của khách (trừ trang chủ) cũng tải khi mở tới, để lần vào web đầu tiên nhẹ hơn
const SearchResults = lazy(() => import('./pages/SearchResults').then((m) => ({ default: m.SearchResults })));
const Checkout = lazy(() => import('./pages/Checkout').then((m) => ({ default: m.Checkout })));
const Payment = lazy(() => import('./pages/Payment').then((m) => ({ default: m.Payment })));
const PaymentResult = lazy(() => import('./pages/PaymentResult').then((m) => ({ default: m.PaymentResult })));
const MyTickets = lazy(() => import('./pages/MyTickets').then((m) => ({ default: m.MyTickets })));
const Lookup = lazy(() => import('./pages/Lookup').then((m) => ({ default: m.Lookup })));
const ChangeTrip = lazy(() => import('./pages/ChangeTrip').then((m) => ({ default: m.ChangeTrip })));
const Support = lazy(() => import('./pages/Support').then((m) => ({ default: m.Support })));
const Account = lazy(() => import('./pages/Account').then((m) => ({ default: m.Account })));
const ForgotPassword = lazy(() => import('./pages/Account').then((m) => ({ default: m.ForgotPassword })));
const ResetPassword = lazy(() => import('./pages/Account').then((m) => ({ default: m.ResetPassword })));
const DeleteAccountInfo = lazy(() => import('./pages/DeleteAccountInfo').then((m) => ({ default: m.DeleteAccountInfo })));

function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route
          path="/quan-tri/*"
          element={
            <Suspense fallback={<Spin fullscreen />}>
              <AdminShell />
            </Suspense>
          }
        />
        <Route path="*" element={<CustomerSite />} />
      </Routes>
    </AuthProvider>
  );
}

/** Giao diện cho khách. Quản trị viên / nhân viên đã đăng nhập được đưa sang trang quản trị, trừ khi tự chọn "Về trang khách". */
function CustomerSite() {
  const { user } = useAuth();
  if ((user?.role === 'ADMIN' || user?.role === 'STAFF') && !browsingAsCustomer()) return <Navigate to="/quan-tri" replace />;
  document.title = 'Đặt vé xe khách';
  return (
      <div className="app">
        <Header />
        <main className="app-main">
          <Suspense fallback={<div className="container section"><Spin /></div>}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/tim-chuyen" element={<SearchResults />} />
            <Route path="/dat-ve" element={<Checkout />} />
            <Route path="/thanh-toan" element={<Payment />} />
            <Route path="/ve-cua-toi" element={<MyTickets />} />
            <Route path="/tra-cuu" element={<Lookup />} />
            <Route path="/thanh-toan/ket-qua" element={<PaymentResult />} />
            <Route path="/doi-ve/:code" element={<ChangeTrip />} />
            <Route path="/tai-khoan" element={<Account />} />
            <Route path="/quen-mat-khau" element={<ForgotPassword />} />
            <Route path="/dat-lai-mat-khau" element={<ResetPassword />} />
            <Route path="/ho-tro" element={<Support />} />
            {/* Trang công khai hướng dẫn xóa tài khoản (Google Play yêu cầu) */}
            <Route path="/xoa-tai-khoan" element={<DeleteAccountInfo />} />
            <Route path="/nhan-vien" element={<Navigate to="/quan-tri?muc=ban-ve-quay" replace />} />
            <Route
              path="*"
              element={
                <Result
                  status="404"
                  title="Không tìm thấy trang"
                  extra={
                    <Link className="btn-primary" to="/">
                      Về trang chủ
                    </Link>
                  }
                />
              }
            />
          </Routes>
          </Suspense>
        </main>
        <Footer />
        <ChatWidget />
      </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider
      locale={viVN}
      theme={{
        token: {
          colorPrimary: '#0b7a5e',
          borderRadius: 8,
          fontFamily: '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif',
        },
      }}
    >
      <AntApp>
        <NotifyBridge />
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </AntApp>
    </ConfigProvider>
  </StrictMode>,
);
