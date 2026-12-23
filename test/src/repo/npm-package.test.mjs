import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * Asks npm for its actual distribution list, including any files it adds implicitly.
 * @returns {Set<string>} Paths relative to the installed package root.
 */
function packedPaths() {
    const options = ['pack', '--dry-run', '--json', '--ignore-scripts', '--offline']
    const npm = process.env.npm_execpath
    const output =
        npm && /npm-cli\.js$/.test(npm)
            ? execFileSync(process.execPath, [npm, ...options], { cwd: root, encoding: 'utf8' })
            : execFileSync('npm', options, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' })
    const [report] = JSON.parse(output)
    assert.equal(report.name, 'trislate')
    return new Set(report.files.map(({ path }) => path))
}

test('npm includes the importer modules and notices without distributing the test corpus', () => {
    const files = packedPaths()
    for (const required of [
        'src/index.mjs',
        'src/browser/import-worker.mjs',
        'src/mesh/jobs/mesh-worker.mjs',
        'src/brep/exchange/reader.mjs',
        'src/iges/reader.mjs',
        'LICENSE.md',
        'NOTICE',
        'NOTICE.md',
        'LICENSES/GPL-3.0-or-later.txt',
        'LICENSES/CC-BY-SA-4.0.txt',
        'src/brep/surfaces/analytic/numeric/circular-coefficients.mjs',
        'LICENSES/MIT.txt',
        'docs/numerical-compatibility.md',
        'docs/brand/trislate.svg',
        'docs/brand/trislate-mark.svg',
        'docs/brand/trislate-banner.svg',
        'docs/examples/three.html',
        'docs/importing.md',
        'docs/browser-import-cache.md',
        'docs/browser-benchmarking.md',
        'docs/reference-parity-audit.md',
        'docs/source-layout.md',
        'tools/math/logarithm.mjs',
        'tools/math/power.mjs',
        'tools/math/exponential.mjs',
        'tools/math/arctangent.mjs',
        'tools/math/trigonometry.mjs'
    ]) {
        assert.ok(files.has(required), `Missing ${required}`)
    }
    for (const path of files) {
        assert.doesNotMatch(path, /^(?:test|build|dist|output|reference-builds)\//)
        assert.doesNotMatch(path, /\.(?:step|stp|stpz|iges|igs|brep|wrl|vrml|fcstd|ipt|stl)(?:\.gz)?$/i)
    }
})
