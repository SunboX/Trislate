import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Supplies linked ownership without identifying or depending on a source model. */
function entities() {
    return StepEntityLinker.link(
        parseStep(`ISO-10303-21; HEADER; ENDSEC; DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.)); #2=DIRECTION('',(0.,0.,1.));
        #3=VECTOR('',#2,1.); #4=LINE('',#1,#3);
        #5=AXIS2_PLACEMENT_3D('',#1,#2,$); #6=CYLINDRICAL_SURFACE('',#5,1.);
        ENDSEC; END-ISO-10303-21;`)
    ).entities
}

/** Supplies ordinary circular and axial trims on a translated cylindrical support. */
function geometry(kind) {
    const surface = { type: 'cylinder', origin: [3.1, -7.3, 1.9], radius: 2.7, xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    const curve =
        kind === 'circle'
            ? { ...surface, type: 'circle', origin: [3.1, -7.3, 2.037], domain: [-0.3, 1.7] }
            : { type: 'line', origin: [5.8, -7.3, 2.037], direction: [0, 0, 1], domain: [-2.1, 3.7] }
    if (kind === 'bspline') {
        const k = (4 * (Math.sqrt(2) - 1)) / 3
        return {
            surface,
            curve: {
                type: 'bspline_curve',
                degree: 3,
                domain: [-2.1, 3.7],
                knots: [-2.1, 3.7],
                multiplicities: [4, 4],
                knotVector: [-2.1, -2.1, -2.1, -2.1, 3.7, 3.7, 3.7, 3.7],
                controlPoints: [
                    [1, 0],
                    [1, k],
                    [k, 1],
                    [0, 1]
                ].map(([x, y]) => [3.1 + x * 2.7, -7.3 + y * 2.7, 2.037])
            }
        }
    }
    return { surface, curve }
}

for (const kind of ['circle', 'line', 'bspline'])
    for (const scale of [1, 0.001, 25.4, 1 / 304.8]) {
        test(`retained cylindrical ${kind} projections match reference working UVs and preserve private probes at ${scale}`, async () => {
            const { curve, surface } = geometry(kind)
            const domain = curve.domain
            const workingDomain = kind === 'line' ? domain.map((v) => v * scale) : domain
            const parameters = [workingDomain[0], 0.17, workingDomain[1]]
            const workingCurve = {
                ...curve,
                ...(curve.origin
                    ? { origin: curve.origin.map((v) => v * scale) }
                    : { controlPoints: curve.controlPoints.map((p) => p.map((v) => v * scale)) }),
                ...(kind === 'circle' ? { radius: curve.radius * scale } : {}),
                domain: workingDomain
            }
            const expected = (await referencePromise).TraceAnalyticSurfaceParameters({
                surface: { ...surface, origin: surface.origin.map((v) => v * scale), radius: surface.radius * scale },
                [kind === 'line' ? 'lineCurve' : 'curve']: workingCurve,
                parameters,
                points: [[0, 0, 0]],
                precision: (kind === 'bspline' ? 0.03 : 1e-7) * scale
            })
            assert.equal(expected.success, true)
            StepGeometryScope.withScope(() => {
                const linked = entities()
                StepGeometryScope.resolveDescriptor('curve', linked.get(4), () => curve)
                StepGeometryScope.resolveDescriptor('surface', linked.get(6), () => surface)
                PcurveCache.withScope(() => {
                    let previous = null
                    for (let repeat = 0; repeat < 3; repeat += 1) {
                        const actual = CylinderEndpointPcurve.buildRetainedPcurve(curve, surface, domain, {
                            lengthUnitScale: scale,
                            modelPrecision: kind === 'bspline' ? 0.03 : 1e-7
                        })
                        assert.equal(actual?.type, expected.type)
                        const working = actual.workingUnitPcurve
                        assert.deepEqual(
                            parameters.map((p) => ProjectedPcurveEvaluation.evaluateUv(working, p)),
                            expected.uvs
                        )
                        if (expected.type === 'bspline_curve')
                            assert.deepEqual(
                                working.controlPoints.map((p) => p.slice(0, 2)),
                                expected.poles
                            )
                        for (const uv of actual.endpointLineProjectionState.probes) {
                            assert.ok(WorkingUv.read(uv, [1, scale]), 'Cached probes retain exact reference coordinates')
                        }
                        if (previous) assert.notEqual(actual, previous)
                        previous = actual
                        actual.origin?.fill(999)
                        actual.controlPoints?.[0].fill(999)
                        actual.endpointLineProjectionState.probes[0].fill(888)
                        working.origin?.fill(777)
                        working.controlPoints?.[0].fill(777)
                    }
                })
            })
        })
    }

test('cylindrical retention separates domains, working ranges, precision, units, continuation and mutable geometry', () => {
    const { curve, surface } = geometry('circle')
    const inputs = [
        {},
        { workingCurveDomain: [0.13, 0.83] },
        { repairPrecision: 1e-5 },
        { lengthUnitScale: 0.031 },
        { endpointProjectionSeeds: [[2 * Math.PI, 0], null] },
        { endpointProjectionSeeds: [null, [2 * Math.PI, 1]] }
    ].map((v) => ({ modelPrecision: 1e-7, ...v }))
    const expected = inputs.map((options) => CylinderEndpointPcurve.buildRetainedPcurve(curve, surface, curve.domain, options))
    PcurveCache.withScope(() => {
        StepGeometryScope.withScope(() => {
            const linked = entities()
            StepGeometryScope.resolveDescriptor('curve', linked.get(4), () => curve)
            StepGeometryScope.resolveDescriptor('surface', linked.get(6), () => surface)
            for (let repeat = 0; repeat < 3; repeat += 1)
                for (const [index, options] of inputs.entries()) {
                    const actual = CylinderEndpointPcurve.buildRetainedPcurve(curve, surface, curve.domain, options)
                    assert.deepEqual(actual, expected[index])
                    actual.endpointLineProjectionState.probes[0].fill(123)
                }
            const domain = [0.2, 0.7]
            const changedRange = CylinderEndpointPcurve.buildRetainedPcurve(curve, surface, domain, inputs[0])
            assert.deepEqual(changedRange.domain, domain)
        })
        curve.origin[2] += 0.23
        assert.notDeepEqual(CylinderEndpointPcurve.buildRetainedPcurve(curve, surface, curve.domain, inputs[0]), expected[0])
        surface.origin[2] += 0.19
        assert.notDeepEqual(CylinderEndpointPcurve.buildRetainedPcurve(curve, surface, curve.domain, inputs[0]), expected[0])
    })
})
