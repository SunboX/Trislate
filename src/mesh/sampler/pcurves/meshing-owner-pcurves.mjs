import { CylinderWirePcurveContext } from '../cylinder/wire-pcurve-context.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { ValidatedCylinderFace } from '../cylinder/validated-cylinder-face.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { buildRetainedPcurveEvaluation } from './retained-pcurve-evaluation.mjs'
import { hasCallbackSetting } from '../sampling/callback-settings.mjs'

/** Records owner pcurves and resolves their split parameters. */
export class MeshingPcurveOwner {
    static #privateFaces = new WeakMap()

    /**
     * Marks face-owned wire occurrences when constructing the mesher's incidence map.
     * A custom mesh runner can retain and modify its job, so registration is limited
     * to the private synchronous STEP import and its read-only geometric support.
     * @param {object} surface Converted supporting surface.
     * @param {object[][]} bounds Per-face wire occurrence arrays shared by incident edges.
     * @param {object} [face] The face that owns the wire representations.
     * @returns {void}
     */
    static registerMeshingPcurveOwner(surface, bounds, face = null) {
        if (surface.type !== 'cylinder' && surface.type !== 'cone') {
            return
        }
        const lifetime = StepMeshingScope.capturePrivateStepGeometryInput(surface)
        if (lifetime) {
            MeshingPcurveOwner.#privateFaces.set(bounds, { lifetime, surface, validated: ValidatedCylinderFace.readFace(face, surface) })
        }
    }

