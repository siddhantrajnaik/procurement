import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Moon, Plus, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { BookableItem } from '../types';
import { avatarClasses } from '../lib/accent';
import { addDaysISO, initialOf, todayISO } from '../lib/format';
import { AddBookingModal } from './AddBookingModal';
import { ConfirmModal } from './ConfirmModal';
import { DAY_MIN, fmtMin, fmtTime, overnightPartner, toMin } from '../lib/bookingTime';

const ROW = 52; // px per hour
const EARLY = 6; // the grid starts at 6 AM; the small hours open on a tap, or by themselves when something is booked then

function formatDate(dateStr: string): string {
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

interface Props {
  item: BookableItem;
  onBack: () => void;
}

export const BookingDayView: React.FC<Props> = ({ item, onBack }) => {
  const { bookings, cancelBooking } = useApp();
  const { currentUser } = useAuth();
  const [date, setDate] = useState(todayISO());
  const [isBookOpen, setIsBookOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [tappedHour, setTappedHour] = useState<number | undefined>(undefined);
  const [showEarly, setShowEarly] = useState(false);

  const dayBookings = useMemo(
    () =>
      bookings
        .filter((b) => b.itemId === item.id && b.date === date && b.status === 'confirmed')
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [bookings, item.id, date]
  );

  const isToday = date === todayISO();
  const now = new Date();
  const currentHour = now.getHours();
  const nowMin = currentHour * 60 + now.getMinutes();

  const early = showEarly || dayBookings.some((b) => toMin(b.startTime) < EARLY * 60);
  const first = early ? 0 : EARLY; // first hour on the grid
  const hours = Array.from({ length: 24 - first }, (_, i) => first + i);
  const y = (min: number) => ((min - first * 60) / 60) * ROW;

  const openAt = (h?: number) => { setTappedHour(h); setIsBookOpen(true); };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#2A2A2A] flex items-center justify-between shrink-0">
        <button
          onClick={onBack}
          className="flex items-center gap-1.5 text-sm font-semibold text-gray-400 hover:text-white transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
          Back
        </button>
        <div className="text-center">
          <h3 className="font-bold text-white text-sm">{item.name}</h3>
          {item.description && (
            <p className="text-[10px] text-gray-500">{item.description}</p>
          )}
        </div>
        <button
          onClick={() => openAt(undefined)}
          className="flex items-center gap-1 px-3 py-1.5 bg-violet-600 text-white rounded-md hover:bg-violet-700 transition-colors font-medium text-xs"
        >
          <Plus className="w-3.5 h-3.5" />
          Book
        </button>
      </div>

      {/* Date nav */}
      <div className="px-4 py-3 flex items-center justify-between border-b border-[#2A2A2A] shrink-0">
        <button
          onClick={() => setDate(addDaysISO(date, -1))}
          className="p-1.5 rounded-lg hover:bg-[#2A2A2A] text-gray-400 hover:text-white transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <div className="text-center">
          <p className="text-sm font-bold text-white">{formatDate(date)}</p>
          {isToday && (
            <span className="text-[10px] font-bold text-violet-400">Today</span>
          )}
        </div>
        <button
          onClick={() => setDate(addDaysISO(date, 1))}
          className="p-1.5 rounded-lg hover:bg-[#2A2A2A] text-gray-400 hover:text-white transition-colors"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Today button */}
      {!isToday && (
        <div className="px-4 pt-2 shrink-0">
          <button
            onClick={() => setDate(todayISO())}
            className="text-xs text-violet-400 hover:text-violet-300 font-semibold"
          >
            Jump to today
          </button>
        </div>
      )}

      {/* Time grid: hour rows to tap, bookings laid over them to the minute */}
      <div className="flex-1 overflow-y-auto px-4 py-2">
        {!early && (
          <button type="button" onClick={() => setShowEarly(true)}
            className="w-full mb-1 py-1.5 rounded-lg text-[11px] font-semibold text-violet-300 hover:bg-violet-500/10">
            Show 12 AM – 6 AM
          </button>
        )}
        <div className="relative" style={{ height: hours.length * ROW }}>
          {hours.map((h) => {
            const isPast = isToday && (h + 1) * 60 <= nowMin;
            const taken = dayBookings.some((b) => toMin(b.startTime) < (h + 1) * 60 && toMin(b.endTime) > h * 60);
            return (
              <div key={h} className={`absolute inset-x-0 flex border-b border-[#1a1a1a] ${isPast ? 'opacity-40' : ''}`} style={{ top: (h - first) * ROW, height: ROW }}>
                <div className="w-16 shrink-0 pr-2 pt-1 text-right">
                  <span className="text-[10px] font-mono text-gray-500">{fmtMin(h * 60)}</span>
                </div>
                {!taken && !isPast && (
                  <button type="button" aria-label={`Book from ${fmtMin(h * 60)}`} onClick={() => openAt(h)}
                    className="flex-1 hover:bg-violet-500/5 rounded cursor-pointer transition-colors" />
                )}
              </div>
            );
          })}

          {dayBookings.map((booking) => {
            const s0 = toMin(booking.startTime);
            const e0 = toMin(booking.endTime);
            const mine = booking.bookedBy?.id === currentUser?.id;
            const fromYesterday = s0 === 0 && !!overnightPartner(booking, bookings, addDaysISO);
            const intoTomorrow = e0 >= DAY_MIN && !!overnightPartner(booking, bookings, addDaysISO);
            const short = e0 - s0 < 45;
            return (
              <div
                key={booking.id}
                className={`absolute left-16 right-0 rounded-lg px-3 ${short ? 'py-0.5' : 'py-2'} z-10 border overflow-hidden group ${mine ? 'cursor-pointer' : ''}`}
                style={{
                  top: y(s0),
                  height: Math.max(20, ((e0 - s0) / 60) * ROW - 2),
                  backgroundColor: item.color + '20',
                  borderColor: item.color + '40',
                }}
                onClick={() => { if (mine) setCancelTarget(booking.id); }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-1.5">
                    {booking.bookedBy && (
                      <div className={`w-5 h-5 rounded-full flex items-center justify-center text-[9px] font-bold shrink-0 ${avatarClasses(booking.bookedBy.accent)}`}>
                        {initialOf(booking.bookedBy.name, booking.bookedBy.handle)}
                      </div>
                    )}
                    <span className="text-xs font-bold text-white truncate">{booking.bookedBy?.name ?? 'Unknown'}</span>
                    {(fromYesterday || intoTomorrow) && <Moon className="w-3 h-3 text-violet-300 shrink-0" aria-label="Overnight" />}
                  </div>
                  <span className="text-[9px] font-mono text-gray-500 shrink-0 mt-0.5">
                    {fromYesterday ? 'from last night' : fmtTime(booking.startTime)}–{intoTomorrow ? 'next morning' : fmtTime(booking.endTime)}
                  </span>
                </div>
                {booking.purpose && !short && (
                  <p className="text-[10px] text-gray-400 mt-0.5 truncate">{booking.purpose}</p>
                )}
                {mine && (
                  <button
                    onClick={(e) => { e.stopPropagation(); setCancelTarget(booking.id); }}
                    aria-label="Cancel booking"
                    className="absolute top-1 right-1 p-0.5 rounded-full bg-black/40 text-gray-300 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}

          {/* Current time indicator */}
          {isToday && nowMin >= first * 60 && (
            <div className="absolute left-16 right-0 h-0.5 bg-red-500 z-20 pointer-events-none" style={{ top: y(nowMin) }}>
              <div className="absolute -left-1.5 -top-1 w-3 h-3 rounded-full bg-red-500" />
            </div>
          )}
        </div>
      </div>

      <AddBookingModal
        isOpen={isBookOpen}
        item={item}
        date={date}
        startHour={tappedHour}
        onClose={() => setIsBookOpen(false)}
      />

      <ConfirmModal
        open={cancelTarget !== null}
        title="Cancel Booking"
        message={cancelTarget && (() => { const b = bookings.find((x) => x.id === cancelTarget); return b && overnightPartner(b, bookings, addDaysISO); })()
          ? "Cancel this overnight booking? Both parts, before and after midnight, will be cancelled."
          : "Are you sure you want to cancel this booking?"}
        confirmLabel="Cancel Booking"
        busyLabel="Cancelling…"
        onConfirm={async () => {
          if (cancelTarget) {
            const b = bookings.find((x) => x.id === cancelTarget);
            const partner = b && overnightPartner(b, bookings, addDaysISO);
            await cancelBooking(cancelTarget);
            if (partner) await cancelBooking(partner.id);
          }
          setCancelTarget(null);
        }}
        onCancel={() => setCancelTarget(null)}
      />
    </div>
  );
};
