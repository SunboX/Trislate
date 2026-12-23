import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { hasBoundedSpeedRatio } from '../../../src/brep/surfaces/bspline/curves/curve-cache-evaluation.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { AnalyticCurveProjection } from '../../../src/mesh/sampler/pcurves/analytic-pcurves.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Creates a repeatable sequence of numbers in [0, 1).
 * @param {number} seed Start of the sequence.
 * @returns {() => number} Next number of the sequence.
 */
function createRandom(seed) {
    let state = seed
    return () => {
        state = (state * 1103515245 + 12345) % 2147483648
        return state / 2147483648
    }
}

/**
 * Creates a polynomial curve with irregular knots. Some spans are much shorter or much faster than others.
 * @param {() => number} random Source of all choices.
 * @returns {object} B-spline curve descriptor.
 */
function createCurve(random) {
    const degree = 1 + Math.floor(random() * 5)
    const knots = new Array(degree + 1).fill(0)
    let position = 0
    for (let span = Math.floor(random() * 6); span > 0; span -= 1) {
        position += random() < 0.2 ? 1e-4 : 0.1 + random()
        knots.push(...new Array(1 + Math.floor(random() * degree)).fill(position))
    }
    position += 0.1 + random()
    knots.push(...new Array(degree + 1).fill(position))
    const heading = random() * 6
    const bend = random() < 0.7 ? 0.2 : 3
    const point = [random() * 100, random() * 100, random() * 100]
    const controlPoints = Array.from({ length: knots.length - degree - 1 }, (_, index) => {
        const width = knots[index + degree] - knots[index]
        const step = width * (random() < 0.1 ? 1e4 : 1 + random())
        const angle = heading + bend * (random() - 0.5)
        point[0] += step * Math.cos(angle)
        point[1] += step * Math.sin(angle)
        point[2] += step * 0.3 * random()
        return point.slice()
    })
    return { type: 'bspline_curve', degree, controlPoints, knotVector: knots, weights: null, domain: [0, position] }
}

test('a proven speed ratio always agrees with the measured speed of the curve', () => {
    const random = createRandom(7)
    const counts = { proven: 0, open: 0, uneven: 0 }
    for (let round = 0; round < 3000; round += 1) {
        const curve = createCurve(random)
        const end = curve.domain[1]
        const domain = random() < 0.5 ? curve.domain : [end * 0.4 * random(), end * (0.6 + 0.4 * random())]
        const uneven = AnalyticCurveProjection.hasUnevenParameterization(curve, domain)
        const proven = hasBoundedSpeedRatio(curve, domain[0], domain[1], 1500)
        assert.ok(!(proven && uneven), JSON.stringify({ curve, domain }))
        counts[proven ? 'proven' : 'open'] += 1
        counts.uneven += uneven ? 1 : 0
    }
    assert.ok(counts.proven > 1000 && counts.open > 300 && counts.uneven > 100, JSON.stringify(counts))
})

test('the limit is the ratio between the slowest and the fastest span', () => {
    /**
     * Creates a straight curve of two spans with the given speeds.
     * @param {number} speed Speed of the second span. The first one has speed 1.
     * @returns {object} B-spline curve descriptor.
     */
    const line = (speed) => ({
        degree: 1,
        controlPoints: [
            [0, 0, 0],
            [1, 0, 0],
            [1 + speed, 0, 0]
        ],
        knotVector: [0, 0, 1, 2, 2],
        weights: null
    })
    assert.equal(hasBoundedSpeedRatio(line(10), 0, 2, 30), true)
    assert.equal(hasBoundedSpeedRatio(line(10), 0, 2, 10), false)
    assert.equal(hasBoundedSpeedRatio(line(1 / 10), 0, 2, 30), true)
    assert.equal(hasBoundedSpeedRatio(line(1 / 10), 0, 2, 10), false)
    // Only the spans of the interval count.
    assert.equal(hasBoundedSpeedRatio(line(1000), 0, 2, 30), false)
    assert.equal(hasBoundedSpeedRatio(line(1000), 0.2, 0.9, 30), true)
    assert.equal(hasBoundedSpeedRatio(line(1000), 1, 2, 30), true)
})

