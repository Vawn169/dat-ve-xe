import {
  WalletOutlined,
  AuditOutlined,
  BankOutlined,
  BarChartOutlined,
  BellOutlined,
  CalculatorOutlined,
  CarOutlined,
  CommentOutlined,
  CustomerServiceOutlined,
  DashboardOutlined,
  DownOutlined,
  GiftOutlined,
  HomeOutlined,
  IdcardOutlined,
  LogoutOutlined,
  MailOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  NodeIndexOutlined,
  QrcodeOutlined,
  ReadOutlined,
  ScheduleOutlined,
  SearchOutlined,
  ShopOutlined,
  TagsOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Badge, Dropdown, Empty, Result, Spin, Tag } from 'antd';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { setBrowsingAsCustomer, useAuth } from '../auth';
import { fmtDateTime, STATUS } from '../format';
import { BusesPanel, RoutesPanel, TripsPanel } from '../pages/Admin';
import { AuditPanel, BookingsPanel, ChatsPanel, CouponsPanel, KbPanel, MailsPanel, SupportPanel, UsersPanel } from '../pages/AdminData';
import { OverviewPanel } from '../pages/AdminOverview';
import { FinancePanel } from '../pages/AdminFinance';
import { ReconcilePanel } from '../pages/AdminReconcile';
import { StatsPanel } from '../pages/AdminStats';
import { BankConfirm, CheckIn, CounterSale } from '../pages/Staff';
import type { BookingStatus, Role } from '../types';

/** Số việc cần xử lý (GET /admin/tasks). Việc hoàn tiền chỉ quản trị viên thấy. */
export interface Tasks {
  bankPending: number;
  openSupport: number;
  almostFull: number;
  needsRefund?: number;
  refundDue?: number;
}

interface Section {
  key: string;
  label: string;
  icon: ReactNode;
  group: string;
  roles: Role[];
  badge?: (t: Tasks) => number;
  el: () => ReactNode;
}

const A: Role[] = ['ADMIN'];
const AS: Role[] = ['ADMIN', 'STAFF'];

/** Các mục của trang quản trị, chia nhóm như menu bên trái. Nhân viên chỉ thấy các mục có 'STAFF'. */
const SECTIONS: Section[] = [
  { group: 'Tổng quan', key: 'tong-quan', label: 'Tổng quan', icon: <DashboardOutlined />, roles: A, el: () => <OverviewPanel /> },
  { group: 'Tổng quan', key: 'thong-ke', label: 'Thống kê', icon: <BarChartOutlined />, roles: A, el: () => <StatsPanel /> },
  { group: 'Tổng quan', key: 'loi-lo', label: 'Chi phí & lời/lỗ', icon: <WalletOutlined />, roles: A, el: () => <FinancePanel /> },
  { group: 'Tổng quan', key: 'doi-soat', label: 'Đối soát cuối ngày', icon: <CalculatorOutlined />, roles: A, el: () => <ReconcilePanel /> },
  { group: 'Vận hành', key: 'chuyen', label: 'Chuyến & lịch chạy', icon: <ScheduleOutlined />, roles: A, el: () => <TripsPanel /> },
  { group: 'Vận hành', key: 'tuyen', label: 'Tuyến & điểm đón', icon: <NodeIndexOutlined />, roles: A, el: () => <RoutesPanel /> },
  { group: 'Vận hành', key: 'xe', label: 'Xe & sơ đồ ghế', icon: <CarOutlined />, roles: A, el: () => <BusesPanel /> },
  { group: 'Bán vé', key: 'ban-ve-quay', label: 'Bán vé tại quầy', icon: <ShopOutlined />, roles: AS, el: () => <CounterSale /> },
  { group: 'Bán vé', key: 'soat-ve', label: 'Soát vé & hành khách', icon: <QrcodeOutlined />, roles: AS, el: () => <CheckIn /> },
  { group: 'Bán vé', key: 'chuyen-khoan', label: 'Xác nhận chuyển khoản', icon: <BankOutlined />, roles: AS, badge: (t) => t.bankPending, el: () => <BankConfirm /> },
  { group: 'Bán vé', key: 've', label: 'Đơn / vé', icon: <TagsOutlined />, roles: A, badge: (t) => (t.needsRefund ?? 0) + (t.refundDue ?? 0), el: () => <BookingsPanel /> },
  { group: 'Bán vé', key: 'ma-giam-gia', label: 'Mã giảm giá', icon: <GiftOutlined />, roles: A, el: () => <CouponsPanel /> },
  { group: 'Khách hàng', key: 'nguoi-dung', label: 'Người dùng', icon: <TeamOutlined />, roles: A, el: () => <UsersPanel /> },
  { group: 'Khách hàng', key: 'ho-tro', label: 'Hỗ trợ khách', icon: <CustomerServiceOutlined />, roles: AS, badge: (t) => t.openSupport, el: () => <SupportPanel /> },
  { group: 'Khách hàng', key: 'chat', label: 'Lịch sử chat', icon: <CommentOutlined />, roles: A, el: () => <ChatsPanel /> },
  { group: 'Khách hàng', key: 'tri-thuc', label: 'Tri thức chatbot', icon: <ReadOutlined />, roles: A, el: () => <KbPanel /> },
  { group: 'Hệ thống', key: 'nhat-ky', label: 'Nhật ký thao tác', icon: <AuditOutlined />, roles: A, el: () => <AuditPanel /> },
  { group: 'Hệ thống', key: 'hop-thu', label: 'Hộp thư thử nghiệm', icon: <MailOutlined />, roles: AS, el: () => <MailsPanel /> },
];

