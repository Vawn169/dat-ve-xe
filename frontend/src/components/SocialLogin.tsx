import { ArrowLeftOutlined, MailOutlined, SafetyOutlined } from '@ant-design/icons';
import { Alert, Form, Input } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api';
import { message } from '../notify';

type Providers = { google: string | null; facebook: string | null; emailCode: boolean };
type Submit = (path: string, body: Record<string, string>) => Promise<void>;

// Khai báo tối thiểu cho thư viện của Google / Facebook nạp từ trang của họ
declare global {
  interface Window {
    google?: { accounts: { id: { initialize: (o: object) => void; renderButton: (el: HTMLElement, o: object) => void } } };
    FB?: { init: (o: object) => void; login: (cb: (r: { authResponse?: { accessToken: string } }) => void, o: object) => void };
    fbAsyncInit?: () => void;
  }
}

const loadScript = (src: string, id: string) =>
  new Promise<void>((resolve, reject) => {
    if (document.getElementById(id)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.id = id;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Không tải được ${src}`));
    document.head.appendChild(s);
  });

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function FacebookIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#1877F2" d="M24 12a12 12 0 1 0-13.9 11.9v-8.4H7.1V12h3V9.4c0-3 1.8-4.7 4.5-4.7 1.3 0 2.7.2 2.7.2v3h-1.5c-1.5 0-2 .9-2 1.9V12h3.4l-.5 3.5h-2.9v8.4A12 12 0 0 0 24 12z" />
    </svg>
  );
}

/** Nút đăng nhập bằng Google, Facebook và liên kết sang đăng nhập bằng mã qua email */
export function SocialLogin({ submit, onEmailCode }: { submit: Submit; onEmailCode: () => void }) {
  const [p, setP] = useState<Providers | null>(null);
  const googleBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<Providers>('/auth/providers').then(setP).catch(() => setP({ google: null, facebook: null, emailCode: true }));
  }, []);

  // Google: dùng nút chính thức của Google Identity Services (trả về ID token để backend xác minh)
  useEffect(() => {
    if (!p?.google || !googleBox.current) return;
    loadScript('https://accounts.google.com/gsi/client', 'gsi-client')
      .then(() => {
        window.google?.accounts.id.initialize({ client_id: p.google, callback: (r: { credential: string }) => submit('/auth/google', { credential: r.credential }) });
        if (googleBox.current) window.google?.accounts.id.renderButton(googleBox.current, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular', width: 380, locale: 'vi' });
      })
      .catch(() => message.error('Không tải được nút đăng nhập Google'));
  }, [p?.google]);

  const facebook = async () => {
    if (!p?.facebook) return message.warning('Đăng nhập Facebook chưa được cấu hình (cần FACEBOOK_APP_ID và FACEBOOK_APP_SECRET trong backend/.env)');
    try {
      if (!window.FB) {
        await new Promise<void>((resolve, reject) => {
          window.fbAsyncInit = () => {
            window.FB?.init({ appId: p.facebook, cookie: false, xfbml: false, version: 'v19.0' });
            resolve();
          };
          loadScript('https://connect.facebook.net/vi_VN/sdk.js', 'fb-sdk').catch(reject);
        });
      }
      window.FB?.login((r) => {
        if (r.authResponse?.accessToken) void submit('/auth/facebook', { accessToken: r.authResponse.accessToken });
        else message.info('Bạn đã hủy đăng nhập Facebook');
      }, { scope: 'public_profile,email' });
    } catch {
      message.error('Không tải được Facebook SDK');
    }
  };

  return (
    <div className="social-login">
      <div className="or-line">
        <span>hoặc</span>
      </div>
      {p?.google ? (
        <div ref={googleBox} className="google-box" />
      ) : (
        <button type="button" className="social-btn" onClick={() => message.warning('Đăng nhập Google chưa được cấu hình (cần GOOGLE_CLIENT_ID trong backend/.env)')}>
          <GoogleIcon /> Đăng nhập bằng Google
        </button>
      )}
      <button type="button" className="social-btn" onClick={facebook}>
        <FacebookIcon /> Đăng nhập bằng Facebook
      </button>
      <button type="button" className="social-btn" onClick={onEmailCode}>
        <MailOutlined /> Nhận mã đăng nhập qua email
      </button>
    </div>
  );
}

/** Đăng nhập không cần mật khẩu: nhập email → nhận mã 6 số → nhập mã */
export function EmailCodeLogin({ submit, onBack, loading, error }: { submit: Submit; onBack: () => void; loading: boolean; error: string | null }) {
  const [email, setEmail] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [sendErr, setSendErr] = useState<string | null>(null);

  const send = async (v: { email: string }) => {
    setSending(true);
    setSendErr(null);
    try {
      const r = await api<{ message: string }>('/auth/login-code', { method: 'POST', body: { email: v.email } });
      setEmail(v.email);
      setInfo(r.message);
    } catch (e) {
      setSendErr(e instanceof ApiError ? e.message : 'Không gửi được mã');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="code-login">
      <button type="button" className="link back-link" onClick={onBack}>
        <ArrowLeftOutlined /> Đăng nhập bằng mật khẩu
      </button>
      {!email ? (
        <Form layout="vertical" onFinish={send} requiredMark={false}>
          <Form.Item name="email" label="Email đã đăng ký" rules={[{ required: true, type: 'email', message: 'Nhập email hợp lệ' }]}>
            <Input id="code-email" autoComplete="email" size="large" prefix={<MailOutlined />} placeholder="ten@email.com" />
          </Form.Item>
          {sendErr && <Alert type="error" message={sendErr} showIcon style={{ marginBottom: 12 }} />}
          <button className="btn-primary btn-block" type="submit" disabled={sending}>
            {sending ? 'Đang gửi…' : 'Gửi mã đăng nhập'}
          </button>
        </Form>
      ) : (
        <Form layout="vertical" onFinish={(v: { code: string }) => submit('/auth/login-code/verify', { email, code: v.code })} requiredMark={false}>
          {info && <Alert type="success" message={info} showIcon style={{ marginBottom: 12 }} />}
          <Form.Item name="code" label="Mã 6 số" rules={[{ required: true, pattern: /^\d{6}$/, message: 'Mã gồm 6 chữ số' }]}>
            <Input id="code-input" size="large" inputMode="numeric" maxLength={6} autoComplete="one-time-code" prefix={<SafetyOutlined />} placeholder="••••••" className="code-input" />
          </Form.Item>
          {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 12 }} />}
          <button className="btn-primary btn-block" type="submit" disabled={loading}>
            {loading ? 'Đang kiểm tra…' : 'Đăng nhập'}
          </button>
          <button type="button" className="link resend" onClick={() => send({ email })} disabled={sending}>
            Gửi lại mã
          </button>
        </Form>
      )}
    </div>
  );
}
