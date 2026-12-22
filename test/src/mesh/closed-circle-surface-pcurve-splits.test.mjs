import { ClosedCircleSurfaceSegments } from '../../../src/mesh/sampler/geometry/closed-circle-surface-segments.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


/**
 * Evaluates a unit circle as the surface curve selected by a straight owner pcurve.
 *
 * @param {number} parameter Curve parameter.
 * @returns {number[]} Three-dimensional surface point.
 */
function evaluateUnitCircleSurfaceCurve(parameter) {
    return [Math.cos(parameter), Math.sin(parameter), 0]
}

test('surface pcurve midpoint control splits only original intervals above precise edge deflection', () => {
    for (const [deflection, expected] of [
        [0.2, [0, 0.5, 1, 1.5, 2]],
        [0.3, [0, 1, 2]]
    ]) {
        assert.deepEqual(
            ClosedCircleSurfaceSegments.splitCurveParametersBySurfaceUvMidpointDeflection(
                [0, 1, 2],
                (parameter) => [parameter, 0],
                ([parameter]) => evaluateUnitCircleSurfaceCurve(parameter),
                deflection
            ),
            expected
        )
    }
})

test('surface pcurve midpoint control evaluates the UV chord midpoint instead of the curve parameter midpoint', () => {
    const parameters = ClosedCircleSurfaceSegments.splitCurveParametersBySurfaceUvMidpointDeflection(
        [0, 1],
        (parameter) => [parameter * parameter, 0],
        ([u]) => [u, u * u, 0],
        0.3
    )

    assert.ok(parameters.includes(0.5), 'The curved pcurve interval should split from its endpoint-UV chord midpoint')
})

test('surface pcurve midpoint checks use the initial node count after earlier insertions', () => {
    const parameters = ClosedCircleSurfaceSegments.splitCurveParametersBySurfaceUvMidpointDeflection(
        [0, 0.5, 1, 1.5, 2],
        (parameter) => [parameter, 0],
        ([parameter]) => evaluateUnitCircleSurfaceCurve(parameter),
        0.04,
        0,
        3
    )

    assert.deepEqual(parameters, [0, 0.25, 0.5, 0.75, 1, 1.5, 2])
})
