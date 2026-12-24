import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { DimpledBall } from '../helpers/dimpled-ball.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.2 }

for (const [count, isWhole, sides] of [
    [8, false, 1],
    [24, false, 1],
    [24, false, 3],
    [60, false, 1],
    [12, true, 1],
    [24, true, 2]
]) {
    const form = `${isWhole ? 'one face' : 'two halves'} with places for ${count} dimples of ${sides} ${sides === 1 ? 'arc' : 'arcs'}`

    test(`two spheres that share a circle have the same points on it: a ball of ${form}`, async () => {
        const { bytes, area, volume, faces } = DimpledBall.build(count, { isWhole, sides })
        for (const parameters of [null, fine]) {
            const result = await ReadStepFile(bytes, parameters)
            const mesh = MeshMeasures.ofResult(result)
            const message = JSON.stringify({ area, volume, mesh })
            assert.equal(result.meshes[0].brep_faces.length, faces)
            assert.ok(result.meshes[0].brep_faces.every(({ first, last }) => last > first))
            assert.equal(mesh.border, 0, message)
            assert.equal(mesh.folded, 0, message)
            assert.ok(Math.abs(mesh.area - area) < 0.003 * area, message)
            assert.ok(Math.abs(mesh.volume - volume) < 0.003 * volume, message)
        }
    })
}
