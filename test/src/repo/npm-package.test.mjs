import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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

/**
 * The workflow publishes without anyone confirming it, so a release has to pass
 * the tests first, and nothing may be published from a branch.
 * npm compares the repository address with the repository of the workflow.
 */
test('releases reach npm only tested and only from a version tag', () => {
    const { repository } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const workflow = readFileSync(join(root, '.github/workflows/publish.yml'), 'utf8')
    const [testPart, publishPart] = workflow.split(/^ {4}publish:$/m)

    assert.equal(repository.url, 'git+https://github.com/SunboX/Trislate.git')
    assert.match(testPart, /^ {4}release:\n {8}types: \[published\]$/m)
    assert.match(testPart, /^ {4}cancel-in-progress: false\n {4}queue: max$/m)
    assert.match(testPart, /^ {14}run: node test\/run-tests\.mjs standalone$/m)
    assert.doesNotMatch(testPart, /id-token/)
    assert.match(publishPart, /^ {8}needs: test$/m)
    assert.match(publishPart, /^ {8}if: github\.ref_type == 'tag'$/m)
    assert.match(publishPart, /^ {12}id-token: write$/m)
    assert.match(publishPart, /const expected = 'v' \+ pkg\.version.*process\.exit\(1\)/)
    assert.match(publishPart, /^ {18}fetch-depth: 0$/m)
    assert.match(
        publishPart,
        /!= "\$\(git tag --list 'v\*' --sort=-version:refname \| head -n 1\)" \]; then\n {22}OPTIONS=\(--tag older\)$/m
    )
    assert.match(publishPart, /^ {18}if ! npm publish "\$\{OPTIONS\[@\]\}"; then$/m)
    assert.doesNotMatch(workflow, /secrets\./)
})
