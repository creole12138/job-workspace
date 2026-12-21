const api = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const text = new TextEncoder();
async function hash(value) {
  const bytes = await crypto.subtle.digest("SHA-256", text.encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

export class CalendarError extends Error {}

// Workspace dates are local wall times without an offset. Reject impossible DST times.
export function instant(at, zone) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(at)) throw new CalendarError("date");
  const wall = Date.parse(at + "Z");
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, dateStyle: "short", timeStyle: "medium", hourCycle: "h23"
  });
  const local = ms => Date.parse(fmt.format(ms).replace(" ", "T") + "Z");
  let ms = wall;
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(ms)) break;
    const delta = wall - local(ms);
    if (!delta && new Date(wall).toISOString().startsWith(at)) return ms;
    ms += delta;
  }
  throw new CalendarError("date");
}

function plain(value) {
  return String(value || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export async function reconcile({ apps, owner, zone, reminders, home, token, now = Date.now(), request = fetch }) {
  const marker = await hash([home, owner]);
  const desired = new Map();
  for (const { id, data } of apps) {
    if (!data || (data.events != null && !Array.isArray(data.events))) throw new CalendarError("date");
    for (const [index, e] of (data.events || []).entries()) {
      if (!e.at || e.result === "已取消" || data.example) continue;
      const start = instant(e.at, zone);
      const end = start + Number(e.dur || 60) * 60000;
      if (!Number.isFinite(end) || end <= start) throw new CalendarError("date");
      if (end <= now) continue;
      const key = await hash([marker, id, e.uid || "legacy-" + index]);
      if (desired.has(key)) throw new CalendarError("date");
      const body = {
        summary: [data.company, data.role, e.type].filter(Boolean).join(" · "),
        description: [e.calendarNote, home].filter(Boolean).map(plain).join("\n"),
        visibility: "private",
        start: { dateTime: new Date(start).toISOString(), timeZone: zone },
        end: { dateTime: new Date(end).toISOString(), timeZone: zone },
        reminders: { useDefault: false, overrides: reminders.map(minutes => ({ method: "popup", minutes })) }
      };
      body.extendedProperties = { private: { jobOwner: marker, jobKey: key, jobVersion: await hash(body) } };
      desired.set(key, body);
    }
  }

  async function call(method, path, body, etag) {
    const res = await request(api + path, {
      method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json",
        ...(etag ? { "If-Match": etag } : {}) },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(12000)
    });
    if (method === "DELETE" && [404,410].includes(res.status)) return;
    if (!res.ok) throw new CalendarError(res.status === 401 ? "auth" : "google");
    if (method === "GET") return await res.json();
  }

  // Fetch only this user's tagged events. Read every page before planning deletions.
  const current = new Map();
  const query = new URLSearchParams({
    privateExtendedProperty: "jobOwner=" + marker, timeMin: new Date(now).toISOString(),
    fields: "nextPageToken,items(id,etag,extendedProperties,status,attendees(email),recurrence,recurringEventId)"
  });
  while (true) {
    const page = await call("GET", "?" + query);
    for (const event of page.items || []) {
      const tag = event.extendedProperties?.private;
      if (event.status === "cancelled" || tag?.jobOwner !== marker || !/^[0-9a-f]{64}$/.test(tag.jobKey)) continue;
      if (!event.id.startsWith("ab" + tag.jobKey) || !/^ab[0-9a-f]{96}$/.test(event.id)) continue;
      if (event.attendees?.length || event.recurrence || event.recurringEventId || current.has(tag.jobKey))
        throw new CalendarError("shared");
      current.set(tag.jobKey, event);
    }
    if (!page.nextPageToken) break;
    query.set("pageToken", page.nextPageToken);
  }
  for (const [key, body] of desired) {
    const old = current.get(key);
    if (!old) {
      const id = "ab" + key + crypto.randomUUID().replaceAll("-", "");
      await call("POST", "", { id, ...body });
    } else if (old.extendedProperties.private.jobVersion !== body.extendedProperties.private.jobVersion) {
      await call("PATCH", "/" + old.id, body, old.etag);
    }
    current.delete(key);
  }
  for (const old of current.values()) await call("DELETE", "/" + old.id, undefined, old.etag);
  return desired.size;
}
