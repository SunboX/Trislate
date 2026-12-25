import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
/** Tools that turn modules into other JavaScript. The importer runs as it is written. */
const COMPILERS = /esbuild|rollup|webpack|parcel|vite|babel|swc|terser|uglify|typescript|rspack|rolldown|closure-compiler|\btsc\b/i

/** Reads the models that follow the entry module as arguments, and prints the number of triangles of each. */
const TRIANGLE_COUNTER = `
import { readFile } from 'node:fs/promises'
const [, entry, ...files] = process.argv
const { ReadStepFile, ReadVrmlFile } = await import(entry)
const counts = []
for (const file of files) {
    const read = file.endsWith('.wrl') ? ReadVrmlFile : ReadStepFile
    const { success, meshes } = await read(new Uint8Array(await readFile(file)), null)
    counts.push(success ? meshes.reduce((sum, mesh) => sum + mesh.index.array.length / 3, 0) : 'failed')
}
console.log(JSON.stringify(counts))
`

/**
 * Reads the module specifiers of static imports, re-exports and dynamic imports with a literal path.
 * @param {string} text Module text.
 * @returns {string[]} Specifiers in source order.
 */
function specifiersOf(text) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '')
    const pattern = /^\s*(?:import|export)\s+(?:[^'"();]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm
    return [...code.matchAll(pattern)].map(([, fixed, dynamic]) => fixed ?? dynamic)
}

test('the package runs its source modules and declares no compiler', () => {
    assert.equal(manifest.main, './src/index.mjs')
    assert.ok(manifest.files.includes('src/'))
    assert.ok(!manifest.files.some((file) => /^(?:\.\/)?dist\b/.test(file)))
    for (const group of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        for (const name of Object.keys(manifest[group] ?? {})) {
            assert.doesNotMatch(name, COMPILERS, group)
        }
    }
    for (const [name, command] of Object.entries(manifest.scripts)) {
        assert.doesNotMatch(command, COMPILERS, name)
    }
    assert.equal(existsSync(path.join(root, 'dist')), false)
})

test('browsers can resolve every module of the importer without a build', async () => {
    const names = (await readdir(path.join(root, 'src'), { recursive: true })).filter((name) => name.endsWith('.mjs'))
    assert.ok(names.length > 100)
    for (const name of names) {
        const file = path.join(root, 'src', name)
        for (const specifier of specifiersOf(await readFile(file, 'utf8'))) {
            if (specifier.startsWith('node:')) {
                continue
            }
            // Browsers need a relative path with the file name. They try neither extensions nor package names.
            assert.match(specifier, /^\.\.?\/.*\.mjs$/, name)
            const target = path.resolve(path.dirname(file), specifier)
            assert.ok(target.startsWith(path.join(root, 'src') + path.sep), `${name} imports ${specifier} from outside of src`)
            assert.ok(existsSync(target), `${name} imports the missing ${specifier}`)
        }
    }
})

test('the importer reads all models without functions that Node.js 20 does not have', async () => {
    const folder = path.join(root, 'test/testfiles')
    const names = (await readdir(folder, { recursive: true })).filter((name) => /\.(?:step|wrl)$/.test(name))
    assert.ok(names.length > 50)
    const models = names.map((name) => path.join(folder, name))
    const entry = new URL('../../../src/index.mjs', import.meta.url).href
    const oldest = new URL('../helpers/oldest-runtime.mjs', import.meta.url).href
    const [counts, expected] = await Promise.all(
        [['--import', oldest], []].map(async (options) => {
            const settings = [...options, '--input-type=module', '--eval', TRIANGLE_COUNTER, entry, ...models]
            return JSON.parse((await promisify(execFile)(process.execPath, settings)).stdout)
        })
    )
    assert.deepEqual(counts, expected)
    assert.ok(!expected.includes('failed'))
})
