-- Enable the private CVT Boyzz voice room for active, signed-in riders.
-- Run once in Supabase SQL Editor before publishing intercom.html.

drop policy if exists "Active riders can use CVT Boyzz intercom" on realtime.messages;
create policy "Active riders can use CVT Boyzz intercom"
on realtime.messages
for all
to authenticated
using (
  public.is_cvt_active()
  and realtime.topic() = 'cvt-boyzz-intercom'
)
with check (
  public.is_cvt_active()
  and realtime.topic() = 'cvt-boyzz-intercom'
);
