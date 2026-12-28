// Offline installer lifecycle in a temporary project. No download.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, appendFileSync, existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const installer = fileURLToPath(new URL("../install.mjs", import.meta.url))

test("install, reinstall, refuse local edits, remove",t=>{
  const root=mkdtempSync(join(tmpdir(),"persist-install-test-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const project=join(root,"my project")
  mkdirSync(project)
  const env={...process.env,XDG_CONFIG_HOME:join(root,"config")}
  const install=(...args)=>execFileSync(process.execPath,[installer,project,...args],{env,encoding:"utf8",stdio:"pipe"})
  const dest=join(project,".opencode","plugins","persist-kit")
  assert.match(install(),/Installed/)
  assert.equal(readFileSync(join(dest,".gitignore"),"utf8"),"*\n")
  assert.equal(JSON.parse(readFileSync(join(dest,"settings.json"),"utf8")).engram,"")
  assert.match(install(),/Already up to date/)
  assert.throws(()=>install("--engram"),/before changing memory stores/)
  appendFileSync(join(dest,"index.js"),"// edit\n")
  assert.throws(()=>install(),/Local edits detected/)
  assert.throws(()=>install("--remove"),/Local edits detected/)
  rmSync(dest,{recursive:true})
  install()
  assert.match(install("--remove"),/Removed/)
  assert(!existsSync(dest))
  assert.match(install("--remove"),/Already removed/)
})
