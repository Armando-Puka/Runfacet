import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const [workspace] = process.argv.slice(2)
const profile = workspace === '--smoke' ? mkdtempSync(join(tmpdir(), 'runfacet-smoke-')) : null
const args = [resolve(__dirname, '../..')]
if (profile) {
  args[0] = join(__dirname, 'smoke.js')
  args.push('--user-data-dir=' + profile)
  env.RUNFACET_CODEX = join(profile, 'disabled')
} else if (workspace) args.push('--runfacet-workspace=' + resolve(workspace))

// In Node the electron package exports the path to the native executable.
const child = spawn(require('electron') as string, args, {
  env, stdio: 'inherit', windowsHide: true,
})
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('close', (code, signal) => {
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  process.exitCode = code ?? (signal ? 1 : 0)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal))
