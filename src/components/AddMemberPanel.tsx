import { useState } from 'react';
import { UserPlus } from 'lucide-react';
import * as api from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useUI } from '../context/UIContext';
import { avatarClasses } from '../lib/accent';
import { initialOf } from '../lib/format';
import { AccentToken } from '../types';

const COLOURS: AccentToken[] = ['purple', 'blue', 'emerald', 'indigo', 'pink', 'orange', 'cyan', 'amber', 'red', 'slate'];

/** Lets the procurement in-charge add a new PhD student or postdoc. The database checks the admin PIN each time. */
export const AddMemberPanel: React.FC = () => {
  const { reloadUsers, allUsers } = useAuth();
  const { showToast } = useUI();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [accent, setAccent] = useState<AccentToken>('blue');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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
      await api.addLabMember(pin, { name: cleanName, email: email.trim() || undefined, accent });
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
      <div className="flex items-center gap-2">
        <UserPlus className="w-4 h-4 text-blue-400 shrink-0" />
        <h2 className="text-sm font-bold text-white flex-1">Add a lab member</h2>
      </div>
      <p className="text-[11px] text-gray-400">
        For a new PhD student, postdoc or project staff. They join as a lab member and can log in by tapping their name.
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

      <input
        type="password"
        inputMode="numeric"
        value={pin}
        onChange={(e) => { setPin(e.target.value); setError(''); }}
        placeholder="Admin PIN"
        aria-label="Admin PIN"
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
    </form>
  );
};
