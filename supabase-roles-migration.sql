-- Run once in Supabase SQL Editor to enable admin member-role and bike-feature tools.
alter table public.bikes add column if not exists featured boolean not null default false;
alter table public.events add column if not exists meetup_type text not null default 'eb';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_meetup_type_check') then
    alter table public.events add constraint events_meetup_type_check check (meetup_type in ('eb','tambike'));
  end if;
end $$;

drop policy if exists "Members publish tambikes" on public.events;
create policy "Members publish tambikes" on public.events for insert to authenticated
  with check (kind = 'eb' and meetup_type = 'tambike' and created_by = (select auth.uid()));

-- This function allows admins to change only a member's role.
create or replace function public.admin_set_member_role(p_user_id uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_cvt_admin() then
    raise exception 'Only an admin can change member roles';
  end if;
  if p_role not in ('member','admin') then
    raise exception 'Role must be member or admin';
  end if;
  update public.profiles set role = p_role where id = p_user_id;
  if not found then
    raise exception 'Member profile not found';
  end if;
end;
$$;
revoke all on function public.admin_set_member_role(uuid,text) from public;
grant execute on function public.admin_set_member_role(uuid,text) to authenticated;
