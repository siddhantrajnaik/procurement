-- Most of the lab are "procurement in-charge" profiles, not lab members, so "left the lab" has to work for them too.
-- It still never touches the PI, the guest account, or Siddhant's own profile (the one that manages members).
create or replace function public.set_member_left(pin text, p_id uuid, p_left boolean)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  target public.profiles%rowtype;
begin
  if not public.verify_admin_pin(pin) then
    raise exception 'Incorrect PIN.';
  end if;
  select * into target from public.profiles where id = p_id;
  if target.id is null then
    raise exception 'That person is not in the lab list.';
  end if;
  if target.role not in ('lab_member', 'procurement_incharge') or target.handle = 'siddhant' then
    raise exception 'This profile cannot be removed here.';
  end if;
  update public.profiles
     set left_at = case when p_left then now() else null end
   where id = p_id;
end;
$$;

revoke all on function public.set_member_left(text, uuid, boolean) from public;
grant execute on function public.set_member_left(text, uuid, boolean) to anon, authenticated;
