/** Skill installation, sync, and new-session requirement behavior. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  SKILL_NAME, PKG_VERSION, bundledSkillPath, findProjectRoot, skillRootFor, skillFileState,
  installSkill, skillRootsFor, syncInstalledSkills, createSkillSessionGuard,
  skillVersionOf, bundledSkillVersion,
} from '../lib/skill.js'

test('the bundled yds skill ships with valid frontmatter and manifest entry', async () => {
  assert.equal(SKILL_NAME, 'dsh-ris-yds')
  const content = await readFile(bundledSkillPath(), 'utf8')
  assert.ok(content.startsWith('---'))
  assert.match(content, /name: dsh-ris-yds/)
  assert.match(content, /description:/)
  assert.equal(skillVersionOf(content), PKG_VERSION, 'the bundled skill declares the plugin version')
  assert.equal(bundledSkillVersion(), PKG_VERSION)
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(Array.isArray(manifest.files) && manifest.files.includes('skills'))
  assert.equal(PKG_VERSION, manifest.version)
})

test('installSkill is idempotent and skill roots map to the four targets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ris-yds-skill-'))
  const previousHome = process.env.HOME
  try {
    const fakeHome = join(root, 'home')
    await mkdir(join(root, '.git'), { recursive: true })
    await mkdir(fakeHome, { recursive: true })
    process.env.HOME = fakeHome
    const bundled = await readFile(bundledSkillPath(), 'utf8')
    const first = await installSkill(root, 'project')
    assert.equal(first.ok, true)
    assert.equal(first.changed, true)
    assert.equal(first.target, 'project')
    assert.equal(await readFile(first.path, 'utf8'), bundled)
    const second = await installSkill(root, 'project')
    assert.equal(second.changed, false)
    const state = await skillFileState(resolve(root, '.dsh', 'skills'))
    assert.equal(state.exists, true)
    assert.equal(state.upToDate, true)
    assert.equal(state.version, PKG_VERSION)
    assert.equal(state.bundledVersion, PKG_VERSION)
    assert.equal(state.versionMatches, true)
    assert.deepEqual(await skillRootFor(root, 'project'), { root: resolve(root, '.dsh', 'skills'), target: 'project' })
    assert.deepEqual(await skillRootFor(root, 'agents'), { root: resolve(root, '.agents', 'skills'), target: 'agents' })
    assert.deepEqual((await skillRootsFor(root)).map((e) => e.target), ['project', 'agents', 'user', 'user-agents'])
    await assert.rejects(skillRootFor(root, undefined, join(tmpdir(), 'outside-' + process.pid)), (error) => {
      assert.equal(error.code, 'bad-path')
      return true
    })
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    await rm(root, { recursive: true, force: true })
  }
})

test('findProjectRoot walks to the git ancestor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ris-yds-root-'))
  try {
    await mkdir(join(root, '.git'), { recursive: true })
    const nested = join(root, 'a', 'b')
    await mkdir(nested, { recursive: true })
    assert.equal(await findProjectRoot(nested), resolve(root))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('syncInstalledSkills refreshes stale copies and never creates missing ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ris-yds-sync-'))
  const previousHome = process.env.HOME
  try {
    const fakeHome = join(root, 'home')
    await mkdir(join(root, '.git'), { recursive: true })
    await mkdir(fakeHome, { recursive: true })
    process.env.HOME = fakeHome
    const projectFile = join(root, '.dsh', 'skills', SKILL_NAME, 'SKILL.md')
    await mkdir(dirname(projectFile), { recursive: true })
    await writeFile(projectFile, 'old skill text\n')
    const roots = await syncInstalledSkills(root)
    assert.deepEqual(roots.map((entry) => entry.target), ['project', 'agents', 'user', 'user-agents'])
    const by = Object.fromEntries(roots.map((entry) => [entry.target, entry]))
    assert.equal(by.project.existed, true)
    assert.equal(by.project.changed, true)
    assert.equal(by.project.upToDate, true)
    assert.equal(await readFile(projectFile, 'utf8'), await readFile(bundledSkillPath(), 'utf8'))
    for (const target of ['agents', 'user', 'user-agents']) {
      assert.equal(by[target].existed, false, `${target} must not be created by sync`)
      assert.equal(by[target].upToDate, false)
    }
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    await rm(root, { recursive: true, force: true })
  }
})

test('a copy with a different skill version is refreshed even when its body matches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ris-yds-skill-version-'))
  const previousHome = process.env.HOME
  try {
    const fakeHome = join(root, 'home')
    await mkdir(join(root, '.git'), { recursive: true })
    await mkdir(fakeHome, { recursive: true })
    process.env.HOME = fakeHome
    const projectFile = join(root, '.dsh', 'skills', SKILL_NAME, 'SKILL.md')
    await mkdir(dirname(projectFile), { recursive: true })
    const bundled = await readFile(bundledSkillPath(), 'utf8')
    await writeFile(projectFile, bundled.replace(/^version: .*$/m, 'version: 0.0.1'))
    const before = await skillFileState(join(root, '.dsh', 'skills'))
    assert.equal(before.exists, true)
    assert.equal(before.version, '0.0.1')
    assert.equal(before.bundledVersion, PKG_VERSION)
    assert.equal(before.versionMatches, false)
    assert.equal(before.upToDate, false)

    const synced = await syncInstalledSkills(root)
    const project = synced.find((entry) => entry.target === 'project')
    assert.equal(project.existed, true)
    assert.equal(project.changed, true, 'a version mismatch is an update condition')
    assert.equal(project.version, PKG_VERSION)
    assert.equal(project.versionMatches, true)
    assert.equal(await readFile(projectFile, 'utf8'), bundled)
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    await rm(root, { recursive: true, force: true })
  }
})

test('new-session guard requires yds_skill install only for a fresh root session without an installed copy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ris-yds-session-'))
  const previousHome = process.env.HOME
  try {
    const fakeHome = join(root, 'home')
    await mkdir(join(root, '.git'), { recursive: true })
    await mkdir(fakeHome, { recursive: true })
    process.env.HOME = fakeHome
    const guard = createSkillSessionGuard()
    const sections = []
    let disposed = 0
    const makeAgent = (id, origin) => ({
      session: { id, header: { cwd: root, ...(origin === undefined ? {} : { origin }) } },
      ctx: {
        inject: (deps, callback) => {
          assert.deepEqual(deps, ['systemPrompt'])
          callback({ systemPrompt: { section: (definition) => { sections.push(definition); return () => { disposed += 1 } } } })
          return { dispose: () => { disposed += 1 } }
        },
      },
    })
    const ctx = { sessions: { get: () => undefined }, logger: { warn() {} } }

    const first = await guard.checkAgent(ctx, makeAgent('s1'), 'startup')
    assert.equal(first.checked, true)
    assert.equal(first.required, true)
    assert.equal(sections.length, 1)
    assert.equal(sections[0].name, 'dsh-ris-yds:skill-install-required')
    assert.match(sections[0].text, /dsh-ris-yds/)
    assert.match(sections[0].text, /yds_skill/)
    assert.match(sections[0].text, /"action": "install"/)
    guard.clear('s1')
    assert.ok(disposed >= 1, 'clear disposes the agent prompt fiber')

    const sub = await guard.checkAgent(ctx, makeAgent('sub', 'subagent'), 'startup')
    assert.equal(sub.checked, false)
    assert.equal(sub.required, false)
    const resumed = await guard.checkAgent(ctx, makeAgent('s2'), 'resume')
    assert.equal(resumed.checked, false)
    assert.equal(resumed.required, false)

    await installSkill(root, 'project')
    const installed = await guard.checkAgent(ctx, makeAgent('s3'), 'startup')
    assert.equal(installed.checked, true)
    assert.equal(installed.required, false)
    assert.equal(sections.length, 1)

    // Installed but older version: the check refreshes the copy and is satisfied.
    const projectFile = join(root, '.dsh', 'skills', SKILL_NAME, 'SKILL.md')
    const bundled = await readFile(bundledSkillPath(), 'utf8')
    await writeFile(projectFile, bundled.replace(/^version: .*$/m, 'version: 0.0.1'))
    const refreshed = await guard.checkAgent(ctx, makeAgent('s5'), 'startup')
    assert.equal(refreshed.checked, true)
    assert.equal(refreshed.required, false)
    assert.match(await readFile(projectFile, 'utf8'), new RegExp(`^version: ${PKG_VERSION.replace(/\./g, '\\.')}$`, 'm'))
    assert.equal(sections.length, 1, 'the version mismatch is refreshed without a new prompt')

    // The registered event listener performs the same check on agent/created.
    const handlers = {}
    const eventCtx = { on: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name] } }, sessions: { get: () => undefined }, logger: { warn() {} } }
    const guard2 = createSkillSessionGuard()
    const dispose = guard2.register(eventCtx)
    assert.equal(typeof handlers['agent/created'], 'function')
    // Remove the installed copy and reset HOME so this session has no copy to find.
    await rm(join(root, '.dsh'), { recursive: true, force: true })
    await handlers['agent/created']({ agent: makeAgent('s4'), source: 'startup' })
    assert.equal(sections.length, 2)
    dispose()
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    await rm(root, { recursive: true, force: true })
  }
})