const SIDE_KEY = 'admin_side_collapsed';

/** Trang quản trị riêng: quản trị viên và nhân viên đăng nhập xong vào thẳng đây, không còn giao diện của khách. */
export default function AdminShell() {
  const { user, ready, requireLogin, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [params] = useSearchParams();
  const [tasks, setTasks] = useState<Tasks>({ bankPending: 0, openSupport: 0, almostFull: 0 });
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const staff = user?.role === 'ADMIN' || user?.role === 'STAFF';

  // Vào trang quản trị thì thôi chế độ "xem như khách"
  useEffect(() => setBrowsingAsCustomer(false), []);

  // Số việc cần xử lý: tải khi mở, khi đổi mục và mỗi phút
  const loadTasks = () => {
    if (staff) api<Tasks>('/admin/tasks').then(setTasks).catch(() => undefined);
  };
  useEffect(() => {
    loadTasks();
    const t = setInterval(loadTasks, 60_000);
    return () => clearInterval(t);
  }, [staff]);
  useEffect(loadTasks, [params.get('muc')]);

  if (!ready) return <Spin fullscreen />;
  if (!user)
    return (
      <div className="ash-gate">
        <Result
          status="403"
          title="Đăng nhập trang quản trị"
          subTitle="Dành cho quản trị viên và nhân viên nhà xe."
          extra={
            <>
              <button className="btn-primary" onClick={() => requireLogin()}>
                <UserOutlined /> Đăng nhập
              </button>{' '}
              <Link className="btn-ghost" to="/">
                Về trang chủ
              </Link>
            </>
          }
        />
      </div>
    );
  if (!staff)
    return (
      <div className="ash-gate">
        <Result
          status="403"
          title="Trang này dành cho quản trị viên và nhân viên"
          extra={
            <Link className="btn-primary" to="/">
              Về trang chủ
            </Link>
          }
        />
      </div>
    );

  const mine = SECTIONS.filter((s) => s.roles.includes(user.role));
  const cur = mine.find((s) => s.key === params.get('muc')) ?? mine[0];
  document.title = `${cur.label} · ĐặtVéXe Admin`;
  const groups = [...new Set(mine.map((s) => s.group))];
  const go = (q: string) => nav(`/quan-tri?${q}`);
  const toggle = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem(SIDE_KEY, c ? '0' : '1');
      } catch {
        /* bỏ qua */
      }
      return !c;
    });
  };
  const toCustomer = (path: string) => {
    setBrowsingAsCustomer(true);
    nav(path);
  };

  return (
    <div className={`ash admin${collapsed ? ' collapsed' : ''}`}>
      <aside className="ash-side" aria-label="Menu quản trị">
        <div className="ash-brand">
          <span className="ash-logo" aria-hidden="true">
            <CarOutlined />
          </span>
          <span className="ash-brand-text">
            <b>ĐặtVéXe Admin</b>
            <small>{user.role === 'ADMIN' ? 'Hệ thống quản trị' : 'Quầy nhân viên'}</small>
          </span>
          <button className="ash-collapse" aria-label={collapsed ? 'Mở rộng menu' : 'Thu gọn menu'} onClick={toggle}>
            {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          </button>
        </div>
        <nav>
          {groups.map((g) => (
            <div key={g} className="ash-group">
              <span className="ash-group-title">{g}</span>
              {mine
                .filter((s) => s.group === g)
                .map((s) => {
                  const n = s.badge?.(tasks) ?? 0;
                  return (
                    <button key={s.key} className={s.key === cur.key ? 'on' : ''} title={s.label} aria-current={s.key === cur.key ? 'page' : undefined} onClick={() => go(`muc=${s.key}`)}>
                      <Badge count={collapsed ? n : 0} size="small" offset={[2, -2]}>
                        <span className="ash-ico">{s.icon}</span>
                      </Badge>
                      <span className="ash-label">{s.label}</span>
                      {!collapsed && n > 0 && <span className="ash-badge">{n}</span>}
                    </button>
                  );
                })}
            </div>
          ))}
        </nav>
      </aside>

      <div className="ash-body">
        <header className="ash-top">
          <div className="ash-title">
            <small>
              ĐặtVéXe Admin / {cur.group === cur.label ? cur.label : `${cur.group} / ${cur.label}`}
            </small>
            <h1>{cur.label}</h1>
          </div>
          <GlobalSearch admin={user.role === 'ADMIN'} onPick={go} />
          <Bell tasks={tasks} admin={user.role === 'ADMIN'} onPick={go} />
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'acc', icon: <IdcardOutlined />, label: 'Hồ sơ', onClick: () => toCustomer('/tai-khoan') },
                { key: 'home', icon: <HomeOutlined />, label: 'Về trang khách', onClick: () => toCustomer('/') },
                { type: 'divider' as const },
                {
                  key: 'out',
                  icon: <LogoutOutlined />,
                  label: 'Đăng xuất',
                  onClick: () => {
                    logout();
                    nav('/');
                  },
                },
              ],
            }}
          >
            <button className="ash-user">
              <span className="ash-avatar">{user.fullName.trim().charAt(0).toUpperCase()}</span>
              <span className="ash-user-name">{user.role === 'ADMIN' ? 'Quản trị viên' : 'Nhân viên'}</span>
              <DownOutlined />
            </button>
          </Dropdown>
        </header>
        <main className="admin-main ash-main">
          {/* key theo địa chỉ: mở lại cùng mục với tham số khác (ví dụ từ ô tìm kiếm) thì mục được tải lại đúng tham số */}
          <div key={loc.search}>{cur.el()}</div>
        </main>
      </div>
    </div>
  );
}

