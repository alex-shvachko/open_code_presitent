// Integration test. Requires an installed OpenCode v2.6.7. No credentials required.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const exec = promisify(execFile)
const bin = process.env.OPENCODE_BIN || "opencode"
const root = mkdtempSync(join(tmpdir(), "oc-persist-test-"))
const dir = join(root, "project")
const home = join(root, "home")
mkdirSync(dir)
mkdirSync(home)
const env = {
  ...Object.fromEntries(["PATH", "SystemRoot", "TEMP", "TMP", "SHELL", "LANG", "USER"].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),
  HOME:home, USERPROFILE:home, XDG_CONFIG_HOME:join(home,"config"), XDG_CACHE_HOME:join(home,"cache"),
  XDG_STATE_HOME:join(home,"state"), XDG_DATA_HOME:join(home,"data"), LOCALAPPDATA:join(home,"local"),
  APPDATA:join(home,"roaming"), OPENCODE_DISABLE_AUTOUPDATE:"1", OPENCODE_DISABLE_MODELS_FETCH:"1", MOCK_KEY:"mock-local"
}
const router = process.env.TEST_ROUTER === "1"
const calls = []
const times = []
let plan = []
const server = createServer(async (req, res) => {
  let data = ""
  for await (const part of req) data += part
  const body = JSON.parse(data)
  calls.push(body)
  times.push(performance.now())
  const next = plan.shift() || "ok"
  const frame = (delta,finish_reason) => ({
    id:"chatcmpl_"+calls.length, created:1700000000, object:"chat.completion.chunk", model:"fake",
    choices:[{index:0,delta,finish_reason}]
  })
  const content = typeof next === "string" ? {content:next} : {
    tool_calls:[{index:0,id:"call_"+calls.length,type:"function",function:{name:next[0],arguments:JSON.stringify(next[1])}}]
  }
  const frames = [frame({role:"assistant",...content},null), {
    ...frame({}, content.tool_calls ? "tool_calls":"stop"), usage:{prompt_tokens:123,completion_tokens:30,total_tokens:153}
  }]
  res.writeHead(200,{"content-type":"text/event-stream"})
  res.end(frames.map(x => "data: "+JSON.stringify(x)+"\n\n").join("")+"data: [DONE]\n\n")
})
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve))
const provider = { name:"Mock", env:["MOCK_KEY"], package:"@opencode/ai/providers/openai-compatible",
  settings:{ baseURL:"http://127.0.0.1:"+server.address().port+"/v1" }, models:{fake:{name:"Mock"}} }
if (router) {
  provider.package = "@opencode/ai/providers/openrouter"
  provider.models = { "anthropic/claude-sonnet-4.6": {name:"Mock"} }
}
writeFileSync(join(dir,"opencode.json"),JSON.stringify({providers:{echo:provider}}))
const installer = fileURLToPath(new URL("../install.mjs", import.meta.url))
const tool = (n, name) => calls[n].tools?.some(t=>t.function.name===name) || false
async function run(task, responses, count) {
  calls.length = 0
  times.length = 0
  plan = [...responses]
  const pending = exec(bin, ["run","--standalone","-m",router?"echo/anthropic/claude-sonnet-4.6":"echo/fake","--title","Smoke","--format","json",task],
    {env,cwd:dir,timeout:25000,maxBuffer:1024*1024*4})
  // `opencode run` reads piped stdin, so an open pipe hangs it.
  pending.child.stdin.end()
  const {stdout} = await pending
  if (process.env.VERBOSE) console.log(task,stdout.slice(-2800), calls.map(c=>c.messages.at(-1)))
  assert.equal(calls.length,count,task+": unexpected inference count")
  console.log("PASS",task,"("+count+" model calls)")
  return stdout
}
try {
  const args = [installer,dir]
  if (process.env.TEST_ENGRAM) args.push("--engram="+process.env.TEST_ENGRAM)
  await exec(process.execPath,args,{env,cwd:dir})
  const done = ["finish_task",{outcome:"done",evidence:"Verified mock build.",// Quotes and backslashes once pushed stored notes past Engram's preview limit.
    lesson:("For cactus builds verify the archive before launching. " + 'Check "C:\\kit". '.repeat(11)).trim()}]
  await run("ordinary chat",[],1)
  assert(!tool(0,"finish_task") && !tool(0,"wait_for_event"))
  await run("/persist cactus archive",["early stop",done,"done"],3)
  assert(tool(0,"finish_task") && tool(0,"wait_for_event"))
  assert.match(JSON.stringify(calls[1].messages),/Task open\./)
  assert.match(JSON.stringify(calls[2].messages),/Lesson saved/)
  assert(!tool(2,"finish_task"))
  await run("/persist cactus recall",[["finish_task",{outcome:"blocked",evidence:"No build."}],"blocked"],2)
  assert.match(JSON.stringify(calls[0].messages),/verify the archive/)
  await run("/persist --steps=8 use full budget",[],8)
  assert(tool(6,"finish_task") && !tool(7,"finish_task"))
  assert(!JSON.stringify(calls[0].messages).includes("verify the archive"))
  await run("/persist --steps=12 finish after five stops",[...Array(5).fill("early"),done,"done"],7)
  assert.match(JSON.stringify(calls[6].messages),/Task closed as done/)
  await run("/persist --tokens=765 repeated early stops",[],5)
  await run("/persist --steps=2 short",[],2)
  assert(!tool(1,"finish_task") && !tool(1,"shell"))
  await run("/persist --tokens=120 stop at first boundary",[],1)
  await run("/persist timer",[["wait_for_event",{seconds:1}],done,"done"],3)
  assert.match(JSON.stringify(calls[1].messages),/Time elapsed/)
  await run("/persist --tokens=120 cap after tool",[["wait_for_event",{seconds:1}],"done"],2)
  assert(!tool(1,"finish_task") && !tool(1,"shell"))
  const shell = ["shell",{command:'node -e "setTimeout(()=>{},2000)"',background:true}]
  await run("/persist background event",[shell,["wait_for_event",{}],done,"done"],4)
  const result = calls[2].messages.filter(m => m.role === "tool").at(-1).content
  assert.match(result,/Shell .*exit code 0/)
  assert(times[2]-times[0]>=1900)
  assert(!JSON.stringify(calls[2].messages).includes("Task open."))
  console.log("No model requests during wait. Gap in ms",Math.round(times[2]-times[1]))
  console.log("All OpenCode integration checks passed.")
} finally {
  server.close()
  rmSync(root,{recursive:true,force:true})
}
