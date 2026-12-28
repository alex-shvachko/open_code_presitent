import { createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
const run = promisify(execFile)
const hash = s => createHash("sha256").update(s).digest("hex").slice(0, 20)
const words = s => new Set(s.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) || [])

export function clean(value) {
  if (typeof value !== "string") return ""
  const text = value.trim().replace(/\s+/g, " ")
  if (text.length > 240 || /[\x00-\x1f]|sk-[\w-]{12,}|gh[pousr]_|bearer\s+|private key|(?:token|password|passwd|secret|api[_ -]?key)\s*[:=]|https?:\/\/\S+@|[\w.+-]+@[\w.-]+\.\w+|[A-Za-z0-9_/-]{48,}/i.test(text)) return ""
  return text
}

export function rank(notes, task) {
  const query = words(task)
  return notes.map(n => {
    const score = [...words(n?.text || "")].reduce((s, w) => s + Number(query.has(w)), 0)
    return { ...n, score }
  }).filter(n => clean(n.text) && n.score)
    .sort((a, b) => b.score - a.score || b.time - a.time).slice(0, 3)
}

export function memory(ctx, binary = "") {
  const project = "persist-" + hash(ctx.location.project?.directory || ctx.location.directory)
  const key = "notes/" + project
  const cli = async args => (await run(binary, [...args, "--project", project], {
    windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024,
    env: { ...process.env, ENGRAM_NO_UPDATE_CHECK: "1" }
  })).stdout
  async function load() {
    if (!binary) return (await ctx.storage.get(key)) || []
    const output = await cli(["search", "PersistLesson", "--limit", "100"])
    const entries = []
    for (const line of output.split(/\r?\n/)) {
      const json = line.trim().match(/^PersistNote (\{.*\})$/)
      if (!json) continue
      try {
        const n = JSON.parse(json[1])
        if (clean(n.text) && Number.isFinite(n.time)) entries.push(n)
      } catch { /* ignore incomplete CLI previews */ }
    }
    return entries
  }
  let pending = Promise.resolve()
  async function save(text) {
    const normalized = clean(text)
    if (!normalized) return "Lesson skipped. Use at most 240 characters without sensitive data."
    const item = { text: normalized, time: Date.now() }
    const id = hash(normalized.toLowerCase())
    if (binary) {
      await cli(["save", "PersistLesson " + id, "PersistNote " + JSON.stringify(item), "--topic", "lesson/" + id])
    } else {
      const old = await load()
      await ctx.storage.set(key, [item, ...old.filter(n => n.text.toLowerCase() !== normalized.toLowerCase())].slice(0, 50))
    }
    return "Lesson saved."
  }
  return {
    recall: async task => rank(await load(), task).map(n => n.text),
    save(text) {
      const result = pending.then(() => save(text))
      pending = result.catch(() => {})
      return result
    }
  }
}
