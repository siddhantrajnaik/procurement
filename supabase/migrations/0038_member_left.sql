-- "Left the lab": takes a member off the login screen and lab lists without deleting anything they did.
-- Their purchases, bookings and history keep their name. It can be undone if they come back.
alter table public.profiles add column if not exists left_at timestamptz;

create or replace function public.set_member_left(pin text, p_id uuid, p_left boolean)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  target_role public.user_role;
begin
  if not public.verify_admin_pin(pin) then
    raise exception 'Incorrect PIN.';
  end if;
  select role into target_role from public.profiles where id = p_id;
  if target_role is null then
    raise exception 'That person is not in the lab list.';
  end if;
  if target_role <> 'lab_member' then
    raise exception 'Only lab members can be removed here.';
  end if;
  update public.profiles
     set left_at = case when p_left then now() else null end
   where id = p_id;
end;
$$;

revoke all on function public.set_member_left(text, uuid, boolean) from public;
grant execute on function public.set_member_left(text, uuid, boolean) to anon, authenticated;
