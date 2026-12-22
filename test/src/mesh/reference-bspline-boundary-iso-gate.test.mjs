import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds a planar tensor support with varied degrees and optional rational parameterization. */
function planeSupport(degree, scale, rational) {
    const surface = {
        type: 'bspline_surface',
        uDegree: degree,
        vDegree: degree,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [degree + 1, degree + 1],
        vMultiplicities: [degree + 1, degree + 1],
        uKnotVector: [...new Array(degree + 1).fill(0), ...new Array(degree + 1).fill(1)],
        vKnotVector: [...new Array(degree + 1).fill(0), ...new Array(degree + 1).fill(1)],
        controlPoints: Array.from({ length: degree + 1 }, (_, u) =>
            Array.from({ length: degree + 1 }, (_, v) => [(4 * u * scale) / degree, (4 * v * scale) / degree, 0])
        )
    }
    if (rational) surface.weights = surface.controlPoints.map((row, u) => row.map((pole, v) => 0.7 + u * 0.11 + v * 0.17))
    return surface
}

test('reference boundary boxes skip distant isos before curve projection across degrees, weights and working scales', async () => {
    const records = []
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        /** Records reference projection diagnostics. */
        print(line) {
            records.push(line)
        },
        /** Records reference projection diagnostics written to stderr. */
        printErr(line) {
            records.push(line)
        }
    })
    for (const degree of [1, 3]) {
        for (const scale of [0.1, 1, 25.4]) {
            for (const rational of [false, true]) {
                const surface = planeSupport(degree, scale, rational)
                const seedUv = [0.375, 0.375]
                const request = { surface, point: [0, 0, 0], seedUv, precision: 1e-8 }
                const grid = reference.TraceBSplineSurfaceNewton({ ...request, gridU: [seedUv[0]], gridV: [seedUv[1]] })
                assert.equal(grid.success, true)
                const point = grid.grid[0][0].slice()
                const height = 0.01 * scale
                point[2] += height
                records.length = 0
                const expected = reference.TraceBSplineSurfaceNewton({ ...request, point, traceValueOfUv: true, traceSteps: true })
                assert.equal(expected.success, true)
                const referenceIsoCalls = records
                    .filter((line) => line.startsWith('UV_FROM_ISO_CURVE|') && line.includes('stage=initial|'))
                    .map((line) => Number(/\|num=(\d+)\|/.exec(line)[1]))
                assert.deepEqual(referenceIsoCalls, [2, 5], 'Reference must reject the four boundary boxes before projection')
                let trace
                const actual = withBsplineSurfaceEvaluationContext(surface, () =>
                    BsplineIsoProjection.refineBsplineSurfaceProjectionByIsoCurves(surface, point, seedUv, height * height, {
                        precision: request.precision,
                        onTrace(value) {
                            trace = value
                        }
                    })
                )
                const actualIsoCalls = trace.staticIsoCandidates.flatMap((candidate, index) => (candidate ? [index] : []))
                assert.deepEqual(actualIsoCalls, referenceIsoCalls)
                assert.deepEqual(Array.from(new Float32Array(actual.uv)), Array.from(new Float32Array(expected.solutionUv)))
                assert.ok(Math.abs(Math.sqrt(actual.distance) - expected.distance) < 1e-12)
            }
        }
    }
})
