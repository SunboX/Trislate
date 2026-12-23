import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateBsplineRegularNormal } from '../../../src/brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'

/** Describes two bilinear spans meeting at a C0 crease. */
function buildCreasedSurface(scale = 1) {
    return {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uKnotVector: [0, 0, 1, 2, 2],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 2],
        vDomain: [0, 1],
        controlPoints: [
            [[0, 0, 0], [0, 1, 0]],
            [[1, 0, 0], [1, 1, 0]],
            [[1, 0, 1], [1, 1, 1]]
        ].map((row) => row.map((point) => point.map((value) => value * scale)))
    }
}

test('retains reference machine-epsilon knot-side selection for angular surface normals', () => {
    const surface = buildCreasedSurface()
    const beforeKnot = evaluateBsplineRegularNormal(surface, [1 - 1e-10, 0.3])
    const atKnot = evaluateBsplineRegularNormal(surface, [1, 0.3])
    const adjacentFloat = evaluateBsplineRegularNormal(surface, [1 - Number.EPSILON / 2, 0.3])
    assert.deepEqual(beforeKnot, [0, 0, 1])
    assert.deepEqual(atKnot, [-1, 0, 0])
    assert.deepEqual(adjacentFloat, atKnot)
})

test('regular surface normals use the linear tolerance after conversion to working units', () => {
    const surface = buildCreasedSurface(1e-8)
    assert.equal(evaluateBsplineRegularNormal(surface, [0.5, 0.3]), null)
    assert.deepEqual(evaluateBsplineRegularNormal(surface, [0.5, 0.3], 1e8), [0, 0, 1])
})
