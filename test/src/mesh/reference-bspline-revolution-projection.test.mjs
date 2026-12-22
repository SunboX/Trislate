import { BsplineRevolutionParameters } from '../../../src/brep/surfaces/analytic/adaptors/bspline-revolution-parameters.mjs'
import { BsplineRevolution } from '../../../src/brep/surfaces/bspline/adaptors/revolution-evaluation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print: () => {},
    printErr: () => {}
})

/** Compares periodic longitude independently of the equivalent zero/two-pi representation. */
function assertUv(actual, expected) {
    assert.ok(actual && expected)
    const angle = actual[0] - expected[0]
    assert.ok(Math.abs(angle - Math.round(angle / (Math.PI * 2)) * Math.PI * 2) < 1e-10, `${actual} versus ${expected}`)
    assert.ok(Math.abs(actual[1] - expected[1]) < 1e-10, `${actual} versus ${expected}`)
}

for (const degree of [3, 5, 11]) {
    test(`general revolution projection follows reference extrema and cached Newton for degree ${degree}`, async () => {
        const reference = await referencePromise
        for (const scale of [1, 1 / 25.4]) {
            const origin = [17, -5, 29].map((value) => value * scale)
            const curve = {
                type: 'bspline_curve',
                degree,
                controlPoints: Array.from({ length: degree + 1 }, (unused, index) => [
                    origin[0] + scale * (2 + Math.sin(index * 0.7)),
                    origin[1],
                    origin[2] + ((scale * index) / degree) * 3
                ]),
                weights: null,
                knotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)],
                domain: [0, 1]
            }
            const surface = { type: 'surface_of_revolution', origin, zAxis: [0, 0, 1], basisCurve: curve }
            const outsideParameters = [-0.003, 1.002]
            const extrapolated = reference.TraceBSplineCurveProjection({
                curve: { ...curve, knots: [0, 1], multiplicities: [degree + 1, degree + 1] },
                point: curve.controlPoints[0],
                parameters: outsideParameters,
                precision: 0.03 * scale
            })
            assert.equal(extrapolated.success, true)
            for (const [index, parameter] of outsideParameters.entries()) {
                const actual = BsplineRevolution.evaluateParametricPosition(surface, [0, parameter])
                const expected = extrapolated.evaluations[index].adaptorPoint
                assert.ok(Math.hypot(...actual.map((value, axis) => value - expected[axis])) < 1e-10)
            }
            for (const uv of [
                [0, 0],
                [0.23, 0.1],
                [1.3, 0.5],
                [3.8, 0.9],
                [1.28, 1]
            ]) {
                const point = BsplineRevolution.evaluateParametricPosition(surface, uv)
                const seed = uv.map((value) => value + 1e-3)
                const expected = reference.TraceBSplineCurveProjection({
                    curve: { ...curve, knots: [0, 1], multiplicities: [degree + 1, degree + 1] },
                    revolution: { origin, direction: surface.zAxis },
                    point,
                    precision: 1e-7,
                    seedUv: seed
                })
                assert.equal(expected.success, true)
                assertUv(BsplineRevolutionParameters.projectOntoGeometry(surface, point), expected.revolutionUv)
                assertUv(BsplineRevolutionParameters.refineProjection(surface, point, seed), expected.revolutionNextUv)
            }
        }
    })
}
