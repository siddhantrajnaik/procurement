import { useEffect, useState } from 'react';
import { FitText } from './FitText';
import { SongSlide, useTodaySong } from './Songs';
import type { PickedSong } from './Songs';

// The card takes turns showing two things: a quote and the song for today (picked in the app, or by the weather).
// Each changes at midnight India time. The art behind it has a quotation mark at the top left and a short line at
// the bottom left; the words go between.

const THOUGHTS = [
  'A negative result is still a result. Write it down.',
  'Label the tube now. Future you will not remember.',
  'Good science is mostly careful repetition.',
  'Every great structure began as a blurry blob.',
  'Slow is smooth, and smooth is reproducible.',
  'Ask the question the data is actually answering.',
  'Clean the bench before you leave. Someone else begins where you stop.',
  'One more control is cheaper than one more retraction.',
  'Patience is a technique.',
  'The grid you screen today is the structure you solve next month.',
  'Share the protocol, share the credit, share the reagents.',
  'Curiosity is the only reagent that never runs out.',
  'If it worked the first time, check it again.',
  'Notes you cannot read tomorrow are notes you did not take.',
  'Small steady progress beats a heroic last-minute week.',
  'A good question is worth ten quick answers.',
  'Done carefully, a boring experiment is a beautiful one.',
  'Resolution improves with patience, and so do people.',
  'Troubleshooting is just curiosity under pressure.',
  'Write the methods as if a stranger will repeat them. One will.',
  'Rest is part of the experiment.',
  'Every expert once misloaded a gel.',
  "Today's failed prep teaches you what tomorrow's good one needs.",
  'Read one paper outside your field this week.',
  'Check the buffer pH. Then check it again.',
  'Teamwork turns a long protocol into a short week.',
  'Be generous with the pipette and with the explanation.',
  'Question the figure, then trust the replicate.',
  'Progress is invisible until you plot it.',
  'Tidy data, tidy mind.',
  'Not every day needs a result. Some days build the road to one.',
  'The quietest weeks often hold the preparation for the loudest results.',
  'Instruments rest so experiments can run well.',
  "Today's small step is next month's figure.",
  'Measure twice, pipette once.',
  'Enthusiasm is a reagent. Replenish it often.',
  'Ask for help early. It is the fastest protocol.',
  'A well-kept notebook is a gift to your future self.',
  'Science moves at the speed of careful people.',
  'Respect the freezer inventory, and it will respect you back.',
];

/** Whole days since 1970 in India time, so the picks change at midnight there. */
export function istDayNumber(d = new Date()): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(d).map((x) => [x.type, x.value])
  );
  return Math.floor(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86_400_000);
}

const SLIDE_MS = 20_000;
type Mode = 'quote' | 'song';
const LABEL: Record<Mode, string> = { quote: 'Quote', song: 'Song for today' };

/** A famous quote from the feed (or one of the lab's own lines), then today's song. */
export function Thought({ now, quote, song }: { now: Date; quote: { text: string; author: string } | null; song: PickedSong | null }) {
  const day = istDayNumber(now);
  const [n, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((x) => x + 1), SLIDE_MS);
    return () => clearInterval(id);
  }, []);
  const mode: Mode = (['quote', 'song'] as const)[n % 2];
  const own = THOUGHTS[day % THOUGHTS.length];
  const today = useTodaySong(now, song);

  return (
    <section
      className="relative rounded-3xl border border-line overflow-hidden bg-card bg-cover bg-center min-w-0 min-h-0"
      style={{ backgroundImage: `url(${import.meta.env.BASE_URL}wall-quote-bg.webp)`, perspective: '1100px' }}
      aria-label="Thought of the day"
    >
      {/* a slow drifting glow behind the words, for a little depth */}
      <span className="thought-glow pointer-events-none absolute -right-[10%] -top-[40%] w-[60%] h-[140%] rounded-full" aria-hidden />

      {/* each slide turns in on its own, like a card being flipped up */}
      <div key={mode} className="thought-flip absolute inset-0">
        {mode === 'quote' && (
          <>
            <div className="absolute left-[16%] right-[4%] top-[12%] bottom-[24%] flex items-center">
              <FitText max={1.6} min={0.9} className="w-full font-bold leading-snug text-ink">{quote ? quote.text : own}</FitText>
            </div>
            {quote && (
              <div className="absolute left-[16%] right-[4%] bottom-[7%] h-[2rem] text-muted">
                <FitText oneLine max={1.15} min={0.8}>{'—'} {quote.author}</FitText>
              </div>
            )}
          </>
        )}

        {mode === 'song' && <SongSlide song={today} />}
        {mode === 'quote' && <p className="absolute right-[3%] top-[5%] text-[0.8rem] font-bold uppercase tracking-[0.14em] text-muted/60">{LABEL[mode]}</p>}
      </div>

      {mode === 'quote' && quote && <p className="absolute right-[3%] bottom-[5%] text-[0.75rem] text-muted/50">ZenQuotes.io</p>}
    </section>
  );
}
