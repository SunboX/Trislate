import { BoundedLineCircleIntersection } from '../../../src/brep/intersections/bounded-line-circle.mjs'
import { PlanarCircleGeometry } from '../../../src/brep/planar/geometry/circle-geometry.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { intersectPlanarCircles } from '../../../src/brep/planar/healing/circle-circle-intersections.mjs'
import { createPlanarWireClassifier } from '../../../src/brep/planar/wires/wire-classifier.mjs'

const fullTurn = [0, 2 * Math.PI]

/** Makes a 2D circle on the reference signed coordinate axes. */
function circle(x = 0, direct = true, radius = 1) {
    return { type: 'circle', origin: [x, 0], xAxis: [1, 0], yAxis: direct ? [-0, 1] : [0, -1], majorRadius: radius }
}

test('returns the unsorted reference circle intersections and classifies both crossing directions', () => {
    // The conic and pcurve intersection routines produced these independent binary64 projections.
    assert.deepEqual(intersectPlanarCircles(circle(), fullTurn, circle(1), fullTurn), {
        points: [
            {
                uv: [0.5000000000000001, -0.8660254037844386],
                parameters: [5.235987755982989, 4.1887902047863905],
                transitions: [
                    [1, 0],
                    [1, 1]
                ]
            },
            {
                uv: [0.4999999999999999, 0.8660254037844387],
                parameters: [1.0471975511965979, 2.0943951023931957],
                transitions: [
                    [1, 1],
                    [1, 0]
                ]
            }
        ],
        segments: []
    })
    assert.deepEqual(intersectPlanarCircles(circle(), [2, 2.5], circle(1), fullTurn), { points: [], segments: [] })
})

test('retains both opposite-sense segments when reference external tangency straddles the periodic seam', () => {
    const { points, segments } = intersectPlanarCircles(circle(), fullTurn, circle(2), fullTurn)
    assert.deepEqual(points, [])
    assert.deepEqual(
        segments.map(({ first, last, opposite }) => [first.parameters, first.transitions, last.parameters, last.transitions, opposite]),
        [
            [
                [6.2831753071791745, 3.141602653590205],
                [
                    [1, 0],
                    [1, 1]
                ],
                [6.2831853071795845, 3.141592653589795],
                [
                    [2, 2, true, 1, true],
                    [1, 2, true, 1, true]
                ],
                true
            ],
            [
                [6.283185307179586, 3.141592653589793],
                [
                    [2, 2, true, 1, true],
                    [1, 2, true, 1, true]
                ],
                [6.283195307179997, 3.1415826535893814],
                [
                    [1, 1],
                    [1, 0]
                ],
                true
            ]
        ]
    )
})

test('clips a coincident circle on the original reversed trim and keeps the open end of a full turn', () => {
    const same = intersectPlanarCircles(circle(), fullTurn, circle(), fullTurn)
    assert.deepEqual(same.segments[0].last.parameters, [6.283185307179585, 6.283185307179585])
    assert.deepEqual(intersectPlanarCircles(circle(0, false), [0.5, 5.4], circle(), [5.7, 7.1]), {
        points: [],
        segments: [
            {
                first: {
                    uv: [0.8775825618903728, -0.479425538604203],
                    parameters: [0.5, 5.783185307179586],
                    transitions: [
                        [0, 2, true, 2, true],
                        [1, 2, true, 2, true]
                    ]
                },
                last: {
                    uv: [0.8347127848391599, -0.5506855425976374],
                    parameters: [0.583185307179586, 5.7],
                    transitions: [
                        [1, 2, true, 2, true],
                        [0, 2, true, 2, true]
                    ]
                },
                opposite: true
            }
        ]
    })
})

test('classifies circular wire points across direct distance, ray-head and inadmissible seam probes', () => {
    const curve = circle(0, true, 3.8)
    const offsets = [0, -4e-10, 4e-10, -1.3e-9, 1.3e-9, -0.43, 0.29]
    const edge = {
        id: 1,
        curve,
        curveType: 'circle',
        radius: curve.majorRadius,
        range: fullTurn,
        value2d: (p) => PlanarCircleGeometry.value(curve, p),
        startVertexId: 1,
        endVertexId: 1
    }
    for (const reversed of [false, true]) {
        const classifier = createPlanarWireClassifier([{ ...edge, reversed }])
        const actual = [0, 0.09].map((phase) =>
            offsets.map((offset) => {
                const point = PlanarCircleGeometry.value(curve, phase).map((component) => component * (1 + offset / curve.majorRadius))
                return classifier.classify(point)
            })
        )
        // Classifies UV points, including the closing vertex where no admissible ray exists.
        const expected = reversed
            ? [
                  [0, 0, 0, 1, 2, 1, 0],
                  [2, 2, 2, 1, 0, 1, 0]
              ]
            : [
                  [0, 0, 0, 0, 2, 0, 1],
                  [2, 2, 2, 0, 1, 0, 1]
              ]
        assert.deepEqual(actual, expected)
    }
})

test('retains negative zero at a reference tangent ray origin', () => {
    /** Constructs a 2D unit direction from the supplied direction angle. */
    function direction(phase) {
        const x = Math.cos(phase)
        const y = Math.sin(phase)
        const norm = Math.sqrt(x * x + y * y)
        return [x / norm, y / norm]
    }
    const xAxis = direction(0.41)
    const norm = Math.sqrt(xAxis[0] * xAxis[0] + xAxis[1] * xAxis[1])
    const curve = { type: 'circle', origin: [-0.09, 1.3], xAxis, yAxis: [-xAxis[1] / norm, xAxis[0] / norm], majorRadius: 0.04 }
    const phase = 2.6 - 0.63
    const line = {
        origin: [curve.origin[0] + curve.majorRadius * Math.cos(phase), curve.origin[1] + curve.majorRadius * Math.sin(phase)],
        direction: direction(phase + Math.PI / 2)
    }
    const result = BoundedLineCircleIntersection.intersect(line, [0, 0.12], curve, [0.62, fullTurn[1] + 0.62], {
        lineTolerance: 1e-9,
        circleTolerance: 1e-5,
        coincidenceTolerance: 1e-9,
        intersection: 1e-9 * 0.01
    })
    assert.deepEqual(
        result.points.map(({ parameters, transitions }) => [parameters, transitions]),
        [
            [
                [-0, 1.56],
                [
                    [0, 2, true, 1, false],
                    [1, 2, true, 0, false]
                ]
            ]
        ]
    )
})
