import { ClockCircleOutlined, EnvironmentOutlined, WomanOutlined } from '@ant-design/icons';
import { Radio, Spin, Tooltip } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';
import { addMinutes, dayShift, fmtTime, mapsLink, money } from '../format';
import { message } from '../notify';
import type { PickedSeats, Seat, SeatMap, SeatStatus, Stop, TripDetail } from '../types';
import { mmss, useCountdown } from './useCountdown';

/** Màn hình cảm ứng (điện thoại) không có rê chuột: tắt chú thích ghế để không bị dính lại sau khi chạm */
const NO_HOVER = typeof window !== 'undefined' && window.matchMedia?.('(hover: none)').matches;

const MAX_SEATS = 5;
const STATUS_TEXT: Record<SeatStatus, string> = {
  AVAILABLE: 'Còn trống',
  HELD: 'Người khác đang giữ',
  HELD_BY_ME: 'Bạn đang giữ',
  SOLD: 'Đã bán',
  BLOCKED: 'Không bán',
};

interface Props {
  tripId: number;
  busType: string;
  departAt: string;
  /** book: khách đặt vé (mặc định) · change: đổi chuyến · counter: nhân viên bán tại quầy */
  mode?: 'book' | 'change' | 'counter';
  /** Số ghế bắt buộc phải chọn (đổi chuyến) */
  exactCount?: number;
  continueLabel?: string;
  onContinue?: (p: PickedSeats) => void;
  /** Điểm đón/trả chọn sẵn (kết quả tìm theo chặng) */
  initialPickup?: number;
  initialDropoff?: number;
}

