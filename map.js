/**
 * Build a compact repo map: per file a one-line purpose (its own top comment,
 * else a cached LLM summary keyed by git blob hash) and its top-level symbols
 * with line numbers. Files are ranked (how often other files import them +
 * symbol count, tests last) and added until the character budget is spent.
 * Pure functions + git; no dependencies.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'

export const CACHE_FILE = join(homedir(), '.cache', 'dsh-code-map', 'summaries.json')

const SYMBOLS = {
  js: [
    /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([\w$]+)/,
    /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([\w$]+)/,
    /^(?:export\s+)?(?:const|let)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>/,
    /^(?:export\s+)?(?:interface|type|enum)\s+([\w$]+)/,
    /^exports\.([\w$]+)\s*=/,
  ],
  py: [/^(?:async\s+)?def\s+(\w+)/, /^class\s+(\w+)/],
  go: [/^func\s+(?:\([^)]*\)\s*)?(\w+)/, /^type\s+(\w+)/],
  rs: [/^\s*pub(?:\(crate\))?\s+(?:async\s+)?fn\s+(\w+)/, /^(?:pub\s+)?(?:struct|enum|trait)\s+(\w+)/],
  sh: [/^(?:function\s+)?([\w-]+)\s*\(\)\s*\{/],
}
const LANG = { '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js', '.jsx': 'js', '.py': 'py', '.go': 'go', '.rs': 'rs', '.sh': 'sh' }
const MAX_FILE_BYTES = 300_000

/** Top-level symbols as `name:line`. */
export function symbolsOf(text, lang) {
  const out = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    for (const re of SYMBOLS[lang] ?? []) {
      const m = re.exec(lines[i])
      if (m) { out.push(`${m[1]}:${i + 1}`); break }
    }
  }
  return out
}

/** First sentence of the file's leading comment / docstring (within the first 25 lines), or ''. */
export function purposeOf(text) {
  const lines = text.split('\n').slice(0, 25)
  let i = 0
  while (i < lines.length && (/^#!|^\s*$|^['"]use strict['"]/.test(lines[i]) || /^\s*(import|from|require|const .*require\()/.test(lines[i]))) i++
  const buf = []
  if (/^\s*\/\*\*?/.test(lines[i] ?? '')) {
    for (; i < lines.length; i++) {
      buf.push(lines[i].replace(/^\s*\/\*\*?|\*\/\s*$|^\s*\*\s?/g, ''))
      if (lines[i].includes('*/')) break
    }
  } else if (/^\s*("""|''')/.test(lines[i] ?? '')) {
    for (; i < lines.length; i++) {
      buf.push(lines[i].replace(/"""|'''/g, ''))
      if (buf.length > 1 && /"""|'''/.test(lines[i])) break
      if (buf.length === 1 && (lines[i].match(/"""|'''/g) ?? []).length === 2) break
    }
  } else {
    for (; i < lines.length && /^\s*(\/\/|#)/.test(lines[i]); i++) buf.push(lines[i].replace(/^\s*(\/\/+|#+)\s?/, ''))
  }
  const text1 = buf.join(' ').replace(/@\w+.*$/, '').replace(/\s+/g, ' ').trim()
  if (text1.length < 12) return ''
  const sentence = text1.match(/^.*?[.!?](\s|$)/)?.[0] ?? text1
  return sentence.length > 140 ? sentence.slice(0, 137).trimEnd() + '…' : sentence.trim()
}

/** Tracked code files with blob hashes, or undefined when `dir` is not in a git repo. */
export function gitFiles(dir) {
  let out
  try {
    out = execFileSync('git', ['-C', dir, 'ls-files', '-s', '--', '.'], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch { return undefined }
  const files = []
  for (const line of out.split('\n')) {
    const m = /^\d+ ([0-9a-f]+) \d+\t(.+)$/.exec(line)
    if (!m || !LANG[extname(m[2])]) continue
    if (/(^|\/)(node_modules|dist|build|vendor|third_party)\//.test(m[2]) || /\.min\.js$|\.d\.ts$/.test(m[2])) continue
    files.push({ path: m[2], hash: m[1] })
  }
  return files
}

export function loadCache() {
  try { return JSON.parse(readFileSync(CACHE_FILE, 'utf8')) } catch { return {} }
}

/** Parse every file once: purpose, symbols, import references. */
export function scan(dir, files, cache = loadCache()) {
  const entries = []
  for (const f of files) {
    const abs = join(dir, f.path)
    let text
    try {
      if (statSync(abs).size > MAX_FILE_BYTES) continue
      text = readFileSync(abs, 'utf8')
    } catch { continue }
    entries.push({ ...f, text, purpose: purposeOf(text) || cache[f.hash] || '', symbols: symbolsOf(text, LANG[extname(f.path)]) })
  }
  // rank: files other files import (by basename) come first; tests last
  // one pass: count, per basename, how many files reference it in a quoted import path
  const refCount = new Map()
  for (const e of entries) {
    const seen = new Set()
    for (const m of e.text.matchAll(/['"](?:[^'"\s]*\/)?([\w.-]+?)(?:\.\w+)?['"]/g)) seen.add(m[1])
    for (const stem of seen) refCount.set(stem, (refCount.get(stem) ?? 0) + 1)
  }
  for (const e of entries) {
    const stem = basename(e.path, extname(e.path))
    const refs = stem.length > 2 && stem !== 'index' ? refCount.get(stem) ?? 0 : 0
    const isTest = /(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec)\./.test(e.path)
    e.score = (refs * 3 + Math.min(e.symbols.length, 10) + (e.purpose ? 2 : 0)) / (isTest ? 4 : 1)
  }
  for (const e of entries) delete e.text
  return entries
}

/** Render the map under a character budget.
 * ponytail: on huge repos (1000s of files) only the top-ranked files fit; a folder-level overview would serve those better. */
export function render(dir, entries, budgetChars = 6000) {
  const line = e => {
    const syms = e.symbols.slice(0, 8).join(' ') + (e.symbols.length > 8 ? ` +${e.symbols.length - 8}` : '')
    return `  ${basename(e.path)}${e.purpose ? ` — ${e.purpose}` : ''}${syms ? ` | ${syms}` : ''}`
  }
  const head = `# Code map: ${dir} (${entries.length} code files; name:line = top-level symbol)\n`
  const picked = []
  let size = head.length
  for (const e of [...entries].sort((a, b) => b.score - a.score)) {
    const l = line(e).length + 1 + 40 // + room for a dir header
    if (size + l > budgetChars) continue
    picked.push(e)
    size += l
  }
  const byDir = new Map()
  for (const e of picked.sort((a, b) => a.path.localeCompare(b.path))) {
    const d = dirname(e.path)
    if (!byDir.has(d)) byDir.set(d, [])
    byDir.get(d).push(e)
  }
  let out = head
  for (const [d, list] of byDir) out += `${d === '.' ? '/' : d + '/'}\n${list.map(line).join('\n')}\n`
  const left = entries.length - picked.length
  if (left > 0) out += `(+${left} smaller files not shown — call code_map with dir set to a subfolder for more)\n`
  return out
}

/** One call: map for `dir`, or '' when it is not a git repo / has no code. */
export function buildMap(dir, budgetChars) {
  const files = gitFiles(dir)
  if (!files?.length) return ''
  return render(dir, scan(dir, files), budgetChars)
}
