-- Real push notifications (they arrive with the app closed).
-- Each phone that turns on the bell in Profile saves its push address here. The push-notify Edge Function sends:
--   * order updates to the person who asked for the item (ordered, in transit, partly delivered, delivered)
--   * a reminder about 15 minutes before your instrument booking starts
-- The PI and the guest account never get pushes.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- One row per phone/browser. No policies: only the two functions below (and the Edge Function) touch it.
create table if not exists public.push_subscriptions (
  endpoint   text primary key check (endpoint like 'https://%'),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;

-- What has been sent, so nothing is sent twice (e.g. the same order update, or the same booking reminder).
create table if not exists public.push_log (
  key     text primary key,
  sent_at timestamptz not null default now()
);
alter table public.push_log enable row level security;

create or replace function public.save_push_subscription(p_user uuid, p_endpoint text, p_p256dh text, p_auth text)
returns void language sql security definer set search_path = public as $$
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, p_user, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
$$;

create or replace function public.delete_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = p_endpoint;
$$;

grant execute on function public.save_push_subscription(uuid, text, text, text) to anon, authenticated;
grant execute on function public.delete_push_subscription(text) to anon, authenticated;

-- An order moves on: ask push-notify to tell the person who requested it.
create or replace function public.push_order_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status and new.status::text in ('ordered', 'transit', 'partial', 'delivered') then
    perform net.http_post(
      url     := 'https://myronxrjtygolgnfrpkl.supabase.co/functions/v1/push-notify',
      body    := jsonb_build_object('kind', 'order', 'id', new.id),
      headers := '{"Content-Type": "application/json"}'::jsonb
    );
  end if;
  return new;
end $$;

drop trigger if exists purchases_push on public.purchases;
create trigger purchases_push after update of status on public.purchases
  for each row execute function public.push_order_status();

-- Every 5 minutes: remind people whose booking starts in the next 20 minutes.
select cron.unschedule(jobid) from cron.job where jobname = 'push-booking-reminders';
select cron.schedule(
  'push-booking-reminders',
  '*/5 * * * *',
  $$ select net.http_post(
       url     := 'https://myronxrjtygolgnfrpkl.supabase.co/functions/v1/push-notify',
       body    := '{"kind": "bookings"}'::jsonb,
       headers := '{"Content-Type": "application/json"}'::jsonb
     ) $$
);
