import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://cvt-boyzz-pampanga.netlify.app",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authHeader = request.headers.get("Authorization");
  if (!supabaseUrl || !anonKey || !serviceRoleKey || !authHeader) {
    return json({ error: "Server configuration or authorization is missing" }, 401);
  }

  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: caller, error: callerError } = await callerClient.auth.getUser();
  if (callerError || !caller.user) return json({ error: "Sign in as an admin first" }, 401);

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: callerProfile, error: profileError } = await adminClient
    .from("profiles")
    .select("id,role,account_status")
    .eq("id", caller.user.id)
    .maybeSingle();
  if (profileError) return json({ error: "Could not verify admin access" }, 500);
  if (!callerProfile || callerProfile.role !== "admin" || callerProfile.account_status !== "active") {
    return json({ error: "Only active admins can remove accounts" }, 403);
  }

  let userId: string;
  try {
    const body = await request.json();
    userId = String(body.user_id || "");
  } catch {
    return json({ error: "A valid user_id is required" }, 400);
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return json({ error: "A valid user_id is required" }, 400);
  }
  if (userId === caller.user.id) return json({ error: "You cannot remove your own account" }, 400);

  const { data: target, error: targetError } = await adminClient
    .from("profiles")
    .select("id,role,account_status")
    .eq("id", userId)
    .maybeSingle();
  if (targetError) return json({ error: "Could not load the selected account" }, 500);
  if (!target) return json({ error: "Account not found" }, 404);

  if (target.role === "admin" && target.account_status === "active") {
    const { count, error: countError } = await adminClient
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin")
      .eq("account_status", "active");
    if (countError) return json({ error: "Could not verify the active admin count" }, 500);
    if ((count || 0) <= 1) return json({ error: "Keep at least one active admin" }, 409);
  }

  const { data: bikes, error: bikesError } = await adminClient
    .from("bikes")
    .select("image_path")
    .eq("owner_id", userId)
    .not("image_path", "is", null);
  if (bikesError) return json({ error: "Could not prepare the account’s bike photos for removal" }, 500);
  const paths = (bikes || []).map((bike) => bike.image_path).filter(Boolean);
  if (paths.length) {
    const { error: storageError } = await adminClient.storage.from("bike-photos").remove(paths);
    if (storageError) return json({ error: "Could not remove the account’s bike photos; the account was not deleted" }, 500);
  }

  // The migration sets events.created_by to ON DELETE SET NULL so public ride
  // history remains while the auth profile, bikes, RSVPs, and attendance cascade.
  const { error: deleteError } = await adminClient.auth.admin.deleteUser(userId);
  if (deleteError) return json({ error: deleteError.message }, 500);
  return json({ success: true });
});
