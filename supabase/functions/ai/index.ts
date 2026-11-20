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
  let input: { system?: string; messages?: any[]; max_tokens?: number; web?: boolean; fetch_url?: string };
  try { input = await req.json(); } catch { return json(400, { error: "请求格式不对" }); }
  if (!Array.isArray(input.messages) || !input.messages.length) return json(400, { error: "缺少内容" });
  // Optional: read a link on the server (the browser can't, because of CORS) and hand its content to Claude.
  if (input.fetch_url) {
    let url: URL;
    try { url = new URL(String(input.fetch_url)); } catch { return json(400, { error: "链接格式不对" }); }
    if (!/^https?:$/.test(url.protocol)) return json(400, { error: "只支持 http / https 链接" });
    let page: Response;
    try {
      page = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (job-workspace)" }, redirect: "follow", signal: AbortSignal.timeout(15000) });
    } catch { return json(502, { error: "打不开这个链接，请检查链接或改为上传 PDF" }); }
    if (!page.ok) return json(502, { error: `这个链接打不开（${page.status}），可能需要登录，请改为上传 PDF` });
    const type = page.headers.get("content-type") ?? "";
    let block: unknown;
    if (type.includes("pdf")) {
      const buf = new Uint8Array(await page.arrayBuffer());
      let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      block = { type: "document", source: { type: "base64", media_type: "application/pdf", data: btoa(bin) } };
    } else {
      const html = await page.text();
      const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 100000);
      if (text.length < 200) return json(422, { error: "这个链接里读不到正文，可能需要登录，请改为上传 PDF" });
      block = { type: "text", text: `【链接内容：${url.href}】\n${text}` };
    }
    const last = input.messages[input.messages.length - 1];
    last.content = [block, ...(typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content)];
  }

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
