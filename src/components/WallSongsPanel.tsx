import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Music, Search } from 'lucide-react';
import * as api from '../lib/api';
import type { WallSong } from '../lib/api';
import { useUI } from '../context/UIContext';

// Lets Siddhant choose the "song for today" on the wall screen, one per date. Days without a pick fall back to the
// wall's own weather list. The wall only shows the song; nothing is played.

const ITUNES = 'https://itunes.apple.com/search';

interface Hit { title: string; artist: string; album: string; year: string; cover: string }

/** YYYY-MM-DD in India time, `plus` days from now. */
function istDay(plus = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.now() + plus * 86_400_000));
}

function dayLabel(day: string): string {
  if (day === istDay()) return 'Today';
  if (day === istDay(1)) return 'Tomorrow';
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

async function searchSongs(q: string): Promise<Hit[]> {
  const res = await fetch(`${ITUNES}?term=${encodeURIComponent(q)}&entity=song&limit=15&country=IN`);
  if (!res.ok) throw new Error('Search did not work. Try again.');
  const j = (await res.json()) as { results?: { trackName?: string; artistName?: string; collectionName?: string; releaseDate?: string; artworkUrl100?: string }[] };
  const seen = new Set<string>();
  const out: Hit[] = [];
  for (const r of j.results ?? []) {
    if (!r.trackName || !r.artistName) continue;
    const key = `${r.trackName}|${r.artistName}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title: r.trackName,
      artist: r.artistName,
      album: (r.collectionName ?? '').replace(/\s*\((Original Motion Picture Soundtrack|Remastered.*|Deluxe.*)\)/i, '').trim(),
      year: r.releaseDate?.slice(0, 4) ?? '',
      cover: (r.artworkUrl100 ?? '').replace('100x100bb', '600x600bb'),
    });
    if (out.length >= 8) break;
  }
  return out;
}

/** The first day from `from` (days from today) that has no song yet. */
function nextFree(taken: Set<string>, from = 0): string {
  for (let i = from; i < from + 365; i++) if (!taken.has(istDay(i))) return istDay(i);
  return istDay(from);
}

export const WallSongsPanel: React.FC = () => {
  const { showToast } = useUI();
  const [open, setOpen] = useState(false);
  const [songs, setSongs] = useState<WallSong[]>([]);
  const [loadError, setLoadError] = useState('');
  const [day, setDay] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const today = istDay();
  const byDay = useMemo(() => new Map(songs.map((s) => [s.day, s])), [songs]);

  const load = useCallback(async () => {
    try {
      const list = await api.fetchWallSongs(istDay());
      setSongs(list);
      setLoadError('');
      setDay((d) => d || nextFree(new Set(list.map((s) => s.day))));
    } catch {
      setLoadError('Could not load the songs. Run migration 0041 in Supabase if this is new.');
    }
  }, []);

  useEffect(() => { if (open) void load(); }, [open, load]);

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2 || searching) return;
    setSearching(true);
    setError('');
    try {
      setHits(await searchSongs(q));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search did not work. Try again.');
    } finally {
      setSearching(false);
    }
  };

  const pick = async (h: Hit) => {
    if (!day || busy) return;
    const had = byDay.get(day);
    if (had && !window.confirm(`${dayLabel(day)} already has "${had.title}". Replace it with "${h.title}"?`)) return;
    setBusy(day);
    setError('');
    try {
      await api.setWallSong({ day, title: h.title, artist: h.artist, album: h.album || null, year: h.year || null, coverUrl: h.cover || null });
      showToast(`"${h.title}" is the wall song for ${dayLabel(day) === 'Today' ? 'today' : dayLabel(day)}.`, 'success');
      setHits(null);
      setQuery('');
      const list = await api.fetchWallSongs(istDay());
      setSongs(list);
      // Move on to the next free day, so planning a week is just search, tap, search, tap.
      const from = Math.max(0, Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000));
      setDay(nextFree(new Set(list.map((s) => s.day)), from));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const remove = async (s: WallSong) => {
    if (busy) return;
    setBusy(s.day);
    setError('');
    try {
      await api.deleteWallSong(s.day);
      setSongs((list) => list.filter((x) => x.day !== s.day));
      showToast(`Removed. ${dayLabel(s.day)} will get a song for the weather.`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove it. Try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="bg-[#1E1E1E] border border-[#2A2A2A] rounded-xl p-4 space-y-3">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="w-full flex items-center gap-2 text-left">
        <Music className="w-4 h-4 text-pink-400 shrink-0" />
        <h2 className="text-sm font-bold text-white flex-1">Wall songs</h2>
        {open && <span className="text-[11px] text-gray-500 tabular-nums">{songs.length} planned</span>}
        <ChevronDown className={`w-4 h-4 text-gray-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <>
          <p className="text-[11px] text-gray-400">
            Pick the song the wall screen shows for a day. Days without a pick get a song for the weather. The wall only shows it; nothing plays.
          </p>

          {loadError && <p role="alert" className="text-xs text-red-300">{loadError}</p>}

          <label className="flex items-center gap-2">
            <span className="text-xs text-gray-300 shrink-0">For</span>
            <input
              type="date"
              value={day}
              min={today}
              onChange={(e) => setDay(e.target.value)}
              aria-label="Day"
              className="flex-1 min-w-0 bg-[#121212] border border-[#2A2A2A] rounded-lg px-3 py-2 text-sm text-white [color-scheme:dark] focus:outline-none focus:border-pink-400/60"
            />
            {day && <span className="text-[11px] text-gray-500 shrink-0">{dayLabel(day)}{byDay.has(day) ? ' · has a song' : ''}</span>}
          </label>

          <form onSubmit={(e) => void search(e)} className="flex gap-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Song or artist, e.g. Hotel California"
              aria-label="Search songs"
              autoComplete="off"
              className="flex-1 min-w-0 bg-[#121212] border border-[#2A2A2A] rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-gray-600 focus:outline-none focus:border-pink-400/60"
            />
            <button type="submit" disabled={searching || query.trim().length < 2}
              className="px-3 rounded-lg bg-pink-500 text-white text-sm font-bold inline-flex items-center gap-1.5 disabled:opacity-50">
              <Search className="w-4 h-4" /> {searching ? 'Finding…' : 'Find'}
            </button>
          </form>

          {error && <p role="alert" className="text-xs text-red-300">{error}</p>}

          {hits && (
            <div className="space-y-1">
              {hits.length === 0 && <p className="text-xs text-gray-500">Nothing found. Try the song name with the artist.</p>}
              {hits.map((h) => (
                <button
                  key={`${h.title}|${h.artist}`}
                  type="button"
                  onClick={() => void pick(h)}
                  disabled={busy !== null}
                  className="w-full flex items-center gap-2.5 p-1.5 rounded-lg text-left hover:bg-white/5 disabled:opacity-50"
                >
                  {h.cover ? <img src={h.cover.replace('600x600bb', '100x100bb')} alt="" className="w-11 h-11 rounded-md object-cover shrink-0" />
                    : <span className="w-11 h-11 rounded-md bg-[#2A2A2A] shrink-0" />}
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm text-white truncate">{h.title}</span>
                    <span className="block text-[11px] text-gray-400 truncate">{[h.artist, h.album, h.year].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="text-[11px] font-semibold text-pink-300 shrink-0">{busy === day ? 'Saving…' : `Set for ${dayLabel(day)}`}</span>
                </button>
              ))}
            </div>
          )}

          <div className="border-t border-[#2A2A2A] pt-3 space-y-1.5">
            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Coming up ({songs.length})</p>
            {songs.length === 0 && <p className="text-xs text-gray-500">No songs picked yet. The wall is choosing by the weather.</p>}
            {songs.map((s) => (
              <div key={s.day} className="flex items-center gap-2.5 py-1">
                {s.coverUrl ? <img src={s.coverUrl.replace('600x600bb', '100x100bb')} alt="" className="w-9 h-9 rounded-md object-cover shrink-0" />
                  : <span className="w-9 h-9 rounded-md bg-[#2A2A2A] shrink-0" />}
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-gray-200 truncate">{s.title}</span>
                  <span className="block text-[11px] text-gray-500 truncate">{dayLabel(s.day)} · {s.artist}</span>
                </span>
                <button type="button" onClick={() => void remove(s)} disabled={busy !== null}
                  className="px-2.5 py-1 rounded-md text-[11px] font-semibold text-red-300 bg-red-500/10 border border-red-500/20 disabled:opacity-50">
                  {busy === s.day ? 'Removing…' : 'Remove'}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
