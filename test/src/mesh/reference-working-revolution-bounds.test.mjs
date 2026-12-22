import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { buildCircularRevolutionTrimFixture } from '../helpers/circular-revolution-trim-fixture.mjs'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'
import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'

const supports = [
    ['circular arc', buildCircularRevolutionTrimFixture()],
    ['long circular arc', buildCircularRevolutionTrimFixture({ lastU: 5, firstV: 0.4, lastV: 2.1, scale: 0.7 })],
    ['reversed circular arc', buildCircularRevolutionTrimFixture({ boundSameSense: false, faceSameSense: false })],
    ['line', buildLineRevolutionTrimFixture()],
    ['ascending line', buildLineRevolutionTrimFixture({ taper: 0.25, angle: 2.6, rotated: true })],
    ['spline basis', buildLineRevolutionTrimFixture({ splineBasis: true })],
    ['conical spline rails', buildLineRevolutionTrimFixture({ directCone: true, splineRails: true, taper: 0.23 })],
    ['cylindrical spline rails', buildLineRevolutionTrimFixture({ directCylinder: true, taper: 0, splineRails: true, lineMeridians: true })]
]
for (const [family, input] of supports) {
    for (const placement of [{}, { permutation: [2, 0, 1], translation: [7, -3, 2] }]) {
        const source = typeof input === 'string' ? input : new TextDecoder().decode(input)
        const faceId = Number(source.match(/#(\d+)=ADVANCED_FACE/)[1])
        const bytes = buildStepFaceSubsetFixture(source, faceId, placement)
        for (const linearUnit of ['millimeter', 'inch', 'meter']) {
            test(`${family} retains working bounds and node order ${JSON.stringify({ placement, linearUnit })}`, async () => {
                const { settings, faces, trace, traced } = await traceGeneratedMesh(bytes, { linearUnit })
                // One unit conversion can round the extent in a different order.
                const budget = trace.meshingSettings.linearDeflection
                assert.ok(Math.abs(settings.workingLinearDeflection - budget) <= Number.EPSILON * budget)
                const scale = linearUnit === 'millimeter' ? 1 : linearUnit === 'inch' ? 1 / 25.4 : 0.001
                assert.equal(faces.length, 1)
                const box = WorkingSurfaceBounds.resolveBounds(faces, scale, undefined, { workingLengthScale: scale })
                assert.ok(box)
                assert.equal(traced.edgePolygons.length, 4)
                for (let axis = 0; axis < 3; axis += 1) {
                    assert.ok(Math.abs(box.min[axis] - traced.boundingBoxGap - traced.boundingBoxMin[axis]) < 1e-11)
                    assert.ok(Math.abs(box.max[axis] + traced.boundingBoxGap - traced.boundingBoxMax[axis]) < 1e-11)
                }
                for (const { nodes, parameters } of traced.edgePolygons) {
                    assert.equal(nodes.length, parameters.length)
                    assert.ok(parameters.every((value, i) => i === 0 || value > parameters[i - 1]))
                }
            })
        }
    }
}
