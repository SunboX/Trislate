import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
/** Tools that turn modules into other JavaScript. The importer runs as it is written. */
const COMPILERS = /esbuild|rollup|webpack|parcel|vite|babel|swc|terser|uglify|typescript|rspack|rolldown|closure-compiler|\btsc\b/i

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
