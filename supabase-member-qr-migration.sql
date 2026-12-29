-- Permanent member QR passes and admin-only EB check-in.
-- Run after supabase-schema.sql and supabase-account-management-migration.sql.

create table if not exists public.member_qr_codes (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now()
);

insert into public.member_qr_codes(user_id)
select p.id from public.profiles p
on conflict (user_id) do nothing;

alter table public.member_qr_codes enable row level security;
revoke all on public.member_qr_codes from anon, authenticated;
grant select on public.member_qr_codes to authenticated;
drop policy if exists "Members read own QR pass" on public.member_qr_codes;
create policy "Members read own QR pass" on public.member_qr_codes
  for select to authenticated using (user_id = (select auth.uid()) and public.is_cvt_active());

create or replace function public.get_my_member_qr_token()
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_user uuid := (select auth.uid()); v_token uuid;
begin
  if v_user is null or not public.is_cvt_active() then
    raise exception 'An active member sign-in is required to view your QR pass';
  end if;
  insert into public.member_qr_codes(user_id) values(v_user)
    on conflict (user_id) do nothing;
  select c.token into v_token from public.member_qr_codes c where c.user_id = v_user;
  return v_token;
end;
$$;
revoke all on function public.get_my_member_qr_token() from public, anon;
grant execute on function public.get_my_member_qr_token() to authenticated;

create or replace function public.admin_check_in_member_qr(p_event_id uuid, p_member_token uuid)
returns table(member_name text, already_checked boolean)
language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_name text; v_rows integer;
begin
  if not public.is_cvt_admin() then
    raise exception 'Only an active admin can scan member passes';
  end if;
  if not exists (
    select 1 from public.events e
    where e.id = p_event_id and e.kind = 'eb'
      and e.event_date = (now() at time zone 'Asia/Manila')::date
  ) then
    raise exception 'Select an EB scheduled for today';
  end if;
  select p.id, p.name into v_user, v_name
  from public.member_qr_codes c
  join public.profiles p on p.id = c.user_id
  where c.token = p_member_token and p.account_status = 'active';
  if v_user is null then raise exception 'Member QR pass was not recognized'; end if;

  insert into public.event_rsvps(event_id, user_id)
    values(p_event_id, v_user) on conflict do nothing;
  insert into public.eb_attendance(event_id, user_id)
    values(p_event_id, v_user) on conflict do nothing;
  get diagnostics v_rows = row_count;
  return query select v_name, (v_rows = 0);
end;
$$;
revoke all on function public.admin_check_in_member_qr(uuid,uuid) from public, anon;
grant execute on function public.admin_check_in_member_qr(uuid,uuid) to authenticated;
