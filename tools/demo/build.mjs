import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { brepModels } from './brep.mjs'
import { igesModels } from './iges.mjs'
import { stepModels } from './step.mjs'

const source = new URL('./site/', import.meta.url)
const root = new URL('../../', import.meta.url)
const output = resolve(process.argv[2] ?? '_site')

/**
 * Select an unchanged, project-generated scene from the public test corpus.
 * @param {string} name Display title.
 * @param {string} file Basename of an existing STEP or VRML scene.
 * @returns {Promise<{name:string, file:string, data:Buffer}>} Original bytes and gallery entry.
 */
async function scene(name, file) {
    const folder = file.endsWith('.wrl') ? 'vrml-scenes' : 'step-scenes'
    const data = await readFile(new URL(`test/testfiles/${folder}/${file}`, root))
    return { name, file, data }
}

const galleries = new Map([
    ['step', [...stepModels(), await scene('Stepped sleeve', 'stepped-sleeve.step'), await scene('Spline canopy', 'spline-canopy.step')]],
    [
        'wrl',
        [
            await scene('Fluted vessel', 'fluted-vessel.wrl'),
            await scene('Nested orbits', 'nested-orbits.wrl'),
            await scene('Spiral staircase', 'spiral-stairs.wrl'),
            await scene('Layered waves', 'layered-waves.wrl')
        ]
    ],
    ['iges', igesModels()],
    ['brep', brepModels()]
])

// Camera positions are presentation metadata. The renderer fits each model to its own geometry.
const viewpoints = new Map([
    ['planetary-drive.step', [0.07, -1, 1.25]],
    ['turbofan-rotor.step', [0.65, -0.75, 1.6]],
    ['solar-orbit.igs', [1, -1.5, 1.6]],
    ['axial-turbine.igs', [1, -1.5, 2]],
    ['helix-tower.igs', [1, -1.5, 0.65]],
    ['radial-engine.brep', [1, -1.5, 2.25]],
    ['gyroscope.brep', [1, -1.5, 1.15]],
    ['compressor-rotor.brep', [1, -1.5, 2.6]]
])

// Require fresh output so a deployment can never pick up stale models or unrelated files.
await mkdir(output)
await mkdir(join(output, 'models'))
for (const file of ['gallery.css', 'gallery.mjs', 'viewer.mjs', 'import-worker.mjs', 'bracket.svg']) {
    await copyFile(new URL(file, source), join(output, file))
}
for (const file of [
    'docs/brand/trislate.svg',
    'docs/brand/trislate-mark.svg',
    'LICENSES/GPL-3.0-or-later.txt',
    'LICENSES/CC-BY-SA-4.0.txt'
]) {
    await copyFile(new URL(file, root), join(output, file.split('/').pop()))
}

// Publish only the hubs, their assets and runnable browser examples. Guides and Node sources stay on GitHub.
const pages = [
    'docs/index.html',
    'docs/hub.css',
    'docs/theme.mjs',
    'docs/brand/trislate.svg',
    'docs/brand/trislate-mark.svg',
    'docs/artwork/drive.svg',
    'docs/artwork/flange.svg',
    'examples/index.html',
    'examples/browser/index.html',
    'examples/three/viewer.css',
    'examples/three/viewer.mjs',
    ...['colors', 'assembly', 'picking'].flatMap((page) => [`examples/three/${page}.html`, `examples/three/${page}.mjs`])
]
for (const path of pages) {
    await mkdir(join(output, dirname(path)), { recursive: true })
    await copyFile(new URL(path, root), join(output, path))
}

const template = await readFile(new URL('index.html', source), 'utf8')
for (const [format, entries] of galleries) {
    const options = []
    for (const { name, file, data } of entries) {
        if (!/^[a-z0-9-]+\.(step|wrl|brep|igs|iges)$/.test(file) || !/^[a-z0-9 -]+$/i.test(name)) {
            throw new Error(`Invalid gallery entry: ${file}`)
        }
        await writeFile(join(output, 'models', file), data, { flag: 'wx' })
        const eye = viewpoints.get(file)
        const view = eye ? ` data-eye="${eye.join(',')}"` : ''
        options.push(`<option value="${file}"${view}>${name}</option>`)
    }
    const links = Array.from(galleries.keys(), (key) => {
        const current = key === format ? ' aria-current="page"' : ''
        return `<a href="{{root}}${key}/"${current}>${key.toUpperCase()}</a>`
    })
    const html = template
        .replace('{{navigation}}', links.join('\n'))
        .replace('{{examples}}', options.join('\n'))
        .replaceAll('{{format}}', format.toUpperCase())
        .replace('{{count}}', String(entries.length))
    await mkdir(join(output, format))
    await writeFile(join(output, format, 'index.html'), html.replaceAll('{{root}}', '../'))
    if (format === 'step') {
        await writeFile(join(output, 'index.html'), html.replaceAll('{{root}}', './'))
    }
}
