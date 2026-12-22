import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import * as source from '../../../src/index.mjs'
import { buildSrc } from '../../../tools/build-src.mjs'

test('minified module build keeps the public names, the worker URL and the import results', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'src-build-'))
    try {
        const files = new Map()
        for (const file of (await buildSrc({ write: false })).outputFiles) {
            files.set(path.basename(file.path), file.text)
            await writeFile(path.join(directory, path.basename(file.path)), file.contents)
        }
        assert.deepStrictEqual([...files.keys()].sort(), ['chunk.mjs', 'index.mjs', 'mesh-worker.mjs'])
        assert.match(files.get('index.mjs') + files.get('chunk.mjs'), /new URL\("\.\/mesh-worker\.mjs",import\.meta\.url\)/)
        // Unoptimized code reads variables of its own file faster, so all shared modules belong into the chunk.
        assert.match(files.get('index.mjs').replace(/^\/\*![^]*?\*\//, ''), /^\s*import\{[^}]*\}from"\.\/chunk\.mjs";export\{[^}]*\};\s*$/)
        assert.ok(files.get('mesh-worker.mjs').length < files.get('chunk.mjs').length / 100)
        const bundle = await import(pathToFileURL(path.join(directory, 'index.mjs')).href)
        assert.deepStrictEqual(Object.keys(bundle), Object.keys(source))
        const step = await readFile(new URL('../../testfiles/step-scenes/box.step', import.meta.url))
        assert.deepStrictEqual(await bundle.ReadStepFile(step), await source.ReadStepFile(step))
        assert.deepStrictEqual(await bundle.ReadStepFile(Buffer.from('invalid')), await source.ReadStepFile(Buffer.from('invalid')))
    } finally {
        await rm(directory, { recursive: true, force: true })
    }
})
