import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildConicalTransferFixture } from '../helpers/conical-transfer-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const absolute = { linearDeflectionType: 'absolute_value', linearDeflection: 0.09, angularDeflection: 0.7 }

/** Compares both public readers with the compiled transfer, including its empty shell mesh or void free shape. */
async function compare(items, settings) {
    const bytes = buildConicalTransferFixture(items)
    const expected = (await reference).ReadStepFile(bytes, settings)
    assert.equal(expected.success, true)
    assert.deepStrictEqual(await ReadStepFile(bytes, settings), expected)
    assert.deepStrictEqual(await ReadFile('step', bytes, settings), expected)
    return expected.meshes.flatMap((mesh) => mesh.brep_faces)
}

test('conical supports check their radius and converted semiangle before the face is registered', async () => {
    for (const [item, retained] of [
        [{ angle: 1.5707963267948963 }, true],
        [{ angle: Math.PI / 2 }, false],
        [{ angle: 1.5707963267948968 }, false],
        [{ angle: -12 }, true],
        [{ angle: 0 }, true],
        [{ angle: 1e-15 }, true],
        [{ radius: -0.1 }, false],
        [{ angle: 89.99999999999999, unit: 'degree' }, true],
        [{ angle: 90, unit: 'degree' }, false],
        [{ angle: 1400, unit: 'milliradian' }, true],
        [{ angle: 60, unit: 'missing' }, true]
    ]) {
        const faces = await compare([item], absolute)
        assert.equal(faces.length, Number(retained))
        await compare([item], {})
    }
})

test('cone constructors use each representation angle factor before translating its wires', async () => {
    const radians = { angle: 60, unit: 'radian', sibling: true }
    const degrees = { angle: 60, unit: 'degree', sibling: true }
    for (const ordered of [[radians, degrees], [degrees, radians]]) {
        assert.equal((await compare(ordered, absolute)).length, 3)
        const badEdges = ordered.map((item) => ({ ...item, badEdge: true }))
        assert.equal((await compare(badEdges, absolute)).length, 1)
        assert.equal((await compare(badEdges, {})).length, 1)
    }
})
