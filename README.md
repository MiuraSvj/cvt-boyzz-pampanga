# CVT Boyzz Pampanga

A mobile friendly, multi-page site featuring real rider sign-in, member profiles, compressed bike photo uploads, a searchable bike gallery, separate Ride Agenda and EB meetup pages, member Tambike posts, and a member only live push to talk Intercom room. Admins can assign Aspirant, Member, or Admin roles; disable or ban accounts; and permanently remove accounts. EB meetups include a join count, arrived count, and QR check-in link.

## Preview

Open `index.html` in a browser. The local demo uses this browser's storage; it is only for preview and does not provide secure accounts. Real sign-in and roles are provided by the configured Supabase backend.

## Free static hosting

The site is static and can be published at no cost with GitHub Pages, Cloudflare Pages, or Netlify's free tier. Upload the contents of this folder (including `assets/`) to a new site/project and use the default settings; there is no build command.

## Free hosting and real sign-in

Use **Supabase Free** for real email/password sign-in, shared database records, and bike photo storage; use **Netlify Free** to host the static site. Supabase currently lists 50,000 monthly active users, 500 MB database, and 1 GB file storage on Free, and pauses free projects after one week of inactivity. Netlify Free is $0 with a hard monthly usage limit. Check each provider's current limits before launch: [Supabase pricing](https://supabase.com/pricing) · [Netlify pricing](https://www.netlify.com/pricing/).

## Activate the shared backend

The site is configured for the Supabase project you provided. The schema has been run successfully in that project, and its public project URL and publishable key are in [`supabase-config.js`](supabase-config.js). This key is designed for browser use; the database tables are protected by row level security.

1. Create a Supabase project and open its SQL Editor.
2. Run [`supabase-schema.sql`](supabase-schema.sql) once. It creates the shared profiles, rides, EB meetups, RSVP counts, QR attendance, bike gallery, storage bucket, and row level security policies.
3. Register your own account on the published site. In Supabase SQL Editor, promote your account to admin by running the example `update public.profiles ...` statement at the bottom of the schema file with your email.
4. Run [`supabase-roles-migration.sql`](supabase-roles-migration.sql) once in Supabase SQL Editor. It enables featured bikes and the Tambike posting permission. Ride Agenda posts remain separate from EB meetups. Admins can publish EB meetups; signed-in members can publish Tambikes.
5. Run [`supabase-account-management-migration.sql`](supabase-account-management-migration.sql) once in Supabase SQL Editor. It adds the Aspirant role and account status controls, protects admin permissions, and keeps event history if an account is removed.
6. Deploy the `supabase/functions/admin-delete-member` Edge Function with the Supabase CLI: `supabase login`, then `supabase functions deploy admin-delete-member --project-ref gmpoxfopckfhiohjpqeh`. Supabase provides the service-role secret to the function; never put it in the website.
7. Run [`supabase-intercom-migration.sql`](supabase-intercom-migration.sql) once in Supabase SQL Editor. It grants private Realtime channel access only to authenticated, active members.
8. Run [`supabase-member-qr-migration.sql`](supabase-member-qr-migration.sql) once in Supabase SQL Editor. It creates each member’s permanent QR pass and an admin-only RPC for checking riders into an EB.
9. Deploy the configured folder.
10. In Supabase Auth settings, set the site URL and allowed redirect URL to your published website address. If email confirmation is enabled, members confirm their email before logging in.

For the easiest no-build deploy, sign in to Netlify and drag this entire `cvt-boyzz-site` folder to [Netlify Drop](https://app.netlify.com/drop). It contains the home, ride agenda, EB meetups, garage, profile, admin, and Intercom pages plus the Supabase adapter/config and assets. You can redeploy the same folder after changing it.

## Install on Android and check in members

After deployment over HTTPS, open the site in Chrome on Android and choose **Install app** or **Add to Home screen**. Each active member opens **My profile**, then opens and saves or prints their permanent QR before meeting up. During an EB, an admin signs in, opens that EB, taps **Scan member pass**, and scans the rider’s code. The admin’s phone must be online to write the check-in; the rider’s phone does not need data or a current sign-in at the meetup. The app shell can reopen offline, but attendance is not queued offline.

Only the project URL and publishable key belong in the browser config. **Never put a secret or service-role key in the website.** Uploaded bike photos are resized to a 1,440 px longest edge and compressed to WebP or JPEG (target 900 KB) before upload; originals up to 15 MB are accepted and the Supabase per-file limit remains 5 MB. Admin account controls are protected by Supabase RPCs and row-level security. Disable and ban sign out the rider and block member actions until an admin restores access. Permanent removal deletes the Supabase Auth account, profile, bikes, bike photos, RSVPs, and attendance; authored ride events remain without an author profile. Admins can set another account to Aspirant, Member, or Admin, and the database prevents changing or removing the last active admin. Admin and profile pages require an authenticated Supabase session; logout clears the local session and protected pages re-check it when restored with the browser Back button. Public pages remain viewable when logged out. Intercom requires a signed-in active member, microphone permission, and HTTPS. It connects up to six phones using WebRTC; riders pair their Bluetooth headset to their own phone. Internet voice does not directly link motorcycle headsets. The microphone is muted except while the rider holds the talk control, and it is muted when the page is hidden.

## Demo features

- Members can RSVP or cancel an RSVP on a ride event.
- The event cards show how many local demo profiles are going.
- The demo admin can post and remove events.
- The bike gallery can be searched by bike model, rider, or note.
- The demo admin can create EB meetups and display a QR check-in link for riders to scan.
- QR images are generated by the QR Server API and need internet access. Add the published site address when generating the QR.

## Before inviting the whole group

With Supabase configured, accounts use Supabase Auth, and profiles, bikes, events, RSVPs, and attendance are shared. Without configuration, the site remains a local-only demo: data is stored in each visitor's browser and passwords are not securely handled. Do not use a personal password in the local demo.
