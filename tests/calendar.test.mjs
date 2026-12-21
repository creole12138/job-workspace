import test from "node:test";
import assert from "node:assert/strict";
import { instant, reconcile } from "../supabase/functions/calendar/sync.js";

const ctx = { owner:"user", zone:"Asia/Singapore", token:"example", home:"https://example.org/",
  reminders:[1440,30], now:Date.parse("2026-12-01T00:00:00Z") };
const app = () => ({ id:"a", data:{ company:"虚构公司", role:"PM", notes:"secret", nextStep:"secret",
  events:[{type:"一面", at:"2026-12-23T14:00", dur:45, calendarNote:"<link>"}] } });
function mock() {
  const events = new Map(), writes = [];
  async function request(url, options) {
    const {method,body} = options;
    const u = new URL(url);
    assert.equal(u.origin,"https://www.googleapis.com");
    assert.match(u.pathname,/^\/calendar\/v3\/calendars\/primary\/events(\/\w+)?$/);
    if(method==="GET"){
      assert.match(u.searchParams.get("privateExtendedProperty"),/^jobOwner=/);
      return Response.json({items:[...events.values()]});
    }
    const value = body && JSON.parse(body);
    const id = value?.id || u.pathname.split("/").pop();
    if(method==="POST")assert(!events.has(id));
    else assert.equal(options.headers["If-Match"],"etag");
    if(method==="DELETE")events.delete(id);
    else events.set(id,{...value,id,etag:"etag"});
    writes.push(method);
    return new Response(null,{status:204});
  }
  return {events,writes,sync:(apps,args={})=>reconcile({...ctx,apps,request,...args})};
}
test("create once, reschedule legacy event in place and limit shared details",async()=>{
  const {events,writes,sync}=mock(), a=app();
  a.data.events.push({at:"2020-01-01T11:00"},{at:""});
  assert.equal(await sync([a]),1);
  const [event]=events.values();
  assert.equal(event.start.dateTime,"2026-12-23T06:00:00.000Z");
  assert.equal(event.end.dateTime,"2026-12-23T06:45:00.000Z");
  assert.equal(event.summary,"虚构公司 · PM · 一面");
  assert.equal(event.visibility,"private");
  assert.equal(event.description,"&lt;link&gt;\nhttps://example.org/");
  assert(!JSON.stringify(event).includes("secret"));
  assert.deepEqual(event.reminders.overrides.map(r=>r.minutes),[1440,30]);
  await sync([a]);
  Object.assign(a.data.events[0],{uid:"legacy-0",at:"2026-12-24T15:00"});
  await sync([a],{reminders:[]});
  assert.equal(events.get(event.id).start.dateTime,"2026-12-24T07:00:00.000Z");
  assert.deepEqual(events.get(event.id).reminders.overrides,[]);
  assert.deepEqual(writes,["POST","PATCH"]);
});
test("remove only matching private events, preserve other calendars and stable IDs",async()=>{
  const {events,writes,sync}=mock(),a=app();
  a.data.events.push({uid:"u2",at:"2026-12-30T10:00",type:"笔试"});
  await sync([a]);
  const [first,second]=events.values();
  events.set("personal",{id:"personal"});
  events.set("copy",{...first,id:"copy"});
  await sync([],{owner:"someone-else"});
  a.data.events.shift();
  await sync([a]);
  assert(events.has(second.id));
  await sync([]);
  assert.deepEqual([...events.keys()],["personal","copy"]);
  assert.deepEqual(writes,["POST","POST","DELETE","DELETE"]);
});
test("no destructive changes for bad snapshots, invited guests or failed listing",async()=>{
  const {events,writes,sync}=mock(),a=app();
  await sync([a]);
  await assert.rejects(sync([{data:{events:"invalid"}}]),/date/);
  const [event]=events.values();
  event.attendees=[{email:"test@example.org"}];
  await assert.rejects(sync([]),/shared/);
  await assert.rejects(sync([],{request:async()=>new Response("",{status:403})}),/google/);
  assert.deepEqual(writes,["POST"]);
});
test("cancelling one of two same-name rounds preserves the other event",async()=>{
  const {events,writes,sync}=mock(), a=app();
  a.data.events.push({...a.data.events[0],uid:"other",at:"2026-12-24T14:00"});
  await sync([a]);
  const [,second]=events.values();
  a.data.events[0].result="已取消";
  await sync([a]);
  assert.deepEqual([...events.keys()],[second.id]);
  assert.deepEqual(writes,["POST","POST","DELETE"]);
});
test("summer and winter offsets and DST gaps",()=>{
  assert.equal(instant("2026-07-01T12:00","America/New_York"),Date.parse("2026-07-01T16:00Z"));
  assert.equal(instant("2026-12-01T12:00","America/New_York"),Date.parse("2026-12-01T17:00Z"));
  assert.throws(()=>instant("2026-03-08T02:30","America/New_York"),/date/);
});
