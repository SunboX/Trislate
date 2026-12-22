import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const modelExtension = /\.(?:step|stp|stpz|iges|igs|brep|wrl|vrml|fcstd|ipt|stl)(?:\.gz)?$/i
const rawDiff = ['--raw', '-z', '--no-abbrev', '--find-renames', '--no-ext-diff', '--no-color']

/** Runs Git with the checkout's own attributes and filters, preserving NUL-terminated paths. */
function git(directory, ...args) {
    return execFileSync('git', args, { cwd: directory, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
}

/** Tracks the original Git blob at each model path across history, index and checkout. */
function assertOriginalModelBytes(directory) {
    const originals = new Map()
    const dirty = new Set()

    /** A retired or renamed path retains its original identity if it is introduced again. */
    function record(name, oid, location) {
        if (!modelExtension.test(name)) return
        const original = originals.get(name)
        assert.ok(!original || original === oid, `${location}: ${name} changed from ${original} to ${oid}`)
        originals.set(name, oid)
    }

    /** Reads the raw old/new object IDs and the separate path fields used for Git renames. */
    function visit(diff, location) {
        const fields = diff.split('\0')
        for (let i = 0; i < fields.length; i++) {
            const header = fields[i].trimStart()
            if (!header) continue
            if (!header.startsWith(':')) {
                location = `commit ${header}`
                continue
            }
            const [, , before, after, status] = header.split(' ')
            const source = fields[++i]
            const target = status.startsWith('R') || status.startsWith('C') ? fields[++i] : source
            if (modelExtension.test(target) && (status === 'U' || status === 'T')) {
                assert.fail(`${location}: ${target} has an unresolved merge or changed object type`)
            }
            if (status !== 'A') record(source, before, location)
            if (status === 'D' || !modelExtension.test(target)) continue
            if (status.startsWith('R') && modelExtension.test(source)) record(target, before, location)
            // Git reports a zero destination ID for unstaged edits until it hashes the file.
            if (/^0+$/.test(after)) dirty.add(target)
            else record(target, after, location)
        }
    }

    const history = ['--root', '--reverse', '--topo-order', '--full-history', '-m', '--format=%H']
    // Follow moves across the whole repository, including folders introduced after the original model.
    visit(git(directory, 'log', ...history, ...rawDiff, 'HEAD'), 'history')
    visit(git(directory, 'diff', '--cached', ...rawDiff, 'HEAD'), 'index')
    visit(git(directory, 'diff', ...rawDiff), 'working tree')
    // An unstaged reintroduction of a retired model has no entry in an index diff.
    for (const name of git(directory, 'ls-files', '--others', '--exclude-standard', '-z').split('\0')) {
        if (originals.has(name)) dirty.add(name)
    }
    const paths = [...dirty]
    for (let start = 0; start < paths.length; start += 32) {
        const batch = paths.slice(start, start + 32)
        // Passing filenames applies Git's clean filters (including text/eol) to the checkout bytes.
        const hashes = git(directory, 'hash-object', '--', ...batch).trimEnd().split('\n')
        batch.forEach((name, index) => record(name, hashes[index], 'working tree'))
    }
}

test('example and fixture CAD files retain their original Git blobs', (t) => {
    if (!existsSync(path.join(repoRoot, '.git'))) return t.skip('Source export has no Git history or index.')
    if (git(repoRoot, 'rev-parse', '--is-shallow-repository').trim() === 'true') {
        t.diagnostic('Checking this shallow history and local changes. A full checkout can also verify earlier model versions.')
    }
    assertOriginalModelBytes(repoRoot)
})

test('model integrity accepts new assets and exact moves and rejects edits throughout their history', (t) => {
    const directory = mkdtempSync(path.join(tmpdir(), 'cad-model-integrity-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const original = 'examples/original part.step'
    const moved = 'archive/moved part.STEP'
    const replacement = 'test/testfiles/renamed.step'
    const lines = Array.from({ length: 24 }, (_, i) => `point ${i}`).join('\r\n') + '\r\n'
    const changed = lines.replace('point 2\r', 'different point\r')
    /** Writes a synthetic file relative to the isolated temporary checkout. */
    const write = (name, bytes) => writeFileSync(path.join(directory, name), bytes)
    /** Records a local fixture commit using an explicit identity. */
    const commit = () => git(directory, 'commit', '--no-gpg-sign', '-qm', 'fixture')
    git(directory, 'init', '-q')
    git(directory, 'config', 'core.hooksPath', 'unused-hooks')
    git(directory, 'config', 'user.name', 'Test')
    git(directory, 'config', 'user.email', 'test@example.invalid')
    for (const folder of ['examples', 'archive', 'test/testfiles']) mkdirSync(path.join(directory, folder), { recursive: true })
    write('.gitattributes', '*.[Ss][Tt][Ee][Pp] text eol=crlf\n')
    write(original, lines)
    git(directory, 'add', '.')
    commit()
    assertOriginalModelBytes(directory)

    write(original, changed)
    assert.throws(() => assertOriginalModelBytes(directory), /working tree: examples\/original part.step changed/)
    git(directory, 'add', original)
    write(original, lines)
    assert.throws(() => assertOriginalModelBytes(directory), /index: examples\/original part.step changed/)
    git(directory, 'restore', '--staged', original)

    git(directory, 'mv', original, moved)
    write('examples/new.stp', 'another model\n')
    git(directory, 'add', 'examples/new.stp')
    assertOriginalModelBytes(directory)
    commit()
    assertOriginalModelBytes(directory)
    write(moved, changed)
    assert.throws(() => assertOriginalModelBytes(directory), /working tree: archive\/moved part.STEP changed/)
    write(moved, lines)
    write(original, changed)
    assert.throws(() => assertOriginalModelBytes(directory), /working tree: examples\/original part.step changed/)
    rmSync(path.join(directory, original))

    git(directory, 'mv', moved, replacement)
    write(replacement, changed)
    git(directory, 'add', replacement)
    commit()
    write(replacement, lines)
    git(directory, 'add', replacement)
    commit()
    assert.throws(() => assertOriginalModelBytes(directory), /commit [0-9a-f]+: test\/testfiles\/renamed.step changed/)
})
