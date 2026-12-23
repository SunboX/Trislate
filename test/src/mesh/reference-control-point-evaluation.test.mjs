import { ControlSurfaceEvaluation } from '../../../src/mesh/sampler/bspline/refinement/candidate-walk.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { evaluateBsplineRegularNormal } from '../../../src/brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Creates independent polynomial or rational patches with multiple unequal knot spans. */
function patch(uDegree, vDegree, rational, scale) {
    const uKnots = [0, 0.4, 1]
    const vKnots = [0, 0.6, 1]
    const uMultiplicities = [uDegree + 1, 1, uDegree + 1]
    const vMultiplicities = [vDegree + 1, 1, vDegree + 1]
    const controlPoints = Array.from({ length: uDegree + 2 }, (_, u) =>
        Array.from({ length: vDegree + 2 }, (_, v) =>
            [1.7 + u * 0.31, -0.9 + v * 0.23, 0.13 * (u * v + u - v)].map((value) => value * scale)
        )
    )
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnots,
        vKnots,
        uMultiplicities,
        vMultiplicities,
        uKnotVector: uKnots.flatMap((value, index) => Array(uMultiplicities[index]).fill(value)),
        vKnotVector: vKnots.flatMap((value, index) => Array(vMultiplicities[index]).fill(value)),
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints,
        ...(rational ? { weights: controlPoints.map((row, u) => row.map((unused, v) => 1 + ((u + 2 * v) % 3) * 0.125)) } : {})
    }
}

for (const [uDegree, vDegree] of [
    [1, 1],
    [1, 5],
    [5, 1],
    [2, 3],
    [3, 2],
    [3, 3]
]) {
    for (const rational of [false, true]) {
        test(`cached surface points agree for degrees ${uDegree}/${vDegree} and rational=${rational}`, async () => {
            const referenceBuild = await referencePromise
            for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
                const surface = patch(uDegree, vDegree, rational, scale)
                for (const uv of [
                    [-0, 0],
                    [0.2, 0.3],
                    [0.4, 0.6],
                    [0.4 - Number.EPSILON, 0.6],
                    [1, 1],
                    [1.01, -0.01]
                ]) {
                    // Repeated parameters force the grid evaluator to cache each span, using
                    // the same polynomial coefficients as the mesher.
                    const expected = referenceBuild.TraceBSplineSurfaceNewton({
                        surface,
                        point: [0, 0, 0],
                        seedUv: [0, 0],
                        precision: 1e-7,
                        gridU: [uv[0], uv[0]],
                        gridV: [uv[1], uv[1]]
                    })
                    assert.equal(expected.success, true)
                    const actual = ControlSurfaceEvaluation.evaluateControlPoint(surface, uv, { clampUv: false })
                    assert.deepEqual(actual, expected.grid[0][0])
                    assert.deepEqual(
                        ControlSurfaceEvaluation.evaluateControlNormal(surface, uv, { clampUv: false }),
                        evaluateBsplineRegularNormal(surface, uv)
                    )
                    actual[0] = 12345
                    assert.deepEqual(ControlSurfaceEvaluation.evaluateControlPoint(surface, uv, { clampUv: false }), expected.grid[0][0])
                }
            }
        })
    }
}

