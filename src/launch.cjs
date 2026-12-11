const { spawn } = require('node:child_process')
const { resolve } = require('node:path')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const [workspace] = process.argv.slice(2)
const args = [resolve(__dirname, '..')]
if (workspace) args.push('--runfacet-workspace=' + resolve(workspace))
const child = spawn(require('electron'), args, {
  env, stdio: 'inherit', windowsHide: true,
})
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0) })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
