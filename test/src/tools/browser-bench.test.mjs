import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { benchResponseHeaders, resolveRequestPath, resolveServedPath, startBenchServer } from '../../../tools/browser-bench/server.mjs'
import { copyBenchSource, isSourceCopyName } from '../../../tools/browser-bench/copy-source.mjs'
import { parseEngine, requireImportedModel, VisibilityLog, WorkerLaneWatch } from '../../../tools/browser-bench/models.mjs'
import { resolveReferenceModule } from '../../../tools/lib/reference-build.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

test('browser bench server resolves repository paths and rejects escapes', () => {
    assert.equal(resolveRequestPath(repoRoot, '/tools/browser-bench/bench.html'), path.join(repoRoot, 'tools/browser-bench/bench.html'))
    assert.equal(resolveRequestPath(repoRoot, '/test/testfiles/a%20b.step'), path.join(repoRoot, 'test/testfiles/a b.step'))
    assert.equal(resolveRequestPath(repoRoot, '/../outside.txt'), null)
    assert.equal(resolveRequestPath(repoRoot, '/%2e%2e/outside.txt'), null)
    assert.equal(resolveRequestPath(repoRoot, '/tools/%2e%2e/%2e%2e/%2e%2e/etc/passwd'), null)
    assert.equal(resolveRequestPath(repoRoot, '/bad%zzescape'), null)
    assert.equal(resolveRequestPath(repoRoot, '/nul%00byte'), null)
    assert.equal(
        resolveServedPath(repoRoot, '/reference-builds/dist', '/reference/importer.wasm'),
        path.join('/reference-builds/dist', 'importer.wasm')
    )
    assert.equal(resolveServedPath(repoRoot, '/reference-builds/dist', '/reference/%2e%2e/secret'), null)
    assert.equal(resolveServedPath(repoRoot, '/reference-builds/dist', '/src/index.mjs'), path.join(repoRoot, 'src/index.mjs'))
})

test('browser bench responses enable JS self-profiling and disable caching', () => {
    const headers = benchResponseHeaders('/repo/src/index.mjs')
    assert.equal(headers['Document-Policy'], 'js-profiling')
    assert.equal(headers['Cache-Control'], 'no-store')
    assert.match(headers['Content-Type'], /^text\/javascript/)
    assert.equal(benchResponseHeaders('/repo/docs/brand/trislate-mark.svg')['Content-Type'], 'image/svg+xml')
    assert.equal(benchResponseHeaders('/repo/dist/importer.wasm')['Content-Type'], 'application/wasm')
})

test('benchmark workers can load a uniquely paired build independently of its target name', async (context) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'bench-build-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    await writeFile(path.join(directory, 'worker.js'), 'unused')
    await writeFile(path.join(directory, 'reader.js'), 'factory')
    await writeFile(path.join(directory, 'reader.wasm'), 'binary')
    assert.equal(resolveReferenceModule(directory), path.join(directory, 'reader.js'))
    const server = await startBenchServer({ port: 0, referenceRoot: directory })
    context.after(() => new Promise((resolve) => server.close(resolve)))
    const origin = `http://127.0.0.1:${server.address().port}`
    const loader = await fetch(`${origin}/reference/importer.js`)
    assert.equal(await loader.text(), 'factory')
    const binary = await fetch(`${origin}/reference/reader.wasm`)
    assert.equal(binary.headers.get('content-type'), 'application/wasm')
    assert.equal(await binary.text(), 'binary')
    await writeFile(path.join(directory, 'worker.wasm'), 'another binary')
    assert.throws(() => resolveReferenceModule(directory), /found 2/)
})