test('control points retain placement order and analytic fallback without sharing returned coordinates', () => {
    const transform = [
        [0, -1, 0, 7],
        [1, 0, 0, -3],
        [0, 0, 1, 5],
        [0, 0, 0, 1]
    ]
    const surface = patch(2, 3, true, 1)
    const uv = [0.23, 0.74]
    const expected = ControlSurfaceEvaluation.evaluateControlPoint(surface, uv, { clampUv: false })
    assert.deepEqual(ControlSurfaceEvaluation.evaluateControlPoint(surface, uv, { clampUv: false }, transform), AffineTransform.point(expected, transform))
    const plane = { type: 'plane', origin: [-0, 2, 3], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    assert.deepEqual(
        ControlSurfaceEvaluation.evaluateControlPoint(plane, uv, undefined, transform),
        AffineTransform.point(AnalyticGeometry.evaluateSurface(plane, uv).position, transform)
    )
})

test('angular-only evaluation preserves the reference non-regular status in working units', () => {
    const surface = patch(2, 3, false, 1e-12)
    const uv = [0.23, 0.74]
    assert.equal(ControlSurfaceEvaluation.evaluateControlNormal(surface, uv, { clampUv: false, workingUnitScale: 1 }), null)
    const regular = ControlSurfaceEvaluation.evaluateControlNormal(surface, uv, { clampUv: false, workingUnitScale: 1e12 })
    assert.deepEqual(regular, evaluateBsplineRegularNormal(surface, uv, 1e12))
    const unscaled = ControlSurfaceEvaluation.evaluateControlNormal(patch(2, 3, false, 1), uv, { clampUv: false })
    assert.ok(regular.every((value, axis) => Math.abs(value - unscaled[axis]) < 1e-14))
})

test('swept surface probes use adaptor points and raw first derivatives across repeated knots and extrapolation', async () => {
    const referenceBuild = await referencePromise
    const knots = [-0.75, 0.5, 1.4]
    const parameters = [-0.8, -0.75, 0.1, 0.5 - Number.EPSILON / 4, 0.5, 0.5 + Number.EPSILON / 2, 1.4, 1.6]
    for (const degree of [1, 3, 5]) {
        const multiplicities = [degree + 1, degree, degree + 1]
        for (const rational of [false, true]) {
            const controlPoints = Array.from({ length: 2 * degree + 1 }, (_, i) => [0.3 * i, Math.sin(0.7 * i), i * i / 11])
            const curve = {
                type: 'bspline_curve',
                degree,
                knots,
                multiplicities,
                knotVector: knots.flatMap((knot, index) => new Array(multiplicities[index]).fill(knot)),
                domain: [knots[0], knots.at(-1)],
                controlPoints,
                ...(rational ? { weights: controlPoints.map((_, i) => 0.7 + 0.15 * i) } : {})
            }
            const axis = [0.6, 0, 0.8]
            const origin = [0.2, -0.3, 0.4]
            const extrusion = { type: 'linear_extrusion', basisCurve: curve, extrusionVector: axis }
            const revolution = { type: 'surface_of_revolution', basisCurve: curve, zAxis: axis, origin }
            const reference = referenceBuild.TraceBSplineCurveProjection({ curve, point: controlPoints[0], parameters })
            assert.equal(reference.success, true)
            for (const sample of reference.evaluations) {
                // At zero rotation, the derivative along U is the cross product of the axis with the radial vector.
                const radial = sample.point.map((component, i) => component - origin[i])
                const extrusionNormal = Vector3.cross(sample.d1, axis)
                const revolutionNormal = Vector3.cross(Vector3.cross(axis, radial), sample.d1)
                const extrudedPoint = sample.adaptorD0Point.map((coordinate, i) => coordinate + 0.2 * axis[i])
                for (const [surface, uv, normal, expectedPoint] of [
                    [extrusion, [sample.parameter, 0.2], extrusionNormal, extrudedPoint],
                    [revolution, [0, sample.parameter], revolutionNormal, sample.adaptorD0Point]
                ]) {
                    const length = Math.sqrt(Vector3.dot(normal, normal))
                    const expected = normal.map((component) => component / length)
                    assert.deepEqual(ControlSurfaceEvaluation.evaluateControlNormal(surface, uv), expected)
                    const point = ControlSurfaceEvaluation.evaluateControlPoint(surface, uv)
                    assert.deepEqual(point, expectedPoint)
                    point.fill(Infinity)
                    assert.deepEqual(ControlSurfaceEvaluation.evaluateControlPoint(surface, uv), expectedPoint)
                }
            }
        }
    }
})