/** Chuông thông báo: liệt kê việc cần xử lý, bấm vào để mở đúng mục */
function Bell({ tasks, admin, onPick }: { tasks: Tasks; admin: boolean; onPick: (q: string) => void }) {
  const items = [
    { n: tasks.bankPending, text: 'chuyển khoản chờ xác nhận', q: 'muc=chuyen-khoan' },
    { n: tasks.openSupport, text: 'yêu cầu hỗ trợ chưa trả lời', q: 'muc=ho-tro' },
    { n: tasks.almostFull, text: 'chuyến trong 24 giờ tới sắp hết chỗ', q: admin ? 'muc=chuyen' : 'muc=ban-ve-quay' },
    { n: tasks.needsRefund ?? 0, text: 'đơn đã trả tiền, chờ hoàn', q: 'muc=ve&status=NEEDS_REFUND' },
    { n: tasks.refundDue ?? 0, text: 'khoản hoàn tiền cần xử lý', q: 'muc=ve' },
  ].filter((x) => x.n > 0);
  const total = items.reduce((s, x) => s + x.n, 0);
  return (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      popupRender={() => (
        <div className="ash-pop" role="dialog" aria-label="Việc cần xử lý">
          <b className="ash-pop-title">Việc cần xử lý</b>
          {!items.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có việc nào" />}
          {items.map((x) => (
            <button key={x.q + x.text} className="ash-task" onClick={() => onPick(x.q)}>
              <b>{x.n}</b> {x.text}
            </button>
          ))}
        </div>
      )}
    >
      <button className="ash-icon-btn" aria-label={`Thông báo: ${total} việc cần xử lý`}>
        <Badge count={total} size="small">
          <BellOutlined />
        </Badge>
      </button>
    </Dropdown>
  );
}

interface SearchResult {
  bookings: { code: string; status: BookingStatus; contactName: string; contactPhone: string; departAt: string; route: string }[];
  users: { id: number; fullName: string; email: string; phone: string; role: Role }[];
}

/** Ô tìm kiếm chung: mã vé, số điện thoại, email */
function GlobalSearch({ admin, onPick }: { admin: boolean; onPick: (q: string) => void }) {
  const [text, setText] = useState('');
  const [res, setRes] = useState<SearchResult | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) {
      setRes(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api<SearchResult>(`/admin/search?q=${encodeURIComponent(q)}`)
        .then((r) => live && setRes(r))
        .catch(() => live && setRes({ bookings: [], users: [] }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text]);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  const pick = (q: string) => {
    setOpen(false);
    setText('');
    onPick(q);
  };
  // Quản trị viên mở chi tiết đơn; nhân viên mở soát vé với mã vé điền sẵn
  const openBooking = (code: string) => pick(admin ? `muc=ve&q=${code}` : `muc=soat-ve&q=${code}`);

  return (
    <div className="ash-search" ref={box}>
      <SearchOutlined aria-hidden="true" />
      <input
        id="admin-search"
        type="search"
        placeholder={admin ? 'Tìm mã vé, SĐT, email…' : 'Tìm mã vé, SĐT…'}
        aria-label="Tìm kiếm"
        value={text}
        maxLength={100}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'Enter' && res?.bookings.length) openBooking(res.bookings[0].code);
        }}
      />
      {open && text.trim().length >= 2 && (
        <div className="ash-pop ash-search-pop">
          {!res && <Spin size="small" />}
          {res && !res.bookings.length && !res.users.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không tìm thấy" />}
          {!!res?.bookings.length && <b className="ash-pop-title">Đơn / vé</b>}
          {res?.bookings.map((b) => (
            <button key={b.code} onClick={() => openBooking(b.code)}>
              <span>
                <b>{b.code}</b> · {b.contactName} · {b.contactPhone}
                <small>
                  {b.route} · {fmtDateTime(b.departAt)}
                </small>
              </span>
              <Tag color={STATUS[b.status].color}>{STATUS[b.status].label}</Tag>
            </button>
          ))}
          {!!res?.users.length && <b className="ash-pop-title">Tài khoản</b>}
          {res?.users.map((u) => (
            <button key={u.id} onClick={() => pick(`muc=nguoi-dung&q=${encodeURIComponent(u.email)}`)}>
              <span>
                <b>{u.fullName}</b>
                <small>
                  {u.email} · {u.phone}
                </small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
