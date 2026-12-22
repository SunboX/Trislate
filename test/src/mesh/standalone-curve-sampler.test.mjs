import { StandaloneCurveSampling } from '../../../src/mesh/sampler/standalone-curve-sampler.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseStep } from '../../../src/step/parser.mjs'

/** Links an isolated set of synthetic STEP entities, preserving trim selects, occurrence sense and complex rational components. */
function readEntities(records) {
    return StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;${records}ENDSEC;END-ISO-10303-21;`)).entities
}

/** Compares one evaluated model-space point with its analytic coordinates. */
function assertPoint(actual, expected, tolerance = 1e-9) {
    assert.ok(Math.hypot(...expected.map((value, axis) => actual[axis] - value)) <= tolerance, `${actual} vs ${expected}`)
}

test('standalone trimmed lines respect vector magnitude, trim preference and nested segment traversal', () => {
    const entities = readEntities(`
        #1=CARTESIAN_POINT('',(2.,4.,0.));
        #2=DIRECTION('',(0.,1.,0.));
        #3=VECTOR('',#2,3.);
        #4=LINE('',#1,#3);
        #5=CARTESIAN_POINT('',(2.,7.,0.));
        #6=TRIMMED_CURVE('',#4,(PARAMETER_VALUE(0.),#5),(PARAMETER_VALUE(2.)),.T.,.CARTESIAN.);
        #7=TRIMMED_CURVE('',#4,(PARAMETER_VALUE(12.)),(PARAMETER_VALUE(10.)),.F.,.PARAMETER.);
        #8=COMPOSITE_CURVE_SEGMENT(.DISCONTINUOUS.,.F.,#6);
        #9=COMPOSITE_CURVE_SEGMENT(.DISCONTINUOUS.,.T.,#7);
        #10=COMPOSITE_CURVE('',(#8,#9),.F.);
        #11=COMPOSITE_CURVE_SEGMENT(.DISCONTINUOUS.,.F.,#10);
        #12=COMPOSITE_CURVE_SEGMENT(.DISCONTINUOUS.,.T.,#4);
        #13=COMPOSITE_CURVE('',(#11,#12),.F.);
        #14=TRIMMED_CURVE('',#4,(PARAMETER_VALUE(1.)),(#5),.T.,.UNSPECIFIED.);
    `)
    assert.deepEqual(StandaloneCurveSampling.sampleCurve(entities.get(13)), [
        [[2, 34, 0], [2, 40, 0]],
        [[2, 7, 0], [2, 10, 0]]
    ])
    assert.deepEqual(StandaloneCurveSampling.sampleCurve(entities.get(4)), [])
    assert.deepEqual(StandaloneCurveSampling.sampleCurve(entities.get(14)), [])
    assert.deepEqual(StandaloneCurveSampling.sampleCurve(entities.get(1)), [])
})

test('standalone periodic trims use STEP angle units, start at the first select and follow the specified arc', () => {
    const entities = readEntities(`
        #1=CARTESIAN_POINT('',(0.,0.,0.));
        #2=DIRECTION('',(0.,0.,1.));
        #3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
        #5=CIRCLE('',#4,2.);
        #6=CARTESIAN_POINT('',(0.,2.,0.));
        #7=TRIMMED_CURVE('',#5,(PARAMETER_VALUE(90.)),(PARAMETER_VALUE(0.)),.F.,.PARAMETER.);
        #8=TRIMMED_CURVE('',#5,(#6),(PARAMETER_VALUE(0.)),.T.,.CARTESIAN.);
    `)
    const settings = { angleUnitScale: Math.PI / 180 }
    const [clockwise] = StandaloneCurveSampling.sampleCurve(entities.get(7), settings)
    const [counterclockwise] = StandaloneCurveSampling.sampleCurve(entities.get(8), settings)
    assertPoint(clockwise[0], [0, 2, 0])
    assertPoint(clockwise.at(-1), [2, 0, 0])
    assert.ok(clockwise.every(([x, y]) => x >= -1e-9 && y >= -1e-9))
    assertPoint(counterclockwise[0], [0, 2, 0])
    assertPoint(counterclockwise.at(-1), [2, 0, 0])
    assert.ok(counterclockwise.some(([x, y]) => x < -1 && y < -1))
})

test('standalone B-splines retain rational curvature, adjust to deflection, and keep every exact polyline corner', () => {
    const entities = readEntities(`
        #1=CARTESIAN_POINT('',(1.,0.,0.));
        #2=CARTESIAN_POINT('',(1.,1.,0.));
        #3=CARTESIAN_POINT('',(0.,1.,0.));
        #4=(BOUNDED_CURVE() B_SPLINE_CURVE(2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.)
            B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)
            CURVE() GEOMETRIC_REPRESENTATION_ITEM()
            RATIONAL_B_SPLINE_CURVE((1.,0.7071067811865476,1.)) REPRESENTATION_ITEM(''));
        #5=POLYLINE('',(#1,#2,#3));
        #6=TRIMMED_CURVE('',#5,(PARAMETER_VALUE(1.5)),(PARAMETER_VALUE(0.5)),.F.,.PARAMETER.);
    `)
    /** Samples the same quarter circle at the requested absolute chord deflection. */
    const sample = (linearDeflection) =>
        StandaloneCurveSampling.sampleCurve(entities.get(4), { linearDeflectionType: 'absolute_value', linearDeflection })[0]
    const coarse = sample(0.01)
    const fine = sample(0.0001)
    assert.ok(fine.length > coarse.length)
    assertPoint(fine[0], [1, 0, 0])
    assertPoint(fine.at(-1), [0, 1, 0])
    for (const [x, y, z] of fine) {
        assert.ok(Math.abs(Math.hypot(x, y) - 1) < 1e-12)
        assert.equal(z, 0)
    }
    assert.deepEqual(StandaloneCurveSampling.sampleCurve(entities.get(6)), [[[0.5, 1, 0], [1, 1, 0], [1, 0.5, 0]]])
})

test('standalone composite cycles skip the offending branch and retain independent finite siblings', () => {
    const entities = readEntities(`
        #1=CARTESIAN_POINT('',(1.,1.,1.));
        #2=CARTESIAN_POINT('',(2.,3.,4.));
        #3=POLYLINE('',(#1,#2));
        #4=COMPOSITE_CURVE_SEGMENT(.DISCONTINUOUS.,.T.,#5);
        #5=COMPOSITE_CURVE('',(#4,#6),.U.);
        #6=COMPOSITE_CURVE_SEGMENT(.DISCONTINUOUS.,.T.,#3);
    `)
    assert.deepEqual(StandaloneCurveSampling.sampleCurve(entities.get(5)), [[[1, 1, 1], [2, 3, 4]]])
})

test('numeric and Cartesian parabola trims agree for equivalent millimeter and centimeter definitions', () => {
    let reference
    for (const lengthUnitScale of [1, 10]) {
        const entities = readEntities(`
            #1=CARTESIAN_POINT('',(0.,0.,0.));
            #2=DIRECTION('',(0.,0.,1.));
            #3=DIRECTION('',(1.,0.,0.));
            #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
            #5=PARABOLA('',#4,${2.5 / lengthUnitScale});
            #6=CARTESIAN_POINT('',(${2.5 / lengthUnitScale},${-5 / lengthUnitScale},0.));
            #7=CARTESIAN_POINT('',(${10 / lengthUnitScale},${10 / lengthUnitScale},0.));
            #8=TRIMMED_CURVE('',#5,(PARAMETER_VALUE(-1.)),(PARAMETER_VALUE(2.)),.T.,.PARAMETER.);
            #9=TRIMMED_CURVE('',#5,(#6),(#7),.T.,.CARTESIAN.);
        `)
        const settings = { lengthUnitScale, linearDeflectionType: 'absolute_value', linearDeflection: 0.03 / lengthUnitScale }
        const [numeric] = StandaloneCurveSampling.sampleCurve(entities.get(8), settings)
        const [cartesian] = StandaloneCurveSampling.sampleCurve(entities.get(9), settings)
        // For a 2.5 mm focal distance and STEP u in [-1, 2], x = 2.5 u² and y = 5 u.
        const millimeters = numeric.map((point) => point.map((value) => value * lengthUnitScale))
        assertPoint(millimeters[0], [2.5, -5, 0])
        assertPoint(millimeters.at(-1), [10, 10, 0])
        assert.ok(millimeters.length > 2)
        assert.equal(cartesian.length, numeric.length)
        for (const [index, point] of numeric.entries()) assertPoint(point, cartesian[index])
        if (reference) {
            assert.equal(millimeters.length, reference.length)
            for (const [index, point] of millimeters.entries()) assertPoint(point, reference[index])
        }
        reference = millimeters
    }
})
