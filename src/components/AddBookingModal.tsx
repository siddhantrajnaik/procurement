import { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Check, AlertTriangle, Moon } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { BookableItem, NewBookingInput } from '../types';
import { SHEET_SPRING } from '../lib/motion';
import { ScrollLock } from '../lib/useScrollLock';
import { addDaysISO } from '../lib/format';
import { DAY_MIN, STEP_MIN, fmtMin, toMin, toTime } from '../lib/bookingTime';

interface Props {
  isOpen: boolean;
  item: BookableItem | null;
  date: string;
  /** The hour tapped on the day view, to start the booking there. */
  startHour?: number;
  onClose: () => void;
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const MINUTES = Array.from({ length: 60 / STEP_MIN }, (_, i) => i * STEP_MIN);

const dayName = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

const selectClass =
  'w-full px-2 py-2.5 rounded-lg bg-background border border-[#2A2A2A] text-white text-sm focus:ring-1 focus:ring-violet-500 outline-none';

/** An hour and a quarter-hour, as two small dropdowns. */
function TimePicker({ label, value, onChange }: { label: string; value: number; onChange: (min: number) => void }) {
  const h = Math.floor(value / 60);
  const m = value % 60;
  return (
    <div>
      <span className="block text-xs font-bold text-gray-300 mb-1">{label}</span>
      <div className="grid grid-cols-[1fr_auto] gap-1.5">
        <select aria-label={`${label} hour`} value={h} onChange={(e) => onChange(Number(e.target.value) * 60 + m)} className={selectClass}>
          {HOURS.map((x) => <option key={x} value={x}>{fmtMin(x * 60)}</option>)}
        </select>
        <select aria-label={`${label} minutes`} value={m} onChange={(e) => onChange(h * 60 + Number(e.target.value))} className={`${selectClass} w-[4.5rem]`}>
          {MINUTES.map((x) => <option key={x} value={x}>:{String(x).padStart(2, '0')}</option>)}
        </select>
      </div>
    </div>
  );
}

export const AddBookingModal: React.FC<Props> = ({ isOpen, item, date, startHour, onClose }) => {
  const { createBooking, bookings } = useApp();

  const [start, setStart] = useState(9 * 60);
  const [end, setEnd] = useState(10 * 60);
  const [overnight, setOvernight] = useState(false);
  const [purpose, setPurpose] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const s = (startHour ?? 9) * 60;
    setStart(s);
    setEnd(Math.min(s + 60, DAY_MIN - STEP_MIN));
    setOvernight(false);
    setPurpose('');
  }, [isOpen, startHour]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const nextDay = addDaysISO(date, 1);

  // What gets saved: one part, or for overnight tonight until midnight plus tomorrow from midnight.
  const parts = useMemo<NewBookingInput[]>(() => {
    if (!item) return [];
    const p = purpose.trim();
    if (!overnight) return [{ itemId: item.id, date, startTime: toTime(start), endTime: toTime(end), purpose: p }];
    const list: NewBookingInput[] = [{ itemId: item.id, date, startTime: toTime(start), endTime: toTime(DAY_MIN), purpose: p }];
    if (end > 0) list.push({ itemId: item.id, date: nextDay, startTime: toTime(0), endTime: toTime(end), purpose: p });
    return list;
  }, [item, date, nextDay, start, end, overnight, purpose]);

  // Overnight ends the next morning, at or before the start time (at most 24 hours).
  const valid = overnight ? end <= start : end > start;

  const conflict = useMemo(
    () =>
      parts.some((p) =>
        bookings.some(
          (b) =>
            b.itemId === p.itemId &&
            b.date === p.date &&
            b.status === 'confirmed' &&
            toMin(b.startTime) < toMin(p.endTime) &&
            toMin(b.endTime) > toMin(p.startTime)
        )
      ),
    [bookings, parts]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item || !valid || conflict || !parts.length) return;
    setSubmitting(true);
    try {
      const ok = await createBooking(parts.length === 1 ? parts[0] : parts);
      // Stay open on failure — the slot may have been taken in the meantime,
      // and closing would look like the booking succeeded.
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const setStartKeepingOrder = (s: number) => {
    setStart(s);
    if (!overnight && end <= s) setEnd(Math.min(s + 60, DAY_MIN - STEP_MIN));
  };

  const toggleOvernight = (on: boolean) => {
    setOvernight(on);
    if (on && end > start) setEnd(Math.min(9 * 60, start)); // a sensible morning end
    if (!on && end <= start) setEnd(Math.min(start + 60, DAY_MIN - STEP_MIN));
  };

  const summary = overnight
    ? `${dayName(date)} ${fmtMin(start)} → ${dayName(nextDay)} ${fmtMin(end)}`
    : `${fmtMin(start)} – ${fmtMin(end)}`;

  return (
    <AnimatePresence>
      {isOpen && item && (
        <motion.div
          key="add-booking"
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <ScrollLock />
          {/* Dim on its own layer, entry in CSS — see PurchaseThreadModal. */}
          <motion.div
            className="absolute inset-0 bg-black/50 backdrop-blur-xs animate-overlay"
            exit={{ opacity: 0 }}
          />
          <motion.div
            exit={{ y: '100%' }}
            transition={SHEET_SPRING}
            className="animate-sheet-solid relative w-full max-w-sm bg-[#1E1E1E] rounded-t-3xl sm:rounded-xl shadow-2xl border border-[#2A2A2A] overflow-hidden"
          >
          <div className="flex items-center justify-between px-6 py-4 border-b border-[#2A2A2A]">
            <div>
              <h3 className="font-bold text-white text-sm">Book Slot</h3>
              <p className="text-[11px] text-gray-400 mt-0.5">
                {item.name} · {dayName(date)}
              </p>
            </div>
            <button onClick={onClose} className="p-1.5 rounded-full text-gray-500 hover:text-white hover:bg-[#2A2A2A]">
              <X className="w-5 h-5" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <TimePicker label="Start" value={start} onChange={setStartKeepingOrder} />
              <TimePicker label={overnight ? 'Ends next day' : 'End'} value={end} onChange={setEnd} />
            </div>

            <label className="flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={overnight}
                onChange={(e) => toggleOvernight(e.target.checked)}
                className="w-4 h-4 accent-violet-500"
              />
              <Moon className="w-4 h-4 text-violet-300 shrink-0" />
              <span className="text-xs text-gray-300">
                Overnight
                <span className="block text-[11px] text-gray-500">Runs past midnight and ends the next morning.</span>
              </span>
            </label>

            {!valid && (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-200 text-xs font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {overnight ? 'An overnight booking ends the next morning, before it started.' : 'End time must be after the start. Running past midnight? Tick Overnight.'}
              </div>
            )}

            {valid && conflict && (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-300 text-xs font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                This slot overlaps with an existing booking.
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-gray-300 mb-1">Purpose</label>
              <input
                type="text"
                placeholder="What will you use it for?"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                className="w-full px-4 py-2.5 rounded-lg bg-background border border-[#2A2A2A] text-white text-xs focus:ring-1 focus:ring-violet-500 outline-none placeholder:text-gray-600"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || !valid || conflict}
              className="w-full py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold text-sm rounded-lg transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              <Check className="w-4 h-4" />
              {submitting ? 'Booking…' : `Book ${summary}`}
            </button>
          </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