test('curves without simple bounds stay open', () => {
    const curve = {
        degree: 2,
        controlPoints: [
            [0, 0, 0],
            [1, 0, 0],
            [2, 1, 0],
            [3, 1, 0]
        ],
        knotVector: [0, 0, 0, 1, 2, 2, 2],
        weights: null
    }
    assert.equal(hasBoundedSpeedRatio(curve, 0, 2, 100), true)
    for (const [name, change, first = 0, last = 2] of [
        ['rational', { weights: [1, 1, 1, 1] }],
        ['periodic knots', { knotVector: [-1, 0, 0, 0, 1, 2, 2, 2] }],
        ['missing poles', { controlPoints: undefined }],
        ['a jump between two spans', { degree: 1, knotVector: [0, 0, 1, 1, 2, 2] }],
        [
            'a reversal',
            {
                controlPoints: [
                    [0, 0, 0],
                    [1, 0, 0],
                    [0.5, 0, 0],
                    [3, 1, 0]
                ]
            }
        ],
        [
            'repeated poles',
            {
                controlPoints: [
                    [0, 0, 0],
                    [0, 0, 0],
                    [2, 1, 0],
                    [3, 1, 0]
                ]
            }
        ],
        [
            'an undefined coordinate',
            {
                controlPoints: [
                    [0, 0, 0],
                    [1, NaN, 0],
                    [2, 1, 0],
                    [3, 1, 0]
                ]
            }
        ],
        [
            'an infinite coordinate',
            {
                controlPoints: [
                    [0, 0, 0],
                    [1, 0, 0],
                    [2, 1, 0],
                    [Infinity, 1, 0]
                ]
            }
        ],
        ['an interval before the curve', {}, -0.1, 1],
        ['an interval behind the curve', {}, 1, 2.1],
        ['an empty interval', {}, 1, 1],
        ['an interval shorter than the rounding of its points', {}, 1, 1 + 1e-13]
    ]) {
        assert.equal(hasBoundedSpeedRatio({ ...curve, ...change }, first, last, 100), false, name)
    }
})

test('an even interval of a curve does not hide its uneven interval', () => {
    const linked = StepEntityLinker.link(
        parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(3.,1.,0.));#2=CARTESIAN_POINT('',(3.,1.0001,0.0001));#3=CARTESIAN_POINT('',(3.,1.0002,0.0003));
        #4=CARTESIAN_POINT('',(3.,1.0003,0.0004));#5=CARTESIAN_POINT('',(2.6,1.5,1.));#6=CARTESIAN_POINT('',(2.3,1.9,2.));
        #7=CARTESIAN_POINT('',(1.9,2.3,3.));
        #8=B_SPLINE_CURVE_WITH_KNOTS('',3,(#1,#2,#3,#4,#5,#6,#7),.UNSPECIFIED.,.F.,.F.,(4,3,4),(0.,1.,2.),.UNSPECIFIED.);
        #9=CARTESIAN_POINT('',(0.,0.,0.));#10=DIRECTION('',(0.,0.,1.));#11=DIRECTION('',(1.,0.,0.));
        #12=AXIS2_PLACEMENT_3D('',#9,#10,#11);#13=CYLINDRICAL_SURFACE('',#12,3.);ENDSEC;END-ISO-10303-21;`)
    ).entities
    const expected = AnalyticCurveProjection.build(
        AnalyticGeometry.describeCurve(linked.get(8)),
        AnalyticGeometry.describeSurface(linked.get(13)),
        [0, 2]
    )
    assert.equal(expected.usesAnalyticProjection, true)
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => {
            const curve = AnalyticGeometry.describeCurve(linked.get(8))
            const surface = AnalyticGeometry.describeSurface(linked.get(13))
            for (let visit = 0; visit < 2; visit += 1) {
                assert.equal(AnalyticCurveProjection.build(curve, surface, [0, 1]), null)
                assert.equal(AnalyticCurveProjection.build(curve, surface, [1, 2]), null)
                assert.deepEqual(AnalyticCurveProjection.build(curve, surface, [0, 2]), expected)
            }
        })
    )
})
