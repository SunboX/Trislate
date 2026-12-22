import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { DenseExtrusionStrips } from '../../../src/mesh/sampler/extrusion/dense-strips.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

for (const [major, minor, height, originZ] of [
    [3.7, 1.3, 0.8, 7.1],
    [8.2, 5.1, 2.3, 413.7],
    [1.9, 0.7, 0.3, 0]
]) {
    test(`extrusion connector repairs equivalent endpoint periods before building its UV chord: ${major}, ${height}`, async () => {
        const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(${major},0.,0.));#2=DIRECTION('',(0.,0.,1.));
#3=VECTOR('',#2,1.);#4=LINE('',#1,#3);ENDSEC;END-ISO-10303-21;`
        const linked = StepEntityLinker.link(parseStep(source))
        const basis = {
            type: 'ellipse',
            origin: [0, 0, originZ],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            majorRadius: major,
            minorRadius: minor,
            degree: 2,
            domain: [0, 2 * Math.PI]
        }
        const surface = {
            type: 'linear_extrusion',
            basisCurve: basis,
            extrusionVector: [0, 0, -1],
            stepDirection: [0, 0, -1],
            vectorMagnitude: 1
        }
        const start = [major, 0, 0]
        const end = [major, 0, height]
        const parameters = [0, height / 3, height * 0.71, height]
        const positions = parameters.map((parameter) => [major, 0, parameter])
        const reference = (await referencePromise).TraceExtrusionCurveProjection({
            curve: { degree: 1, controlPoints: [start, end], knots: [0, height], multiplicities: [2, 2], domain: [0, height] },
            basisCurve: basis,
            direction: surface.extrusionVector,
            parameters,
            precision: 1e-7
        })
        assert.equal(reference.success, true)
        assert.equal(reference.type, 'line')
        assert.ok(reference.uvs.every((uv) => uv[0] === reference.uvs[0][0]))
        const edge = { id: 4, curveType: 'LINE', curve: linked.entities.get(4), start, end, curveMatchesEdgeOrientation: true }
        for (const seeds of [
            [
                [0, originZ],
                [2 * Math.PI, originZ - height]
            ],
            [
                [2 * Math.PI, originZ],
                [0, originZ - height]
            ]
        ]) {
            const actual = DenseExtrusionStrips.sampleLinearExtrusionConnectorLinePcurve(
                edge,
                surface,
                { lengthUnitScale: 1, modelPrecision: 1e-7 },
                positions,
                {
                    endpointProjectionSeeds: seeds
                }
            )
            assert.equal(actual.length, positions.length)
            assert.ok(Math.abs(actual[0].uv[0] - actual.at(-1).uv[0]) < 1e-12, 'reference connector has no angular winding')
            for (let index = 0; index < actual.length; index++) {
                const lifted = AnalyticGeometry.evaluateSurface(surface, actual[index].uv).position
                const referenceLifted = AnalyticGeometry.evaluateSurface(surface, reference.uvs[index]).position
                assert.ok(Math.hypot(...lifted.map((value, axis) => value - positions[index][axis])) < 1e-11)
                assert.ok(Math.hypot(...lifted.map((value, axis) => value - referenceLifted[axis])) < 1e-11)
            }
        }
    })
}
