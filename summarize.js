#!/usr/bin/env node
/**
 * Fill the summary cache for files that have no top comment: one line per file
 * from a local OpenAI-compatible model, keyed by git blob hash (only changed
 * files are ever redone). Run when the GPU is idle:
 *   node summarize.js <repo-dir> [--limit 40]
 * Env: CODEMAP_LLM_URL (default http://127.0.0.1:8082/v1), CODEMAP_LLM_MODEL.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CACHE_FILE, gitFiles, loadCache, purposeOf } from './map.js'

const dir = process.argv[2]
const limit = Number(process.argv[process.argv.indexOf('--limit') + 1]) || 40
const url = process.env.CODEMAP_LLM_URL ?? 'http://127.0.0.1:8082/v1'
const model = process.env.CODEMAP_LLM_MODEL ?? 'qwen3.8-flash-next-iq2_xs'
if (!dir) { console.error('usage: summarize.js <repo-dir> [--limit N]'); process.exit(2) }

const files = gitFiles(dir)
if (!files) { console.error(`${dir}: not a git repo`); process.exit(1) }
const cache = loadCache()
const todo = files.filter(f => !cache[f.hash]).filter(f => {
  try { return !purposeOf(readFileSync(join(dir, f.path), 'utf8')) } catch { return false }
}).slice(0, limit)

let done = 0
for (const f of todo) {
  const code = readFileSync(join(dir, f.path), 'utf8').slice(0, 6000)
  const res = await fetch(`${url}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model, max_tokens: 80, temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false }, reasoning_effort: false,
      messages: [{ role: 'user', content: `File ${f.path}:\n\n${code}\n\nIn ONE short sentence (max 20 words), what does this file do? Start with a verb. No preamble.` }],
    }),
  }).catch(e => ({ ok: false, statusText: e.message }))
  if (!res.ok) { console.error(`${f.path}: ${res.status ?? ''} ${res.statusText}`); break }
  const line = (await res.json()).choices?.[0]?.message?.content?.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '')
  if (!line) continue
  cache[f.hash] = line.length > 140 ? line.slice(0, 137) + '…' : line
  done++
  mkdirSync(dirname(CACHE_FILE), { recursive: true })
  writeFileSync(CACHE_FILE, JSON.stringify(cache)) // save as we go: a stop loses nothing
  console.log(`${f.path}: ${cache[f.hash]}`)
}
console.log(`summarized ${done}/${todo.length} (files without a top comment; cache ${CACHE_FILE})`)
