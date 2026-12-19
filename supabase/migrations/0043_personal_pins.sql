-- Everyone gets their own 4-digit PIN, set by Siddhant in Profile > Lab members (people ask him to change it).
-- Anyone without their own PIN keeps using the shared lab PIN, so nobody is locked out.
-- PINs are stored as bcrypt hashes in a table with RLS on and no policies: the app can never read them,
-- only the functions below can check or change them.

create table if not exists public.person_pins (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  pin_hash   text not null,
  updated_at timestamptz not null default now()
);
alter table public.person_pins enable row level security;

-- Login: this person's own PIN if they have one, otherwise the shared lab PIN.
create or replace function public.verify_user_pin(p_user uuid, p_pin text)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare
  own text;
  shared text;
begin
  if p_pin is null or p_pin = '' then return false; end if;
  select pin_hash into own from public.person_pins where user_id = p_user;
  if own is not null then return own = extensions.crypt(p_pin, own); end if;
  select value into shared from public.app_config where key = 'admin_pin_hash';
  return shared is not null and shared = extensions.crypt(p_pin, shared);
end $$;

-- Admin-only actions (add / remove members): the shared lab PIN, or Siddhant's own PIN.
create or replace function public.verify_admin_pin(pin text)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare
  shared text;
begin
  if pin is null or pin = '' then return false; end if;
  select value into shared from public.app_config where key = 'admin_pin_hash';
  if shared is not null and shared = extensions.crypt(pin, shared) then return true; end if;
  return exists (
    select 1 from public.person_pins pp join public.profiles p on p.id = pp.user_id
    where p.handle = 'siddhant' and pp.pin_hash = extensions.crypt(pin, pp.pin_hash)
  );
end $$;

-- Only Siddhant, with his PIN, can set someone's PIN (4 digits) or reset it (null: back to the lab PIN).
create or replace function public.set_member_pin(p_actor uuid, p_pin text, p_target uuid, p_new text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from public.profiles where id = p_actor and handle = 'siddhant')
     or not public.verify_user_pin(p_actor, p_pin) then
    raise exception 'Incorrect PIN.';
  end if;
  if not exists (select 1 from public.profiles where id = p_target) then
    raise exception 'No such person.';
  end if;
  if p_new is null then
    delete from public.person_pins where user_id = p_target;
    return;
  end if;
  if p_new !~ '^[0-9]{4}$' then
    raise exception 'The PIN must be 4 digits.';
  end if;
  insert into public.person_pins (user_id, pin_hash, updated_at)
  values (p_target, extensions.crypt(p_new, extensions.gen_salt('bf')), now())
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, updated_at = now();
end $$;

-- Only Siddhant, with his PIN, can change the shared lab PIN (used by anyone without their own).
create or replace function public.set_lab_pin(p_actor uuid, p_pin text, p_new text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from public.profiles where id = p_actor and handle = 'siddhant')
     or not public.verify_user_pin(p_actor, p_pin) then
    raise exception 'Incorrect PIN.';
  end if;
  if p_new is null or p_new !~ '^[0-9]{4}$' then
    raise exception 'The PIN must be 4 digits.';
  end if;
  update public.app_config set value = extensions.crypt(p_new, extensions.gen_salt('bf')) where key = 'admin_pin_hash';
end $$;

-- Who has their own PIN (just the ids, never the PINs), for the Lab members panel.
create or replace function public.people_with_own_pin()
returns setof uuid language sql security definer set search_path = public as $$
  select user_id from public.person_pins;
$$;

grant execute on function public.verify_user_pin(uuid, text) to anon, authenticated;
grant execute on function public.set_member_pin(uuid, text, uuid, text) to anon, authenticated;
grant execute on function public.set_lab_pin(uuid, text, text) to anon, authenticated;
grant execute on function public.people_with_own_pin() to anon, authenticated;
