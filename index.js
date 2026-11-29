/**
 * dsh-code-map: puts a compact map of the chat's repo (files, one-line purpose,
 * top-level symbols with lines) into the runtime context once per chat, and
 * registers a `code_map` tool for any other folder. Built once per working
 * directory per chat, so the prompt prefix stays stable (KV cache friendly).
 */
import { buildMap } from './map.js'

export const name = 'code-map'
export const inject = ['agents']

const CONTEXT = 'code-map:repo'

/** @param {any} ctx @param {{ budgetChars?: number }} config */
export function apply(ctx, config = {}) {
  const budget = config.budgetChars ?? 6000
  const perAgent = new WeakMap() // agent -> { cwd, text }

  const cwdOf = agent => ctx.workingDirectory?.get?.(agent.session) ?? agent.session?.header?.cwd

  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next()
    const agent = context?.agent
    if (!agent) return assembly
    try {
      const cwd = cwdOf(agent)
      if (!cwd) return assembly
      let entry = perAgent.get(agent)
      if (entry?.cwd !== cwd) perAgent.set(agent, entry = { cwd, text: buildMap(cwd, budget) })
      if (entry.text) {
        assembly.contexts.push({
          name: CONTEXT,
          text: `${entry.text}Start from this map: open only the files and line ranges it points to. `
            + 'For a folder outside this repo, call code_map with that dir.',
          interpolate: false,
        })
      }
    } catch { /* never break prompt assembly */ }
    return assembly
  })

  const tool = {
    name: 'code_map',
    description: 'Map of a code repo: every source file with a one-line purpose and its top-level functions/classes '
      + '(name:line). Call this FIRST when you need to understand or find code in a repo, instead of reading files '
      + 'or running grep/sed to explore. dir = repo root or a subfolder (default: working directory).',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Absolute path of the repo or subfolder.' },
        budgetChars: { type: 'number', description: 'Max size of the map (default 12000).' },
      },
    },
    output: {
      schema: { type: 'object', properties: { map: { type: 'string' } }, required: ['map'] },
      render: (_args, value) => [{ type: 'text', text: value.map }],
    },
    execute: async (args, run) => {
      const dir = args?.dir || (run?.agent ? cwdOf(run.agent) : undefined) || process.cwd()
      const map = buildMap(dir, args?.budgetChars ?? 12000)
      return { map: map || `${dir}: not inside a git repo, or no source files found.` }
    },
  }

  const register = agent => ctx.effect(() => agent.ctx.tools.register(tool), `code-map.tool.${agent.session?.id ?? ''}`)
  ctx.on('agent/created', ({ agent }) => register(agent))
  try { for (const agent of ctx.agents?.roots?.() ?? []) register(agent) } catch { /* agent/created covers it */ }
}
