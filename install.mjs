// Project-only installation. No package manager, credentials or configuration edits.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync, copyFileSync, chmodSync, realpathSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve, isAbsolute } from "node:path"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"

const base = fileURLToPath(new URL(".", import.meta.url))
const [where, option="", ...extra] = process.argv.slice(2)
const sha = bytes => createHash("sha256").update(bytes).digest("hex")
function assert(ok, why) { if (!ok) throw new Error(why) }
const json = where => JSON.parse(readFileSync(where, "utf8"))
const inspect = path => lstatSync(path, {throwIfNoEntry:false})
function safeDir(path) {
  const stat = inspect(path)
  if (stat) assert(stat.isDirectory(), "Expected a real directory, not a link or file at " + path)
  else mkdirSync(path)
}

// Windows searches the current folder and PATH first, where a different curl or tar may sit.
const system = name => process.platform === "win32"
  ? join(process.env.SystemRoot || "C:\\Windows", "System32", name + ".exe") : name

function getEngram() {
  const platform = ({darwin:"darwin",linux:"linux",win32:"windows"})[process.platform]
  const arch = ({x64:"amd64",arm64:"arm64"})[process.arch]
  const win = platform === "windows"
  const file = "engram_3.9.0_"+platform+"_"+arch+(win?".zip":".tar.gz")
  const expected = json(join(base,"engram-3.9.0.json"))[file]
  assert(expected, "No pinned Engram build for this platform. Supply --engram=/absolute/path.")
  const name = win ? "engram.exe" : "engram"
  const temp = mkdtempSync(join(tmpdir(),"persist-"))
  try {
    const archive = join(temp,file)
    const url = "https://github.com/Gentleman-Programming/engram/releases/download/v3.9.0/"+file
    console.log("Downloading and checking "+file)
    execFileSync(system("curl"),["-q","-fsSL","--proto","=https","--max-time","100","-o",archive,url],{stdio:"inherit"})
    assert(sha(readFileSync(archive)) === expected, "Engram checksum failed.")
    execFileSync(system("tar"),["-xf",archive,"-C",temp,name],{stdio:"inherit"})
    const src = join(temp,name)
    assert(lstatSync(src).isFile(), "Expected an Engram binary.")
    const dir = join(homedir(),".opencode-persist-kit")
    safeDir(dir)
    const path = join(dir,"3.9.0-"+name)
    if (inspect(path)) assert(lstatSync(path).isFile() && sha(readFileSync(path))===sha(readFileSync(src)), "Unexpected cache contents at "+path)
    else copyFileSync(src,path,1)
    if (!win) chmodSync(path,0o755)
    return path
  } finally { rmSync(temp,{recursive:true,force:true}) }
}

function files(dir, prefix="") {
  const result = {}
  for (const f of readdirSync(join(dir,prefix),{withFileTypes:true})) {
    const p = prefix+f.name
    if (f.isDirectory()) Object.assign(result,files(dir,p+"/"))
    else {
      assert(f.isFile(), "Unexpected link or special file at "+p)
      if (p!==".persist-install.json") result[p] = sha(readFileSync(join(dir,p)))
    }
  }
  return result
}

function run() {
  assert(where && !where.startsWith("--") && !extra.length && (!option || ["--engram","--remove"].includes(option) || option.startsWith("--engram=")),
    "Usage: node install.mjs <project-directory> [--engram | --engram=/absolute/path | --remove]")
  const project = realpathSync(resolve(where))
  assert(lstatSync(project).isDirectory(),"Choose an existing project directory.")
  const oc = join(project,".opencode")
  const parent = join(oc,"plugins")
  const dest = join(parent,"persist-kit")
  let existing
  let engram = ""
  if (option==="--remove" && !inspect(dest)) return console.log("Already removed.")
  safeDir(oc)
  safeDir(parent)
  if (inspect(dest)) {
    const manifest = join(dest,".persist-install.json")
    assert(lstatSync(dest).isDirectory() && inspect(manifest)?.isFile(), "Unmanaged installation at "+dest)
    const previous = json(manifest)
    assert(previous.id==="persist-kit" && JSON.stringify(previous.files)===JSON.stringify(files(dest)), "Local edits detected. Back up and move "+dest+" before reinstalling.")
    if (option==="--remove") {
      rmSync(dest,{recursive:true})
      return console.log("Removed plugin. Saved notes and any Engram binary are retained.")
    }
    engram = json(join(dest,"settings.json")).engram
    assert(!option || (option==="--engram" && engram) || (engram && option==="--engram="+engram),
      "Use --remove before changing memory stores.")
    existing = previous.files
  }
  const globalDir = join(process.env.XDG_CONFIG_HOME || join(homedir(),".config"),"opencode","plugins")
  for (const d of [parent,globalDir]) for (const name of ["persist-kit","persist-kit.ts","persist-kit.js"]) {
    if (existing && join(d,name)===dest) continue
    assert(!inspect(join(d,name)),"Duplicate persist-kit at "+join(d,name))
  }
  if (!existing && option==="--engram") engram = getEngram()
  else if (!existing && option.startsWith("--engram=")) {
    const path = option.slice("--engram=".length)
    assert(isAbsolute(path), "Use an absolute path to an existing Engram binary.")
    engram = realpathSync(path)
  }
  if (!existing && engram) {
    const version = execFileSync(engram,["version"],{timeout:5000,encoding:"utf8"})
    assert(/engram\s+v?3\./i.test(version),"Expected Engram 3.x")
  }
  const stage = mkdtempSync(join(oc,".persist-install-"))
  try {
    for (const path of Object.keys(files(join(base,"plugin")))) {
      const dst = join(stage,path)
      mkdirSync(join(dst,".."),{recursive:true})
      copyFileSync(join(base,"plugin",path),dst)
    }
    writeFileSync(join(stage,"settings.json"),JSON.stringify({engram})+"\n")
    // Machine-specific settings stay out of the project's source control.
    writeFileSync(join(stage,".gitignore"),"*\n")
    const next = files(stage)
    if (existing && JSON.stringify(existing)===JSON.stringify(next)) return console.log("Already up to date.")
    writeFileSync(join(stage,".persist-install.json"),JSON.stringify({id:"persist-kit",files:next})+"\n")
    if (existing) {
      assert(JSON.stringify(files(dest))===JSON.stringify(existing),"Plugin changed during upgrade. Try again.")
      const backup = stage+"-old"
      renameSync(dest,backup)
      try { renameSync(stage,dest) }
      catch (error) { renameSync(backup,dest); throw error }
      rmSync(backup,{recursive:true})
    } else renameSync(stage,dest)
    console.log((existing ? "Updated " : "Installed ")+dest+" with "+(engram?"Engram":"OpenCode local memory")+". Reload OpenCode and use /persist <task>.")
  } finally { if (existsSync(stage)) rmSync(stage,{recursive:true,force:true}) }
}
try { run() } catch (e) { console.error(e.message); process.exitCode=1 }
