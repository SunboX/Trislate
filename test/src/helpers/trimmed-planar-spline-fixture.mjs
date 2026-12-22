import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { createPlanarWireFixture } from './planar-wire-fixture.mjs'

/**
 * Creates an independently trimmed spline band in an explicitly declared source unit.
 * @param {number} degree Spline degree.
 * @param {number[]} range Retained endpoint parameter interval.
 * @param {number} sourceFactor Millimeters per declared source unit.
 * @returns {Uint8Array} Minimal code-owned STEP surface representation.
 */
export function createTrimmedPlanarSplineFixture(degree, range, sourceFactor) {
    const knots = [0, 0.3, 0.7, 1]
    const multiplicities = [degree + 1, degree - 1, 1, degree + 1]
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const curve = {
        type: 'bspline_curve', degree, domain: [0, 1], knotVector,
        controlPoints: Array.from({ length: knotVector.length - degree - 1 }, (_value, index) => [
            knotVector.slice(index + 1, index + degree + 1).reduce((sum, value) => sum + value, 0) / degree,
            0.3 * Math.sin(index * 0.7) + 0.04 * index,
            0
        ])
    }
    const ends = range.map((parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain))
    const points = [ends[0], ends[1], ...ends.toReversed().map((point) => [point[0], point[1] - 0.8, 0])]
    return createPlanarWireFixture(points, [[0, 1, 2, 3]], {
        millimetersPerUnit: sourceFactor,
        faceSameSense: degree % 2 === 0,
        edgeCurves: { 0: { type: 'bspline', degree, knots, multiplicities, poles: curve.controlPoints } }
    }).bytes
}
