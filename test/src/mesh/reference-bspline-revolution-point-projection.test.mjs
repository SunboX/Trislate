import { BsplineRevolutionParameters } from '../../../src/brep/surfaces/analytic/adaptors/bspline-revolution-parameters.mjs'
import { BsplineRevolution } from '../../../src/brep/surfaces/bspline/adaptors/revolution-evaluation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


test('B-spline revolution projections match reference extrema, Newton, and isocurve refinement', async () => {
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const axes = [[0, 0, 1], [0, 1, 0], [0.6, 0.8, 0]]
    const shapes = [
        { degree: 1, knots: [0, 1, 2], multiplicities: [2, 1, 2] },
        { degree: 2, knots: [0, 1, 2], multiplicities: [3, 1, 3] },
        { degree: 2, knots: [0, 1, 2], multiplicities: [3, 2, 3] },
        { degree: 3, knots: [0, 0.7, 1.4, 2], multiplicities: [4, 1, 1, 4] }
    ]
    for (const shape of shapes) {
        const count = shape.multiplicities.reduce((sum, value) => sum + value, 0) - shape.degree - 1
        for (const axis of axes) {
            for (const rational of [false, true]) {
                const scale = 0.01
                const curve = {
                    type: 'bspline_curve',
                    ...shape,
                    controlPoints: Array.from({ length: count }, (_, index) => [
                        scale * (0.15 + 0.08 * index),
                        scale * (0.12 + 0.04 * Math.sin(index)),
                        scale * (0.2 * index + 0.03)
                    ]),
                    periodic: false,
                    domain: [0, 2],
                    knotVector: shape.knots.flatMap((knot, index) => Array(shape.multiplicities[index]).fill(knot))
                }
                if (rational) curve.weights = Array.from({ length: count }, (_, index) => 1 + (index % 3) * 0.25)
                const origin = [0.03 * scale, -0.05 * scale, 0.02 * scale]
                const surface = { type: 'surface_of_revolution', origin, zAxis: axis, basisCurve: curve }
                for (const precision of [1e-9, 1e-7]) {
                    for (const uv of [[0.01, 0], [1.3, 1], [4.1, 1.75]]) {
                        const point = BsplineRevolution.evaluateParametricPosition(surface, uv).map(
                            (value, index) => value + scale * [0.004, -0.002, 0.001][index]
                        )
                        const reference = referenceBuild.TraceBSplineCurveProjection({
                            curve,
                            point,
                            precision,
                            revolution: { origin, direction: axis }
                        })
                        assert.equal(reference.success, true)
                        assert.deepEqual(BsplineRevolutionParameters.projectOntoGeometry(surface, point, { precision }), reference.revolutionUv)
                    }
                }
            }
        }
    }
})

test('revolution projections retain reference singular isocurve behavior at the rotation axis', async () => {
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const axis of [[0, 0, 1], [0, 1, 0], [0.6, 0.8, 0]]) {
        const origin = [0.01, -0.03, 0.02]
        const perpendicular = axis[2] === 1 ? [1, 0, 0] : [0, 0, 1]
        const curve = {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: [
                origin.map((value, index) => value + axis[index] * 0.1),
                origin.map((value, index) => value + axis[index] * 0.4 + perpendicular[index] * 0.2)
            ],
            knots: [0, 1],
            multiplicities: [2, 2],
            knotVector: [0, 0, 1, 1],
            periodic: false,
            domain: [0, 1]
        }
        const surface = { type: 'surface_of_revolution', origin, zAxis: axis, basisCurve: curve }
        for (const uv of [[0, 0], [0.4, 1e-10], [3, 0.1], [6, 1]]) {
            const point = BsplineRevolution.evaluateParametricPosition(surface, uv).map((value, index) => value + [1e-4, -1e-4, 1e-4 / 3][index])
            const precision = 1e-9
            const reference = referenceBuild.TraceBSplineCurveProjection({ curve, point, precision, revolution: { origin, direction: axis } })
            assert.equal(reference.success, true)
            assert.deepEqual(BsplineRevolutionParameters.projectOntoGeometry(surface, point, { precision }), reference.revolutionUv)
        }
    }
})
