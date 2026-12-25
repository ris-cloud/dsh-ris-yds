/**
 * Bundled skill (`skills/dsh-ris-yds/SKILL.md`): install/sync helpers and the
 * new-session skill requirement guard shared by the Host plugin.
 */
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SKILL_NAME = 'dsh-ris-yds'

export const PKG_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch {
    return '0.0.0'
  }
})()

export function bundledSkillPath() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', SKILL_NAME, 'SKILL.md')
}

/**
 * The `version` declared in a SKILL.md's YAML frontmatter ('' when absent).
 *
 * The bundled skill declares the plugin version it belongs to. An installed copy
 * with a different version is stale even if its prose happens to match, so the
 * check is "is it installed AND is its version the bundled one" — not merely
 * "does the file exist". Missing versions are treated as stale only when the
 * bundled skill carries one (older copies predate the field).
 * @param text - SKILL.md content.
 * @returns the version string, or ''.
 */
export function skillVersionOf(text) {
  if (typeof text !== 'string') return ''
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (frontmatter === null) return ''
  const line = /^version\s*:\s*(.+?)\s*$/m.exec(frontmatter[1])
  if (line === null) return ''
  return line[1].replace(/^["']|["']$/g, '').trim()
}

/** Frontmatter version of the bundled skill (reads the shipped file). */
export function bundledSkillVersion() {
  try {
    return skillVersionOf(readFileSync(bundledSkillPath(), 'utf8'))
  } catch {
    return ''
  }
}

function isWithin(parent, child) {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/** Nearest ancestor carrying .git / .dsh / .agents, else the cwd itself. */
export async function findProjectRoot(start) {
  let current = resolve(start)
  for (let depth = 0; depth < 40; depth += 1) {
    for (const marker of ['.git', '.dsh', '.agents']) {
      const found = await stat(join(current, marker)).then(() => true).catch(() => false)
      if (found) return current
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return resolve(start)
}

export async function skillRootFor(cwd, target, dir) {
  if (typeof dir === 'string' && dir !== '') {
    const root = isAbsolute(dir) ? resolve(dir) : resolve(cwd, dir)
    if (!isWithin(cwd, root) && !isWithin(homedir(), root)) {
      const error = new Error(`refusing to install outside the workspace or home: ${root}`)
      error.code = 'bad-path'
      throw error
    }
    return { root, target: 'custom' }
  }
  if (target === 'user' || target === 'user-dsh') return { root: resolve(homedir(), '.dsh', 'skills'), target: 'user' }
  if (target === 'user-agents') return { root: resolve(homedir(), '.agents', 'skills'), target: 'user-agents' }
  const projectRoot = await findProjectRoot(cwd)
  if (target === 'agents' || target === 'project-agents') {
    return { root: resolve(projectRoot, '.agents', 'skills'), target: 'agents' }
  }
  return { root: resolve(projectRoot, '.dsh', 'skills'), target: 'project' }
}

export async function skillRootsFor(cwd) {
  const projectRoot = await findProjectRoot(cwd)
  return [
    { root: resolve(projectRoot, '.dsh', 'skills'), target: 'project' },
    { root: resolve(projectRoot, '.agents', 'skills'), target: 'agents' },
    { root: resolve(homedir(), '.dsh', 'skills'), target: 'user' },
    { root: resolve(homedir(), '.agents', 'skills'), target: 'user-agents' },
  ]
}

export async function syncInstalledSkills(cwd) {
  const bundled = await readFile(bundledSkillPath(), 'utf8').catch(() => undefined)
  if (bundled === undefined) return []
  const bundledVersion = skillVersionOf(bundled)
  const roots = await skillRootsFor(cwd)
  const out = []
  for (const entry of roots) {
    const path = join(entry.root, SKILL_NAME, 'SKILL.md')
    const installed = await readFile(path, 'utf8').catch(() => undefined)
    if (installed === undefined) {
      out.push({
        root: entry.root, target: entry.target, path,
        existed: false, changed: false, upToDate: false,
        version: '', bundledVersion, versionMatches: false,
      })
      continue
    }
    const installedVersion = skillVersionOf(installed)
    const versionMatches = bundledVersion === '' || installedVersion === bundledVersion
    if (installed === bundled && versionMatches) {
      out.push({
        root: entry.root, target: entry.target, path,
        existed: true, changed: false, upToDate: true,
        version: installedVersion, bundledVersion, versionMatches: true,
      })
      continue
    }
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bundled, 'utf8')
      out.push({
        root: entry.root, target: entry.target, path,
        existed: true, changed: true, upToDate: true,
        version: bundledVersion, bundledVersion, versionMatches: true,
      })
    } catch (error) {
      out.push({
        root: entry.root, target: entry.target, path, existed: true, changed: false, upToDate: false,
        version: installedVersion, bundledVersion, versionMatches,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return out
}

export async function skillFileState(root) {
  const path = join(root, SKILL_NAME, 'SKILL.md')
  const [installed, bundled] = await Promise.all([
    readFile(path, 'utf8').then((text) => ({ text })).catch(() => undefined),
    readFile(bundledSkillPath(), 'utf8').then((text) => ({ text })).catch(() => undefined),
  ])
  const installedVersion = installed === undefined ? '' : skillVersionOf(installed.text)
  const bundledVersion = bundled === undefined ? '' : skillVersionOf(bundled.text)
  const versionMatches = installed !== undefined && bundled !== undefined
    && (bundledVersion === '' || installedVersion === bundledVersion)
  return {
    path,
    exists: installed !== undefined,
    version: installedVersion,
    bundledVersion,
    versionMatches,
    upToDate: installed !== undefined && bundled !== undefined && installed.text === bundled.text && versionMatches,
    bytes: installed === undefined ? 0 : Buffer.byteLength(installed.text),
    source: bundled === undefined ? undefined : bundledSkillPath(),
    content: installed === undefined ? undefined : installed.text,
  }
}

export async function installSkill(cwd, target, dir) {
  const content = await readFile(bundledSkillPath(), 'utf8')
  const { root, target: resolved } = await skillRootFor(cwd, target, dir)
  const path = join(root, SKILL_NAME, 'SKILL.md')
  const previous = await readFile(path, 'utf8').catch(() => undefined)
  if (previous === content) return { ok: true, path, root, target: resolved, changed: false, bytes: Buffer.byteLength(content) }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
  return { ok: true, path, root, target: resolved, changed: true, bytes: Buffer.byteLength(content) }
}

export async function uninstallSkill(cwd, target, dir) {
  const { root, target: resolved } = await skillRootFor(cwd, target, dir)
  const path = join(root, SKILL_NAME, 'SKILL.md')
  const existed = await stat(path).then(() => true).catch(() => false)
  await rm(path, { force: true })
  await rm(dirname(path), { recursive: false, force: true }).catch(() => {})
  return { ok: true, root, target: resolved, path, removed: existed }
}

export function skillRequirementText() {
  return [
    '【dsh-ris-yds 技能未安装或版本不一致】',
    '当前会话没有可用的本插件内置技能 `dsh-ris-yds`：尚未安装，或已安装副本的版本与插件内置版本不一致且未能自动更新。',
    '在执行任何 `yds_*` 操作前，先调用 `yds_skill` 安装或更新技能：',
    '`yds_skill({ "action": "install", "target": "project" })`',
    '（用户明确要求全局安装时改用 `target: "user"`；已有旧副本时用 `sync` 或 `install` 刷新。）',
    '安装完成后再继续当前任务。',
  ].join('\n')
}

/** Per-session system-prompt sections that demand skill installation. */
export function createSkillSessionGuard(options = {}) {
  const text = typeof options.text === 'string' && options.text !== '' ? options.text : skillRequirementText()
  const logger = options.logger
  const fibers = new Map()

  function requireForAgent(agent) {
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string' || sessionId === '') return false
    if (fibers.has(sessionId)) return true
    if (!agent?.ctx || typeof agent.ctx.inject !== 'function') return false
    const fiber = agent.ctx.inject(['systemPrompt'], (scope) => {
      scope.systemPrompt.section({
        name: 'dsh-ris-yds:skill-install-required',
        order: 2600,
        interpolate: false,
        retirement: 'The dsh-ris-yds skill requirement was satisfied or retired.',
        text,
      })
    })
    fibers.set(sessionId, fiber)
    return true
  }

  function clear(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    const fiber = fibers.get(sessionId)
    if (fiber === undefined) return
    fibers.delete(sessionId)
    try {
      const result = fiber?.dispose?.()
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch { /* requirement cleanup is best effort */ }
  }

  function clearAll() {
    for (const sessionId of [...fibers.keys()]) clear(sessionId)
  }

  async function checkAgent(ctx, agent, source) {
    if (source !== 'startup' || agent?.session?.header?.origin === 'subagent') {
      return { checked: false, required: false }
    }
    const sessionId = agent?.session?.id
    const headerCwd = agent?.session?.header?.cwd
    const sessionCwd = typeof sessionId === 'string' ? ctx?.sessions?.get?.(sessionId)?.header?.cwd : undefined
    const cwd = typeof headerCwd === 'string' && headerCwd !== '' ? headerCwd : sessionCwd
    if (typeof cwd !== 'string' || cwd === '') return { checked: false, required: false }
    let roots = []
    try {
      roots = await syncInstalledSkills(cwd)
    } catch (error) {
      logger?.warn?.(`dsh-ris-yds: skill check failed: ${String(error)}`)
    }
    if (roots.length === 0) return { checked: false, required: false }
    if (roots.some((entry) => entry.existed === true && entry.versionMatches === true && entry.upToDate === true)) {
      return { checked: true, required: false, roots }
    }
    return { checked: true, required: requireForAgent(agent), roots }
  }

  function register(ctx) {
    if (typeof ctx?.on !== 'function') return () => {}
    const disposers = []
    try {
      const offCreated = ctx.on('agent/created', async (payload) => {
        if (payload?.signal?.aborted) return
        try {
          await checkAgent(ctx, payload?.agent, payload?.source)
        } catch (error) {
          logger?.warn?.(`dsh-ris-yds: new-session skill check failed: ${String(error)}`)
        }
      })
      if (typeof offCreated === 'function') disposers.push(offCreated)
      const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
        const sessionId = agent?.session?.id
        if (typeof sessionId === 'string') clear(sessionId)
      })
      if (typeof offDisposed === 'function') disposers.push(offDisposed)
    } catch (error) {
      logger?.warn?.(`dsh-ris-yds: new-session skill check not registered: ${String(error)}`)
    }
    return () => {
      clearAll()
      for (const dispose of disposers) {
        try { dispose() } catch { /* ignore */ }
      }
    }
  }

  return { text, requireForAgent, clear, clearAll, checkAgent, register }
}
