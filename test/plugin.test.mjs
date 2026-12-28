import { test } from "node:test"
import assert from "node:assert/strict"
import plugin, { parse } from "../plugin/index.js"
import { clean, memory, rank } from "../plugin/memory.js"

async function host(t, preset={}) {
  const hooks={}, commands={}, tools={...preset}, notices=[], interrupted=[], data=new Map(), info={}
  let seq=0
  const ctx={
    location:{directory:"/demo",project:{directory:"/demo"}},
    storage:{get:k=>data.get(k),set:(k,v)=>data.set(k,v)},
    event:{async *subscribe() {}},
    command:{transform:fn=>fn({add:c=>commands[c.name]=c})},
    tool:{transform:fn=>fn({get:n=>tools[n],add:c=>tools[c.name]=c})},
    session:{
      get: async()=>info,
      hook: (n,fn)=>hooks[n]=fn,
      interrupt:async e=>interrupted.push(e),
      synthetic:async e=>notices.push(e),
      prompt:async e=>hooks.prompt({sessionID:e.sessionID,prompt:{text:e.text}, messageID:++seq})
    }
  }
  const dispose=await plugin.setup(ctx)
  t.after(dispose)
  const start=(id="s")=>commands.persist.execute({sessionID:id,prompt:{text:"fix the cactus build"}})
  const idle=(id="s",background=[])=>hooks["experimental.idle"]({sessionID:id,background})
  const event=async(id="s",messages=[])=>{
    const e={tools:{...tools,read:{}},system:[],messages,sessionID:id}
    await hooks.context(e)
    return e
  }
  return {ctx,info,data,tools,commands,start,event,idle,notices,interrupted}
}

test("flags and upper bounds",()=>{
  assert.equal(parse("/persist --minutes=2 --steps=8 fix me").limits.steps,8)
  for (const text of ["","--unknown=2 x","--steps=1 x","--minutes=0 x","--tokens=2000001 x"])
    assert.throws(()=>parse("/persist "+text))
})
test("session isolation, cancellation and cancellable wait",async t=>{
  const h=await host(t)
  await h.start()
  assert(!(await h.event("other")).tools.finish_task)
  const wait=h.tools.wait_for_event.execute({seconds:300},{sessionID:"s",signal:new AbortController().signal})
  await h.commands["persist-stop"].execute({sessionID:"s"})
  assert.match((await wait).content,/ended/)
  await h.idle()
  assert.deepEqual(h.interrupted,[{sessionID:"s"}])
  assert.equal(h.notices.length,0)
})
test("user steering supersedes the task",async t=>{
  const h=await host(t)
  await h.start()
  await h.ctx.session.prompt({sessionID:"s",text:"Stop and explain"})
  await h.idle()
  assert.equal(h.notices.length,0)
})
test("native idle wake and simultaneous idle signals never double-send",async t=>{
  const h=await host(t)
  await h.start()
  await h.idle("s",[{sessionID:"s",kind:"shell"}])
  assert.equal(h.notices.length,0)
  await Promise.all([h.idle(),h.idle()])
  assert.equal(h.notices.length,1)
})
test("finish requires evidence, blocked does not train",async t=>{
  const h=await host(t)
  await h.start()
  await h.tools.finish_task.execute({outcome:"done",evidence:" "},{sessionID:"s"})
  await h.idle()
  assert.equal(h.notices.length,1)
  await h.tools.finish_task.execute({outcome:"blocked",evidence:"missing input",lesson:"discard me"},{sessionID:"s"})
  await h.idle()
  assert.equal(h.notices.length,1)
  assert.equal(h.data.size,0)
})
test("skip child, persistent variant and visible goal",async t=>{
  const h=await host(t)
  h.info.parentID="p"
  await assert.rejects(h.start())
  delete h.info.parentID
  h.info.model={variant:"persistent"}
  await assert.rejects(h.start())
  delete h.info.model
  await h.start()
  assert(!(await h.event("s",[{metadata:{goalID:"goal"}}])).tools.finish_task)
  await h.idle()
  assert.equal(h.notices.length,0)
})
test("don't replace a preexisting tool",async t=>{
  const h=await host(t,{finish_task:{legacy:true}})
  await h.start()
  assert((await h.event()).tools.finish_task.legacy)
  await h.idle()
  assert.equal(h.notices.length,0)
})
test("notes are filtered, deduplicated and isolated by project",async t=>{
  const h=await host(t)
  const m=memory(h.ctx)
  assert(!clean("password=xyz"))
  await Promise.all([m.save("cactus check"),m.save("cactus check"),m.save("other build")])
  assert.deepEqual(await m.recall("cactus"),["cactus check"])
  h.ctx.location.project.directory="/other"
  assert.deepEqual(await memory(h.ctx).recall("cactus"),[])
})
test("deadline releases a wait and suppresses a continuation",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"]})
  const h=await host(t)
  await h.start()
  const wait=h.tools.wait_for_event.execute({seconds:300},{sessionID:"s",signal:new AbortController().signal})
  t.mock.timers.tick(16*60*1000)
  await wait
  await h.idle()
  assert.equal(h.notices.length,0)
})

