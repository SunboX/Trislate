import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Produces independent linked STEP geometry, rather than marking arbitrary caller arrays as private. */
function geometry() {
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;
    #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
    #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=CYLINDRICAL_SURFACE('',#4,1.);
    #6=CARTESIAN_POINT('',(1.,0.,0.));#7=VECTOR('',#2,1.);#8=LINE('',#6,#7);
    #9=CARTESIAN_POINT('',(1.,1.,0.2));#10=CARTESIAN_POINT('',(0.,1.,0.5));#11=CARTESIAN_POINT('',(0.,0.8,1.));
    #12=B_SPLINE_CURVE_WITH_KNOTS('',3,(#6,#9,#10,#11),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
    ENDSEC;END-ISO-10303-21;`
    return StepEntityLinker.link(parseStep(text)).entities
}

/** Supplies the same geometry/continuation with a different requested projector precision. */
function settings(precision) {
    return {
        workingCurveAlreadyTransferred: true,
        endpointProjectionSeeds: [null, null],
        lengthUnitScale: 1,
        modelPrecision: precision
    }
}

/** Compares the genuine cubic source's complete stored 2D curve coefficients and reference adaptor values. */
function assertReferenceProjection(reference, pcurve, precision) {
    const parameters = [0, 0.5, 1]
    const expected = reference.TraceAnalyticSurfaceParameters({
        surface: { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1], radius: 1 },
        curve: {
            degree: 3,
            knots: [0, 1],
            multiplicities: [4, 4],
            controlPoints: [
                [1, 0, 0],
                [1, 1, 0.2],
                [0, 1, 0.5],
                [0, 0.8, 1]
            ],
            domain: [0, 1]
        },
        precision,
        parameters,
        points: [[0, 0, 0]]
    })
    assert.equal(expected.success, true)
    const working = pcurve.workingUnitPcurve ?? pcurve
    const points = parameters.map((parameter) =>
        working.type === 'bspline_curve'
            ? BsplineCurve.evaluateAdaptorPoint(working, parameter, [0, 1]).slice(0, 2)
            : Array.from(StraightPcurve.evaluateSurfaceCurve(working, parameter))
    )
    assert.deepStrictEqual(points, expected.uvs)
    assert.equal(working.type, expected.type)
    if (expected.type === 'bspline_curve') {
        assert.equal(working.degree, expected.degree)
        assert.deepStrictEqual(
            working.controlPoints.map((point) => point.slice(0, 2)),
            expected.poles
        )
        assert.deepStrictEqual(
            working.knotVector,
            expected.knots.flatMap((value, index) => Array(expected.multiplicities[index]).fill(value))
        )
    }
}

test('accepted reference endpoint chords retain independently mutable adaptors across proven tolerances', () => {
    const linked = geometry()
    withMeshEvaluationScope(() => {
        const curve = AnalyticGeometry.describeCurve(linked.get(8)),
            surface = AnalyticGeometry.describeSurface(linked.get(5))
        let generated = 0
        const project = (options) =>
            PcurveCache.resolveOwnedCylinderEndpointPcurve(
                curve,
                surface,
                1,
                [0, 1],
                options,
                () => {
                    generated++
                    return CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, [0, 1], options)
                },
                { tracing: false, hasCallback: typeof options.onProgress === 'function', hasStableToleranceInputs: true }
            )
        const first = project(settings(1e-4)),
            second = project(settings(1e-7))
        assert.ok(first)
        assert.equal(generated, 1)
        assert.notStrictEqual(first, second)
        assert.notStrictEqual(first.workingUnitPcurve, second.workingUnitPcurve)
        assert.notStrictEqual(first.endpointLineProjectionState, second.endpointLineProjectionState)
        assert.deepStrictEqual(first, second)
        first.workingUnitPcurve.type = 'changed'
        first.endpointLineProjectionState.probes = []
        const third = project(settings(1e-9))
        assert.equal(generated, 1)
        assert.notEqual(third.workingUnitPcurve.type, 'changed')
        assert.equal(third.endpointLineProjectionState.probes.length, 4)
        assert.deepStrictEqual(WorkingUv.read(third.endpointLineProjectionState.probes[0], [1, 1]), [0, 0])
        project({ ...settings(1e-7), endpointProjectionSeeds: [[-0, 0], null] })
        assert.equal(generated, 2)
        project({ ...settings(1e-7), onProgress() {} })
        project({ ...settings(1e-7), onProgress() {} })
        assert.equal(generated, 4)
    })
})

test('rejected reference chords reuse interpolation only while the original rejection still follows', async () => {
    const reference = await referencePromise
    const linked = geometry()
    withMeshEvaluationScope(() => {
        const curve = AnalyticGeometry.describeCurve(linked.get(12)),
            surface = AnalyticGeometry.describeSurface(linked.get(5))
        let generated = 0
        const project = (precision) => {
            const options = settings(precision)
            return PcurveCache.resolveOwnedCylinderPcurve(
                curve,
                surface,
                1,
                [0, 1],
                options,
                () => {
                    generated++
                    return PcurveApproximation.build(curve, surface, options)
                },
                { tracing: false, hasCallback: false, hasStableToleranceInputs: true }
            )
        }
        const first = project(1e-4),
            second = project(1e-7)
        assertReferenceProjection(reference, first, 1e-4)
        assertReferenceProjection(reference, second, 1e-7)
        assert.equal(generated, 1)
        assert.notStrictEqual(first, second)
        assert.notStrictEqual(first.workingUnitPcurve, second.workingUnitPcurve)
        assert.deepStrictEqual(first, second)
        assert.deepStrictEqual(
            first.workingUnitPcurve.projectionEndpointUvs,
            second.workingUnitPcurve.projectionEndpointUvs
        )
        for (let i = 0; i < 2; i++) {
            assert.deepStrictEqual(
                WorkingUv.read(first.projectionEndpointUvs[i], [1, 1]),
                WorkingUv.read(second.projectionEndpointUvs[i], [1, 1])
            )
        }
        const larger = project(1)
        assertReferenceProjection(reference, larger, 1)
        assert.equal(generated, 2)
        assert.deepStrictEqual(larger, PcurveApproximation.build(curve, surface, settings(1)))
        assert.notDeepStrictEqual(larger, first)
    })
})

test('reference coincident-point perturbation remains dependent on the requested precision', () => {
    const curve = { domain: [0, 1] },
        samples = [
            { parameter: 0, uv: [0, 0] },
            { parameter: 1, uv: [0, 0] }
        ]
    const firstWitness = {},
        secondWitness = {},
        ordinaryWitness = {}
    const first = PcurveInterpolation.buildInterpolatedPcurve(curve, samples, { modelPrecision: 1e-7 }, firstWitness)
    const second = PcurveInterpolation.buildInterpolatedPcurve(curve, samples, { modelPrecision: 1e-4 }, secondWitness)
    assert.notDeepStrictEqual(first, second)
    assert.equal(firstWitness.independent, false)
    assert.equal(secondWitness.independent, false)
    assert.deepStrictEqual(samples, [
        { parameter: 0, uv: [0, 0] },
        { parameter: 1, uv: [0, 0] }
    ])
    const ordinary = PcurveInterpolation.buildInterpolatedPcurve(
        curve,
        [
            { parameter: 0, uv: [0, 0] },
            { parameter: 1, uv: [1, 1] }
        ],
        {},
        ordinaryWitness
    )
    assert.equal(ordinaryWitness.independent, true)
})

test('line fitting reads external tolerance getters in the original order', async () => {
    const reference = await referencePromise
    const linked = geometry()
    withMeshEvaluationScope(() => {
        const curve = AnalyticGeometry.describeCurve(linked.get(12)),
            surface = AnalyticGeometry.describeSurface(linked.get(5))
        const project = (options) =>
            PcurveCache.resolveOwnedCylinderPcurve(
                curve,
                surface,
                1,
                [0, 1],
                options,
                () => PcurveApproximation.build(curve, surface, options),
                { tracing: false, hasCallback: false }
            )
        project(settings(1e-4))
        const sequence = [0.002, 1, 1e-4],
            reads = []
        const options = {
            ...settings(1e-4),
            get modelPrecision() {
                const value = sequence[Math.min(reads.length, sequence.length - 1)]
                reads.push(value)
                return value
            }
        }
        const actual = project(options)
        assertReferenceProjection(reference, actual, 1)
        assert.deepStrictEqual(reads, [0.002, 1])
        assert.equal(actual.degree, 1)
        assert.equal(actual.controlPoints.length, 2)
        assert.deepStrictEqual(actual, PcurveApproximation.build(curve, surface, settings(1)))
    })
})
