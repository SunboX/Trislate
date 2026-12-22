import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ReadFile } from '../../../dist/src/index.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const examples = path.join(root, 'examples/node')
const assembly = path.join(root, 'test/testfiles/step-scenes/gear-array.step')
const pair = path.join(root, 'test/testfiles/vrml-scenes/taper-pair.wrl')

/**
 * Run the actual CLI with a separate stderr stream so errors cannot become part of a redirected OBJ.
 * @param {string} script Absolute path to a Node example.
 * @param {string[]} args Input paths or an empty array to test usage.
 * @returns {import('node:child_process').SpawnSyncReturns<string>} Exit status and both UTF-8 output streams.
 */
function run(script, args) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
    assert.ifError(result.error)
    return result
}

test('inspect prints the assembly hierarchy and triangle totals for all occurrences', () => {
    const result = run(path.join(examples, 'inspect.mjs'), [assembly])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /^Meshes\s+5$/m)
    assert.match(result.stdout, /^Triangles\s+1400$/m)
    assert.match(result.stdout, /^CAD faces\s+360$/m)
    assert.match(result.stdout, /gear-array\.step\n  assembly\n    part\n      Mesh 1 · 280 triangles/)
    assert.match(result.stdout, /^      Mesh 5 · 280 triangles$/m)
})

test('OBJ export preserves placed vertex positions, winding and indices across meshes', async () => {
    const result = run(path.join(examples, 'to-obj.mjs'), [pair])
    assert.equal(result.status, 0, result.stderr)
    const model = await ReadFile('wrl', await readFile(pair))
    assert.equal(model.success, true)
    assert.ok(model.meshes.length > 1)

    const objects = result.stdout.trim().split(/^o /m)
    assert.equal(objects.shift(), '')
    assert.equal(objects.length, model.meshes.length)
    let vertexCount = 0
    for (const [index, mesh] of model.meshes.entries()) {
        const [name, ...lines] = objects[index].trim().split('\n')
        assert.equal(name, `mesh_${index + 1}`)
        const positions = []
        const indices = []
        for (const line of lines) {
            const [type, ...values] = line.split(' ')
            assert.equal(values.length, 3)
            if (type === 'v') {
                positions.push(...values.map(Number))
            } else {
                assert.equal(type, 'f')
                indices.push(...values.map((value) => Number(value) - vertexCount - 1))
            }
        }
        assert.deepEqual(positions, mesh.attributes.position.array)
        assert.deepEqual(indices, mesh.index.array)
        vertexCount += positions.length / 3
    }
})

test('both scripts work when copied next to a local trislate package', async (context) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'trislate-examples-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const installed = path.join(directory, 'node_modules/trislate')
    await mkdir(installed, { recursive: true })
    await copyFile(path.join(root, 'package.json'), path.join(installed, 'package.json'))
    await cp(path.join(root, 'dist/src'), path.join(installed, 'dist/src'), { recursive: true })
    for (const file of ['inspect.mjs', 'to-obj.mjs']) {
        const script = path.join(directory, file)
        await copyFile(path.join(examples, file), script)
        const result = run(script, [pair])
        assert.equal(result.status, 0, result.stderr)
        assert.equal(result.stdout, run(path.join(examples, file), [pair]).stdout)
    }
})

test('missing input and unsupported file types report errors only on stderr', () => {
    for (const file of ['inspect.mjs', 'to-obj.mjs']) {
        for (const args of [[], [path.join(root, 'package.json')]]) {
            const result = run(path.join(examples, file), args)
            assert.equal(result.status, 1)
            assert.equal(result.stdout, '')
            assert.match(result.stderr, /Usage|Unsupported format|No triangles/)
        }
    }
})
