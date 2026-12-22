import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { stepIntegerArguments } from '../../../src/step/argument-recovery.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

/** Moves the generated reference points into the plane with origin Z=0. */
function translatePointsToOrigin(source) {
    return source.replace(/CARTESIAN_POINT\('',\(([^)]+)\)\)/g, (record, list) => {
        const point = list.split(',').map(Number)
        point[2] -= 4.1
        return `CARTESIAN_POINT('',(${point.map((coordinate) => coordinate.toExponential(16)).join(',')}))`
    })
}

test('STEP raw arguments and cloneable schema-reader arguments retain distinct reference error slots', () => {
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=VALUES((1,1e-14,4.1),(1,1E14,4.1),TYPE_VALUE((1e-2,2.)),(1E0,4,8),(1E14,2E-3,4.),(1E14,2E3,4.));
#2=VALUES(1E0,.T.,1E1,'s',1E2,$,1E3,*,1E5,MEASURE(2.),1E6,(4.,5.));
ENDSEC;END-ISO-10303-21;`
    const parsed = parseStep(source)
    assert.deepEqual(parsed.entities.get(1).rawArgs[0], [1, 1e-14, 4.1])
    assert.deepEqual(parsed.entities.get(1).rawArgs[1], [1, 1e14, 4.1])
    for (const view of [parsed, structuredClone(parsed)]) {
        const doc = StepEntityLinker.link(view)
        const [signed, unsigned, typed, nextInteger, merged, continued] = doc.entities.get(1).linkedArgs
        // STEP parameter reader reports [Integer 1, Misc -14, Real 4.1] on the
        // signed input and [Integer 1, Misc 1E14, Real 1E144.1] on the second.
        const misc = { stepMarker: 'misc' }
        assert.deepEqual(signed, [1, misc, 4.1])
        assert.deepEqual(unsigned, [1, misc, 1e144])
        assert.deepEqual(typed.linkedArgs, [[misc, 2]])
        assert.deepEqual(Array.from(nextInteger), [misc, 10000, 8])
        assert.deepEqual(stepIntegerArguments(nextInteger), [misc, 1, 8])
        assert.deepEqual(merged, [misc, 4])
        assert.deepEqual(continued, [misc, misc, 1e142])
        const others = doc.entities.get(2).linkedArgs
        assert.deepEqual(others.slice(0, 8), [misc, '1E0.T.', misc, "E1's", misc, null, misc, misc])
        assert.equal(others[9].name, '1E5MEASURE')
        assert.deepEqual(others[11], [4, 5])
    }
})

test('scientific spellings transfer the original reference cylinder direction and placement coordinates', async () => {
    const stock = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {}, printErr() {}
    })
    const options = { rotated: true, scale: 0.67, holes: [{ startAngle: 2.7, endAngle: 3.2 }] }
    const base = new TextDecoder().decode(buildSeparateCircularCylinderFixture(options))
    const translated = translatePointsToOrigin(base)
    const spellings = ['1e-14', '1E-14', '1E14', '1e+2', '+1E-14', '-1e-14', '01e-14', '10E-15', '.1e-13', '1.e-14', '0.00000000000001']
    for (const token of spellings) {
        const directions = base.replace(/#113=DIRECTION\('',\([^;]+;/, `#113=DIRECTION('',(1,0,${token}));`)
        const coordinates = translated.replace(/(#100=CARTESIAN_POINT\('',\([^,]+,[^,]+,)[^)]+/, (record, prefix) => prefix + token)
        for (const [source, key] of [
            [directions, 'zAxis'],
            [coordinates, 'origin']
        ]) {
            const bytes = new TextEncoder().encode(source)
            const linked = StepEntityLinker.link(structuredClone(parseStep(source)))
            const actual = AnalyticGeometry.describeSurface(linked.entities.get(20))
            const expected = diagnostic.TraceStepTopology(bytes, { faceIds: [12], traceSurfaceGeometry: true }).faces[0].cylinder
            assert.deepEqual(actual[key], expected[key], `${key} from ${token}`)
            assert.deepEqual(await ReadStepFile(bytes, null), stock.ReadStepFile(bytes, null), `${key} complete public result from ${token}`)
        }
    }
})

test('a recovered integer degree retains its reference atoi value across the spline transfer', async () => {
    const stock = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    for (const degree of [2, 3]) {
        const fixture = buildBsplineExtrusionWireFixture({ degree })
        const spelling = new TextDecoder().decode(fixture.bytes)
        const data = spelling.replaceAll(
            `B_SPLINE_CURVE_WITH_KNOTS('',${degree},`,
            `B_SPLINE_CURVE_WITH_KNOTS(${degree}E0,${degree},`
        )
        const bytes = new TextEncoder().encode(data)
        const expected = stock.ReadStepFile(bytes, null)
        assert.deepEqual(expected, stock.ReadStepFile(fixture.bytes, null))
        assert.deepEqual(await ReadStepFile(bytes, null), expected)
    }
})

test('an unusable STEP direction keeps the reference default axis on its placement', async () => {
    const stock = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {}, printErr() {}
    })
    const base = new TextDecoder().decode(buildSeparateCircularCylinderFixture())
    for (const ratios of ['0.,0.,0.', '1.0E100,1.,0.', '-1.0E101,0.,1.']) {
        const source = base.replace(/#113=DIRECTION\('',\([^;]+;/, `#113=DIRECTION('',(${ratios}));`)
        const bytes = new TextEncoder().encode(source)
        const reference = diagnostic.TraceStepTopology(bytes, { faceIds: [12], traceSurfaceGeometry: true })
        assert.deepEqual(reference.faces[0].cylinder.zAxis, [0, 0, 1])
        const linked = StepEntityLinker.link(parseStep(source))
        assert.deepEqual(AnalyticGeometry.describeSurface(linked.entities.get(20)).zAxis, reference.faces[0].cylinder.zAxis)
        assert.deepEqual(await ReadStepFile(bytes, null), stock.ReadStepFile(bytes, null))
    }
})
