import { startsWithEvent } from '../helpers/diagnostic-output.mjs'
import { BsplineBoundaryIso } from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/boundary-iso.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../src/brep/surfaces/bspline/adaptors/working-surface.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import {
    BsplineSurfaceEvaluationContext,
    withBsplineSurfaceEvaluationContext
} from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const messages = []
const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr(line) {
        if (startsWithEvent(line, 'ISOPARAMETRIC_RESULT|')) messages.push(line)
    }
})

/**
 * Constructs a curved natural boundary sharing a collapsed upper end with the other U isos.
 * @returns {{surface: object, curve: object}} Independently owned support and source curve.
 */
function boundaryGeometry() {
    const surface = {
        type: 'bspline_surface',
        uDegree: 3,
        vDegree: 2,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [4, 4],
        vMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: 4 }, (_, u) =>
            Array.from({ length: 3 }, (_, v) =>
                v === 2
                    ? [3, 2, 1]
                    : [0.2 + u * 0.7 + v * 0.11, -0.3 + v * 0.8 + u * 0.09, u * u * 0.17 + v * v * 0.23 + u * v * 0.07]
            )
        )
    }
    return {
        surface,
        curve: {
            type: 'bspline_curve',
            degree: 2,
            domain: [0, 1],
            knots: [0, 1],
            multiplicities: [3, 3],
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: surface.controlPoints[0].map((point) => point.slice())
        }
    }
}

test('a private working net shares direct iso samples while each curve retains its reference endpoint choice', async (context) => {
    const reference = await referencePromise
    const { surface, curve } = boundaryGeometry()
    const expected = reference.TraceBSplineSurfaceNewton({
        curve, surface, point: curve.controlPoints[0], seedUv: [0, 0], precision: 1e-7, parameters: [0, 0.37, 1]
    })
    assert.equal(expected.success, true)
    const points = context.mock.method(BsplineCurve, 'evaluateParametricPosition')
    /**
     * Counts point evaluations on extracted isolines, excluding the independent source curve.
     * @returns {number} Calls on the four pole lattices.
     */
    const directCalls = () => points.mock.calls.filter(({ arguments: [target] }) => target.poles === target.controlPoints).length
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        StepGeometryScope.withScope(() => {
            const entity = { linkedArgs: retainLinkedStepArguments([]) }
            const owned = StepGeometryScope.resolveDescriptor('surface', entity, () => surface)
            const expectedUvs = [[0, 0], [0, 1]]
            const first = BsplineBoundaryIso.resolveIsoEndpoints(curve, owned, false)
            assert.deepEqual(first, expectedUvs)
            const visits = directCalls()
            assert.ok(visits > 0)
            first[0].fill(42)
            const reversed = { ...curve, controlPoints: curve.controlPoints.toReversed() }
            assert.deepEqual(BsplineBoundaryIso.resolveIsoEndpoints(reversed, owned, false), expectedUvs.toReversed())
            assert.equal(directCalls(), visits)
            const projected = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, owned, { modelPrecision: 1e-7 })
            assert.deepEqual(projected.controlPoints.map((point) => point.slice(0, 2)), expected.poles)

            points.mock.resetCalls()
            const scaled = resolveOrderedWorkingBsplineSurface(owned, 25.4)
            const scaledCurve = { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * 25.4)) }
            assert.deepEqual(BsplineBoundaryIso.resolveIsoEndpoints(scaledCurve, scaled, false), expectedUvs)
            assert.equal(directCalls(), visits)
            assert.deepEqual(BsplineBoundaryIso.resolveIsoEndpoints(curve, owned, true), expectedUvs)
            assert.equal(directCalls(), 2 * visits)
            StepMeshingScope.exposeGeometry()
            owned.controlPoints[0][0][0] -= 0.4
            const changed = BsplineBoundaryIso.resolveIsoEndpoints(curve, owned, false)
            assert.notDeepEqual(changed, expectedUvs)
            assert.deepEqual(changed, BsplineBoundaryIso.resolveIsoEndpoints(curve, structuredClone(owned), false))
        })
    )
})

test('the reference winning boundary retains both endpoint hits when a changed interior rejects the iso', async () => {
    const reference = await referencePromise
    const { curve, surface } = boundaryGeometry()
    const options = { modelPrecision: 1e-7 }
    for (const onBoundary of [true, false, true]) {
        curve.controlPoints[1] = onBoundary ? surface.controlPoints[0][1].slice() : [0.58, 0.6, 0.19]
        messages.length = 0
        const expected = reference.TraceBSplineSurfaceNewton({
            curve, surface, point: curve.controlPoints[0], seedUv: [0, 0], precision: options.modelPrecision, parameters: [0, 0.37, 1]
        })
        assert.equal(expected.success, true)
        assert.equal(expected.type, 'bspline_curve')
        assert.equal(expected.trace.edges[0].interpolationSamples.length, 23)
        assert.ok(messages.some((line) => line.includes('|isoParam=' + Number(onBoundary) + '|isoTypeU=1|p1OnIso=1|valueP1=0,0|p2OnIso=1|valueP2=0,1|')))
        const actual = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, options)
        assert.deepEqual(actual.controlPoints.map((point) => point.slice(0, 2)), expected.poles)
        let observations = 0
        let nested
        const traced = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, {
            ...options,
            onNewtonTrace() {
                if (observations++ === 0) nested = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, options)
            }
        })
        assert.ok(observations > 0)
        assert.deepEqual(traced, actual)
        assert.deepEqual(traced.endpointLineProjectionState, actual.endpointLineProjectionState)
        assert.deepEqual(nested, actual)
        nested.controlPoints[0][0] = 42
        assert.deepEqual(actual.controlPoints[0].slice(0, 2), expected.poles[0])
    }
})

test('reference endpoint equality precedes a conservative boundary-box rejection', () => {
    const { surface, curve } = boundaryGeometry()
    // All nonmatching boundary points lie outside the corresponding reference pole hull.
    // The diagnostic walk still exposes its original shape-analysis projection calls.
    const prototype = Object.getPrototypeOf(new BsplineSurfaceEvaluationContext().resolveSurface(surface))
    const read = prototype.getBoundaryIsoProjection
    let calls = 0
    prototype.getBoundaryIsoProjection = function (...args) {
        calls += 1
        return read.apply(this, args)
    }
    try {
        const run = (trace) => withBsplineSurfaceEvaluationContext(surface, () => BsplineBoundaryIso.resolveIsoEndpoints(curve, surface, trace))
        const fast = run(false)
        const fastCalls = calls
        calls = 0
        const traced = run(true)
        assert.deepEqual(fast, [[0, 0], [0, 1]])
        assert.deepEqual(traced, fast)
        assert.ok(fastCalls < calls)
    } finally {
        prototype.getBoundaryIsoProjection = read
    }
})
