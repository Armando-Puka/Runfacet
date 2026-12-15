// Run inside Electron, outside the packaged app. Exercise the real preload,
// renderer and index worker against a disposable, uncommitted demo checkout.
import { app } from 'electron'
import { execFileSync } from 'node:child_process'
import { cpSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const profile = app.commandLine.getSwitchValue('user-data-dir')
if (!profile || process.env.RUNFACET_CODEX !== join(profile, 'disabled')) throw new Error('Run npm run smoke.')
const root = join(profile, 'Order desk')
cpSync('examples/order-desk', root, { recursive: true })
writeFileSync(join(root, 'demo.ts'), 'export const double = (n: number) => n * 2')
execFileSync('git', ['init', '--quiet', '--template=', root])
app.commandLine.appendSwitch('runfacet-workspace', root)

async function check(contents: Electron.WebContents) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const ready = await contents.executeJavaScript(`(async () => {
      const { state } = await window.runfacet.view()
      const project = state?.maps.find(map => map.project)?.project
      return project?.functionScan === 'ready' && project.composition.JavaScript > 0 &&
        project.composition.TypeScript > 0 && !!document.querySelector('.welcome img')?.naturalWidth
    })()`)
    if (ready) {
      await contents.executeJavaScript(`
        document.querySelectorAll('.sidebar nav button')[4].click()
        if (document.querySelectorAll('.workbench > .panel').length !== 4) throw Error('Missing panel')
      `)
      return
    }
    await wait(100)
  }
  throw new Error('Project map or renderer did not become ready.')
}

setTimeout(() => app.exit(1), 25_000)
app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', () => {
    check(window.webContents).then(() => {
      console.log('Desktop smoke passed with the mixed JavaScript and TypeScript demo.')
      app.exit(0)
    }, error => {
      console.error(error.message)
      app.exit(1)
    })
  })
})
await import(new URL('../../dist/main/main.js', import.meta.url).href)
