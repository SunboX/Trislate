import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Creates an integer-pole curve independently of any imported model. */
function makeCurve(degree, multiplicity, rational) {
    const knots = [0, 0.1, 0.37, 0.74, 1]
    const multiplicities = [degree + 1, multiplicity, multiplicity, multiplicity, degree + 1]
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const controlPoints = Array.from({ length: knotVector.length - degree - 1 }, (_, index) => [
        index,
        ((index * 7) % 5) - 2,
        ((index * 3) % 7) - 3
    ])
    return {
        type: 'bspline_curve',
        degree,
        knots,
        multiplicities,
        knotVector,
        controlPoints,
        domain: [0, 1],
        ...(rational ? { weights: controlPoints.map((_, index) => 0.5 + (index % 3)) } : {})
    }
}

const witnesses = [
    {
        'degree': 2,
        'multiplicity': 1,
        'rational': false,
        'params': [
            0.2,
            0.36999999999999994
        ],
        'expected': [
            [
                1.768581081081081,
                1.2478103103103102,
                1.900650650650651
            ],
            [
                2.4218749999999996,
                0.7343750000000014,
                1.3125000000000024
            ]
        ]
    },
    {
        'degree': 2,
        'multiplicity': 1,
        'rational': true,
        'params': [
            0.2,
            0.36999999999999994
        ],
        'expected': [
            [
                1.8066804037508215,
                1.544302096398495,
                2.3233590157080575
            ],
            [
                2.127358490566039,
                1.617924528301888,
                2.4905660377358507
            ]
        ]
    },
    {
        'degree': 2,
        'multiplicity': 2,
        'rational': false,
        'params': [
            0.2,
            0.36999999999999994
        ],
        'expected': [
            [
                2.7407407407407405,
                0.4636488340192042,
                0.9972565157750339
            ],
            [
                3.999999999999999,
                0.9999999999999987,
                1.999999999999997
            ]
        ]
    },
    {
        'degree': 2,
        'multiplicity': 2,
        'rational': true,
        'params': [
            0.2,
            0.36999999999999994
        ],
        'expected': [
            [
                2.45083932853717,
                1.3669064748201443,
                2.2038369304556356
            ],
            [
                3.9999999999999987,
                0.9999999999999994,
                1.999999999999999
            ]
        ]
    }
]
for (const witness of witnesses) {
    test(`reference adaptor retains ${witness.rational ? 'rational' : 'polynomial'} span history at multiplicity ${witness.multiplicity}`, () => {
        // A fresh curve evaluator receives first derivative, second derivative and position queries in the
        // ordered-adaptor diagnostic. A fresh knot lookup differs at the last point.
        const curve = makeCurve(witness.degree, witness.multiplicity, witness.rational)
        const adaptorCache = { span: null }
        const points = witness.params.map((parameter) => BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
            clampParameter: false,
            adaptorBounds: curve.domain,
            adaptorCache
        })[0])
        assert.deepStrictEqual(points, witness.expected)
    })
}

test('interleaved adaptors on one curve retain independent span histories and owned results', () => {
    const curve = makeCurve(2, 1, false)
    const left = { span: null }
    const right = { span: null }
    /** Evaluates the next point using one adaptor's retained state. */
    function value(parameter, adaptorCache) {
        return BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
            clampParameter: false,
            adaptorBounds: curve.domain,
            adaptorCache
        })[0]
    }
    value(0.2, left)
    value(0.5, right)
    const fromLeft = value(0.36999999999999994, left)
    const fromRight = value(0.36999999999999994, right)
    assert.deepStrictEqual(fromLeft, [2.4218749999999996, 0.7343750000000014, 1.3125000000000024])
    assert.deepStrictEqual(fromRight, [2.421875, 0.7343750000000006, 1.3125000000000007])
    fromLeft[0] = 0
    assert.deepStrictEqual(value(0.36999999999999994, left), [2.4218749999999996, 0.7343750000000014, 1.3125000000000024])
    assert.deepStrictEqual(value(0.36999999999999994, right), fromRight)
})

