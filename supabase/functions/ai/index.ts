// Supabase Edge Function: forwards AI requests from the job workspace to the Claude API.
// The API key stays here as a secret and never reaches the browser.
// Secrets to set in Supabase: ANTHROPIC_API_KEY (required), ALLOWED_EMAILS (comma-separated, recommended),
// ANTHROPIC_MODEL (optional, default claude-sonnet-5-5).

const MODEL = Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5";
const MAX_TOKENS_CAP = 12000;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST only" });

  // 1. Only signed-in users of this project, and only the allowed emails.
  const auth = req.headers.get("Authorization") ?? "";
  const apikey = req.headers.get("apikey") ?? "";
  const u = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, { headers: { Authorization: auth, apikey } });
  if (!u.ok) return json(401, { error: "请先登录" });
  const user = await u.json();
  const allow = (Deno.env.get("ALLOWED_EMAILS") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allow.length && !allow.includes(String(user.email ?? "").toLowerCase())) return json(403, { error: "这个账号没有开通 AI 功能" });

  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json(500, { error: "还没有设置 ANTHROPIC_API_KEY" });

  // 2. Build the request. The browser sends system + messages; model and limits are fixed here.
  let input: { system?: string; messages?: unknown[]; max_tokens?: number; web?: boolean };
  try { input = await req.json(); } catch { return json(400, { error: "请求格式不对" }); }
  if (!Array.isArray(input.messages) || !input.messages.length) return json(400, { error: "缺少内容" });
  const body: Record<string, unknown> = {
    model: MODEL,
    max_tokens: Math.min(Number(input.max_tokens) || 4000, MAX_TOKENS_CAP),
    system: String(input.system ?? ""),
    messages: input.messages,
    stream: true,
  };
  if (input.web) body.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }];

  const call = () => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  let r = await call();
  if (!r.ok && body.tools) { delete body.tools; r = await call(); } // web search unavailable → retry without it
  if (!r.ok) return json(r.status, { error: (await r.text()).slice(0, 500) });

  // 3. Stream Claude's reply straight back to the page.
  return new Response(r.body, { headers: { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
});
