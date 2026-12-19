import { useEffect, useState } from 'react';
import { ChevronDown, UserPlus } from 'lucide-react';
import * as api from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useUI } from '../context/UIContext';
import { avatarClasses } from '../lib/accent';
import { initialOf } from '../lib/format';
import { AccentToken } from '../types';

const COLOURS: AccentToken[] = ['purple', 'blue', 'emerald', 'indigo', 'pink', 'orange', 'cyan', 'amber', 'red', 'slate'];

/** Lets the procurement in-charge add a new PhD student or postdoc. The database checks the admin PIN each time. */
export const AddMemberPanel: React.FC = () => {
  const { reloadUsers, allUsers, currentUser } = useAuth();
  const { showToast } = useUI();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [accent, setAccent] = useState<AccentToken>('blue');
  const [pin, setPin] = useState('');
  const [admin, setAdmin] = useState(true); // most of the lab are admins, so new people start the same way
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false); // a dropdown: closed until tapped
  const [error, setError] = useState('');
  const [changing, setChanging] = useState<string | null>(null);

  // Everyone except the PI, the guest account and yourself can be removed (most of the lab are admins, not lab members).
  const removable = (u: { role: string; id: string }) =>
    (u.role === 'lab_member' || u.role === 'procurement_incharge') && u.id !== currentUser?.id;
  const members = allUsers.filter((u) => removable(u) && !u.leftAt);
  const leftLab = allUsers.filter((u) => removable(u) && u.leftAt);

  // Remove (left the lab) or bring back. Nothing they did is deleted.
  const setLeft = async (u: { id: string; name: string }, left: boolean) => {
    if (changing) return;
    if (!pin) return setError('Enter the admin PIN first.');
    if (left && !window.confirm(`Remove ${u.name} from the lab list? Their past purchases and bookings stay.`)) return;
    setChanging(u.id);
    setError('');
    try {
      await api.setMemberLeft(pin, u.id, left);
      await reloadUsers();
      showToast(left ? `${u.name} removed from the lab list.` : `${u.name} is back in the lab list.`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update them. Try again.');
    } finally {
      setChanging(null);
    }
  };

  // ---- PINs: who has their own (never the PINs themselves), and the one being edited
  const [ownPins, setOwnPins] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null); // a person's id, or 'lab'
  const [newPin, setNewPin] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  useEffect(() => { if (open) void api.fetchPeopleWithOwnPin().then(setOwnPins); }, [open]);

  // Admins log in with a PIN (lab members just tap their name), plus you.
  const pinPeople = allUsers.filter((u) => !u.leftAt && (u.role === 'procurement_incharge' || u.id === currentUser?.id));

  const startPin = (id: string) => { setEditing(id); setNewPin(''); setError(''); };

  const savePin = async (target: string, value: string | null, who: string) => {
    if (pinBusy || !currentUser) return;
    if (!pin) return setError('Enter your PIN first (the box above).');
    if (value !== null && !/^\d{4}$/.test(value)) return setError('The new PIN must be 4 digits.');
    if (value === null && !window.confirm(`Reset ${who}'s PIN? They will log in with the lab PIN until you set a new one.`)) return;
    setPinBusy(true);
    setError('');
    try {
      await api.setMemberPin(currentUser.id, pin, target, value);
      setOwnPins(await api.fetchPeopleWithOwnPin());
      setEditing(null);
      setNewPin('');
      // If you changed your own PIN, the box above needs the new one from now on.
      if (target === currentUser.id && value) setPin('');
      showToast(value ? `${who}'s PIN is set. Tell them in person.` : `${who} is back on the lab PIN.`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the PIN. Try again.');
    } finally {
      setPinBusy(false);
    }
  };

  const saveLabPin = async () => {
    if (pinBusy || !currentUser) return;
    if (!pin) return setError('Enter your PIN first (the box above).');
    if (!/^\d{4}$/.test(newPin)) return setError('The new PIN must be 4 digits.');
    if (!window.confirm('Change the lab PIN? Everyone without their own PIN will need the new one to log in.')) return;
    setPinBusy(true);
    setError('');
    try {
      await api.setLabPin(currentUser.id, pin, newPin);
      setEditing(null);
      setNewPin('');
      showToast('Lab PIN changed. Tell the people who use it.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the lab PIN. Try again.');
    } finally {
      setPinBusy(false);
    }
  };

  // The 4-digit box with Save / Cancel. Enter saves this, not the "Add member" form around it.
  const pinEditor = (onSave: () => void) => (
    <div className="mt-2 flex items-center gap-2 pl-9">
      <input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={4}
        value={newPin}
        onChange={(e) => { setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4)); setError(''); }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSave(); } }}
        placeholder="New 4-digit PIN"
        aria-label="New 4-digit PIN"
        autoFocus
        className="w-36 bg-[#121212] border border-[#2A2A2A] rounded-lg px-3 py-1.5 text-sm text-white tracking-[0.3em] placeholder:tracking-normal placeholder:text-gray-600 focus:outline-none focus:border-blue-400/60"
      />
      <button type="button" onClick={onSave} disabled={pinBusy || newPin.length !== 4}
        className="px-3 py-1.5 rounded-md text-[11px] font-bold bg-blue-500 text-white disabled:opacity-50">
        {pinBusy ? 'Saving…' : 'Save'}
      </button>
      <button type="button" onClick={() => setEditing(null)} className="px-2 py-1.5 text-[11px] text-gray-400">Cancel</button>
    </div>
  );

  const cleanName = name.trim().replace(/\s+/g, ' ');
  const duplicate = cleanName.length > 1 && allUsers.some((u) => u.name.toLowerCase() === cleanName.toLowerCase());
  const emailOk = email.trim() === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (cleanName.length < 2) return setError('Enter the full name.');
    if (duplicate) return setError('Someone with this name is already in the lab list.');
    if (!emailOk) return setError('Check the email address.');
    if (!pin) return setError('Enter the admin PIN.');
    setBusy(true);
    setError('');
    try {
      await api.addLabMember(pin, { name: cleanName, email: email.trim() || undefined, accent, admin });
      await reloadUsers();
      showToast(`${cleanName} added. They can now pick their name on the login screen.`, 'success');
      setName('');
      setEmail('');
      setPin('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add them. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={add} className="bg-[#1E1E1E] border border-[#2A2A2A] rounded-xl p-4 space-y-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 text-left"
      >
        <UserPlus className="w-4 h-4 text-blue-400 shrink-0" />
        <h2 className="text-sm font-bold text-white flex-1">Lab members</h2>
        <span className="text-[11px] text-gray-500 tabular-nums">{members.length} in the lab</span>
        <ChevronDown className={`w-4 h-4 text-gray-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
      <>
      <p className="text-[11px] text-gray-400">
        Add a new PhD student, postdoc or project staff, or remove someone who has left. Removing keeps their past purchases and bookings.
      </p>

      <div className="flex items-center gap-3">
        <div className={`w-11 h-11 rounded-full flex items-center justify-center font-bold shrink-0 ${avatarClasses(accent)}`}>
          {cleanName ? initialOf(cleanName, cleanName) : '?'}
        </div>
        <input
          type="text"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(''); }}
          placeholder="Full name, e.g. Asha Verma"
          aria-label="Full name"
          maxLength={60}
          autoComplete="off"
          className="flex-1 min-w-0 bg-[#121212] border border-[#2A2A2A] rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-gray-600 focus:outline-none focus:border-blue-400/60"
        />
      </div>

      <input
        type="email"
        value={email}
        onChange={(e) => { setEmail(e.target.value); setError(''); }}
        placeholder="IIT Delhi email (optional)"
        aria-label="Email"
        autoComplete="off"
        className="w-full bg-[#121212] border border-[#2A2A2A] rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-gray-600 focus:outline-none focus:border-blue-400/60"
      />

      <div>
        <p className="text-[11px] text-gray-400 mb-1.5">Colour</p>
        <div className="flex flex-wrap gap-2">
          {COLOURS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setAccent(c)}
              aria-label={`Colour ${c}`}
              aria-pressed={accent === c}
              className={`w-7 h-7 rounded-full ${avatarClasses(c)} ${accent === c ? 'ring-2 ring-white ring-offset-2 ring-offset-[#1E1E1E]' : ''}`}
            />
          ))}
        </div>
      </div>

      <label className="flex items-start gap-2.5 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={admin}
          onChange={(e) => setAdmin(e.target.checked)}
          className="mt-0.5 w-4 h-4 accent-blue-500"
        />
        <span className="text-xs text-gray-300 leading-snug">
          Admin, like the rest of the lab
          <span className="block text-[11px] text-gray-500">
            {admin ? 'Logs in with the admin PIN and can manage orders.' : 'Lab member: logs in by tapping their name, no PIN, no admin actions.'}
          </span>
        </span>
      </label>

      <input
        type="password"
        inputMode="numeric"
        value={pin}
        onChange={(e) => { setPin(e.target.value); setError(''); }}
        placeholder="Your PIN (needed to add, remove or change PINs)"
        aria-label="Your PIN"
        autoComplete="off"
        className="w-full bg-[#121212] border border-[#2A2A2A] rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-gray-600 focus:outline-none focus:border-blue-400/60"
      />

      {(error || duplicate) && (
        <p role="alert" className="text-xs text-red-300">{error || 'Someone with this name is already in the lab list.'}</p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="w-full py-2.5 rounded-lg text-sm font-bold bg-blue-500 text-white disabled:opacity-50"
      >
        {busy ? 'Adding…' : 'Add member'}
      </button>

      <div className="border-t border-[#2A2A2A] pt-3 space-y-1.5">
        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">In the lab ({members.length})</p>
        {members.map((u) => (
          <div key={u.id} className="flex items-center gap-2.5 py-1">
            <div className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${avatarClasses(u.accent)}`}>
              {initialOf(u.name, u.handle)}
            </div>
            <span className="flex-1 min-w-0 truncate text-sm text-gray-200">{u.name}</span>
            <button
              type="button"
              onClick={() => void setLeft(u, true)}
              disabled={changing !== null}
              className="px-2.5 py-1 rounded-md text-[11px] font-semibold text-red-300 bg-red-500/10 border border-red-500/20 disabled:opacity-50"
            >
              {changing === u.id ? 'Removing…' : 'Remove'}
            </button>
          </div>
        ))}
        {leftLab.length > 0 && (
          <>
            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500 pt-2">Left the lab ({leftLab.length})</p>
            {leftLab.map((u) => (
              <div key={u.id} className="flex items-center gap-2.5 py-1 opacity-70">
                <div className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${avatarClasses(u.accent)}`}>
                  {initialOf(u.name, u.handle)}
                </div>
                <span className="flex-1 min-w-0 truncate text-sm text-gray-400">{u.name}</span>
                <button
                  type="button"
                  onClick={() => void setLeft(u, false)}
                  disabled={changing !== null}
                  className="px-2.5 py-1 rounded-md text-[11px] font-semibold text-gray-200 bg-[#2A2A2A] disabled:opacity-50"
                >
                  {changing === u.id ? 'Restoring…' : 'Restore'}
                </button>
              </div>
            ))}
          </>
        )}
      </div>

      {/* PINs: each admin logs in with their own 4-digit PIN, which only Siddhant sets or resets. */}
      <div className="border-t border-[#2A2A2A] pt-3 space-y-1.5">
        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">PINs</p>
        <p className="text-[11px] text-gray-500">
          Everyone logs in with their own 4-digit PIN, or the lab PIN until you give them one. Enter your PIN above first.
        </p>
        {error && editing !== null && <p role="alert" className="text-xs text-red-300">{error}</p>}
        {pinPeople.map((u) => {
          const own = ownPins.has(u.id);
          return (
            <div key={u.id} className="py-1">
              <div className="flex items-center gap-2.5">
                <div className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${avatarClasses(u.accent)}`}>
                  {initialOf(u.name, u.handle)}
                </div>
                <span className="flex-1 min-w-0 truncate text-sm text-gray-200">{u.id === currentUser?.id ? `${u.name} (you)` : u.name}</span>
                <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${own ? 'bg-emerald-500/10 text-emerald-300' : 'bg-[#2A2A2A] text-gray-400'}`}>
                  {own ? 'Own PIN' : 'Lab PIN'}
                </span>
                {editing !== u.id && (
                  <button type="button" onClick={() => startPin(u.id)} disabled={pinBusy}
                    className="px-2.5 py-1 rounded-md text-[11px] font-semibold text-gray-200 bg-[#2A2A2A] disabled:opacity-50">
                    {own ? 'Change' : 'Set'}
                  </button>
                )}
                {own && editing !== u.id && (
                  <button type="button" onClick={() => void savePin(u.id, null, u.name)} disabled={pinBusy}
                    className="px-2.5 py-1 rounded-md text-[11px] font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/20 disabled:opacity-50">
                    Reset
                  </button>
                )}
              </div>
              {editing === u.id && pinEditor(() => void savePin(u.id, newPin, u.name))}
            </div>
          );
        })}
        <div className="py-1">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 bg-[#2A2A2A] text-gray-300 text-xs font-bold">#</div>
            <span className="flex-1 min-w-0 text-sm text-gray-200">
              Lab PIN
              <span className="block text-[11px] text-gray-500">For everyone without their own PIN</span>
            </span>
            {editing !== 'lab' && (
              <button type="button" onClick={() => startPin('lab')} disabled={pinBusy}
                className="px-2.5 py-1 rounded-md text-[11px] font-semibold text-gray-200 bg-[#2A2A2A] disabled:opacity-50">
                Change
              </button>
            )}
          </div>
          {editing === 'lab' && pinEditor(() => void saveLabPin())}
        </div>
      </div>
      </>
      )}
    </form>
  );
};