/** Reconstructs varied polynomial/rational reference projection witnesses from a fixed generator. */
function makeProjectionWitnesses(records) {
    let state = 0x4b9173fd
    /** Advances the deterministic geometry generator. */
    const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296)
    const byIndex = new Map(records.map((record) => [record.index, record]))
    const witnesses = []
    const lastIndex = Math.max(...byIndex.keys())
    for (let index = 0; index <= lastIndex; index += 1) {
        const degree = 1 + Math.floor(random() * 5)
        const multiplicity = 1 + Math.floor(random() * degree)
        const knots = [0, 0.1, 0.37, 0.74, 1]
        const multiplicities = [degree + 1, multiplicity, multiplicity, multiplicity, degree + 1]
        const knotVector = knots.flatMap((knot, knotIndex) => Array(multiplicities[knotIndex]).fill(knot))
        const scale = 10 ** (Math.floor(random() * 7) - 3)
        const controlPoints = Array.from({ length: knotVector.length - degree - 1 }, () => [
            (random() * 2 - 1) * scale, (random() * 2 - 1) * scale, (random() * 2 - 1) * scale
        ])
        const weights = random() < 0.5 ? Array.from({ length: controlPoints.length }, () => 0.1 + random() * 2) : null
        const seed = [0.1, 0.37, 0.74][Math.floor(random() * 3)]
        const offset = [1e-10, 1e-7, 1e-5, 0.01 * scale, scale][Math.floor(random() * 5)]
        const precision = [1e-10, 1e-7, 1e-5][Math.floor(random() * 3)]
        if (!byIndex.has(index)) continue
        const curve = {
            type: 'bspline_curve', degree, knots, multiplicities, knotVector, domain: [0, 1], controlPoints,
            ...(weights ? { weights } : {})
        }
        const point = BsplineCurve.evaluateAdaptorPoint(curve, seed, curve.domain)
            .map((value, axis) => value + offset * [0.4, -0.7, -0.3][axis])
        witnesses.push({ i: index, curve, point, precision, expected: byIndex.get(index).expected })
    }
    return witnesses
}

// Snapshots from the reference full curve projection diagnostic, including its global
// minimum input. These generated inputs cover a changed distance decision and
// two retained-point rounding differences after later sampling passes.
const projectionWitnesses = makeProjectionWitnesses([
    {
        'index': 2447,
        'expected': {
            'parameter': 0.37,
            'projectedPoint': [
                -54.418592527508736,
                -60.51325690932572,
                18.25659917667508
            ],
            'extendedBounds': [
                -6.262790996427718e-16,
                1.0000000000000007
            ],
            'extrema': [
                {
                    'parameter': 0.37,
                    'point': [
                        -54.418592527508736,
                        -60.51325690932572,
                        18.25659917667508
                    ],
                    'distanceSquared': 7.400000016634854e-15,
                    'isMinimum': true
                }
            ]
        }
    },
    {
        'index': 4764,
        'expected': {
            'parameter': 0.36999999999999994,
            'projectedPoint': [
                628.0018985271373,
                -667.7181576378487,
                905.7937795296241
            ],
            'extendedBounds': [
                -5.163065548287223e-17,
                1
            ],
            'extrema': [
                {
                    'parameter': 0.37000000002615246,
                    'point': [
                        628.0018990775546,
                        -667.718155981885,
                        905.7937766508737
                    ],
                    'distanceSquared': 74.00000150790216,
                    'isMinimum': true
                }
            ]
        }
    },
    {
        'index': 6997,
        'expected': {
            'parameter': 0.36999999999999994,
            'projectedPoint': [
                325.24820324033493,
                237.6345642842354,
                -854.7488376498223
            ],
            'extendedBounds': [
                -7.168932634575498e-17,
                1
            ],
            'extrema': [
                {
                    'parameter': 0.3700000000403824,
                    'point': [
                        325.2482029954349,
                        237.63456420551123,
                        -854.7488372773324
                    ],
                    'distanceSquared': 7.729692635815927e-11,
                    'isMinimum': true
                }
            ]
        }
    }
])
for (const witness of projectionWitnesses) {
    test(`reference curve projection shares adaptor history across its local solve and later segment scans: ${witness.i}`, () => {
        const expected = witness.expected
        const minimum = expected.extrema.filter((extremum) => extremum.isMinimum)
            .sort((first, second) => first.distanceSquared - second.distanceSquared)[0]
        const initial = { parameter: minimum.parameter, point: minimum.point, residual: 0, distance: minimum.distanceSquared }
        const curveBefore = structuredClone(witness.curve)
        const result = BsplineCurveProjection.resolveGeometricCurveProjection(
            witness.curve, witness.point, initial, expected.extendedBounds, witness.precision
        )
        assert.equal(result.parameter, expected.parameter)
        assert.deepStrictEqual(result.point, expected.projectedPoint)
        assert.deepStrictEqual(witness.curve, curveBefore)
    })
}