test('browser bench copies keep the modules unchanged below their own name', async (context) => {
    assert.equal(isSourceCopyName('base'), true)
    assert.equal(isSourceCopyName('base-0.0.71'), true)
    for (const name of ['src', 'wasm', '../src', 'a/b', '.hidden', '', undefined]) {
        assert.equal(isSourceCopyName(name), false, String(name))
        await assert.rejects(copyBenchSource({ name }), /Invalid name/)
    }
    const directory = await mkdtemp(path.join(tmpdir(), 'bench-copy-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const tree = path.join(directory, 'tree')
    const buildRoot = path.join(directory, 'copies')
    await mkdir(path.join(tree, 'src/mesh'), { recursive: true })
    const text = "// kept\nexport { value } from './mesh/value.mjs'\n"
    await writeFile(path.join(tree, 'src/index.mjs'), text)
    await writeFile(path.join(tree, 'src/mesh/value.mjs'), 'export const value = 1\n')
    await writeFile(path.join(tree, 'src/mesh/old.mjs'), 'export const old = 1\n')
    const target = await copyBenchSource({ name: 'base', sourceRoot: tree, buildRoot })
    assert.equal(target, path.join(buildRoot, 'base/src'))
    assert.equal(await readFile(path.join(target, 'index.mjs'), 'utf8'), text)
    // A second copy replaces the first one completely.
    await rm(path.join(tree, 'src/mesh/old.mjs'))
    await copyBenchSource({ name: 'base', sourceRoot: tree, buildRoot })
    await assert.rejects(readFile(path.join(target, 'mesh/old.mjs')), { code: 'ENOENT' })
    assert.equal(await readFile(path.join(target, 'mesh/value.mjs'), 'utf8'), 'export const value = 1\n')
})

test('browser bench server can let the browser keep unchanged modules between workers', async (context) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'bench-cache-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    await writeFile(path.join(directory, 'importer.js'), 'factory')
    await writeFile(path.join(directory, 'importer.wasm'), 'binary')
    const module = path.join(directory, 'index.mjs')
    await writeFile(module, 'export const value = 1')
    const server = await startBenchServer({ port: 0, root: directory, referenceRoot: directory, cache: true })
    context.after(() => new Promise((resolve) => server.close(resolve)))
    const url = `http://127.0.0.1:${server.address().port}/index.mjs`
    const first = await fetch(url)
    assert.equal(first.status, 200)
    assert.equal(first.headers.get('cache-control'), 'no-cache')
    const tag = first.headers.get('etag')
    assert.ok(tag)
    assert.equal(await first.text(), 'export const value = 1')
    const unchanged = await fetch(url, { headers: { 'If-None-Match': tag } })
    assert.equal(unchanged.status, 304)
    assert.equal(await unchanged.text(), '')
    await writeFile(module, 'export const value = 22')
    const changed = await fetch(url, { headers: { 'If-None-Match': tag } })
    assert.equal(changed.status, 200)
    assert.equal(await changed.text(), 'export const value = 22')
})

test('browser bench engine items select serial or parallel mesh imports', () => {
    assert.deepEqual(parseEngine('wasm'), { engine: 'wasm', options: null })
    assert.deepEqual(parseEngine('src'), { engine: 'src', options: null })
    // The importer caps its pool at four workers unless maxWorkerCount is passed, so N must travel as both.
    assert.deepEqual(parseEngine('base:parallel4'), {
        engine: 'base',
        options: { parallelMesh: { workerCount: 4, maxWorkerCount: 4 } }
    })
    assert.deepEqual(parseEngine('src:parallel64'), { engine: 'src', options: { parallelMesh: { workerCount: 64, maxWorkerCount: 64 } } })
    for (const invalid of ['wasm:parallel2', 'src:parallel0', 'src:parallel65', 'src:parallel', 'src:fast', 'src:parallel4:parallel2']) {
        assert.throws(() => parseEngine(invalid), /Invalid engine/)
    }
})

test('browser bench server serves pages with the profiling policy on loopback', async () => {
    const server = await startBenchServer({ port: 0 })
    try {
        const { address, port } = server.address()
        assert.equal(address, '127.0.0.1')
        const page = await fetch(`http://127.0.0.1:${port}/tools/browser-bench/profile.html`)
        assert.equal(page.status, 200)
        assert.equal(page.headers.get('document-policy'), 'js-profiling')
        assert.match(await page.text(), /profile\.mjs/)
        // URL parsing removes plain and %2e dot segments; an encoded slash survives it and must be rejected after decoding.
        const escapedStatus = await new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: '/%2e%2e%2f%2e%2e%2fpackage.json' }, (response) => {
                response.resume()
                resolve(response.statusCode)
            }).on('error', reject)
        })
        assert.equal(escapedStatus, 400)
        const missing = await fetch(`http://127.0.0.1:${port}/tools/browser-bench/missing.html`)
        assert.equal(missing.status, 404)
        const root = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual' })
        assert.equal(root.status, 302)
        assert.equal(root.headers.get('location'), '/tools/browser-bench/bench.html')
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('browser bench rejects imports that produced no model', () => {
    assert.doesNotThrow(() => requireImportedModel({ success: true, meshes: [{}] }, 'folder/model.step'))
    assert.throws(
        () => requireImportedModel({ success: false, meshes: [] }, 'folder/model.step'),
        /folder\/model\.step failed \(success=false, meshes=0\)/
    )
    assert.throws(() => requireImportedModel({ success: true, meshes: [] }, 'folder/model.step'), /meshes=0/)
    assert.throws(() => requireImportedModel({ success: true }, 'folder/model.step'), /meshes=0/)
    assert.throws(() => requireImportedModel(null, 'folder/model.step'), /success=undefined/)
})

