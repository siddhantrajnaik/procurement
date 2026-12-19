import { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useUI } from '../context/UIContext';
import { avatarClasses } from '../lib/accent';
import { formatRupees, initialOf, roleLabel, todayISO } from '../lib/format';
import { User } from '../types';
import { UserCheck, Store, Search, List, Sparkles, Wrench, CalendarClock, Cake, NotebookPen, Bell, BellOff, Volume2, VolumeX, UserRound, Speech, MicOff } from 'lucide-react';
import * as api from '../lib/api';
import { VendorsView } from './VendorsView';
import { WallNoticePanel } from './WallNoticePanel';
import { AddMemberPanel } from './AddMemberPanel';
import { WallSongsPanel } from './WallSongsPanel';
import { useReadOnly } from '../lib/useReadOnly';
import { LostFoundView } from './LostFoundView';
import { ListsView } from './ListsView';
import { MuhuratView } from './MuhuratView';
import { EquipmentView } from './EquipmentView';
import { BookingView } from './BookingView';
import { QuickLinksView } from './QuickLinksView';
import { NotebookView } from './NotebookView';
import { SampleInventoryView } from './SampleInventoryView';
import { GuestLogView } from './GuestLogView';
import { ScrollLock } from '../lib/useScrollLock';
import { isNotificationSupported, isNotificationEnabled, requestNotificationPermission, disableNotifications } from '../lib/notify';
import { needsHomeScreenFirst, subscribePush, unsubscribePush } from '../lib/push';
import { isSoundEnabled, setSoundEnabled, playSound } from '../lib/sound';
import { isAssistantVoiceOn, setAssistantVoiceOn } from '../lib/assistantVoice';
import { Link } from 'lucide-react';

/** Full-page views reachable from the profile menu. Each takes only `onBack`. */
const SUB_VIEWS = {
  vendors: VendorsView,
  lostFound: LostFoundView,
  lists: ListsView,
  muhurat: MuhuratView,
  quickLinks: QuickLinksView,
  notebook: NotebookView,
  equipment: EquipmentView,
  bookings: BookingView,
  samples: SampleInventoryView,
  guestLog: GuestLogView,
} satisfies Record<string, React.FC<{ onBack: () => void }>>;

type SubView = keyof typeof SUB_VIEWS;

/** True while the MB Bookings app (?app=bookings) should show the booking screen; cleared when the person goes Back. */
let bookingsAppHome = typeof window !== 'undefined' && (/\/book\/(index\.html)?$/.test(window.location.pathname) || new URLSearchParams(window.location.search).get('app') === 'bookings');

