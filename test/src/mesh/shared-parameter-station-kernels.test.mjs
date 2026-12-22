import assert from 'node:assert/strict'
import test from 'node:test'
import { measureSharedParameterPcurveTolerance } from '../../../src/mesh/sampler/pcurves/shared-parameter-validation.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'

const CONTROL_SEGMENTS = 22
const TOLERANCE_ENLARGEMENT = 1.00001

/**
 * Recomputes the enlarged validation distance with the station arithmetic written inline.
 * @param {object} curve Line descriptor with `origin` and `direction`.
 * @param {object} surface Plane descriptor with `origin`, `xAxis`, `yAxis`.
 * @param {number[]} domain Ascending or descending adaptor interval `[first, last]`.
 * @param {(parameter: number) => number[]} evaluateUv Pcurve evaluator in the plane's UV space.
 * @returns {number} Largest station distance multiplied by the reference enlargement.
 */
function measureInline(curve, surface, domain, evaluateUv) {
    let maximumSquaredDistance = 0
    for (let index = 0; index <= CONTROL_SEGMENTS; index += 1) {
        const parameter = ((CONTROL_SEGMENTS - index) * domain[0] + index * domain[1]) / CONTROL_SEGMENTS
        const point = CurveGeometry.evaluatePoint(curve, parameter)
        const projected = AnalyticGeometry.evaluateSurfacePosition(surface, evaluateUv(parameter), { clampUv: false })
        const dx = point[0] - projected[0]
        const dy = point[1] - projected[1]
        const dz = point[2] - projected[2]
        maximumSquaredDistance = Math.max(maximumSquaredDistance, dx * dx + dy * dy + dz * dz)
    }
    return Math.sqrt(maximumSquaredDistance) * TOLERANCE_ENLARGEMENT
}

for (const domain of [
    [0, 1],
    [370.31, 371.57],
    [-27.37, -28.13]
]) {
    test(`same-parameter validation keeps the inline station arithmetic bit for bit on ${JSON.stringify(domain)}`, () => {
        const curve = { type: 'line', origin: [0.3, -1.7, 2.9], direction: [0.6, 0.8, 0.013], domain }
        const surface = { type: 'plane', origin: [0.1, 0.2, 0.3], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
        const pcurve = { type: 'line', origin: [0.2, -1.9], direction: [0.6, 0.8] }
        /**
         * Evaluates a pcurve that drifts from the 3D line so every station has another distance.
         * @param {number} parameter Station parameter on the shared adaptor interval.
         * @returns {number[]} Plane UV pair.
         */
        const evaluateUv = (parameter) => [0.2 + 0.6 * parameter + 0.001 * parameter * parameter, -1.9 + 0.8 * parameter]

        const measured = measureSharedParameterPcurveTolerance(curve, surface, pcurve, { domain, evaluateUv })

        assert.ok(measured > 0)
        assert.strictEqual(measured, measureInline(curve, surface, domain, evaluateUv))
    })
}

test('same-parameter validation still rejects a station with a non-finite coordinate', () => {
    const curve = { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0], domain: [0, 1] }
    const surface = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    const pcurve = { type: 'line', origin: [0, 0], direction: [1, 0] }
    /**
     * Returns a UV pair whose second coordinate is not finite at the last station.
     * @param {number} parameter Station parameter on the shared adaptor interval.
     * @returns {number[]} Plane UV pair.
     */
    const evaluateUv = (parameter) => [parameter, parameter === 1 ? Number.NaN : 0]

    assert.strictEqual(measureSharedParameterPcurveTolerance(curve, surface, pcurve, { domain: [0, 1], evaluateUv }), null)
})
