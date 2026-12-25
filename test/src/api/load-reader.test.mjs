import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import * as nodeModule from 'node:module'
import test from 'node:test'
import { promisify } from 'node:util'
import { loadReader, resolveFormat } from '../../../src/api/load-reader.mjs'
import * as importer from '../../../src/index.mjs'

const sourceRoot = new URL('../../../src/', import.meta.url).href
/** Module requests are watched with `registerHooks()`, which came with Node.js 22. */
const needsHooks = { skip: !('registerHooks' in nodeModule) }

/**
 * Lists the library modules that a fresh process evaluates.
 * @param {string} statements Module code. `load` receives a module path relative to `src`.
 * @returns {Promise<string[]>} Module paths relative to `src`.
 */
async function listLoadedModules(statements) {
    const script = `import { registerHooks } from 'node:module'
        const loaded = []
        registerHooks({ load: (url, context, next) => {
            loaded.push(url)
            return next(url, context)
        } })
        const root = ${JSON.stringify(sourceRoot)}
        const load = (path) => import(root + path)
        // Timers and imports that the statements started have finished by then.
        process.once('beforeExit', () => {
            console.log(JSON.stringify(loaded.filter((url) => url.startsWith(root)).map((url) => url.slice(root.length))))
        })
        ${statements}`
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script])
    return JSON.parse(stdout)
}

/**
 * Selects the modules of the geometry kernel and the mesher.
 * @param {string[]} modules Module paths relative to `src`.
 * @returns {string[]} Paths below `brep` and `mesh`.
 */
function selectSolidModules(modules) {
    return modules.filter((path) => /^(?:brep|mesh)\//.test(path))
}

test('every spelling of a format leads to its public reader', async () => {
    for (const [name, reader, spellings] of [
        ['step', importer.ReadStepFile, ['step', 'stp', 'STEP', 'Stp']],
        ['iges', importer.ReadIgesFile, ['iges', 'igs', 'IGS']],
        ['brep', importer.ReadBrepFile, ['brep', 'BREP']],
        ['vrml', importer.ReadVrmlFile, ['vrml', 'wrl', 'WRL']]
    ]) {
        for (const spelling of spellings) {
            assert.equal(resolveFormat(spelling), name)
            assert.equal(await loadReader(spelling), reader)
        }
    }
})

test('unsupported formats have no reader', async () => {
    for (const format of ['', 'stl', 'step ', null, undefined, 5, ['step'], {}]) {
        assert.equal(resolveFormat(format), null)
        assert.equal(await loadReader(format), null)
        assert.deepEqual(await importer.ReadFile(format, new Uint8Array(0)), { success: false })
    }
})

test('a VRML import loads neither the geometry kernel nor the mesher', needsHooks, async () => {
    const [vrml, step] = await Promise.all(
        ['vrml', 'step'].map((format) =>
            listLoadedModules(`const { loadReader } = await load('api/load-reader.mjs')
                await loadReader(${JSON.stringify(format)})`)
        )
    )
    assert.ok(vrml.includes('api/vrml-importer.mjs'))
    assert.deepEqual(selectSolidModules(vrml), [])
    assert.ok(selectSolidModules(step).length > 0)
})

test('a loaded reader is kept and a failed import can be repeated', needsHooks, async () => {
    const script = `import { registerHooks } from 'node:module'
        let imports = 0
        registerHooks({ resolve: (specifier, context, next) => {
            if (specifier.endsWith('/vrml-importer.mjs')) {
                imports += 1
                if (imports === 1) {
                    throw new Error('offline')
                }
            }
            return next(specifier, context)
        } })
        const { loadReader } = await import(${JSON.stringify(sourceRoot)} + 'api/load-reader.mjs')
        const failure = await loadReader('wrl').catch((error) => error.message)
        const readers = [await loadReader('wrl'), await loadReader('vrml'), await loadReader('WRL')]
        console.log(JSON.stringify({ failure, imports, same: new Set(readers).size === 1, name: readers[0].name }))`
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script])
    assert.deepEqual(JSON.parse(stdout), { failure: 'offline', imports: 2, same: true, name: 'ReadVrmlFile' })
})

test('the import worker loads the solid reader ahead unless a waiting file needs another one', needsHooks, async () => {
    const start = `globalThis.self = {
            addEventListener: (type, listener) => {
                globalThis.send = listener
            },
            postMessage: ({ result }) => {
                if (!result.success) {
                    throw new Error(result.error ?? 'import failed')
                }
            }
        }
        await load('browser/import-worker.mjs')`
    const vrml =
        '#VRML V2.0 utf8\nShape { geometry IndexedFaceSet { coord Coordinate { point [0 0 0, 1 0 0, 0 1 0] } coordIndex [0, 1, 2, -1] } }'
    const [idle, reading] = await Promise.all([
        listLoadedModules(start),
        listLoadedModules(`${start}
            send({ data: { id: 1, format: 'wrl', buffer: ${JSON.stringify(vrml)} } })`)
    ])
    assert.ok(idle.includes('api/step-importer.mjs'))
    assert.ok(reading.includes('api/vrml-importer.mjs'))
    assert.deepEqual(selectSolidModules(reading), [])
})
