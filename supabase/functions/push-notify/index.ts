// Sends real push notifications (they arrive with the app closed). Called by the database (migration 0042):
//   { kind: 'order', id }  when an order moves to ordered / in transit / partly delivered / delivered
//   { kind: 'bookings' }   every 5 minutes, to remind people whose booking starts within 20 minutes
//   { kind: 'test', handle } a test message to one person (needs the wall key in the x-wall-key header)
// It works out who to tell from the database itself, and logs what it sent, so calling it again never sends twice.
// Deploy with "Verify JWT" off. Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const PUBLIC = (Deno.env.get('VAPID_PUBLIC_KEY') ?? '').trim();
const PRIVATE = (Deno.env.get('VAPID_PRIVATE_KEY') ?? '').trim();
// The contact Apple and Google ask for: the app's own address, so no personal email goes out.
if (PUBLIC && PRIVATE) webpush.setVapidDetails('https://siddhantrajnaik.github.io/procurement/', PUBLIC, PRIVATE);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Message { title: string; body: string; tag: string; url: string; ttl: number }

/** Mark a message as sent. False if it was already sent before. */
async function firstTime(key: string): Promise<boolean> {
  const { data, error } = await db.from('push_log').upsert({ key }, { onConflict: 'key', ignoreDuplicates: true }).select('key');
  return !error && (data?.length ?? 0) > 0;
}

/** Lab members only: never the PI, the guest account, or someone who has left. */
async function reachable(userIds: string[]): Promise<string[]> {
  if (!userIds.length) return [];
  const { data } = await db.from('profiles').select('id, role, left_at').in('id', userIds);
  return (data ?? []).filter((p) => p.role !== 'pi' && p.role !== 'guest' && !p.left_at).map((p) => p.id as string);
}

/** Sends to every phone this person has. Failures are logged, and added to `errors` when one is given. */
async function send(userId: string, msg: Message, errors: string[] = []): Promise<number> {
  const { data: subs } = await db.from('push_subscriptions').select('endpoint, p256dh, auth').eq('user_id', userId);
  let sent = 0;
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: msg.title, body: msg.body, tag: msg.tag, url: msg.url }),
        { TTL: msg.ttl, urgency: 'high' }
      );
      sent++;
    } catch (e) {
      // The phone turned notifications off or the app was removed: forget this address.
      const code = (e as { statusCode?: number }).statusCode;
      const why = `${new URL(s.endpoint).hostname}: ${code ?? ''} ${String((e as { body?: string }).body || e).slice(0, 160)}`;
      console.error('push failed', why);
      errors.push(why);
      if (code === 404 || code === 410) await db.from('push_subscriptions').delete().eq('endpoint', s.endpoint);
    }
  }
  return sent;
}

const ORDER: Record<string, (t: string) => { title: string; body: string }> = {
  ordered: (t) => ({ title: `Ordered: ${t}`, body: 'Your request has been ordered.' }),
  transit: (t) => ({ title: `On the way: ${t}`, body: 'It has shipped and is on its way to the lab.' }),
  partial: (t) => ({ title: `Partly delivered: ${t}`, body: 'Some of it has arrived. The rest is still coming.' }),
  delivered: (t) => ({ title: `Delivered: ${t}`, body: 'It has arrived at the lab.' }),
};

async function orderUpdate(id: string) {
  const { data: p } = await db.from('purchases').select('id, title, status, requested_by').eq('id', id).maybeSingle();
  const make = p && ORDER[p.status as string];
  if (!p || !make) return { sent: 0, reason: 'nothing to send' };
  if (!(await firstTime(`order:${p.id}:${p.status}`))) return { sent: 0, reason: 'already sent' };
  const [who] = await reachable([p.requested_by as string]);
  if (!who) return { sent: 0, reason: 'not a lab member' };
  const { title, body } = make(p.title as string);
  return { sent: await send(who, { title, body, tag: `order-${p.id}`, url: './', ttl: 24 * 3600 }) };
}

/** Today's date and minutes past midnight, in India time. */
function istNow(): { day: string; minutes: number } {
  const ist = new Date(Date.now() + 330 * 60_000);
  return { day: ist.toISOString().slice(0, 10), minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes() };
}

async function bookingReminders() {
  const { day, minutes } = istNow();
  const { data: rows } = await db
    .from('bookings')
    .select('id, item_id, booked_by, date, start_time, end_time')
    .eq('date', day)
    .eq('status', 'confirmed');
  const startsIn = (t: unknown) => {
    const [h, m] = String(t).split(':').map(Number);
    return h * 60 + m - minutes;
  };
  // Only today's bookings: the after-midnight part of an overnight booking is dated tomorrow, so it never sends a
  // second reminder.
  const soon = (rows ?? []).filter((b) => b.booked_by && startsIn(b.start_time) > 0 && startsIn(b.start_time) <= 20);
  let sent = 0;
  if (soon.length) {
    const { data: items } = await db.from('bookable_items').select('id, name').in('id', soon.map((b) => b.item_id));
    const name = new Map((items ?? []).map((i) => [i.id as string, i.name as string]));
    const ok = new Set(await reachable([...new Set(soon.map((b) => b.booked_by as string))]));
    for (const b of soon) {
      if (!ok.has(b.booked_by as string)) continue;
      const start = String(b.start_time).slice(0, 5);
      const end = String(b.end_time).slice(0, 5);
      if (!(await firstTime(`booking:${b.id}:${b.date} ${start}`))) continue;
      sent += await send(b.booked_by as string, {
        title: `${name.get(b.item_id as string) ?? 'Your booking'} at ${start}`,
        body: `Your booking starts in ${startsIn(b.start_time)} min (${start}–${end}).`,
        tag: `booking-${b.id}`,
        url: './book/',
        ttl: 20 * 60,
      });
    }
  }
  // Keep the log small.
  await db.from('push_log').delete().lt('sent_at', new Date(Date.now() - 60 * 86_400_000).toISOString());
  return { checked: rows?.length ?? 0, due: soon.length, sent };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only.' }, 405);
  if (!PUBLIC || !PRIVATE) return json({ error: 'Push keys are not set.' }, 503);
  let body: { kind?: string; id?: string };
  try { body = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
  try {
    if (body.kind === 'order' && typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id)) return json(await orderUpdate(body.id));
    if (body.kind === 'bookings') return json(await bookingReminders());
    // A test message to one person, only with the wall screen's private key (a project secret), so no one else can send it.
    if (body.kind === 'test') {
      const key = (Deno.env.get('WALL_KEY') ?? '').trim();
      if (!key || req.headers.get('x-wall-key') !== key) return json({ error: 'Not allowed.' }, 401);
      const handle = typeof (body as { handle?: unknown }).handle === 'string' ? (body as { handle: string }).handle : '';
      const { data: p } = await db.from('profiles').select('id, name').eq('handle', handle).maybeSingle();
      if (!p) return json({ error: 'No such person.' }, 404);
      const { count } = await db.from('push_subscriptions').select('endpoint', { count: 'exact', head: true }).eq('user_id', p.id);
      const errors: string[] = [];
      const sent = await send(p.id as string, {
        title: 'MB Lab notifications work',
        body: `Hi ${String(p.name).split(' ')[0]}, this is a test. You will get order updates and booking reminders like this.`,
        tag: 'test',
        url: './',
        ttl: 3600,
      }, errors);
      return json({ phones: count ?? 0, sent, errors });
    }
    return json({ error: 'Unknown kind.' }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
