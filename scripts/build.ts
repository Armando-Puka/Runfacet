import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises'
import { icons } from './icons.js'

// Rebuild from scratch so removed modules cannot survive a rename or enter a package.
await rm('dist', { recursive: true, force: true })
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc'], { stdio: 'inherit' })
await mkdir('dist/renderer/styles', { recursive: true })
const styles = await readdir('src/renderer/styles', { withFileTypes: true })
await Promise.all([
  icons(),
  copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  ...styles.filter(file => file.isFile() && file.name.endsWith('.css')).map(({ name }) =>
    copyFile('src/renderer/styles/' + name, 'dist/renderer/styles/' + name)),
])
