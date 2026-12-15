import { Resvg } from '@resvg/resvg-js'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'

// iconutil writes the legacy small representations used by macOS as
// well as the PNG-backed Retina sizes. Round-tripping raw PNG chunks
// through the small ICNS slots can produce corrupt 16px and 32px icons.
async function icns(images: Map<number, Buffer>) {
  const temp = await mkdtemp('out/icons-')
  try {
    const directory = temp + '/runfacet.iconset'
    await mkdir(directory)
    for (const size of [16, 32, 128, 256, 512]) {
      const name = directory + '/icon_' + size + 'x' + size
      await writeFile(name + '.png', images.get(size)!)
      await writeFile(name + '@2x.png', images.get(size * 2)!)
    }
    execFileSync('iconutil', ['-c', 'icns', directory, '-o', 'out/runfacet.icns'])
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

function ico(images: Map<number, Buffer>) {
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const directory = Buffer.alloc(6 + 16 * sizes.length)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(sizes.length, 4)
  let offset = directory.length
  const data = sizes.map((size, index) => {
    const image = images.get(size)!
    const entry = 6 + index * 16
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size
    directory.writeUInt16LE(1, entry + 4)
    directory.writeUInt16LE(32, entry + 6)
    directory.writeUInt32LE(image.length, entry + 8)
    directory.writeUInt32LE(offset, entry + 12)
    offset += image.length
    return image
  })
  return Buffer.concat([directory, ...data])
}

export async function icons() {
  const svg = await readFile('assets/runfacet.svg')
  const images = new Map<number, Buffer>()
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: size }, font: { loadSystemFonts: false } }).render().asPng()
    images.set(size, png)
  }
  await Promise.all([
    writeFile('dist/renderer/runfacet.svg', svg),
    writeFile('dist/runfacet.png', images.get(512)!),
    process.platform === 'darwin' && icns(images),
    writeFile('out/runfacet.ico', ico(images)),
  ])
}
