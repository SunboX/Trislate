import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Projects a linked curve inside the same ownership and cache scopes as STEP transfer.
 * @param {number} entityId Linked source curve to convert.
 * @param {(curve: object) => void} operation Synchronous checks on the newly converted curve.
 * @returns {void}
 */
function withLinkedCurve(entityId, operation) {
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;
    #1=CARTESIAN_POINT('',(1.25,0.,-1.));#2=CARTESIAN_POINT('',(1.,0.5,3.));#3=CARTESIAN_POINT('',(0.,1.5,-0.25));
    #4=B_SPLINE_CURVE_WITH_KNOTS('',2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);
    #5=DIRECTION('',(0.,2.,1.));#6=VECTOR('',#5,5.);#7=LINE('',#1,#6);
    ENDSEC;END-ISO-10303-21;`
    const entity = StepEntityLinker.link(parseStep(text)).entities.get(entityId)
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => PcurveCache.withScope(() => {
        const curve = AnalyticGeometry.describeCurve(entity)
        assert.ok(StepMeshingScope.getUnobservedGeometryState(curve))
        operation(curve)
    })))
}

/**
 * Collects the complete 3D curve samples passed from a rejected line fitting chord to interpolation.
 * @param {object} curve Converted 3D curve.
 * @param {number[]} domain Working trim to project.
 * @param {number} scale Working length units per document unit.
 * @param {object|null} [trace=null] Optional explicit projection probe destination.
 * @param {boolean} [transferred=false] Whether to evaluate a line with its supplied working direction.
 * @returns {{parameter:number, point:number[]}[]} Independent writable captured samples, in working coordinates.
 */
function capture(curve, domain, scale, trace = null, transferred = false) {
    const surface = { type: 'cylinder', radius: 1, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    const captured = {}
    const result = CylinderEndpointPcurve.preparePcurve(curve, surface, [0, 1], {
        workingCurveDomain: domain, lengthUnitScale: scale, workingCurveAlreadyTransferred: transferred
    }, captured, trace)
    assert.equal(result?.pcurve, null)
    assert.equal(captured.first, domain[0])
    assert.equal(captured.last, domain[1])
    assert.equal(captured.scale, scale)
    assert.equal(captured.alreadyTransferred, transferred)
    return captured.samples
}

/**
 * Reconstructs the sampling parameters for a single span and evaluates the B-spline at each one.
 * @param {object} reference Compiled diagnostic binding.
 * @param {object} curve Converted source curve in document units.
 * @param {number[]} domain Working trim.
 * @param {number} scale Working length units per document unit.
 * @returns {{parameter:number, point:number[]}[]} Binary64 source-curve samples on the reference lattice.
 */
function referenceSamples(reference, curve, [first, last], scale) {
    // Curve point sampling uses 23 probes on a single quadratic span.
    const step = (last - first) / 22
    const parameters = [first, ...Array.from({ length: 21 }, (_, index) => first + (index + 1) * step), last]
    const knots = [...new Set(curve.knotVector)]
    const workingCurve = {
        ...curve,
        knots,
        multiplicities: knots.map((knot) => curve.knotVector.filter((value) => value === knot).length),
        controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale))
    }
    const result = reference.TraceBSplineCurveProjection({ curve: workingCurve, point: [1, 0, 0], parameters })
    assert.equal(result.success, true)
    return result.evaluations.map(({ parameter, d0Point }) => ({ parameter, point: d0Point }))
}

test('rejected cylinder chords retain reference 3D curve samples across working trims and scales with independent captures', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    withLinkedCurve(4, (curve) => {
        for (const [domain, scale] of [[[0, 1], 1], [[0.125, 0.875], 1], [[0.125, 0.875], 1 / 25.4], [[-0, 1], 1], [[0, 1], 1]]) {
            const expected = referenceSamples(reference, curve, domain, scale)
            const samples = capture(curve, domain, scale)
            assert.deepEqual(samples, expected)
            samples[1].parameter = -7
            samples[2].point[0] += 55
            samples.pop()
            assert.deepEqual(capture(curve, domain, scale), expected)
        }
    })
})

test('diagnostic tracing and published curve edits force fresh cylinder samples', (t) => {
    const evaluations = t.mock.method(BsplineCurve, 'evaluateParametricPosition')
    withLinkedCurve(4, (curve) => {
        const domain = [0.125, 0.875]
        const initial = capture(curve, domain, 1)
        const count = evaluations.mock.callCount()
        assert.equal(count, initial.length)
        assert.deepEqual(capture(curve, domain, 1), initial)
        assert.equal(evaluations.mock.callCount(), count)

        const trace = {}
        assert.deepEqual(capture(curve, domain, 1, trace), initial)
        assert.equal(trace.probes.length, 4)
        assert.equal(evaluations.mock.callCount(), 2 * count)
        StepMeshingScope.exposeGeometry()
        curve.controlPoints[1][2] += 1
        const revised = capture(curve, domain, 1)
        assert.equal(evaluations.mock.callCount(), 3 * count)
        assert.notDeepEqual(revised, initial)
        assert.deepEqual(revised, capture(curve, domain, 1, {}))
    })
})

test('identical trims on a linked line distinguish supplied and transferred working directions', () => {
    withLinkedCurve(7, (curve) => {
        const domain = [0, 1]
        const normalized = capture(curve, domain, 1)
        const supplied = capture(curve, domain, 1, null, true)
        assert.notDeepEqual(normalized, supplied)
        for (const sample of supplied) {
            const expected = curve.direction.map((component, axis) => curve.origin[axis] + component * sample.parameter)
            assert.deepEqual(sample.point, expected)
        }
        assert.deepEqual(capture(curve, domain, 1), normalized)
    })
})

test('cylinder sampling transfers the source curve before reading a mutable trim, including tracing and publication', () => {
    withLinkedCurve(4, (owned) => {
        const surface = { type: 'cylinder', radius: 1, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
        for (const [curve, trace, publish] of [[structuredClone(owned), null, false], [structuredClone(owned), {}, false], [owned, null, true]]) {
            const expected = capture(curve, [0, 1], 1)
            const destination = {}
            const settings = {
                /**
                 * Publishes the retained source when requested, then edits its poles before supplying the trim.
                 * @returns {number[]} Working parameter bounds for this call.
                 */
                get workingCurveDomain() {
                    if (publish) {
                        StepMeshingScope.exposeGeometry()
                    }
                    curve.controlPoints[1][2] += 26
                    return [0, 1]
                }
            }
            CylinderEndpointPcurve.preparePcurve(curve, surface, [0, 1], settings, destination, trace)
            assert.deepEqual(destination.samples, expected)
            assert.notDeepEqual(capture(curve, [0, 1], 1), expected)
        }
        const failure = new Error('unavailable source poles')
        const unavailable = {
            ...owned,
            /**
             * Reports a failed source-geometry read before the caller's invalid trim is considered.
             * @returns {number[][]} Source poles when available.
             * @throws {Error} The input provider's original error.
             */
            get controlPoints() {
                throw failure
            }
        }
        assert.throws(() => CylinderEndpointPcurve.preparePcurve(unavailable, surface, [1, 1]), (error) => error === failure)
    })
})
