import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import {execFileSync} from "node:child_process";
const source=(process.env.STAGED?execFileSync("git",["show",":index.html"],{encoding:"utf8"}):fs.readFileSync("index.html","utf8")).split("<script>")[1].split("</script>")[0];
function workspace(){
  const el={classList:{toggle(){},add(){},remove(){}},style:{},dataset:{},addEventListener(){}};
  const context={document:{querySelector:()=>el,querySelectorAll:()=>[],addEventListener(){}},addEventListener(){},location:{hash:"",origin:"https://example.com",pathname:"/"},supabase:{createClient:()=>({auth:{onAuthStateChange(){}}})},crypto,Intl};
  context.structuredClone=structuredClone;
  context.window=context;
  vm.createContext(context);
  const run=s=>vm.runInContext(s,context);
  run(source);
  run("DEMO=true;Object.assign(S,demoData());normalizeRounds()");
  return run;
}
test("legacy rounds migrate once, stage and history preserved",()=>{
  const run=workspace();
  assert.equal(run("S.apps[1].stage"),"面试中");
  assert.equal(run("currentRound(S.apps[1]).type"),"二面");
  assert.equal(run("S.apps[1].events[0].result"),"已通过");
  assert.equal(run("failStage(S.apps[4])"),"面试中");
  assert.equal(run("normalizeRounds();roundsOf('d2').length"),2);
  assert.match(run("statsHTML()"),/各轮淘汰率/);
  assert.match(run("editApp('d2');document.querySelector('').innerHTML"),/添加轮次/);
});
test("cards distinguish upcoming interviews from completed rounds without duplicate labels",()=>{
  const run=workspace();
  const html=run("const a=S.apps[0];a.events[1].result='已通过';a.nextStep='等 HR 反馈一面结果';cardHTML(a)");
  assert.match(html,/class="one">一面</);
  assert.match(html,/等 HR 反馈一面结果/);
  assert.equal(html.match(/已通过/g).length,1);
  assert.doesNotMatch(html,/第 1 轮|round-time/);
  const upcoming=run("a.events[1].type='交叉面';delete a.events[1].result;cardHTML(a)");
  assert.match(upcoming,/第 1 轮 · 交叉面/);
  assert.match(upcoming,/round-time/);
  assert.match(upcoming,/待面试/);
});
test("same-name rounds keep separate preps and reviews after reorder",()=>{
  const run=workspace();
  run("const a=S.apps[1];a.events.forEach(e=>e.type='业务面');a.events.reverse();linkRounds(a)");
  assert.equal(run("reviewsOfRound(roundsOf('d2')[0]).length"),0);
  assert.equal(run("reviewsOfRound(roundsOf('d2')[1]).length"),1);
  assert.match(run("roundsOf('d2')[1].label"),/第 2 轮/);
  assert.equal(run("a.events[0].result='已取消';allEvents().filter(e=>e.app.id==='d2').length"),1);
});
