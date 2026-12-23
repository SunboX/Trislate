import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const diagnosticReferencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })
const publicReferencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds a translated planar spline support and a parameter-reversed straight spline edge. */
function buildStraightEdge(degree, transpose, reverse) {
    const surface = {
        type: 'bspline_surface', uDegree: 2, vDegree: 2, uDomain: [0, 1], vDomain: [0, 1],
        uKnotVector: [0, 0, 0, 1, 1, 1], vKnotVector: [0, 0, 0, 1, 1, 1],
        controlPoints: [0, 0.5, 1].map((u) => [0, 0.5, 1].map((v) => [12 * u + 2.3, 8 * v - 4.1, 5.7]))
    }
    const points = [[0.173, 0.691], [0.837, 0.691]].map((uv) => AnalyticGeometry.evaluateSurface(surface, transpose ? uv.toReversed() : uv).position)
    const curve = {
        type: 'bspline_curve', degree, domain: [0, 1], weights: null,
        controlPoints: Array.from({ length: degree + 1 }, (_, index) =>
            points[0].map((value, axis) => value + (points[1][axis] - value) * index / degree)
        ),
        knotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)]
    }
    const edge = {
        id: 1, curveType: 'B_SPLINE_CURVE_WITH_KNOTS', curve,
        start: points[reverse ? 1 : 0], end: points[reverse ? 0 : 1], curveMatchesEdgeOrientation: !reverse
    }
    return { surface, curve, edge }
}

for (const degree of [3, 7]) {
    for (const transpose of [false, true]) {
        test(`straight owner pcurves retain reference endpoint evaluation: degree ${degree}, transpose ${transpose}`, async () => {
            const reference = await diagnosticReferencePromise
            for (const scale of [1, 25.4, 304.8]) {
                for (const reverse of [false, true]) {
                    const { surface, curve, edge } = buildStraightEdge(degree, transpose, reverse)
                    const evaluation = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, {
                        modelPrecision: 1e-7, repairPrecision: 1e-7, lengthUnitScale: scale
                    })
                    assert.equal(evaluation.pcurve.degree, 1)
                    const poles = evaluation.pcurve.controlPoints.map((point) => point.slice(0, 2))
                    // Isolate the stored representation's evaluation contract from projection:
                    // The pcurve must retain its clamped poles in both edge directions.
                    const oracle = reference.TracePlanarCurveProjection({
                        curve: { degree: 1, controlPoints: poles, knots: [0, 1], multiplicities: [2, 2], domain: [0, 1] },
                        point: poles[0], lower: 0, upper: 1, sampleParameters: [0, 1]
                    })
                    assert.equal(oracle.success, true)
                    for (let index = 0; index < 2; index += 1) {
                        assert.deepEqual(evaluation.evaluateUv(index), oracle.evaluations[index].d0Point, `${scale}, ${reverse}, ${index}`)
                    }
                }
            }
        })
    }
}

for (const height of [0, 1.7]) {
    for (const rotate of [false, true]) {
        test(`generated forward and reversed trim curves keep reference rendering: ${height}, ${rotate}`, async () => {
            for (const reverseCurves of [false, true]) {
                const bytes = buildMultiwireBsplineFixture({ height, rotate, reverseCurves, holes: [], outer: [0.173, 0.219, 0.837, 0.691] })
                const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 0.4 }
                const expected = (await publicReferencePromise).ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            }
        })
    }
}
