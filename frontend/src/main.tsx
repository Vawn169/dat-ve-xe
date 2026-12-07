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
import { Account, ForgotPassword, ResetPassword } from './pages/Account';
import { ChangeTrip } from './pages/ChangeTrip';
import { Checkout } from './pages/Checkout';
import { PaymentResult } from './pages/PaymentResult';
import { Support } from './pages/Support';
import { Home } from './pages/Home';
import { Lookup } from './pages/Lookup';
import { Payment } from './pages/Payment';
import { MyTickets } from './pages/MyTickets';
import { SearchResults } from './pages/SearchResults';
import './styles.css';

dayjs.locale('vi');

// Trang quản trị chỉ tải khi có người mở (lazy load): khách xem web không phải tải phần code này
const AdminShell = lazy(() => import('./components/AdminShell'));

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