/** Sơ đồ ghế + chọn điểm đón/trả, mở ngay dưới thẻ chuyến (giống cách redBus làm) */
export function SeatSelector({ tripId, busType, departAt, mode = 'book', exactCount, continueLabel, onContinue, initialPickup, initialDropoff }: Props) {
  const { user, requireLogin } = useAuth();
  const nav = useNavigate();
  const [map, setMap] = useState<SeatMap | null>(null);
  const [detail, setDetail] = useState<TripDetail | null>(null);
  const [mine, setMine] = useState<number[]>([]);
  const mineRef = useRef<Set<number>>(new Set());
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [pickup, setPickup] = useState<number | undefined>(initialPickup);
  const [dropoff, setDropoff] = useState<number | undefined>(initialDropoff);
  // Chặng đang chọn, đọc được trong load() mà không phải tạo lại hàm mỗi lần đổi điểm
  const leg = useRef<{ pickup?: number; dropoff?: number }>({ pickup: initialPickup, dropoff: initialDropoff });
  const segmented = useRef(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [live, setLive] = useState(false);
  const left = useCountdown(expiresAt);
  const sleeper = /giường|cabin/i.test(busType);
  const limit = exactCount ?? MAX_SEATS;

  const load = useCallback(async () => {
    // Tuyến bán theo chặng: trạng thái và giá ghế tính cho chặng đang chọn
    const { pickup: p, dropoff: q } = leg.current;
    const query = p && q ? `?pickupStopId=${p}&dropoffStopId=${q}` : '';
    const [m, d] = await Promise.all([api<SeatMap>(`/trips/${tripId}/seats${query}`), api<TripDetail>(`/trips/${tripId}`)]);
    segmented.current = !!m.trip.segmented;
    const held = m.seats.filter((s) => s.status === 'HELD_BY_ME').map((s) => s.seatId);
    mineRef.current = new Set(held);
    setMine(held);
    setMap(m);
    setDetail(d);
    if (!held.length) setExpiresAt(null);
    const stops = d.route.stops;
    const cut = d.bookingCutoffMinutes ?? 0;
    const isOpen = (s: Stop) => new Date(addMinutes(d.departAt, s.offsetMinutes - cut)).getTime() > Date.now();
    // Mặc định điểm đón đầu tiên còn hạn đặt; điểm đang chọn mà đã hết hạn thì đổi sang điểm còn hạn
    setPickup((p) => {
      const cur = stops.find((s) => s.id === p);
      return cur && isOpen(cur) ? p : stops.find((s) => s.type !== 'DROPOFF' && isOpen(s))?.id;
    });
    setDropoff((p) => p ?? [...stops].reverse().find((s) => s.type !== 'PICKUP')?.id);
    return m;
  }, [tripId]);

  // Đổi điểm đón/trả trên tuyến bán theo chặng: tải lại sơ đồ cho chặng mới
  useEffect(() => {
    const changed = leg.current.pickup !== pickup || leg.current.dropoff !== dropoff;
    leg.current = { pickup, dropoff };
    if (changed && segmented.current && pickup && dropoff) load().catch(() => undefined);
  }, [pickup, dropoff]);

  // Điểm trả phải sau điểm đón (tuyến có điểm giữa đường)
  useEffect(() => {
    const stops = detail?.route.stops;
    if (!stops || !pickup) return;
    const from = stops.find((s) => s.id === pickup)?.orderNo ?? 0;
    const cur = stops.find((s) => s.id === dropoff);
    if (!cur || cur.orderNo <= from) setDropoff([...stops].reverse().find((s) => s.type !== 'PICKUP' && s.orderNo > from)?.id);
  }, [pickup, detail]);

  // Ghế khách bấm lúc chưa đăng nhập: đăng nhập xong thì tự giữ ghế đó luôn
  const pendingSeat = useRef<number | null>(null);

  // Tải lại sơ đồ khi đổi người dùng (đăng nhập xong thì biết ghế nào mình đang giữ).
  // Giữ ghế chờ SAU khi tải xong: nếu chạy song song, sơ đồ tải về muộn sẽ ghi đè ghế vừa giữ thành "trống".
  useEffect(() => {
    let stale = false;
    load()
      .then((m) => {
        if (stale || !user || pendingSeat.current === null) return;
        const seat = m.seats.find((x) => x.seatId === pendingSeat.current);
        pendingSeat.current = null;
        if (seat?.status === 'AVAILABLE') void toggle(seat);
        else if (seat?.status !== 'HELD_BY_ME' && seat) message.info(`Ghế ${seat.code} vừa có người khác chọn, bạn chọn ghế khác nhé`);
      })
      .catch((e) => message.error(e instanceof ApiError ? e.message : 'Không tải được sơ đồ ghế'));
    return () => {
      stale = true;
    };
  }, [load, user?.id]);

  // Nhận cập nhật trạng thái ghế từ người khác theo thời gian thực
  useEffect(() => {
    const s = io('/seats', { transports: ['websocket'] });
    s.on('connect', () => {
      s.emit('join', { tripId });
      setLive(true);
    });
    s.on('disconnect', () => setLive(false));
    s.on('seats:update', (e: { tripId: number; seatIds: number[]; status: 'HELD' | 'SOLD' | 'AVAILABLE' }) => {
      // Bán theo chặng: ghế bán/trả ở chặng khác chưa chắc ảnh hưởng chặng mình xem, tải lại cho đúng
      if (segmented.current && e.status !== 'HELD') {
        load().catch(() => undefined);
        return;
      }
      setMap(
        (prev) =>
          prev && {
            ...prev,
            seats: prev.seats.map((seat) => {
              if (!e.seatIds.includes(seat.seatId)) return seat;
              if (e.status === 'HELD') return { ...seat, status: mineRef.current.has(seat.seatId) ? 'HELD_BY_ME' : 'HELD' };
              return { ...seat, status: e.status };
            }),
          },
      );
    });
    return () => {
      s.disconnect();
    };
  }, [tripId, load]);

  useEffect(() => {
    if (left === 0 && mine.length) {
      message.warning('Hết thời gian giữ ghế, vui lòng chọn lại');
      load().catch(() => undefined);
    }
  }, [left]);

  const setSeatStatus = (seatId: number, status: SeatStatus) =>
    setMap((prev) => prev && { ...prev, seats: prev.seats.map((s) => (s.seatId === seatId ? { ...s, status } : s)) });

  const toggle = async (seat: Seat) => {
    if (!user) {
      if (seat.status === 'AVAILABLE') pendingSeat.current = seat.seatId;
      requireLogin();
      return;
    }
    if (busy) return;
    if (seat.status === 'AVAILABLE') {
      if (mine.length >= limit) {
        message.info(exactCount ? `Cần chọn đúng ${exactCount} ghế` : `Mỗi lần đặt tối đa ${MAX_SEATS} ghế`);
        return;
      }
      if (seat.femaleOnly) message.info(`Ghế ${seat.code} dành cho nữ – hành khách ngồi ghế này cần khai giới tính Nữ`);
      setBusy(seat.seatId);
      mineRef.current.add(seat.seatId);
      try {
        const r = await api<{ expiresInSeconds: number }>(`/trips/${tripId}/holds`, { method: 'POST', body: { seatIds: [seat.seatId], pickupStopId: pickup, dropoffStopId: dropoff } });
        setMine((m) => [...m, seat.seatId]);
        setSeatStatus(seat.seatId, 'HELD_BY_ME');
        setExpiresAt(Date.now() + r.expiresInSeconds * 1000);
      } catch (e) {
        mineRef.current.delete(seat.seatId);
        message.error(e instanceof ApiError ? e.message : 'Không giữ được ghế');
        load().catch(() => undefined);
      } finally {
        setBusy(null);
      }
    } else if (seat.status === 'HELD_BY_ME') {
      setBusy(seat.seatId);
      try {
        await api(`/trips/${tripId}/holds`, { method: 'DELETE', body: { seatIds: [seat.seatId] } });
        mineRef.current.delete(seat.seatId);
        const rest = mine.filter((id) => id !== seat.seatId);
        setMine(rest);
        setSeatStatus(seat.seatId, 'AVAILABLE');
        if (!rest.length) setExpiresAt(null);
      } catch (e) {
        message.error(e instanceof ApiError ? e.message : 'Không bỏ chọn được ghế');
      } finally {
        setBusy(null);
      }
    }
  };

  if (!map || !detail) {
    return (
      <div className="seat-panel loading">
        <Spin /> Đang tải sơ đồ ghế…
      </div>
    );
  }

  const stops = detail.route.stops;
  const isSeg = !!map.trip.segmented;
  const lastDrop = Math.max(...stops.filter((s) => s.type !== 'PICKUP').map((s) => s.orderNo));
  const pickups = stops.filter((s) => s.type !== 'DROPOFF' && s.orderNo < lastDrop);
  const cutoff = detail.bookingCutoffMinutes ?? 0;
  const fromNo = stops.find((s) => s.id === pickup)?.orderNo ?? 0;
  const dropoffs = stops.filter((s) => s.type !== 'PICKUP' && s.orderNo > fromNo);
  // Đang giữ ghế cho một chặng thì không đổi chặng (ghế đó có thể đã bán ở chặng khác)
  const lockStops = isSeg && mine.length > 0;
  const selected = map.seats.filter((s) => mine.includes(s.seatId));
  const total = selected.reduce((sum, s) => sum + s.price, 0);
  const enough = exactCount ? selected.length === exactCount : selected.length > 0;

  const goNext = () => {
    if (!pickup) {
      message.warning('Đã hết giờ đặt online ở tất cả điểm đón của chuyến này, bạn chọn chuyến khác nhé');
      return;
    }
    if (!enough || !dropoff) {
      message.warning(exactCount ? `Chọn đúng ${exactCount} ghế` : 'Chọn ít nhất 1 ghế, điểm đón và điểm trả');
      return;
    }
    const picked: PickedSeats = {
      tripId,
      seatIds: selected.map((s) => s.seatId),
      seatCodes: selected.map((s) => s.code),
      femaleOnly: selected.map((s) => s.femaleOnly),
      prices: selected.map((s) => s.price),
      pickupStopId: pickup,
      dropoffStopId: dropoff,
      expiresAt: expiresAt ?? Date.now() + map.holdTtlSeconds * 1000,
    };
    if (onContinue) return onContinue(picked);
    try {
      sessionStorage.setItem('dvx_checkout', JSON.stringify(picked));
    } catch {
      /* bỏ qua */
    }
    nav('/dat-ve', { state: picked });
  };

  const stopLabel = (s: Stop) => (
    <div className="stop-opt">
      <b>
        {fmtTime(addMinutes(departAt, s.offsetMinutes))}
        {dayShift(departAt, addMinutes(departAt, s.offsetMinutes)) > 0 && <sup className="plus-day">+{dayShift(departAt, addMinutes(departAt, s.offsetMinutes))} ngày</sup>}
      </b>{' '}
      · {s.name}
      <small>
        {s.address} ·{' '}
        <a href={mapsLink(s)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
          Xem bản đồ
        </a>
      </small>
    </div>
  );
  const prices = [...new Set(map.seats.map((s) => s.price))].sort((a, b) => a - b);

  return (
    <div className="seat-panel">
      <div className="seat-left">
        <div className="seat-legend">
          <span>
            <i className="seat-dot AVAILABLE" /> Còn trống
          </span>
          <span>
            <i className="seat-dot HELD_BY_ME" /> Đang chọn
          </span>
          <span>
            <i className="seat-dot HELD" /> Người khác giữ
          </span>
          <span>
            <i className="seat-dot SOLD" /> Đã bán
          </span>
          <span>
            <i className="seat-dot AVAILABLE female" /> Dành cho nữ
          </span>
          <span className={`live ${live ? 'on' : ''}`}>{live ? '● Cập nhật trực tiếp' : '○ Đang kết nối…'}</span>
        </div>
        {prices.length > 1 && <p className="muted price-note">Giá ghế: {prices.map(money).join(' · ')} (tầng dưới / hàng đầu có phụ thu)</p>}
        <div className="decks">
          {Array.from({ length: map.layout.floors }, (_, i) => i + 1).map((floor) => (
            <div className="deck" key={floor}>
              <div className="deck-title">
                {map.layout.floors > 1 ? (floor === 1 ? 'Tầng dưới' : 'Tầng trên') : 'Sơ đồ ghế'}
                {floor === 1 && <span className="driver" title="Tài xế" />}
              </div>
              <div className="deck-grid" style={{ gridTemplateColumns: `repeat(${map.layout.cols}, var(--seat-w))` }}>
                {map.seats
                  .filter((s) => s.floor === floor)
                  .map((s) => (
                    <Tooltip key={s.seatId} trigger={NO_HOVER ? [] : ['hover']} title={`${s.code} · ${money(s.price)} · ${STATUS_TEXT[s.status]}${s.femaleOnly ? ' · Dành cho nữ' : ''}`}>
                      <button
                        type="button"
                        className={`seat ${s.status} ${sleeper ? 'sleeper' : ''} ${s.femaleOnly ? 'female' : ''} ${busy === s.seatId ? 'busy' : ''}`}
                        style={{ gridRow: s.rowNo, gridColumn: s.colNo }}
                        disabled={s.status === 'SOLD' || s.status === 'HELD' || s.status === 'BLOCKED'}
                        aria-pressed={s.status === 'HELD_BY_ME'}
                        aria-label={`Ghế ${s.code}, ${STATUS_TEXT[s.status]}${s.femaleOnly ? ', dành cho nữ' : ''}`}
                        onClick={() => toggle(s)}
                      >
                        <span className="seat-code">
                          {s.femaleOnly && <WomanOutlined className="seat-icon" />}
                          {s.code}
                        </span>
                        <small className="seat-sub">
                          {s.status === 'SOLD' || s.status === 'BLOCKED'
                            ? 'Đã bán'
                            : s.status === 'HELD'
                              ? 'Đang giữ'
                              : `${Math.round(s.price / 1000)}k`}
                        </small>
                      </button>
                    </Tooltip>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="seat-right">
        {left !== null && selected.length > 0 && (
          <div className={`hold-banner ${left < 60 ? 'urgent' : ''}`}>
            <ClockCircleOutlined /> Ghế được giữ cho bạn trong <b>{mmss(left)}</b>
          </div>
        )}
        {isSeg && (
          <p className="hint seg-hint">
            Chuyến có điểm lên/xuống giữa đường: chọn điểm đón, điểm trả trước, sơ đồ ghế và giá hiện theo chặng đó.
            {lockStops && ' Bỏ chọn ghế nếu muốn đổi điểm đón/trả.'}
          </p>
        )}
        <h4>
          <EnvironmentOutlined /> Điểm đón
        </h4>
        <Radio.Group value={pickup} onChange={(e) => setPickup(e.target.value)} className="stop-list" disabled={lockStops}>
          {pickups.map((s) => {
            const closed = new Date(addMinutes(departAt, s.offsetMinutes - cutoff)).getTime() <= Date.now();
            return (
              <Radio key={s.id} value={s.id} disabled={closed}>
                {stopLabel(s)}
                {closed && <small className="stop-closed">Đã hết giờ đặt online cho điểm này (ngừng bán trước giờ đón {cutoff} phút)</small>}
              </Radio>
            );
          })}
        </Radio.Group>
        <h4>
          <EnvironmentOutlined /> Điểm trả
        </h4>
        <Radio.Group value={dropoff} onChange={(e) => setDropoff(e.target.value)} className="stop-list" disabled={lockStops}>
          {dropoffs.map((s) => (
            <Radio key={s.id} value={s.id}>
              {stopLabel(s)}
            </Radio>
          ))}
        </Radio.Group>

        <div className="seat-summary">
          <div className="row">
            <span>Ghế đã chọn{exactCount ? ` (cần ${exactCount})` : ''}</span>
            <b>{selected.length ? '' : 'Chưa chọn'}</b>
          </div>
          {selected.length > 0 && (
            <div className="seat-picked">
              {selected.map((s) => (
                <span key={s.seatId}>{s.code}</span>
              ))}
            </div>
          )}
          <div className="row total">
            <span>Tạm tính</span>
            <b>{money(total)}</b>
          </div>
          {left !== null && selected.length > 0 && (
            <div className={`hold-timer ${left < 60 ? 'urgent' : ''}`}>
              <ClockCircleOutlined /> Giữ ghế còn <b>{mmss(left)}</b>
            </div>
          )}
          <button className="btn-primary btn-block" disabled={!enough} onClick={goNext}>
            {continueLabel ?? (mode === 'counter' ? 'Nhập thông tin khách' : 'Tiếp tục')}
          </button>
          {!user && <p className="hint">Bấm vào ghế để chọn, hệ thống sẽ yêu cầu đăng nhập.</p>}
        </div>
      </div>
    </div>
  );
}
