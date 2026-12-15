import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import { copyFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Only stage fresh compiler output and locked production dependencies. Never
// walk the checkout or copy the developer's node_modules into a release.
const stage = await mkdtemp(join(tmpdir(), 'runfacet-package-'))
try {
  const npm = process.env.npm_execpath
  if (!npm) throw new Error('Run packaging through npm run package.')
  const manifest = JSON.parse(await readFile('package.json', 'utf8'))
  const { name, productName, version, description, type, main, dependencies } = manifest
  await copyFile('package.json', join(stage, 'package.json'))
  await copyFile('package-lock.json', join(stage, 'package-lock.json'))
  execFileSync(process.execPath, [npm, 'ci', '--omit=dev', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: stage, stdio: 'inherit' })
  await rm(join(stage, 'package-lock.json'))
  await rm(join(stage, 'node_modules', '.package-lock.json'), { force: true })
  await writeFile(join(stage, 'package.json'), JSON.stringify({ name, productName, version, description, type, main, dependencies }))
  await cp('dist', join(stage, 'dist'), { recursive: true })

  // Worker URLs and the backend's Node --import hook need real files.
  await packager({
    dir: stage, out: resolve('out'), name: productName, overwrite: true,
    electronVersion: manifest.devDependencies.electron, appBundleId: 'app.runfacet.desktop',
    icon: resolve('out/runfacet'), asar: false, prune: false,
  })
} finally {
  await rm(stage, { recursive: true, force: true })
}
