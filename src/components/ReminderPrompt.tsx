import { useState } from 'react';
import { Bell } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useUI } from '../context/UIContext';
import { isNotificationEnabled, isNotificationSupported, requestNotificationPermission, wasTurnedOff } from '../lib/notify';
import { needsHomeScreenFirst, subscribePush } from '../lib/push';
import { readStored, writeStored } from '../lib/storage';

// Phones only allow notifications after the person says yes on that phone, so reminders cannot simply be on for
// everyone. This asks each lab member by itself instead of waiting for them to find the bell in Profile.
// "Not now" asks again after 3 days. Anyone who turned the bell off, or blocked the site, is left alone.

const SNOOZE_KEY = 'procure.notif.snoozedAt';
const SNOOZE_MS = 3 * 86_400_000;

function shouldAsk(): boolean {
  if (wasTurnedOff() || isNotificationEnabled()) return false;
  if (Date.now() - Number(readStored(SNOOZE_KEY) ?? 0) < SNOOZE_MS) return false;
  if (needsHomeScreenFirst()) return true;
  return isNotificationSupported() && Notification.permission !== 'denied';
}

export const ReminderPrompt: React.FC = () => {
  const { currentUser } = useAuth();
  const { showToast } = useUI();
  const [open, setOpen] = useState(shouldAsk);
  const [busy, setBusy] = useState(false);
  const iphoneTab = needsHomeScreenFirst();

  if (!open || !currentUser) return null;

  const later = () => {
    writeStored(SNOOZE_KEY, String(Date.now()));
    setOpen(false);
  };

  const turnOn = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await requestNotificationPermission())) {
        showToast('Reminders are off. You can turn them on with the bell in Profile.', 'info');
        later();
        return;
      }
      const ok = await subscribePush(currentUser.id);
      showToast(ok ? 'Reminders on. They arrive even with the app closed.' : 'Notifications on while the app is open.', 'success');
      setOpen(false);
    } catch {
      showToast('Could not set up reminders. The app will try again next time you open it.', 'info');
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Turn on reminders"
      className="fixed inset-x-3 bottom-20 z-[58] mx-auto max-w-sm rounded-2xl border border-[#2A2A2A] bg-[#1E1E1E] p-4 shadow-2xl animate-pop"
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-blue-500/10 border border-blue-500/25 flex items-center justify-center shrink-0">
          <Bell className="w-4 h-4 text-blue-400" />
        </div>
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-white">Turn on reminders?</h2>
          <p className="text-xs text-gray-400 leading-relaxed mt-0.5">
            {iphoneTab
              ? 'On iPhone, first add this app to your Home Screen: tap Share, then Add to Home Screen. Open it from there to turn reminders on.'
              : 'Get a message before your instrument booking starts, and when something you asked for is ordered or arrives.'}
          </p>
        </div>
      </div>
      <div className="flex gap-2 mt-3">
        <button type="button" onClick={later} disabled={busy}
          className="flex-1 min-h-10 text-sm font-medium text-gray-300 bg-[#2A2A2A] rounded-md hover:bg-[#333] disabled:opacity-50">
          {iphoneTab ? 'OK' : 'Not now'}
        </button>
        {!iphoneTab && (
          <button type="button" onClick={() => void turnOn()} disabled={busy}
            className="flex-1 min-h-10 text-sm font-bold text-white bg-blue-500 rounded-md hover:bg-blue-600 disabled:opacity-50">
            {busy ? 'Turning on…' : 'Turn on'}
          </button>
        )}
      </div>
    </div>
  );
};