    /**
     * Reads an owner's healed pcurve for pcurve deflection refinement.
     * The mesher looks up the pcurve once per owning occurrence. The
     * splitter closes over its private coefficients and returns only fresh parameters.
     * @param {object} owner Face-local edge incidence.
     * @param {number} edgeId Topological edge to discretize.
     * @param {object} settings Projection settings for this owning face.
     * @returns {((parameters: number[], curve: object, meshSettings: object, initialNodeCount: number) => number[])|null}
     *     Refines the original node prefix, or null when the edge has no usable pcurve.
     */
    static resolveMeshingOwnerPcurveSplitter(owner, edgeId, settings) {
        const record = MeshingPcurveOwner.#privateFaces.get(owner.faceBoundEdges)
        const lifetime =
            record &&
            record.surface === owner.surface &&
            StepMeshingScope.hasUnobservedMeshingInput() &&
            record.lifetime === StepMeshingScope.capturePrivateStepGeometryInput(owner.surface) &&
            !CylinderWirePcurveContext.isWireProjectionTracing() &&
            !hasCallbackSetting(settings)
                ? record.lifetime
                : null
        if (
            lifetime &&
            record.validated &&
            ValidatedCylinderFace.faceStillMatches(
                record.validated,
                owner.faceId,
                owner.faceSameSense,
                owner.faceBoundEdges,
                owner.faceBoundSameSenses,
                settings
            )
        ) {
            const entry = record.validated.edgesById.get(edgeId)
            if (!entry) {
                return null
            }
            return (entry.splitter ??= MeshingPcurveOwner.#createSplitter(entry.pcurve, record.validated.workingSurface, lifetime))
        }
        const generatedCone = owner.surface?.type === 'cone'
        const reusableProjection = generatedCone
            ? !ValidatedCylinderFace.hasIndependentProjection(settings) && !settings.debugNewton && !settings.coneSlantV
            : settings.workingCurveDomain == null
        const inputs =
            lifetime && reusableProjection ? MeshingPcurveOwner.#captureProjectionInputs(owner, settings, lifetime, generatedCone) : null
        if (
            inputs &&
            record.splitters?.has(edgeId) &&
            inputs.length === record.inputs.length &&
            inputs.every((value, index) => Object.is(value, record.inputs[index]))
        ) {
            return record.splitters.get(edgeId)
        }
        const face = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses[index] }))
        }
        // Mixed conical wires use the complete periodic wire shift correction traversal, including interpolated midpoints.
        const meshingRead = inputs && !generatedCone ? { allGeneratedChords: true } : null
        const context = CylinderWirePcurveContext.buildContext(face, owner.surface, settings, meshingRead)
        if (!context) {
            return null
        }
        if (inputs && (generatedCone || meshingRead?.allGeneratedChords)) {
            const splitters = new Map()
            // The incidence map carries the first occurrence for each face and edge.
            // A later occurrence of a seam has a separate translated representation.
            for (const { edge, pcurve } of context.entries) {
                // Edge discretization asks for the line and circle splitters. Release other edges' fitted
                // control polygons after periodic wire shift correction unless the caller explicitly requested that edge.
                if (generatedCone && edge.id !== edgeId && edge.curveType !== 'CIRCLE' && edge.curveType !== 'LINE') {
                    continue
                }
                if (!splitters.has(edge.id)) {
                    const rawLifetime = meshingRead?.allGeneratedChords || pcurve.type === 'line' ? lifetime : null
                    splitters.set(edge.id, MeshingPcurveOwner.#createSplitter(pcurve, context.workingSurface, rawLifetime))
                }
            }
            record.splitters = splitters
            record.inputs = inputs
            return splitters.get(edgeId) ?? null
        }
        const entry = context.entries.find((candidate) => candidate.edge.id === edgeId)
        // A supplied or mixed wire still yields a stateless 2D line for this
        // particular call. Its coefficient reads do not retain the entire wire.
        return MeshingPcurveOwner.#createSplitter(entry?.pcurve, context.workingSurface, entry?.pcurve?.type === 'line' ? lifetime : null)
    }

    /**
     * Collects the transfer inputs used by generated cone pcurves, analytic endpoint chords and
     * Periodic wire shift correction. Surface and curve coefficients belong to immutable
     * STEP descriptors. Occurrence order, vertices, senses and ranges can change
     * during topology repair, including changes to individual array entries.
     * @param {object} owner Face-local incidence.
     * @param {object} settings Face projection settings.
     * @param {object} lifetime Current private import.
     * @param {boolean} generatedCone Whether an unmodified cone projector owns the full endpoint continuation.
     * @returns {unknown[]|null} Ordered inputs, or null when a separate projection must run.
     */
    static #captureProjectionInputs(owner, settings, lifetime, generatedCone) {
        const inputs = [
            owner.faceId,
            owner.faceSameSense,
            settings.workingLengthScale ?? settings.lengthUnitScale,
            settings.modelPrecision,
            settings.repairPrecision
        ]
        // This projector starts with its own empty UV continuation. An explicit STEP vertex
        // parameter map, however, can override an untrimmed spline's 3D limits at any time.
        const parameterCache = settings.stepEdgeParameterCache
        if (parameterCache && (Object.getPrototypeOf(parameterCache) !== Map.prototype || Reflect.ownKeys(parameterCache).length)) {
            return null
        }
        let transferSettings
        for (const [index, edges] of owner.faceBoundEdges.entries()) {
            inputs.push(edges.length, owner.faceBoundSameSenses[index])
            for (const edge of edges) {
                // Supplied and replaced pcurves have separate coefficients and transfer history.
                if (
                    edge.pcurve ||
                    edge.composedCylinderPcurve ||
                    edge.transferredOwnerPcurve ||
                    !Number.isFinite(edge.id) ||
                    !Array.isArray(edge.start) ||
                    edge.start.length !== 3 ||
                    !Array.isArray(edge.end) ||
                    edge.end.length !== 3
                ) {
                    return null
                }
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                const supported = curve?.type === 'line' || curve?.type === 'circle' || (generatedCone && curve?.type === 'bspline_curve')
                if (!supported || StepMeshingScope.capturePrivateStepGeometryInput(curve) !== lifetime) {
                    return null
                }
                inputs.push(
                    edge,
                    edge.id,
                    curve,
                    edge.curveMatchesEdgeOrientation,
                    ...edge.start,
                    ...edge.end,
                    edge.workingParameterScale
                )
                // Topology repair can copy the 3D curve interval after projecting the 2D curve. Curve on a surface
                // still uses the original projection. Compare both bounds and the scale used to
                // convert the original line interval, even if the final edge range is unchanged.
                const projectionRange = edge.pcurveProjectionWorkingRange
                if (
                    projectionRange != null &&
                    (!Number.isFinite(edge.pcurveProjectionScale) || edge.pcurveProjectionScale <= 0)
                ) {
                    return null
                }
                inputs.push(edge.curveType, edge.pcurveProjectionScale)
                for (const range of [edge.workingParameterRange, edge.transferredParameterRange, projectionRange]) {
                    if (
                        range != null &&
                        (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || range[0] > range[1])
                    ) {
                        return null
                    }
                    inputs.push(range?.[0], range?.[1])
                }
                if (curve.type === 'bspline_curve' && !edge.transferredParameterRange) {
                    transferSettings ??= {
                        ...settings,
                        lengthUnitScale: Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
                    }
                    inputs.push(...CylinderWirePcurveContext.resolveCylinderOwnerDomain(edge, curve, transferSettings))
                }
            }
        }
        return inputs
    }

    /**
     * Builds a private read-only evaluation of the fully shifted pcurve.
     * @param {object|undefined} pcurve Shifted line or B-spline in the owning surface's UV coordinates.
     * @param {object} workingSurface Analytic support with its origin and radii in transfer units.
     * @param {object|null} [lifetime=null] Private import token permitting raw UV reads during tessellation.
     * @returns {((parameters: number[], curve: object, settings: object, initialNodeCount: number) => number[])|null}
     *     New parameter stations after this owner checks the original intervals, or null for an unsupported pcurve.
     */
    static #createSplitter(pcurve, workingSurface, lifetime = null) {
        const evaluation = buildRetainedPcurveEvaluation(pcurve)
        if (!evaluation) {
            return null
        }
        return (parameters, curve, settings, initialNodeCount) =>
            TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, workingSurface, settings, {
                evaluation: StepMeshingScope.isPrivateStepGeometryInputActive(lifetime, true)
                    ? MeshingPcurveOwner.#createPrivateSplitUvEvaluation(pcurve)
                    : evaluation,
                initialNodeCount
            })
    }

    /**
     * Reads numeric point evaluation coordinates for segment subdivision.
     * Its endpoint and midpoint surface queries use only U and V. Consecutive intervals share
     * a parameter, and no caller, pcurve adaptor, or trace hook receives this temporary point.
     * @param {object} pcurve Private stored line or generated degree-one endpoint spline.
     * @returns {{pcurve: object, evaluateParameters: (parameter: number) => number[]}} Raw pcurve evaluator for one split pass.
     */
    static #createPrivateSplitUvEvaluation(pcurve) {
        const evaluate = pcurve.type === 'line' ? StraightPcurve.evaluateSurfaceCurve : ProjectedPcurveEvaluation.evaluateParameters
        let lastParameter
        let lastUv = null
        return {
            pcurve,
            /**
             * Reads the exposed UV in the same working-to-document order as the complete evaluator.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} UV pair borrowed by the tessellator for this evaluation.
             */
            evaluateParameters(parameter) {
                if (lastUv && Object.is(parameter, lastParameter)) {
                    return lastUv
                }
                lastUv = evaluate(pcurve, parameter, false)
                lastParameter = parameter
                return lastUv
            }
        }
    }
}
