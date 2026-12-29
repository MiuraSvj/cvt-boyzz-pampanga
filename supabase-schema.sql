-- CVT Boyzz Pampanga shared backend
-- Paste into Supabase Dashboard > SQL Editor and run once.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default 'Rider',
  bike text not null default '',
  bio text not null default '',
  role text not null default 'member' check (role in ('member','admin')),
  created_at timestamptz not null default now()
);

create or replace function public.is_cvt_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'admin');
$$;
revoke all on function public.is_cvt_admin() from public;
grant execute on function public.is_cvt_admin() to anon, authenticated;

create or replace function public.protect_profile_role()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role and (select auth.uid()) is not null and not public.is_cvt_admin() then
    raise exception 'Only an admin can change member roles';
  end if;
  return new;
end;
$$;
drop trigger if exists protect_profile_role on public.profiles;
create trigger protect_profile_role before update on public.profiles for each row execute function public.protect_profile_role();

-- Admin role changes are restricted to this function so admins cannot edit
-- another member's name, bio, or bike through the role-management screen.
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

create or replace function public.create_cvt_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, name, bike)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'name',''), 'Rider'), coalesce(new.raw_user_meta_data->>'bike',''))
  on conflict (id) do nothing;
  return new;
end;
$$;
drop trigger if exists cvt_profile_after_signup on auth.users;
create trigger cvt_profile_after_signup after insert on auth.users for each row execute function public.create_cvt_profile();

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'ride' check (kind in ('ride','eb')),
  meetup_type text not null default 'eb' check (meetup_type in ('eb','tambike')),
  title text not null,
  event_date date not null,
  event_time text not null,
  place text not null,
  details text not null default '',
  rsvp_count integer not null default 0,
  checkin_count integer not null default 0,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
alter table public.events add column if not exists meetup_type text not null default 'eb';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_meetup_type_check') then
    alter table public.events add constraint events_meetup_type_check check (meetup_type in ('eb','tambike'));
  end if;
end $$;

-- QR tokens are kept out of the public event rows. Only admins can read them.
create table if not exists public.event_checkin_secrets (
  event_id uuid primary key references public.events(id) on delete cascade,
  token uuid not null default gen_random_uuid()
);
create or replace function public.create_eb_checkin_secret()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'eb' then
    insert into public.event_checkin_secrets(event_id) values(new.id) on conflict do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists eb_checkin_secret_after_event on public.events;
create trigger eb_checkin_secret_after_event after insert on public.events for each row execute function public.create_eb_checkin_secret();

