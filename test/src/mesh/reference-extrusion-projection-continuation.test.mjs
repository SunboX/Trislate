import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildInterpolatedProjectedLinearExtrusionCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/extrusion-pcurve.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/** Constructs the reference compact knot vector and the equivalent JavaScript evaluator input. */
function spline(degree, controlPoints, knots, multiplicities, weights, periodic = false) {
    return {
        type: 'bspline_curve',
        degree,
        controlPoints,
        knots,
        multiplicities,
        knotVector: periodic
            ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree)
            : knots.flatMap((value, index) => Array(multiplicities[index]).fill(value)),
        domain: [knots[0], knots.at(-1)],
        periodic,
        ...(weights ? { weights } : {})
    }
}

const periodicBasis = spline(
    2,
    [
        [2, 0, 0],
        [0, 2, 0],
        [-2, 0, 0],
        [0, -2, 0]
    ],
    [0, 0.25, 0.5, 0.75, 1],
    [1, 1, 1, 1, 1],
    null,
    true
)

/** Creates an oblique trim that stays within one period or crosses the end of the period. */
function periodicRail(parameters) {
    const poles = parameters.map((u, index) => {
        const point = BsplineCurve.evaluateParametricPosition(periodicBasis, u)
        return [point[0] + 0.07 * index, point[1] - 0.009 * index, 0.05 * index * index]
    })
    return spline(3, poles, [0, 1], [4, 4])
}

for (const { name, basis, rail, direction = [0, 0, 1] } of [
    {
        name: 'nonuniform polynomial',
        basis: spline(
            2,
            [
                [0, 0, 0],
                [2, 2.3, 0],
                [5, -0.6, 0],
                [8, 1, 0]
            ],
            [0, 0.4, 1],
            [3, 1, 3]
        ),
        rail: spline(
            3,
            [
                [0, 0.1, 0.1],
                [2, 1.2, 0.3],
                [3, 0.65, 0.9],
                [4, 0.1, 1.1],
                [8, 0.9, 2.3]
            ],
            [0, 0.57, 1],
            [4, 1, 4]
        )
    },
    {
        name: 'rational iso fallback',
        basis: spline(
            3,
            [
                [0, 0, 0],
                [1.8, 1.2, 0],
                [3.9, 0.6, 0],
                [5.9, -1, 0],
                [8, 0.7, 0]
            ],
            [0, 0.46, 1],
            [4, 1, 4],
            [1, 0.8, 1.3, 0.9, 1]
        ),
        rail: spline(
            2,
            [
                [0, 0, 0.3],
                [2.1, 1.1, 0.8],
                [4, 0.4, 1.4],
                [6.7, -0.4, 2.1],
                [8, 0.7, 3]
            ],
            [0, 0.29, 0.7, 1],
            [3, 1, 1, 3]
        )
    },
    {
        name: 'oblique boundary iso',
        direction: [0, 0.6, 0.8],
        basis: spline(
            2,
            [
                [0, 0, 1],
                [1.2, 2.8, 1.2],
                [2.3, 0.7, 1.8],
                [4, 1.6, 1.4]
            ],
            [0, 0.62, 1],
            [3, 1, 3]
        ),
        rail: spline(
            3,
            [
                [0, 0, 1],
                [1.8, 2.3, 1.5],
                [2.5, 1, 1.9],
                [4, 1.5, 2.3]
            ],
            [0, 1],
            [4, 4]
        )
    },
    { name: 'periodic interior', basis: periodicBasis, rail: periodicRail([0.13, 0.2, 0.41, 0.65]) },
    { name: 'periodic seam', basis: periodicBasis, rail: periodicRail([0.77, 0.92, 1.06, 1.21]) }
]) {
    test(`swept spline continuation matches the reference ${name} pcurve`, async () => {
        const precision = 1e-5
        const parameters = Array.from({ length: 23 }, (_, index) => index * (1 / 22))
        const expected = (await reference).TraceExtrusionCurveProjection({ curve: rail, basisCurve: basis, direction, precision, parameters })
        assert.equal(expected.success, true)
        const surface = { type: 'linear_extrusion', basisCurve: basis, extrusionVector: direction }
        const actual = buildInterpolatedProjectedLinearExtrusionCurveOnSurface(rail, surface, {
            lengthUnitScale: 1,
            modelPrecision: precision
        })
        const pcurve = actual.workingUnitPcurve
        assert.equal(pcurve.type, expected.type)
        assert.equal(pcurve.degree, expected.degree)
        assert.deepStrictEqual(
            pcurve.controlPoints.map((point) => point.slice(0, 2)),
            expected.poles
        )
        assert.deepStrictEqual(
            pcurve.knotVector,
            expected.knots.flatMap((value, index) => Array(expected.multiplicities[index]).fill(value))
        )
        assert.deepStrictEqual(
            parameters.map((value) => BsplineCurve.evaluateAdaptorPoint(pcurve, value, rail.domain).slice(0, 2)),
            expected.uvs
        )
    })
}
