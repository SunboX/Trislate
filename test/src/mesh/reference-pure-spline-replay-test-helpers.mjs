import { TransferredEdgeRange } from '../../../src/brep/transfer/transferred-edge-parameter-range.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { PcurveRailSampling } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-sampling.mjs'
import assert from 'node:assert/strict'

import { ReadStepFile } from '../../../src/index.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../../../src/mesh/sampler/sampling/edge-endpoint-deflection.mjs'

/**
 * Captures retained UV triangulations during an ordinary public STEP import.
 *
 * Boundary vertices retain pcurve UVs that need not equal the inverse projection of their
 * topological 3D points. Observe the live mesher in its actual shared-edge and occurrence context
 * when comparing these coordinates with a reference full-shape triangulation trace.
 *
 * @param {Uint8Array} bytes STEP input bytes.
 * @param {number[]} faceIds Source faces whose replay states should be retained.
 * @param {object|null} [params=null] Public import parameters.
 * @returns {Promise<{result: object, replays: Map<number, object>}>} Import and selected live states.
 */
export async function capturePublicBsplineReplays(bytes, faceIds, params = null) {
    const previousFaceId = process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
    const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, '__rationalReplayDebugResult')
    const previousError = console.error
    const selected = new Set(faceIds)
    const replays = new Map()
    /** Records the requested live mesher state without modifying its inputs or result. */
    function captureReplay(replay) {
        if (selected.has(replay?.faceId)) replays.set(replay.faceId, replay)
    }
    try {
        process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = '*'
        Object.defineProperty(globalThis, '__rationalReplayDebugResult', { configurable: true, set: captureReplay })
        console.error = () => {}
        const result = await ReadStepFile(bytes, params)
        assert.equal(result.success, true)
        for (const faceId of selected) assert.ok(replays.has(faceId), `Missing public replay for face #${faceId}`)
        return { result, replays }
    } finally {
        if (previousFaceId === undefined) delete process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
        else process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = previousFaceId
        if (previousDescriptor) Object.defineProperty(globalThis, '__rationalReplayDebugResult', previousDescriptor)
        else delete globalThis.__rationalReplayDebugResult
        console.error = previousError
    }
}

/**
 * Captures the production rational B-spline replay without reconstructing its meshing rules.
 *
 * Tests compare these generated fields with reference trace data. No reference coordinates or expected
 * budgets enter the JavaScript sampler; the scoped diagnostic switch only records its live state.
 *
 * @param {object} face Face descriptor.
 * @param {object} surface Hosting B-spline surface, retained for caller symmetry.
 * @param {object} settings Root meshing settings.
 * @returns {object} Production boundary, seeds, and live triangulation snapshots.
 */
export function sampleReferencePureSplineReplay(face, surface, settings) {
    const previousFaceId = process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
    const previousDebug = globalThis.__rationalReplayDebugResult
    const previousError = console.error
    try {
        process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = String(face.id)
        globalThis.__rationalReplayDebugResult = null
        console.error = () => {}
        const sample = SurfaceSampler.sample(face, settings)
        const replay = globalThis.__rationalReplayDebugResult
        assert.equal(replay?.faceId, face.id, 'The production sampler must expose the requested rational replay')
        assert.ok(sample.indices.length > 0)
        assert.ok(replay.triangulation)
        return { ...replay, sample }
    } finally {
        if (previousFaceId === undefined) delete process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
        else process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = previousFaceId
        globalThis.__rationalReplayDebugResult = previousDebug
        console.error = previousError
    }
}

/**
 * Captures the production tangential sampler in its source-derived retained edge interval.
 * @param {number} faceId Owner identity retained for the diagnostic record.
 * @param {object} edge Source edge occurrence.
 * @param {object} surface Owner surface.
 * @param {object} settings Public meshing settings.
 * @returns {object} Adaptor kind the shared-edge sampler passes to the tangential walk and observed step estimates.
 */
export function captureProductionCurveSampling(faceId, edge, surface, settings) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const domain = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
        PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings),
        PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
    ]
    const evaluation = observeTangentialEvaluation(edge, curve, surface, settings)
    const sampledSettings = resolveEdgeEndpointDeflectionSettings(edge, curve, settings, domain)
    const stepEstimates = []
    TangentialDeflection.resolveBsplineParameters(curve, Math.min(...domain), Math.max(...domain), sampledSettings, {
        evaluation,
        onStepEstimate: (step) => stepEstimates.push(step)
    })
    assert.ok(stepEstimates.length, 'Production tangential step estimates')
    return {
        faceId,
        stepEstimates,
        hasCurveOnSurfaceDerivatives: typeof evaluation?.evaluateDerivativeState === 'function'
    }
}

/**
 * Samples one edge with its owner pcurve and records the evaluator handed to the tangential walk.
 * @param {object} edge Source edge occurrence.
 * @param {object} curve Source B-spline descriptor.
 * @param {object} surface Owner surface.
 * @param {object} settings Public meshing settings.
 * @returns {object|null} Face-local evaluation driving the shared chain, or null for the 3D curve.
 */
function observeTangentialEvaluation(edge, curve, surface, settings) {
    const resolveBsplineParameters = TangentialDeflection.resolveBsplineParameters
    const observed = []
    TangentialDeflection.resolveBsplineParameters = (...args) => {
        observed.push(args[4]?.evaluation ?? null)
        return resolveBsplineParameters.apply(TangentialDeflection, args)
    }
    try {
        const ownerEvaluation = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)
        PcurveRailSampling.sampleBsplineEdgeSamplesFromEvaluation(edge, curve, surface, settings, ownerEvaluation)
    } finally {
        TangentialDeflection.resolveBsplineParameters = resolveBsplineParameters
    }
    assert.equal(observed.length, 1, 'One tangential walk per sampled edge')
    return observed[0]
}