create table if not exists public.event_rsvps (
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

create table if not exists public.eb_attendance (
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  checked_in_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

create table if not exists public.bikes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  model text not null,
  note text not null default '',
  image_path text,
  created_at timestamptz not null default now()
);
alter table public.bikes add column if not exists featured boolean not null default false;

create index if not exists events_kind_date_idx on public.events(kind, event_date);
create index if not exists bikes_owner_idx on public.bikes(owner_id);

create or replace function public.update_event_counts()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'event_rsvps' then
    if tg_op = 'INSERT' then
      update public.events set rsvp_count = rsvp_count + 1 where id = new.event_id;
      return new;
    else
      update public.events set rsvp_count = greatest(0, rsvp_count - 1) where id = old.event_id;
      return old;
    end if;
  else
    if tg_op = 'INSERT' then
      update public.events set checkin_count = checkin_count + 1 where id = new.event_id;
      return new;
    else
      update public.events set checkin_count = greatest(0, checkin_count - 1) where id = old.event_id;
      return old;
    end if;
  end if;
end;
$$;
drop trigger if exists event_rsvp_counts on public.event_rsvps;
create trigger event_rsvp_counts after insert or delete on public.event_rsvps for each row execute function public.update_event_counts();
drop trigger if exists event_attendance_counts on public.eb_attendance;
create trigger event_attendance_counts after insert or delete on public.eb_attendance for each row execute function public.update_event_counts();

create or replace function public.check_in_eb(p_event_id uuid, p_token uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid := (select auth.uid());
begin
  if v_user is null then raise exception 'Please sign in before checking in'; end if;
  if not exists (select 1 from public.events e join public.event_checkin_secrets s on s.event_id=e.id where e.id = p_event_id and e.kind = 'eb' and s.token = p_token) then
    raise exception 'This EB check-in QR is invalid';
  end if;
  insert into public.event_rsvps(event_id,user_id) values(p_event_id,v_user) on conflict do nothing;
  insert into public.eb_attendance(event_id,user_id) values(p_event_id,v_user) on conflict do nothing;
end;
$$;
revoke all on function public.check_in_eb(uuid,uuid) from public;
grant execute on function public.check_in_eb(uuid,uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.events enable row level security;
alter table public.event_rsvps enable row level security;
alter table public.eb_attendance enable row level security;
alter table public.bikes enable row level security;
alter table public.event_checkin_secrets enable row level security;

drop policy if exists "Profiles are public" on public.profiles;
create policy "Profiles are public" on public.profiles for select to anon, authenticated using (true);
drop policy if exists "Members update own profile" on public.profiles;
create policy "Members update own profile" on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists "Events are public" on public.events;
create policy "Events are public" on public.events for select to anon, authenticated using (true);
drop policy if exists "Admins create events" on public.events;
create policy "Admins create events" on public.events for insert to authenticated with check (public.is_cvt_admin() and created_by = (select auth.uid()));
drop policy if exists "Members publish tambikes" on public.events;
create policy "Members publish tambikes" on public.events for insert to authenticated with check (kind = 'eb' and meetup_type = 'tambike' and created_by = (select auth.uid()));
drop policy if exists "Admins update events" on public.events;
create policy "Admins update events" on public.events for update to authenticated using (public.is_cvt_admin()) with check (public.is_cvt_admin());
drop policy if exists "Admins delete events" on public.events;
create policy "Admins delete events" on public.events for delete to authenticated using (public.is_cvt_admin());
drop policy if exists "Admins read EB QR token" on public.event_checkin_secrets;
create policy "Admins read EB QR token" on public.event_checkin_secrets for select to authenticated using (public.is_cvt_admin());

drop policy if exists "Members read own RSVP" on public.event_rsvps;
create policy "Members read own RSVP" on public.event_rsvps for select to authenticated using (user_id = (select auth.uid()) or public.is_cvt_admin());
drop policy if exists "Members RSVP as self" on public.event_rsvps;
create policy "Members RSVP as self" on public.event_rsvps for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists "Members cancel own RSVP" on public.event_rsvps;
create policy "Members cancel own RSVP" on public.event_rsvps for delete to authenticated using (user_id = (select auth.uid()) or public.is_cvt_admin());

drop policy if exists "Members read own attendance" on public.eb_attendance;
create policy "Members read own attendance" on public.eb_attendance for select to authenticated using (user_id = (select auth.uid()) or public.is_cvt_admin());
drop policy if exists "Admins remove attendance" on public.eb_attendance;
create policy "Admins remove attendance" on public.eb_attendance for delete to authenticated using (public.is_cvt_admin());

drop policy if exists "Bike gallery is public" on public.bikes;
create policy "Bike gallery is public" on public.bikes for select to anon, authenticated using (true);
drop policy if exists "Members add own bike" on public.bikes;
create policy "Members add own bike" on public.bikes for insert to authenticated with check (owner_id = (select auth.uid()));
drop policy if exists "Owners or admins update bikes" on public.bikes;
create policy "Owners or admins update bikes" on public.bikes for update to authenticated using (owner_id = (select auth.uid()) or public.is_cvt_admin()) with check (owner_id = (select auth.uid()) or public.is_cvt_admin());
drop policy if exists "Owners or admins delete bikes" on public.bikes;
create policy "Owners or admins delete bikes" on public.bikes for delete to authenticated using (owner_id = (select auth.uid()) or public.is_cvt_admin());

grant select on public.profiles, public.events, public.bikes to anon, authenticated;
grant update on public.profiles to authenticated;
grant select, insert, update, delete on public.events to authenticated;
grant select, insert, delete on public.event_rsvps to authenticated;
grant select, delete on public.eb_attendance to authenticated;
grant select on public.event_checkin_secrets to authenticated;
grant select, insert, update, delete on public.bikes to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bike-photos', 'bike-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists "Bike photos are public" on storage.objects;
create policy "Bike photos are public" on storage.objects for select to anon, authenticated using (bucket_id = 'bike-photos');
drop policy if exists "Members upload own bike photos" on storage.objects;
create policy "Members upload own bike photos" on storage.objects for insert to authenticated with check (bucket_id = 'bike-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "Owners or admins delete bike photos" on storage.objects;
create policy "Owners or admins delete bike photos" on storage.objects for delete to authenticated using (bucket_id = 'bike-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_cvt_admin()));

-- After your first account is registered, promote it in the SQL Editor:
-- update public.profiles set role = 'admin' where id = (select id from auth.users where email = 'YOUR_EMAIL');