export const ProfileView: React.FC = () => {
  const { purchases, inventoryItems, vendors, lostFoundItems, labLists, equipment, bookableItems, bookings } = useApp();
  const { currentUser, allUsers, login, verifyUserPin, patchUser } = useAuth();
  const readOnly = useReadOnly();
  const { showToast, pendingProfileView, setPendingProfileView } = useUI();
  const [pendingAdmin, setPendingAdmin] = useState<User | null>(null);
  const [pin, setPin] = useState('');
  const [isChecking, setIsChecking] = useState(false);
  // In the MB Bookings app the booking screen is home. It survives the profile being rebuilt while the app loads,
  // and stays until the person presses Back themselves.
  const [activeView, setActiveView] = useState<SubView | null>(() => (bookingsAppHome ? 'bookings' : null));
  const [editingBirthday, setEditingBirthday] = useState(false);
  const [birthdayInput, setBirthdayInput] = useState('');
  const [savingBirthday, setSavingBirthday] = useState(false);
  const [notifOn, setNotifOn] = useState(isNotificationEnabled);
  const [soundOn, setSoundOn] = useState(isSoundEnabled);
  const [voiceOn, setVoiceOn] = useState(isAssistantVoiceOn);

  useEffect(() => {
    if (pendingProfileView && pendingProfileView in SUB_VIEWS) {
      setActiveView(pendingProfileView as SubView);
      setPendingProfileView(null);
    }
  }, [pendingProfileView, setPendingProfileView]);

  const activeCount = purchases.filter(
    (p) => p.status !== 'delivered' && p.status !== 'closed'
  ).length;
  const quotesCount = purchases.filter(
    (p) => p.status === 'waiting' || p.status === 'quotes'
  ).length;
  const orderedCount = purchases.filter(
    (p) => p.status === 'ordered' || p.status === 'transit' || p.status === 'partial'
  ).length;
  const totalSpend = purchases.reduce((acc, p) => {
    const aq = p.quotations.find((q) => q.isApproved);
    return acc + (aq ? aq.price : 0);
  }, 0);
  const lowStockCount = inventoryItems.filter(
    (i) => i.lowStockThreshold != null && i.quantity <= i.lowStockThreshold
  ).length;

  const upcomingBirthdays = allUsers
    .filter((u) => !u.leftAt)
    .filter((u) => u.birthday)
    .map((u) => {
      const today = new Date();
      const [, mm, dd] = u.birthday!.split('-').map(Number);
      const next = new Date(today.getFullYear(), mm - 1, dd);
      if (next < new Date(today.getFullYear(), today.getMonth(), today.getDate())) {
        next.setFullYear(today.getFullYear() + 1);
      }
      const daysAway = Math.round((next.getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86400000);
      return { user: u, daysAway, date: next };
    })
    .filter((b) => b.daysAway <= 30)
    .sort((a, b) => a.daysAway - b.daysAway);

  useEffect(() => {
    if (!pendingAdmin) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingAdmin(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pendingAdmin]);

  const handleSaveBirthday = async () => {
    if (!birthdayInput || savingBirthday) return;
    setSavingBirthday(true);
    try {
      await api.updateBirthday(currentUser!.id, birthdayInput);
      patchUser(currentUser!.id, { birthday: birthdayInput });
      showToast('Birthday saved!', 'success');
      setEditingBirthday(false);
    } catch {
      showToast('Could not save birthday.', 'error');
    } finally {
      setSavingBirthday(false);
    }
  };

  if (!currentUser) return null;

  if (activeView) {
    const SubViewComponent = SUB_VIEWS[activeView];
    return <SubViewComponent onBack={() => { bookingsAppHome = false; setActiveView(null); }} />;
  }

  return (
    <div className="flex-1 flex flex-col pb-28 pt-4 max-w-md mx-auto w-full px-4 space-y-4">
      {/* Current user card */}
      <div className="bg-[#1E1E1E] p-5 rounded-xl border border-[#2A2A2A] space-y-4">
        <div className="flex items-center gap-3">
          <div
            className={`w-14 h-14 rounded-full flex items-center justify-center font-bold text-xl ${avatarClasses(currentUser.accent)}`}
          >
            {initialOf(currentUser.name, currentUser.handle)}
          </div>
          <div>
            <h2 className="font-extrabold text-white text-lg tracking-tight">
              {currentUser.name}
            </h2>
            <p className="text-xs text-gray-400">
              {currentUser.handle}
              {currentUser.email ? ` · ${currentUser.email}` : ''}
            </p>
            <span className="inline-block mt-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-primary/10 text-primary border border-primary/20 capitalize">
              {roleLabel(currentUser.role, currentUser.handle)}
            </span>
          </div>
        </div>


        {/* Birthday */}
        {editingBirthday ? (
          <div className="p-3 rounded-lg bg-background border border-[#2A2A2A] space-y-2">
            <label className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Your Birthday</label>
            <div className="flex gap-2">
              <input
                type="date"
                value={birthdayInput}
                onChange={(e) => setBirthdayInput(e.target.value)}
                className="flex-1 px-3 py-2 rounded-lg bg-[#1E1E1E] border border-[#2A2A2A] text-white text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                autoFocus
              />
              <button
                onClick={handleSaveBirthday}
                disabled={!birthdayInput || savingBirthday}
                className="px-3 py-2 bg-primary text-white text-xs font-bold rounded-lg disabled:opacity-40"
              >
                {savingBirthday ? '...' : 'Save'}
              </button>
              <button
                onClick={() => setEditingBirthday(false)}
                className="px-3 py-2 bg-[#2A2A2A] text-gray-300 text-xs font-bold rounded-lg"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          // Birthday keeps the label; the toggles collapse to icons, where
          // the icon swap plus colour already carries the on/off state.
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setBirthdayInput(currentUser.birthday ?? '');
                setEditingBirthday(true);
              }}
              className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-background border border-[#2A2A2A] text-xs text-gray-300 flex items-center gap-1.5 hover:border-pink-500/30 transition-colors"
            >
              <Cake className="w-3.5 h-3.5 text-pink-400 shrink-0" />
              <span className="font-medium truncate">
                {currentUser.birthday
                  ? new Date(currentUser.birthday + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'long' })
                  : 'Add your birthday'}
              </span>
              <span className="text-[10px] text-gray-500 ml-auto shrink-0">
                {currentUser.birthday ? 'Edit' : 'Set'}
              </span>
            </button>

            {(isNotificationSupported() || needsHomeScreenFirst()) && (
              <button
                onClick={async () => {
                  if (notifOn) {
                    disableNotifications();
                    setNotifOn(false);
                    void unsubscribePush().catch(() => { /* already gone */ });
                    showToast('Notifications off.', 'info');
                  } else {
                    if (needsHomeScreenFirst()) {
                      showToast('On iPhone: tap Share, then Add to Home Screen. Open MB Lab from that icon and turn this on there.', 'info');
                      return;
                    }
                    const granted = await requestNotificationPermission();
                    if (!granted) {
                      showToast('Notifications are blocked for this site. Allow them in your browser settings, then try again.', 'error');
                      return;
                    }
                    setNotifOn(true);
                    // Real pushes too, so order updates and booking reminders arrive with the app closed.
                    try {
                      const ok = await subscribePush(currentUser.id);
                      showToast(ok ? 'Notifications on. You will get order updates and booking reminders, even with the app closed.' : 'Notifications on while the app is open.', 'success');
                    } catch {
                      showToast('Notifications on while the app is open. Could not set up phone alerts, try again later.', 'info');
                    }
                  }
                }}
                aria-pressed={notifOn}
                title={notifOn ? 'Notifications on' : 'Notifications off'}
                aria-label={notifOn ? 'Turn notifications off' : 'Turn notifications on'}
                className={`shrink-0 w-9 h-9 rounded-lg border flex items-center justify-center transition-colors ${
                  notifOn
                    ? 'bg-blue-500/10 border-blue-500/25 text-blue-400 hover:bg-blue-500/20'
                    : 'bg-background border-[#2A2A2A] text-gray-500 hover:border-gray-500'
                }`}
              >
                {notifOn ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
              </button>
            )}

            <button
              onClick={() => {
                const next = !soundOn;
                setSoundEnabled(next);
                setSoundOn(next);
                // Preview the tone so the choice is audible, not just visual.
                if (next) playSound('success');
              }}
              aria-pressed={soundOn}
              title={soundOn ? 'Sound on' : 'Sound off'}
              aria-label={soundOn ? 'Turn sound off' : 'Turn sound on'}
              className={`shrink-0 w-9 h-9 rounded-lg border flex items-center justify-center transition-colors ${
                soundOn
                  ? 'bg-amber-500/10 border-amber-500/25 text-amber-400 hover:bg-amber-500/20'
                  : 'bg-background border-[#2A2A2A] text-gray-500 hover:border-gray-500'
              }`}
            >
              {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>

            <button
              onClick={() => {
                const next = !voiceOn;
                setAssistantVoiceOn(next);
                setVoiceOn(next);
                showToast(next ? 'The assistant will read its replies aloud.' : 'The assistant will reply silently.', 'info');
              }}
              aria-pressed={voiceOn}
              title={voiceOn ? 'Assistant voice on' : 'Assistant voice off'}
              aria-label={voiceOn ? 'Turn assistant voice off' : 'Turn assistant voice on'}
              className={`shrink-0 w-9 h-9 rounded-lg border flex items-center justify-center transition-colors ${
                voiceOn
                  ? 'bg-primary/10 border-primary/25 text-primary hover:bg-primary/20'
                  : 'bg-background border-[#2A2A2A] text-gray-500 hover:border-gray-500'
              }`}
            >
              {voiceOn ? <Speech className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
            </button>
          </div>
        )}
      </div>

      {/* A line for the lab's wall screen */}
      {/* Only Siddhant adds new lab members (new PhD students and postdocs) */}
      {currentUser.handle === 'siddhant' && <AddMemberPanel />}

      <WallNoticePanel readOnly={readOnly} />

      {/* Only Siddhant picks the wall screen's song of the day */}
      {currentUser.handle === 'siddhant' && <WallSongsPanel />}

      {/* Upcoming Birthdays */}
      {upcomingBirthdays.length > 0 && (
        <div className="bg-[#1E1E1E] p-4 rounded-xl border border-pink-500/20 space-y-3">
          <h3 className="text-[10px] font-bold uppercase tracking-wider text-pink-400 flex items-center gap-1.5">
            <Cake className="w-3.5 h-3.5" />
            Upcoming Birthdays
          </h3>
          <div className="space-y-2">
            {upcomingBirthdays.map((b) => (
              <div key={b.user.id} className="flex items-center gap-2.5 p-2 rounded-lg bg-background border border-[#2A2A2A]">
                <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs ${avatarClasses(b.user.accent)}`}>
                  {initialOf(b.user.name, b.user.handle)}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-white truncate">{b.user.name}</p>
                  <p className="text-[10px] text-gray-500">
                    {b.date.toLocaleDateString('en-IN', { day: 'numeric', month: 'long' })}
                  </p>
                </div>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                  b.daysAway === 0
                    ? 'bg-pink-500/20 text-pink-300 border border-pink-500/30'
                    : b.daysAway <= 7
                    ? 'bg-amber-500/10 text-amber-300 border border-amber-500/20'
                    : 'bg-[#2A2A2A] text-gray-400 border border-[#333]'
                }`}>
                  {b.daysAway === 0 ? 'Today!' : b.daysAway === 1 ? 'Tomorrow' : `${b.daysAway}d`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 gap-2.5">
        <div className="bg-[#1E1E1E] p-3.5 rounded-xl border border-[#2A2A2A] space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
            Active Requests
          </p>
          <p className="text-xl font-extrabold text-white">{activeCount}</p>
        </div>
        <div className="bg-[#1E1E1E] p-3.5 rounded-xl border border-[#2A2A2A] space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-purple-400">
            Waiting Quotes
          </p>
          <p className="text-xl font-extrabold text-purple-300">{quotesCount}</p>
        </div>
        <div className="bg-[#1E1E1E] p-3.5 rounded-xl border border-[#2A2A2A] space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-blue-400">
            In Pipeline
          </p>
          <p className="text-xl font-extrabold text-blue-300">{orderedCount}</p>
        </div>
        <div className="bg-[#1E1E1E] p-3.5 rounded-xl border border-[#2A2A2A] space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
            Approved POs
          </p>
          <p className="text-base font-extrabold text-emerald-300">
            {formatRupees(totalSpend)}
          </p>
        </div>
        <div className="bg-[#1E1E1E] p-3.5 rounded-xl border border-[#2A2A2A] space-y-1 col-span-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
            Inventory
          </p>
          <div className="flex items-baseline gap-3">
            <span className="text-xl font-extrabold text-white">{inventoryItems.length} items</span>
            {lowStockCount > 0 && (
              <span className="text-xs font-bold text-amber-300">
                {lowStockCount} low stock
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Vendor directory */}
      <button
        onClick={() => setActiveView('vendors')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center group-hover:bg-primary/20 transition-colors">
          <Store className="w-5 h-5 text-primary" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Vendor Directory</h3>
          <p className="text-[11px] text-gray-400">
            {vendors.length} vendor{vendors.length !== 1 ? 's' : ''} registered
          </p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      {/* Equipment */}
      <button
        onClick={() => setActiveView('equipment')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center group-hover:bg-cyan-500/20 transition-colors">
          <Wrench className="w-5 h-5 text-cyan-400" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Lab Equipment</h3>
          <p className="text-[11px] text-gray-400">
            {equipment.length} instrument{equipment.length !== 1 ? 's' : ''} · {equipment.filter((e) => e.status === 'down').length} down
          </p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      <button
        onClick={() => setActiveView('guestLog')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-blue-500/10 border border-blue-500/20 flex items-center justify-center group-hover:bg-blue-500/20 transition-colors">
          <UserRound className="w-5 h-5 text-blue-400" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Visitor Log</h3>
          <p className="text-[11px] text-gray-400">Instrument use and borrowed items</p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>


      {/* Bookings */}
      <button
        onClick={() => setActiveView('bookings')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-violet-500/10 border border-violet-500/20 flex items-center justify-center group-hover:bg-violet-500/20 transition-colors">
          <CalendarClock className="w-5 h-5 text-violet-400" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Bookings</h3>
          <p className="text-[11px] text-gray-400">
            {bookableItems.length} item{bookableItems.length !== 1 ? 's' : ''} · {bookings.filter((b) => b.date >= todayISO() && b.status === 'confirmed').length} upcoming
          </p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      {/* Lost & Found */}
      <button
        onClick={() => setActiveView('lostFound')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-red-500/10 border border-red-500/20 flex items-center justify-center group-hover:bg-red-500/20 transition-colors">
          <Search className="w-5 h-5 text-red-400" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Lost & Found</h3>
          <p className="text-[11px] text-gray-400">
            {lostFoundItems.filter((i) => i.status === 'open').length} item{lostFoundItems.filter((i) => i.status === 'open').length !== 1 ? 's' : ''} reported lost
          </p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      {/* Lists */}
      <button
        onClick={() => setActiveView('lists')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-blue-500/10 border border-blue-500/20 flex items-center justify-center group-hover:bg-blue-500/20 transition-colors">
          <List className="w-5 h-5 text-blue-400" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Lists</h3>
          <p className="text-[11px] text-gray-400">
            {labLists.length} list{labLists.length !== 1 ? 's' : ''}
          </p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      {/* Shubh Muhurat */}
      <button
        onClick={() => setActiveView('muhurat')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center group-hover:bg-amber-500/20 transition-colors">
          <Sparkles className="w-5 h-5 text-amber-400" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Shubh Muhurat</h3>
          <p className="text-[11px] text-gray-400">Check auspicious timing</p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      {/* SidLab Tools */}
      <a
        href="https://siddhantrajnaik.github.io/SidLab-Tools/"
        target="_blank"
        rel="noopener noreferrer"
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-sky-500/10 border border-sky-500/20 flex items-center justify-center group-hover:bg-sky-500/20 transition-colors">
          <span className="material-symbols-outlined text-sky-400 text-[20px]">science</span>
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">SidLab Tools</h3>
          <p className="text-[11px] text-gray-400">Scientific tools & calculators</p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          open_in_new
        </span>
      </a>

      {/* Lab Notebook */}
      <button
        onClick={() => setActiveView('notebook')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center group-hover:bg-emerald-500/20 transition-colors">
          <NotebookPen className="w-5 h-5 text-emerald-400" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Lab Notebook</h3>
          <p className="text-[11px] text-gray-400">Your private notes &amp; protocols</p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      {/* Sample Inventory */}
      <button
        onClick={() => setActiveView('samples')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-teal-500/10 border border-teal-500/20 flex items-center justify-center group-hover:bg-teal-500/20 transition-colors">
          <span className="material-symbols-outlined text-teal-400 text-[20px]">science</span>
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Sample Inventory</h3>
          <p className="text-[11px] text-gray-400">Track boxes, tubes & storage</p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      {/* Quick Links */}
      <button
        onClick={() => setActiveView('quickLinks')}
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center group-hover:bg-indigo-500/20 transition-colors">
          <Link className="w-5 h-5 text-indigo-400" />
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Quick Links</h3>
          <p className="text-[11px] text-gray-400">IITD portals & useful links</p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          chevron_right
        </span>
      </button>

      {/* Lab Data: the lab's own data server (files and results), opened in a new tab */}
      <a
        href="https://web.iitd.ac.in/~blz258027/mblab/"
        target="_blank"
        rel="noopener noreferrer"
        className="w-full bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] hover:border-primary/40 transition-colors flex items-center gap-3 group"
      >
        <div className="w-10 h-10 rounded-lg bg-sky-500/10 border border-sky-500/20 flex items-center justify-center group-hover:bg-sky-500/20 transition-colors">
          <span className="material-symbols-outlined text-sky-400 text-[20px]">database</span>
        </div>
        <div className="flex-1 text-left">
          <h3 className="font-bold text-white text-sm">Lab Data</h3>
          <p className="text-[11px] text-gray-400">The lab's data server: files, results and shared storage</p>
        </div>
        <span className="material-symbols-outlined text-gray-500 text-[20px] group-hover:text-gray-300 transition-colors">
          open_in_new
        </span>
      </a>

      {/* User switcher */}
      <div className="bg-[#1E1E1E] p-4 rounded-xl border border-[#2A2A2A] space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-300 text-xs uppercase tracking-wider">
            Switch Persona
          </h3>
          <span className="text-[10px] text-gray-500">Click to switch</span>
        </div>

        <div className="space-y-1.5">
          {/* The PI is not a persona to switch into. She reaches her own shell by
              her own link, and that shell has no navigation — anyone who tapped
              her here would land on a read-only dashboard whose only control is
              sign out. The login screen already excludes her for the same
              reason; this list was the half I missed. */}
          {allUsers.filter((u) => u.role !== 'pi' && !u.leftAt).map((u) => {
            const isAdmin = u.role === 'pi' || u.role === 'procurement_incharge';
            const handleClick = () => {
              if (u.id === currentUser.id) return;
              if (isAdmin) {
                setPendingAdmin(u);
                setPin('');
              } else {
                login(u.id);
              }
            };
            return (
            <button
              key={u.id}
              onClick={handleClick}
              className={`w-full text-left p-2.5 rounded-lg flex items-center justify-between text-xs transition-colors ${
                u.id === currentUser.id
                  ? 'bg-primary text-white font-semibold'
                  : 'bg-background hover:bg-[#2A2A2A] text-gray-300 border border-[#2A2A2A]'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs ${
                    u.id === currentUser.id
                      ? 'bg-white/20 text-white'
                      : avatarClasses(u.accent)
                  }`}
                >
                  {initialOf(u.name, u.handle)}
                </div>
                <div>
                  <p className="font-bold">{u.name}</p>
                  <p
                    className={`text-[10px] capitalize ${
                      u.id === currentUser.id ? 'text-orange-100' : 'text-gray-500'
                    }`}
                  >
                    {roleLabel(u.role, u.handle)}
                  </p>
                </div>
              </div>
              {u.id === currentUser.id && <UserCheck className="w-4 h-4 text-white" />}
              {u.id !== currentUser.id && isAdmin && (
                <span className="material-symbols-outlined text-[14px] text-gray-500">lock</span>
              )}
            </button>
            );
          })}
        </div>
      </div>

      {pendingAdmin && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center" role="dialog" aria-modal="true">
          <ScrollLock />
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-overlay" onClick={() => setPendingAdmin(null)} />
          <div className="relative w-full max-w-xs bg-[#1E1E1E] border border-[#2A2A2A] rounded-2xl p-6 flex flex-col items-center animate-pop">
            <div className={`w-12 h-12 rounded-full flex items-center justify-center font-bold text-lg mb-3 ${avatarClasses(pendingAdmin.accent)}`}>
              {initialOf(pendingAdmin.name, pendingAdmin.handle)}
            </div>
            <h3 className="font-bold text-white text-base mb-1">Enter admin PIN</h3>
            <p className="text-xs text-gray-400 mb-4">Switching to {pendingAdmin.name}</p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (pin.length < 4 || isChecking) return;
                setIsChecking(true);
                try {
                  const ok = await verifyUserPin(pendingAdmin.id, pin);
                  if (ok) {
                    login(pendingAdmin.id);
                    setPendingAdmin(null);
                  } else {
                    showToast('Incorrect PIN.', 'error');
                    setPin('');
                  }
                } catch {
                  showToast('Could not verify the PIN.', 'error');
                } finally {
                  setIsChecking(false);
                }
              }}
              className="w-full space-y-3"
            >
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full px-4 py-2.5 bg-background border border-[#2A2A2A] rounded-md focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary text-white text-center text-lg font-mono tracking-[0.6em]"
                autoFocus
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPendingAdmin(null)}
                  className="flex-1 py-2 text-sm font-medium text-gray-300 bg-[#2A2A2A] rounded-md hover:bg-[#333] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pin.length < 4 || isChecking}
                  className="flex-1 py-2 text-sm font-medium text-white bg-primary rounded-md hover:bg-orange-600 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {isChecking ? 'Checking...' : 'Unlock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
