-- New members can join as admins (procurement in-charge, like most of the lab) or as plain lab members.
-- Replaces the 0037 version, which always made a lab member.
drop function if exists public.add_lab_member(text, text, text, text, text);

create or replace function public.add_lab_member(
  pin          text,
  p_name       text,
  p_email      text default null,
  p_department text default 'Structural Biology Lab',
  p_accent     text default 'slate',
  p_admin      boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  clean_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  base       text;
  candidate  text;
  n          int := 1;
  new_id     uuid;
begin
  if not public.verify_admin_pin(pin) then
    raise exception 'Incorrect PIN.';
  end if;
  if char_length(clean_name) < 2 or char_length(clean_name) > 60 then
    raise exception 'Enter the full name (2 to 60 characters).';
  end if;
  if exists (select 1 from public.profiles where lower(name) = lower(clean_name)) then
    raise exception 'Someone with this name is already in the lab list.';
  end if;

  base := lower(regexp_replace(split_part(clean_name, ' ', 1), '[^A-Za-z0-9]', '', 'g'));
  if base = '' then base := 'member'; end if;
  candidate := base;
  while exists (select 1 from public.profiles where handle = candidate) loop
    n := n + 1;
    candidate := base || n::text;
  end loop;

  insert into public.profiles (handle, name, role, email, department, accent)
  values (
    candidate,
    clean_name,
    case when p_admin then 'procurement_incharge'::public.user_role else 'lab_member'::public.user_role end,
    nullif(btrim(coalesce(p_email, '')), ''),
    coalesce(nullif(btrim(coalesce(p_department, '')), ''), 'Structural Biology Lab'),
    case when p_accent in ('purple','blue','emerald','indigo','pink','orange','cyan','amber','red','slate') then p_accent else 'slate' end
  )
  returning id into new_id;
  return new_id;
end;
$$;

revoke all on function public.add_lab_member(text, text, text, text, text, boolean) from public;
grant execute on function public.add_lab_member(text, text, text, text, text, boolean) to anon, authenticated;
