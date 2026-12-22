import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import path from 'node:path'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Builds small end spans and independent tensor degrees, including a C0 knot. */
function patch(uDegree, vDegree, rational, scale) {
    const uKnots = [0, 0.001, 0.37, 1]
    const vKnots = [0, 0.001, 0.61, 1]
    const uMultiplicities = [uDegree + 1, uDegree, 1, uDegree + 1]
    const vMultiplicities = [vDegree + 1, vDegree, 1, vDegree + 1]
    const controlPoints = Array.from({ length: 2 * uDegree + 2 }, (_, u) =>
        Array.from({ length: 2 * vDegree + 2 }, (_, v) =>
            [0.17 * u + 0.001 * u * u, 0.23 * v - 0.13, 0.031 * u * v + 0.0002 * u * u * v].map((value) => value * scale)
        )
    )
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnots,
        vKnots,
        uMultiplicities,
        vMultiplicities,
        uKnotVector: uKnots.flatMap((knot, index) => Array(uMultiplicities[index]).fill(knot)),
        vKnotVector: vKnots.flatMap((knot, index) => Array(vMultiplicities[index]).fill(knot)),
        controlPoints,
        ...(rational ? { weights: controlPoints.map((row, u) => row.map((unused, v) => 1 + ((u + 2 * v) % 3) * 0.13)) } : {})
    }
}

test('extrema initial nodes preserve reference direct singleton blocks and cached larger blocks', async () => {
    const reference = await referencePromise
    const gridU = [0.0001, 0.01, 0.017, 0.4, 0.63]
    const gridV = [0.0001, 0.01, 0.017, 0.7, 0.83]
    for (const [uDegree, vDegree] of [
        [5, 1],
        [1, 5],
        [3, 2]
    ]) {
        for (const rational of [false, true]) {
            for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
                const surface = patch(uDegree, vDegree, rational, scale)
                const point = [0.37, 0.42, 0.19].map((value) => value * scale)
                const expected = reference.TraceBSplineSurfaceNewton({ surface, point, seedUv: [0, 0], precision: 1e-7, gridU, gridV })
                assert.equal(expected.success, true)
                let workspace
                const context = {
                    /** Captures the actual initial-node lattice before ordered seed/root processing. */
                    resolveExtremaLattice(unusedU, unusedV, build) {
                        workspace = build()
                        return workspace
                    }
                }
                withBsplineSurfaceEvaluationContext(surface, () =>
                    BsplineSurfaceExtrema.projectPointToSurfaceExtrema(
                        surface,
                        point,
                        [
                            [0, 1],
                            [0, 1]
                        ],
                        gridU,
                        gridV,
                        context
                    )
                )
                assert.ok(workspace)
                // Derive the packed UV/XYZ stride of a node and verify the UV address before
                // comparing the corresponding reference point evaluation.
                const stride = workspace.points.length / workspace.nodes
                assert.ok(Number.isInteger(stride) && stride >= 5)
                const actual = gridU.map((parameterU, u) =>
                    gridV.map((parameterV, v) => {
                        const offset = (u * gridV.length + v) * stride
                        assert.equal(workspace.points[offset], parameterU)
                        assert.equal(workspace.points[offset + 1], parameterV)
                        return Array.from(workspace.points.slice(offset + 2, offset + 5))
                    })
                )
                assert.deepEqual(actual, expected.grid)
            }
        }
    }
})
