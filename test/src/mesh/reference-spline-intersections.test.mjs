import { createRequire } from 'node:module'
import path from 'node:path'
import { PlanarCurveIntersections } from '../../../src/brep/intersections/curve-intersections.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds the planar adaptor whose input curve remains accessible to the mesher. */
function adapt(curve) {
    return {
        ...curve,
        value: (parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain).slice(0, 2),
        derivatives(parameter) {
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                clampParameter: false,
                adaptorBounds: curve.domain
            })
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}

// Expected points are captured from the 2D curve intersection diagnostic for these generated curves.
test('retains reference endpoint intersections with different transitions', () => {
    const data = {
        "curves": [
            {
                "type": "bspline_curve",
                "degree": 2,
                "knots": [
                    0,
                    1
                ],
                "multiplicities": [
                    3,
                    3
                ],
                "knotVector": [
                    0,
                    0,
                    0,
                    1,
                    1,
                    1
                ],
                "domain": [
                    0,
                    1
                ],
                "controlPoints": [
                    [
                        0.8949421621337765,
                        -0.503818479970396,
                        0
                    ],
                    [
                        1.1974710810668883,
                        -0.901909239985198,
                        0
                    ],
                    [
                        1.5,
                        -1.3,
                        0
                    ]
                ]
            },
            {
                "type": "bspline_curve",
                "degree": 2,
                "knots": [
                    0,
                    1
                ],
                "multiplicities": [
                    3,
                    3
                ],
                "knotVector": [
                    0,
                    0,
                    0,
                    1,
                    1,
                    1
                ],
                "domain": [
                    0,
                    1
                ],
                "controlPoints": [
                    [
                        1.4824278259645105,
                        -1.3133539668543512,
                        0
                    ],
                    [
                        1.226515412520398,
                        -0.8798370115430242,
                        0
                    ],
                    [
                        0.866140980498393,
                        -0.5257059268024319,
                        0
                    ]
                ]
            }
        ],
        "ranges": [
            [
                0.37788904765620823,
                1
            ],
            [
                0,
                0.6221109523437918
            ]
        ],
        "expected": {
            "points": [
                [
                    0.37788904765620823,
                    0.6221109523437918,
                    0,
                    2
                ],
                [
                    0.37788904765620823,
                    0.6221109523437918,
                    0,
                    2
                ],
                [
                    0.37788904787290917,
                    0.6221109521270909,
                    1,
                    1
                ],
                [
                    0.7296046398114895,
                    0.2703953601885105,
                    1,
                    1
                ]
            ],
            "segments": []
        }
    }
    const actual = PlanarCurveIntersections.intersect(adapt(data.curves[0]), data.ranges[0], adapt(data.curves[1]), data.ranges[1])
    assert.deepStrictEqual(actual, data.expected)
})

test('joins reference intersections across repeated C1 knots', () => {
    const data = {
        "curves": [
            {
                "type": "bspline_curve",
                "degree": 2,
                "knots": [
                    0,
                    0.5,
                    1
                ],
                "multiplicities": [
                    3,
                    2,
                    3
                ],
                "knotVector": [
                    0,
                    0,
                    0,
                    0.5,
                    0.5,
                    1,
                    1,
                    1
                ],
                "domain": [
                    0,
                    1
                ],
                "controlPoints": [
                    [
                        0.9672889582782589,
                        -0.8050126255837173,
                        0
                    ],
                    [
                        0.42336914911931245,
                        -1.4218768845751386,
                        0
                    ],
                    [
                        0.21459057876201615,
                        -1.3089639764642966,
                        0
                    ],
                    [
                        0.9422935966086867,
                        -1.7010494904285007,
                        0
                    ],
                    [
                        1.4,
                        -2.2,
                        0
                    ]
                ]
            },
            {
                "type": "bspline_curve",
                "degree": 2,
                "knots": [
                    0,
                    0.5,
                    1
                ],
                "multiplicities": [
                    3,
                    2,
                    3
                ],
                "knotVector": [
                    0,
                    0,
                    0,
                    0.5,
                    0.5,
                    1,
                    1,
                    1
                ],
                "domain": [
                    0,
                    1
                ],
                "controlPoints": [
                    [
                        1.4,
                        -2.2,
                        0
                    ],
                    [
                        1.1039076110794706,
                        -2.3114451605616866,
                        0
                    ],
                    [
                        0.4827304996722772,
                        -2.5553835464526933,
                        0
                    ],
                    [
                        1.062643088675081,
                        -3.907303550463766,
                        0
                    ],
                    [
                        -0.8021860999681318,
                        -3.991298373748001,
                        0
                    ]
                ]
            }
        ],
        "ranges": [
            [
                0,
                1
            ],
            [
                0,
                1
            ]
        ],
        "expected": {
            "points": [
                [
                    0.9999999999999994,
                    1.8544074274379998e-16,
                    2,
                    0
                ]
            ],
            "segments": []
        }
    }
    const actual = PlanarCurveIntersections.intersect(adapt(data.curves[0]), data.ranges[0], adapt(data.curves[1]), data.ranges[1])
    assert.deepStrictEqual(actual, data.expected)
})

test('section refinement matches 2D curve intersection at shared endpoints and transverse crossings', async () => {
    const loader = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(loader)({ print: () => {}, printErr: () => {} })
    const basis = { degree: 2, knots: [0, 1], multiplicities: [3, 3] }
    const first = { ...basis, controlPoints: [[0, 0], [0.5, 0.125], [1, 1]] }
    const second = { ...basis, controlPoints: [[0, 1], [0.5, 0.25], [1, 0]] }
    const third = { ...basis, controlPoints: [[1, 1], [1.25, 0], [2, 0]] }
    const domain = [0, 1]
    for (const other of [second, third]) {
        const expected = reference.TracePlanarCurveIntersection({
            firstCurve: first,
            secondCurve: other,
            firstRange: domain,
            secondRange: domain
        })
        assert.equal(expected.success, true)
        const [a, b] = [first, other].map((curve) =>
            adapt({
                ...curve,
                type: 'bspline_curve',
                domain,
                knotVector: curve.knots.flatMap((knot, index) => Array(curve.multiplicities[index]).fill(knot)),
                controlPoints: curve.controlPoints.map(([x, y]) => [x, y, 0])
            })
        )
        const actual = PlanarCurveIntersections.intersect(a, domain, b, domain)
        assert.deepEqual(actual.points, expected.points)
        assert.deepEqual(actual.segments, expected.segments)
    }
})
