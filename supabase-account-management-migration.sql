-- CVT Boyzz account management
-- Run once in Supabase SQL Editor before deploying the updated website.
-- Adds Aspirant, active/disabled/banned account states, protected role/status
-- RPCs, and safe event ownership behavior when an account is permanently removed.

alter table public.profiles
  drop constraint if exists profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check check (role in ('admin','member','aspirant'));

alter table public.profiles
  add column if not exists account_status text not null default 'active';
alter table public.profiles
  drop constraint if exists profiles_account_status_check;
alter table public.profiles
  add constraint profiles_account_status_check check (account_status in ('active','disabled','banned'));

-- Keep authored ride posts if their author account is permanently deleted.
alter table public.events drop constraint if exists events_created_by_fkey;
alter table public.events alter column created_by drop not null;
alter table public.events add constraint events_created_by_fkey
  foreign key (created_by) references public.profiles(id) on delete set null;

create or replace function public.cvt_profile_is_active(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = p_user_id and p.account_status = 'active'
  );
$$;
revoke all on function public.cvt_profile_is_active(uuid) from public;
grant execute on function public.cvt_profile_is_active(uuid) to authenticated;

create or replace function public.is_cvt_active()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.cvt_profile_is_active((select auth.uid()));
$$;
revoke all on function public.is_cvt_active() from public;
grant execute on function public.is_cvt_active() to authenticated;

create or replace function public.is_cvt_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.account_status = 'active'
  );
$$;
revoke all on function public.is_cvt_admin() from public;
grant execute on function public.is_cvt_admin() to anon, authenticated;

create or replace function public.protect_profile_role()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if ((new.role is distinct from old.role)
      or (new.account_status is distinct from old.account_status))
     and (select auth.uid()) is not null
     and not public.is_cvt_admin() then
    raise exception 'Only an active admin can change roles or account status';
  end if;
  return new;
end;
$$;

create or replace function public.admin_set_member_role(p_user_id uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_target public.profiles%rowtype;
begin
  if not public.is_cvt_admin() then raise exception 'Only an active admin can change member roles'; end if;
  if p_role not in ('admin','member','aspirant') then raise exception 'Role must be admin, member, or aspirant'; end if;
  lock table public.profiles in share row exclusive mode;
  select * into v_target from public.profiles where id = p_user_id for update;
  if not found then raise exception 'Member profile not found'; end if;
  if p_user_id = (select auth.uid()) and p_role <> 'admin' then raise exception 'You cannot remove your own admin role'; end if;
  if v_target.role = 'admin' and v_target.account_status = 'active' and p_role <> 'admin'
     and (select count(*) from public.profiles where role='admin' and account_status='active') <= 1 then
    raise exception 'Keep at least one active admin';
  end if;
  update public.profiles set role = p_role where id = p_user_id;
end;
$$;
revoke all on function public.admin_set_member_role(uuid,text) from public;
grant execute on function public.admin_set_member_role(uuid,text) to authenticated;

create or replace function public.admin_set_member_status(p_user_id uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_target public.profiles%rowtype;
begin
  if not public.is_cvt_admin() then raise exception 'Only an active admin can manage accounts'; end if;
  if p_status not in ('active','disabled','banned') then raise exception 'Status must be active, disabled, or banned'; end if;
  lock table public.profiles in share row exclusive mode;
  select * into v_target from public.profiles where id = p_user_id for update;
  if not found then raise exception 'Member profile not found'; end if;
  if p_user_id = (select auth.uid()) and p_status <> 'active' then raise exception 'You cannot disable your own account'; end if;
  if v_target.role = 'admin' and v_target.account_status = 'active' and p_status <> 'active'
     and (select count(*) from public.profiles where role='admin' and account_status='active') <= 1 then
    raise exception 'Keep at least one active admin';
  end if;
  update public.profiles set account_status = p_status where id = p_user_id;
end;
$$;
revoke all on function public.admin_set_member_status(uuid,text) from public;
grant execute on function public.admin_set_member_status(uuid,text) to authenticated;

-- Active users can see active member profiles. A disabled account can read its
-- own status (so the site signs it out); admins can see all accounts.
drop policy if exists "Profiles are public" on public.profiles;
create policy "Profiles visible to active riders and admins" on public.profiles
  for select to anon, authenticated
  using (account_status = 'active' or id = (select auth.uid()) or public.is_cvt_admin());
drop policy if exists "Members update own profile" on public.profiles;
create policy "Members update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()) and public.is_cvt_active())
  with check (id = (select auth.uid()) and public.is_cvt_active());

drop policy if exists "Members publish tambikes" on public.events;
create policy "Members publish tambikes" on public.events for insert to authenticated
  with check (public.is_cvt_active() and kind = 'eb' and meetup_type = 'tambike' and created_by = (select auth.uid()));
drop policy if exists "Members RSVP as self" on public.event_rsvps;
create policy "Members RSVP as self" on public.event_rsvps for insert to authenticated
  with check (public.is_cvt_active() and user_id = (select auth.uid()));
drop policy if exists "Members cancel own RSVP" on public.event_rsvps;
create policy "Members cancel own RSVP" on public.event_rsvps for delete to authenticated
  using ((public.is_cvt_active() and user_id = (select auth.uid())) or public.is_cvt_admin());
drop policy if exists "Admins remove attendance" on public.eb_attendance;
create policy "Admins remove attendance" on public.eb_attendance for delete to authenticated using (public.is_cvt_admin());
drop policy if exists "Members add own bike" on public.bikes;
create policy "Members add own bike" on public.bikes for insert to authenticated
  with check (public.is_cvt_active() and owner_id = (select auth.uid()));
drop policy if exists "Owners or admins update bikes" on public.bikes;
create policy "Owners or admins update bikes" on public.bikes for update to authenticated
  using ((public.is_cvt_active() and owner_id = (select auth.uid())) or public.is_cvt_admin())
  with check ((public.is_cvt_active() and owner_id = (select auth.uid())) or public.is_cvt_admin());
drop policy if exists "Owners or admins delete bikes" on public.bikes;
create policy "Owners or admins delete bikes" on public.bikes for delete to authenticated
  using ((public.is_cvt_active() and owner_id = (select auth.uid())) or public.is_cvt_admin());
drop policy if exists "Members upload own bike photos" on storage.objects;
create policy "Members upload own bike photos" on storage.objects for insert to authenticated
  with check (public.is_cvt_active() and bucket_id = 'bike-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "Owners or admins delete bike photos" on storage.objects;
create policy "Owners or admins delete bike photos" on storage.objects for delete to authenticated
  using (bucket_id = 'bike-photos' and ((public.is_cvt_active() and (storage.foldername(name))[1] = (select auth.uid())::text) or public.is_cvt_admin()));

-- Permanent removal is performed by the admin-delete-member Edge Function.
-- It uses the Auth Admin API and Storage API; never put a service-role key in the site.
