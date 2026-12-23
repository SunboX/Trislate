import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Creates a wire whose lower side is a spline and whose opposite side is a circular arc. */
function curvedWire(radius, angle, degree, faceSameSense) {
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const point = ([x, y]) => [0.31 + cos * x - sin * y, -0.72 + sin * x + cos * y, 0]
    const points = [[0, 0], [radius, 0], [radius, radius], [0, 2 * radius]].map(point)
    const spline = {
        type: 'bspline',
        degree,
        poles: [[0, 0], [0.28 * radius, -0.29 * radius], [0.76 * radius, -0.17 * radius], [radius, 0]].map(point),
        ...(degree === 2 ? { knots: [0, 0.31, 1], multiplicities: [3, 1, 3] } : {})
    }
    const arc = { type: 'circle', radius, center: point([0, radius]), xAxis: [cos, sin, 0] }
    return createPlanarWireFixture(points, [[0, 1, 2, 3]], {
        edgeCurves: [spline, null, arc, null],
        faceSameSense,
        providedPlanePcurves: !faceSameSense
    }).bytes
}

test('retained planar edge polygons reproduce reference XYZ, normals and triangle order for mixed curved wires', async () => {
    const reference = await referencePromise
    for (const bytes of [curvedWire(1.8, 0.37, 3, true), curvedWire(1.35, -0.59, 2, false)]) {
        for (const [linearUnit, linearDeflection, angularDeflection] of [['millimeter', 0.019, 0.63], ['inch', 0.0017, 0.83]]) {
            const parameters = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection }
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.ok(expected.success && expected.meshes[0].index.array.length > 6)
            assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
        }
    }
})