test('browser bench flags a measurement during which the page was hidden', () => {
    /** @type {(() => void)[]} */
    const listeners = []
    const page = {
        visibilityState: 'visible',
        /**
         * Records a listener so the test can fire the event.
         *
         * @param {string} type Event name; the log registers `visibilitychange`.
         * @param {() => void} listener Callback invoked without arguments.
         * @returns {void}
         */
        addEventListener(type, listener) {
            assert.equal(type, 'visibilitychange')
            listeners.push(listener)
        }
    }
    const log = new VisibilityLog(page)
    assert.equal(log.wasHidden, false)
    assert.equal(log.warning, '')

    page.visibilityState = 'hidden'
    listeners.forEach((listener) => listener())
    assert.equal(log.wasHidden, true)

    page.visibilityState = 'visible'
    listeners.forEach((listener) => listener())
    assert.equal(log.wasHidden, true, 'A page that was hidden once stays flagged')
    assert.match(log.warning, /^UNRELIABLE: the page was hidden/)

    assert.equal(new VisibilityLog({ visibilityState: 'hidden', addEventListener: () => {} }).wasHidden, true)
})

test('browser bench rejects a parallel import whose mesh workers did not run', () => {
    /** @type {{listeners: ((event: {message?: string}) => void)[]}[]} */
    const constructed = []

    /** Stand-in for the global Worker that only records its `error` listeners. */
    class FakeWorker {
        /**
         * Records the instance, or throws when the script URL asks for it.
         *
         * @param {string} url Script URL; `throw` makes the constructor fail.
         */
        constructor(url) {
            if (url === 'throw') {
                throw new Error('construction refused')
            }
            this.listeners = []
            constructed.push(this)
        }

        /**
         * Records an `error` listener.
         *
         * @param {string} type Event name; the watch registers `error`.
         * @param {(event: {message?: string}) => void} listener Callback fired by the test.
         * @returns {void}
         */
        addEventListener(type, listener) {
            assert.equal(type, 'error')
            this.listeners.push(listener)
        }
    }

    const watch = new WorkerLaneWatch()
    const Watched = watch.wrap(FakeWorker)

    assert.throws(() => watch.requireLanes('folder/model.step'), /folder\/model\.step constructed no mesh worker/)

    assert.ok(new Watched('worker.mjs') instanceof FakeWorker)
    new Watched('worker.mjs')
    assert.doesNotThrow(() => watch.requireLanes('folder/model.step'))

    constructed[0].listeners.forEach((listener) => listener({}))
    assert.throws(() => watch.requireLanes('folder/model.step'), /lost 1 of 2 mesh workers \(no message: the workers could not start\)/)

    watch.reset()
    assert.throws(() => watch.requireLanes('folder/model.step'), /constructed no mesh worker/)

    assert.throws(() => new Watched('throw'), /construction refused/)
    new Watched('worker.mjs')
    assert.throws(() => watch.requireLanes('folder/model.step'), /lost 1 of 2 mesh workers \(construction refused\)/)

    watch.reset()
    new Watched('worker.mjs')
    constructed.at(-1).listeners.forEach((listener) => listener({ message: 'Uncaught ReferenceError' }))
    assert.throws(
        () => watch.requireLanes('folder/model.step'),
        /lost 1 of 1 mesh workers \(Uncaught ReferenceError\)\. Its time is not a parallel time\./
    )
})
