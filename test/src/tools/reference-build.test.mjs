import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * Isolates import-time configuration so this test never alters the caller's environment.
 * @param {Record<string, string>} overrides Build settings for a fresh Node process.
 * @returns {Record<string, string>} Absolute paths exported by the resolver.
 */
function discover(overrides) {
    const env = { ...process.env }
    for (const key of ['CAD_REFERENCE_ROOT', 'CAD_REFERENCE_DIAGNOSTICS_DIR', 'CAD_REFERENCE_MODULE']) {
        delete env[key]
    }
    const source = "import * as builds from './tools/lib/reference-build.mjs'; console.log(JSON.stringify(builds))"
    return JSON.parse(
        execFileSync(process.execPath, ['--input-type=module', '--eval', source], {
            cwd: root,
            encoding: 'utf8',
            env: { ...env, ...overrides }
        })
    )
}

test('reference builds default to the local installation and accept independent diagnostic overrides', async (context) => {
    assert.equal(discover({}).REFERENCE_ROOT, path.join(root, 'reference-builds'))
    const directory = await mkdtemp(path.join(tmpdir(), 'reference-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const release = path.join(directory, 'dist')
    const diagnostics = path.join(directory, 'build/wasm/Release')
    for (const folder of [release, diagnostics]) {
        await mkdir(folder, { recursive: true })
        await writeFile(path.join(folder, 'reader.js'), '')
        await writeFile(path.join(folder, 'reader.wasm'), '')
    }
    const overrides = { CAD_REFERENCE_ROOT: directory }
    const paths = discover(overrides)
    assert.equal(paths.REFERENCE_MODULE, path.join(release, 'reader.js'))
    assert.equal(paths.REFERENCE_DIAGNOSTIC_MODULE, path.join(diagnostics, 'reader.js'))
    const custom = discover({ ...overrides, CAD_REFERENCE_DIAGNOSTICS_DIR: release })
    assert.equal(custom.REFERENCE_DIAGNOSTIC_MODULE, paths.REFERENCE_MODULE)
    const explicit = path.join(directory, 'instrumented.js')
    const configured = discover({ ...overrides, CAD_REFERENCE_MODULE: explicit })
    assert.equal(configured.REFERENCE_DIAGNOSTIC_MODULE, explicit)
    assert.equal(configured.REFERENCE_MODULE, paths.REFERENCE_MODULE)
})
