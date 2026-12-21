import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { CalendarError, reconcile } from "./sync.js";

const env = (key: string) => Deno.env.get(key) || "";
const home = env("CALENDAR_HOME") || "https://creole12138.github.io/job-workspace/";
const redirect_uri = new URL("calendar-callback.html", home).href;
const scope = "https://www.googleapis.com/auth/calendar.events.owned";
const client_id = env("GOOGLE_CLIENT_ID"), client_secret = env("GOOGLE_CLIENT_SECRET");
const headers = {
  "Access-Control-Allow-Origin": new URL(home).origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS", "Cache-Control": "no-store"
};
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const encoder = new TextEncoder();
const base64 = (data: Uint8Array) => btoa(String.fromCharCode(...data));
const decode = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));

async function vault(owner: string, value: string, encrypt: boolean) {
  const key = await crypto.subtle.importKey("raw", decode(env("CALENDAR_TOKEN_KEY")), "AES-GCM", false, ["encrypt", "decrypt"]);
  const bytes = encrypt ? encoder.encode(value) : decode(value);
  const iv = encrypt ? crypto.getRandomValues(new Uint8Array(12)) : bytes.slice(0, 12);
  const options = { name: "AES-GCM", iv, additionalData: encoder.encode(owner) };
  if (encrypt) {
    const sealed = await crypto.subtle.encrypt(options, key, bytes);
    return base64(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
  }
  return new TextDecoder().decode(await crypto.subtle.decrypt(options, key, bytes.slice(12)));
}

async function googleToken(params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", body: new URLSearchParams({ client_id, client_secret, ...params }),
    signal: AbortSignal.timeout(12000)
  });
  const token = await res.json();
  if (!res.ok || !token.access_token) throw new CalendarError(token.error === "invalid_grant" ? "auth" : "google");
  return token;
}

Deno.serve(async req => {
  if (req.headers.get("origin") !== new URL(home).origin) return json({ error: "origin" }, 403);
  if (req.method === "OPTIONS") return new Response(null, { headers });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
    const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!bearer) return json({ error: "login" }, 401);
    const { data: { user }, error } = await db.auth.getUser(bearer);
    if (error || !user || user.is_anonymous) return json({ error: "login" }, 401);
    if (!client_id || !client_secret || decode(env("CALENDAR_TOKEN_KEY")).length !== 32)
      return json({ error: "setup" }, 503);
    const uid = user.id, input = await req.json(), action = input.action;
    const table = () => db.from("calendar_connections");
    const status = (r: any) => ({ connected: !!r?.encrypted_token, zone: r?.zone, reminders: r?.reminders, last: r?.last_sync });
    if (action === "status") {
      const { data, error } = await table().select("*").eq("user_id", uid).maybeSingle();
      if (error) throw error;
      return json(status(data));
    }
    if (action === "start") {
      const { error } = await table().upsert({ user_id: uid }, { ignoreDuplicates: true });
      if (error) throw error;
    }
    const lease = crypto.randomUUID();
    const { data: row, error: lockError } = await table().update({
      lease, busy_until: new Date(Date.now() + 180000).toISOString()
    }).eq("user_id", uid).lt("busy_until", new Date().toISOString()).select("*").maybeSingle();
    if (lockError) throw lockError;
    if (!row) return json({ error: "busy" }, 409);
    async function update(changes: Record<string, unknown>) {
      const { error } = await table().update(changes).eq("user_id", uid).eq("lease", lease).select("user_id").single();
      if (error) throw error;
      Object.assign(row, changes);
    }
    try {
      if (action === "start") {
        const state = crypto.randomUUID(), verifier = crypto.randomUUID() + crypto.randomUUID();
        const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
        const challenge = base64(new Uint8Array(digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
        const zone = row.encrypted_token ? row.zone : new Intl.DateTimeFormat("en", { timeZone: input.zone }).resolvedOptions().timeZone;
        await update({ oauth_state: state, verifier, expires_at: new Date(Date.now() + 600000).toISOString(), zone });
        const query = new URLSearchParams({ client_id, redirect_uri, scope, state, response_type: "code",
          access_type: "offline", prompt: "consent select_account", code_challenge: challenge, code_challenge_method: "S256" });
        return json({ url: "https://accounts.google.com/o/oauth2/v2/auth?" + query, state });
      }
      const clear = { oauth_state: null, verifier: null, expires_at: null };
      if (action === "finish") {
        if (!row.oauth_state || row.oauth_state !== input.state || !input.code || Date.parse(row.expires_at) < Date.now())
          throw new CalendarError("state");
        const code_verifier = row.verifier;
        await update(clear);
        const token = await googleToken({ grant_type: "authorization_code", code: input.code, redirect_uri, code_verifier });
        if (!token.refresh_token || !token.scope?.split(" ").includes(scope)) throw new CalendarError("auth");
        await update({ encrypted_token: await vault(uid, token.refresh_token, true), last_sync: null });
        return json(status(row));
      }
      if (!row.encrypted_token) return json(status(row));
      const refresh_token = await vault(uid, row.encrypted_token, false);
      if (action === "disconnect") {
        let revoked = false;
        try {
          const res = await fetch("https://oauth2.googleapis.com/revoke", {
            method: "POST", body: new URLSearchParams({ token: refresh_token }), signal: AbortSignal.timeout(10000)
          });
          revoked = res.ok || (res.status === 400 && (await res.json()).error === "invalid_token");
        } catch { /* Always remove local access even if Google is unavailable. */ }
        await update({ ...clear, encrypted_token: null, last_sync: null });
        return json({ ...status(row), revoked });
      }
      if (action !== "sync") return json({ error: "action" }, 400);
      if (input.reminders !== undefined) {
        const r = input.reminders;
        if (!Array.isArray(r) || !r.every(m => [1440, 60, 30, 15, 10].includes(m))) return json({ error: "settings" }, 400);
        await update({ reminders: [...new Set(r)] });
      }
      const { access_token } = await googleToken({ grant_type: "refresh_token", refresh_token });
      // Fail closed if PostgREST truncates the snapshot. Missing rows would look like deletions.
      const { data: apps, count, error } = await db.from("items").select("id,data", { count: "exact" })
        .eq("user_id", uid).eq("kind", "apps");
      if (error || !apps || apps.length !== count) throw new CalendarError("snapshot");
      const total = await reconcile({ apps, owner: uid, zone: row.zone, reminders: row.reminders, home, token: access_token });
      await update({ last_sync: new Date().toISOString() });
      return json({ ...status(row), total });
    } finally {
      await table().update({ lease: null, busy_until: new Date().toISOString() }).eq("user_id", uid).eq("lease", lease);
    }
  } catch (err) {
    return json({ error: err instanceof CalendarError ? err.message : "server" }, 502);
  }
});