test("continues beyond three early stops and deduplicates sequential idle events",async t=>{
  const h=await host(t)
  await h.start()
  for(let i=1;i<=6;i++){
    await h.event()
    await h.idle()
    await h.idle()
    assert.equal(h.notices.length,i)
    assert.equal(h.notices.at(-1).metadata.afterStep,i)
  }
  await h.tools.finish_task.execute({outcome:"done",evidence:"Tests passed."},{sessionID:"s"})
  await h.idle()
  assert.equal(h.notices.length,6)
})
test("pending event wait stays quiet past five minutes, ends at the deadline",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"]})
  const h=await host(t)
  await h.start()
  await h.event()
  let result
  const wait=h.tools.wait_for_event.execute({},{sessionID:"s",signal:new AbortController().signal})
    .then(res=>{result=res.content})
  t.mock.timers.tick(14*60*1000)
  await h.idle()
  assert.equal(result,undefined)
  assert.equal(h.notices.length,0)
  t.mock.timers.tick(60*1000)
  await wait
  assert.match(result,/budget exhausted/i)
  await h.idle()
  assert.equal(h.notices.length,0)
})
test("token budget wins over a continuation",async t=>{
  const h=await host(t)
  h.info.tokens={input:1000}
  await h.start()
  await h.event()
  h.info.tokens={input:108000,output:2000,reasoning:1000,cache:{read:10000,write:0}}
  await h.idle()
  assert.equal(h.notices.length,0)
})

test("common words alone do not recall a note",()=>{
  const notes=[{text:"Run the linter for this repo",time:1}]
  assert.deepEqual(rank(notes,"fix the build for this"),[])
  assert.equal(rank(notes,"why does the linter fail").length,1)
})
test("secret filter catches key formats without rejecting ordinary words",()=>{
  for (const text of ["task-scheduler-service needs a rebuild","check risk-assessment-module first"])
    assert.equal(clean(text),text)
  const fake = [["sk","a1b2c3d4e5f6g7"],["AKIA","ABCDEFGHIJKLMNOP"],["AIza","x".repeat(35)],["xoxb","12345"],["eyJhbGciOiJ9.","eyJzdWIiOiIxIn0"]]
  for (const [a,b] of fake) assert.equal(clean("use "+a+(a==="sk"||a==="xoxb"?"-":"")+b),"",a)
  assert.equal(clean('{"password": "x"}'),"")
})
test("skill frontmatter is stripped from the guides",async t=>{
  const h=await host(t)
  await h.start()
  const system=(await h.event()).system[0].text
  assert(!/^(name|description):/m.test(system))
  assert.match(system,/call finish_task with the blocker/)
})
test("-- ends flag parsing even before a newline",()=>{
  assert.equal(parse("/persist --steps=3 --\n--check the flag").task,"--check the flag")
})
