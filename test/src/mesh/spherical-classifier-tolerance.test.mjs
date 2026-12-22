import assert from 'node:assert/strict'
import test from 'node:test'
import { SphericalTriangles } from '../../../src/mesh/sampler/sphere/patches/triangles.mjs'

// The splitter generates (1/4, 1/2) and (3/4, 1/2). The first node's
// center lies inside the face, close to an outer trim or an inner cutout.
const edgeU = 0.25 - 4e-6
const square = [[0, 0], [1, 0], [1, 1], [0, 1]]
const trimmed = [[0, 0], [1, 0], [1, 1], [edgeU, 1], [edgeU, 0.25], [0, 0.25]]
const cutout = [[0.125, 0.375], [0.125, 0.625], [edgeU, 0.625], [edgeU, 0.375]]
const surface = { type: 'sphere', radius: 1 }
const sampling = { linearDeflection: 0.3, angularDeflection: 1.3, minimumCurveLength: 0 }

for (const [domain, outer, holes] of [['outer trim', trimmed, []], ['inner cutout', square, [cutout]]]) {
    test(`spherical range nodes respect the working-unit face tolerance at an ${domain}`, () => {
        for (const [settings, expected] of [
            [{ ...sampling, lengthUnitScale: 1 }, [[0.25, 0.5], [0.75, 0.5]]],
            [{ ...sampling, lengthUnitScale: 0.01 }, [[0.75, 0.5]]],
            [{ ...sampling, lengthUnitScale: 1, faceTolerance: 1e-5 }, [[0.75, 0.5]]]
        ]) {
            const nodes = SphericalTriangles.resolveSurfaceNodeSourceUvs(outer, surface, settings, outer, holes)
            assert.deepEqual(nodes, expected)
        }
    })
}
