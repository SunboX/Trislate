import assert from 'node:assert/strict'
import test from 'node:test'
import { intersectPlanarLineBspline } from '../../../src/brep/planar/healing/line-bspline-intersections.mjs'

/** Constructs a polynomial parabola and a bounded line tangent at its midpoint. */
function tangentInput(exponent) {
    const halfSpan = 2 ** -exponent
    return {
        halfSpan,
        curve: {
            type: 'bspline_curve',
            degree: 2,
            knots: [0, 1],
            multiplicities: [3, 3],
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [
                [0, 0, 0],
                [1, 1, 0],
                [2, 0, 0]
            ],
            domain: [0, 1]
        },
        range: [0.5 - halfSpan, 0.5 + halfSpan],
        line: { origin: [1 - halfSpan, 0.5], direction: [1, 0] },
        lineRange: [0, 2 * halfSpan]
    }
}

/** Uses the same bounded domains and tolerances as the boundary intersector. */
function intersectionOptions(range, onSegments) {
    return {
        adaptorBounds: range,
        lineTolerance: 1e-9,
        curveTolerance: 1e-5,
        coincidenceTolerance: 1e-9,
        intersectionTolerance: 1e-11,
        allowNonMonotone: true,
        includeTransitions: true,
        onSegments
    }
}

test('reference near-null spline interval clips and projects both bounded line ends', () => {
    const { halfSpan, curve, range, line, lineRange } = tangentInput(18)
    let segments
    const points = intersectPlanarLineBspline(
        line,
        lineRange,
        curve,
        range,
        intersectionOptions(range, (value) => {
            segments = value
        })
    )
    // Verified by intersecting the bounded line segment and B-spline in the parameter plane.
    assert.deepStrictEqual(points, [])
    assert.deepStrictEqual(
        segments.map((segment) => [segment[0][0], segment[1][0], segment[0][1], segment[1][1]]),
        [[0, 2 * halfSpan, 0.5 - halfSpan / 2, 0.5 + halfSpan / 2]]
    )
})

test('reference collapsed null interval marks only its retained first endpoint', () => {
    const { halfSpan, curve, range, line, lineRange } = tangentInput(33)
    let segments
    const points = intersectPlanarLineBspline(
        line,
        lineRange,
        curve,
        range,
        intersectionOptions(range, (value) => {
            segments = value
        })
    )
    // Reference preserves the tolerated parameter before the line's start. Its
    // unvisited last curve end still participates in the final endpoint check.
    assert.deepStrictEqual(segments, [])
    assert.deepStrictEqual(
        points.map((point) => point.slice(0, 6)),
        [
            [-halfSpan, 0.5 - halfSpan, 0, 0, 2, 2],
            [2 * halfSpan, 0.5 + halfSpan, 2, 2, 2, 2]
        ]
    )
})
