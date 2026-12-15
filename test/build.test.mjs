import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { Resvg } from '@resvg/resvg-js'

test('distribution contains the runtime entry points and no build tools, profiles or source maps', async () => {
  const files = await readdir('dist', { recursive: true, withFileTypes: true })
  const paths = files.filter(file => file.isFile()).map(file => join(file.parentPath, file.name))
  const manifest = JSON.parse(await readFile('package.json', 'utf8'))
  for (const path of [manifest.main, 'dist/analysis/project-worker.js', 'dist/backend/backend-preload.js',
    'dist/preload/preload.cjs', 'dist/preload/preview-preload.cjs', 'dist/renderer/app.js',
    'dist/renderer/index.html', 'dist/renderer/styles/styles.css']) {
    assert.ok(paths.includes(join(path)), path)
  }
  for (const path of paths) {
    assert.match(path, /\.(?:js|cjs|html|css|png|svg)$/)
    assert.doesNotMatch(basename(path), /^(?:launch|smoke|package|build)\.c?js$/)
  }
  for (const name of ['preload', 'preview-preload']) {
    const code = await readFile('dist/preload/' + name + '.cjs', 'utf8')
    assert.deepEqual([...code.matchAll(/require\(["'](.*?)["']\)/g)].map(match => match[1]), ['electron'])
  }
})

// Check what actually decodes, including the smallest native icon sizes.
function checkMark(png, size) {
  assert.equal(png.readUInt32BE(16), size)
  assert.equal(png.readUInt32BE(20), size)
  const image = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
    width="${size}" height="${size}"><image width="${size}" height="${size}"
    xlink:href="data:image/png;base64,${png.toString('base64')}"/></svg>`, { font: { loadSystemFonts: false } }).render()
  const pixels = image.pixels
  assert.equal(pixels[3], 0)
  for (const [x, y] of [[0.2, 0.32], [0.21, 0.8], [0.72, 0.8]]) {
    const offset = 4 * (Math.floor(y * size) * size + Math.floor(x * size))
    const [red, green, blue, alpha] = pixels.subarray(offset, offset + 4)
    assert.ok(alpha > 200 && blue > 160 && blue > green && green > red, 'Missing blue facet at ' + size + 'px')
  }
}

test('the renderer and native icons use the transparent Runfacet mark', async () => {
  const svg = await readFile('assets/runfacet.svg', 'utf8')
  assert.equal(await readFile('dist/renderer/runfacet.svg', 'utf8'), svg)
  assert.doesNotMatch(svg, /<metadata|<script|href=|file:|<image/i)
  checkMark(await readFile('dist/runfacet.png'), 512)
  const ico = await readFile('out/runfacet.ico')
  assert.equal(ico.readUInt16LE(2), 1)
  const sizes = []
  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + 16 * index
    const size = ico[entry] || 256
    const start = ico.readUInt32LE(entry + 12)
    checkMark(ico.subarray(start, start + ico.readUInt32LE(entry + 8)), size)
    sizes.push(size)
  }
  assert.deepEqual(sizes, [16, 24, 32, 48, 64, 128, 256])
})

test('macOS decodes the small ICNS representations', { skip: process.platform !== 'darwin' }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'runfacet-icon-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const set = join(temp, 'mark.iconset')
  execFileSync('iconutil', ['-c', 'iconset', 'out/runfacet.icns', '-o', set])
  for (const size of [16, 32, 128]) checkMark(await readFile(join(set, 'icon_' + size + 'x' + size + '.png')), size)
})
