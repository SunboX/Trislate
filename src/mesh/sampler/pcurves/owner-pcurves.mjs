import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { resolveSavedRepairPrecision, resolveFaceRepairSettings, orderMeshingPcurveOwners } from '../wires/shape-tolerances.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { CylinderWirePcurveContext } from '../cylinder/wire-pcurve-context.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { ValidatedCylinderFace } from '../cylinder/validated-face.mjs'
import { hasCallbackSetting, EdgeSamplingSettings, resolveEdgeEndpointDeflectionSettings } from '../sampling/edge-settings.mjs'
import { SphericalWirePcurves } from '../sphere/patches/wire-pcurves.mjs'
import { SphericalCircleOwnerCuts } from '../sphere/patches/boundaries/periodic-seams.mjs'
import { StoredPcurveOwner } from '../bspline/rails/rail-pcurves.mjs'
import { WorkingPoint, evaluateTransferredEllipsePoint } from '../geometry/working-point.mjs'
import { CircleSampleParameters, EllipseSampleParameters } from '../sampling/edge-sample-parameters.mjs'
import { CircularCurveParameters } from '../../../brep/curves/curve-projection.mjs'
import { SphericalCircleProjection } from '../sphere/patches/boundaries/circle-transfer.mjs'
import { AnalyticPcurveProjection } from './projected-analytic-curve-on-bspline-surface.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/wire-domain.mjs'
import { PeriodicReplacementRange } from '../periodic/seam-edge-sampling.mjs'

/**
 * Proves that the pcurve of a circular edge on a coaxial cylinder or cone cannot add stations to the edge.
 *
 * Pcurve construction represents such a circle by the straight UV chord between its projected endpoints,
 * or by no pcurve at all. The accepted chord follows the circle at 23 samples, so its angle advances
 * exactly as fast as the circle parameter. The midpoint test of an interval therefore measures the sagitta
 * r * (1 - cos(step / 2)). If it stays below the permitted deflection for the widest interval, neither the
 * pcurve nor the lifted midpoints have to be evaluated.
 */
export class CoaxialCircleStations {
    // Largest distance between the frames and between the radii, relative to the circle radius. The
    // projected angles of the circle then differ from its parameters by a constant and this error.
    static #RELATIVE_POSITION = 1e-9
    // The projection moves an angle by at most 1e-9 onto a period bound. Together with the position error
    // of both chord ends, no interval can be wider than its parameter step plus this angle.
    static #ANGLE_ERROR = 1e-8
    // The rest of the deflection covers the rounding of the evaluated surface points, which is below
    // 5e-15 of their coordinates. Coordinates beyond this multiple of the deflection leave no room for it.
    static #PERMITTED_FRACTION = 0.999999
    static #COORDINATE_RANGE = 1e8
    // A chord with additional whole turns departs from the circle by at least 0.28 r at its second sample.
    // Pcurve construction rejects it unless the radius is as small as a few precisions.
    static #SMALLEST_RADIUS = 8
    static #LINEAR_TOLERANCE = 1e-7

    /**
     * Tests whether an owner's pass over the current stations of a circular edge would leave them unchanged.
     * @param {{edge: object, surface: object, representationPrecision?: number}} owner Face-local incidence of the edge.
     * @param {object} circle Curve descriptor of the edge in document units.
     * @param {number} step Widest interval between two consecutive stations, in radians.
     * @param {object} settings Edge meshing settings with the transfer scale and the repair precisions.
     * @param {number} deflection Edge deflection before its halving, in working units.
     * @returns {boolean} True only when no interval can be split. False leaves the question open.
     */
    static areSufficient(owner, circle, step, settings, deflection) {
        const { edge, surface } = owner
        if (surface.type !== 'cylinder' && surface.type !== 'cone') {
            return false
        }
        // Supplied and replaced pcurves have coefficients of their own.
        if (edge.pcurve || edge.transferredOwnerPcurve || edge.composedCylinderPcurve || edge.pcurveProjectionWorkingRange) {
            return false
        }
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
        const radius = circle.radius * scale
        // The midpoint test clamps the halved deflection to the linear tolerance.
        const limit = Math.max((Number(deflection) || 0) * 0.5, CoaxialCircleStations.#LINEAR_TOLERANCE)
        const angle = (step + CoaxialCircleStations.#ANGLE_ERROR) * 0.5
        const square = angle * angle
        // The alternating cosine series ends with a positive term, which makes this an upper bound of 1 - cos(angle).
        const versine = square * (0.5 - (square * (1 - square / 30)) / 24)
        if (!(angle < Math.PI && radius * versine <= CoaxialCircleStations.#PERMITTED_FRACTION * limit)) {
            return false
        }
        const precision = Math.max(resolveSavedRepairPrecision(owner, settings), CoaxialCircleStations.#LINEAR_TOLERANCE)
        return (
            radius > CoaxialCircleStations.#SMALLEST_RADIUS * precision &&
            CoaxialCircleStations.#isCoaxial(circle, surface, (CoaxialCircleStations.#COORDINATE_RANGE * limit) / scale) &&
            AnalyticGeometry.describeCurve(edge.curve) === circle
        )
    }

    /**
     * Tests whether a circle is a parallel of a cylinder or cone.
     * @param {object} circle Circle descriptor.
     * @param {object} surface Cylinder or cone descriptor in the same units.
     * @param {number} range Largest permitted coordinate and length.
     * @returns {boolean} Whether axis, center and radius agree and all lengths lie within the range.
     */
    static #isCoaxial(circle, surface, range) {
        const axis = surface.zAxis
        const normal = circle.zAxis
        const origin = surface.origin
        const center = circle.origin
        const tolerance = CoaxialCircleStations.#RELATIVE_POSITION
        const tiltX = axis[1] * normal[2] - axis[2] * normal[1]
        const tiltY = axis[2] * normal[0] - axis[0] * normal[2]
        const tiltZ = axis[0] * normal[1] - axis[1] * normal[0]
        if (!(tiltX * tiltX + tiltY * tiltY + tiltZ * tiltZ <= tolerance * tolerance)) {
            return false
        }
        const x = center[0] - origin[0]
        const y = center[1] - origin[1]
        const z = center[2] - origin[2]
        const height = x * axis[0] + y * axis[1] + z * axis[2]
        const offsetX = x - height * axis[0]
        const offsetY = y - height * axis[1]
        const offsetZ = z - height * axis[2]
        const permitted = tolerance * circle.radius
        if (!(offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ <= permitted * permitted)) {
            return false
        }
        // Beyond the apex the signed radius of a cone is negative and the parallel starts half a turn later.
        const radius = surface.type === 'cone' ? Math.abs(surface.radius + height * Trigonometry.tan(surface.semiAngle)) : surface.radius
        return (
            Math.abs(radius - circle.radius) <= permitted &&
            Math.abs(origin[0]) + Math.abs(origin[1]) + Math.abs(origin[2]) + Math.abs(height) + circle.radius <= range
        )
    }
}

/**
 * Exposes the stored adaptor and raw curve evaluations used by tessellation.
 * Curve tessellation uses cached coefficients. Segment refinement evaluates the stored pcurve directly.
 * @param {object} pcurve Retained line or B-spline pcurve after shape healing.
 * @returns {object|null} Pcurve evaluation contract, or null for an unsupported representation.
 */
export function buildRetainedPcurveEvaluation(pcurve) {
    if (pcurve?.type === 'line') {
        return {
            pcurve,
            /**
             * Evaluates UV.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv: (parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter),
            /**
             * Evaluates UV.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} UV.
             */
            evaluateParameters: (parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
        }
    }
    if (pcurve?.type !== 'bspline_curve') {
        return null
    }
    return {
        pcurve,
        /**
         * Evaluates UV.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv: (parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter),
        /**
         * Evaluates UV.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} UV.
         */
        evaluateParameters: (parameter) => ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
    }
}

/** Records owner pcurves and resolves their split parameters. */
export class MeshingPcurveOwner {
    /** @type {WeakMap<object[][], import('./types.mjs').MeshingPcurveFace>} */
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
            const validated = ValidatedCylinderFace.readFace(face, surface) ?? null
            MeshingPcurveOwner.#privateFaces.set(bounds, { lifetime, surface, validated, inputs: null, splitters: null })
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
            !PcurveCache.isProjectionTracing() &&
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
        const ordinaryProjection =
            !ValidatedCylinderFace.hasIndependentProjection(settings) && !settings.debugNewton && !settings.coneSlantV
        const reusableProjection = generatedCone ? ordinaryProjection : settings.workingCurveDomain == null
        const inputs =
            lifetime && reusableProjection ? MeshingPcurveOwner.#captureProjectionInputs(owner, settings, record, ordinaryProjection) : null
        if (
            inputs &&
            (inputs === record.inputs ||
                (inputs.values.length === record.inputs?.values.length &&
                    inputs.values.every((value, index) => Object.is(value, record.inputs.values[index])))) &&
            // A wire with an unsupported curve has no pcurve for any of its edges.
            (!record.splitters || record.splitters.has(edgeId))
        ) {
            record.inputs = inputs
            return record.splitters?.get(edgeId) ?? null
        }
        const face = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses[index] }))
        }
        // Conical wires and wires with a spline edge or a supplied pcurve use the complete
        // periodic wire shift correction traversal, including interpolated midpoints.
        const meshingRead = inputs?.generatedChords && !generatedCone ? { allGeneratedChords: true } : null
        const context = CylinderWirePcurveContext.buildContext(face, owner.surface, settings, meshingRead)
        if (inputs) {
            record.inputs = inputs
            const allGeneratedChords = meshingRead?.allGeneratedChords === true
            record.splitters = context && MeshingPcurveOwner.#createSplitters(context, edgeId, lifetime, allGeneratedChords)
            return record.splitters?.get(edgeId) ?? null
        }
        if (!context) {
            return null
        }
        const entry = context.entries.find((candidate) => candidate.edge.id === edgeId)
        // A replaced or unsupported wire still yields a stateless 2D line for this
        // particular call. Its coefficient reads do not retain the entire wire.
        return MeshingPcurveOwner.#createSplitter(entry?.pcurve, context.workingSurface, entry?.pcurve?.type === 'line' ? lifetime : null)
    }

    /**
     * Collects the transfer inputs used by generated pcurves, supplied pcurves, analytic endpoint chords and
     * Periodic wire shift correction. Surface and curve coefficients belong to immutable
     * STEP descriptors. Occurrence order, vertices, senses and ranges can change
     * during topology repair, including changes to individual array entries.
     *
     * A supplied pcurve is an entity of the file, and a composed pcurve is a finished record of the patch that owns the edge.
     * Topology repair replaces both but never edits them, so their identity, the angle unit and the inputs of the 3D curve
     * describe the retained representation.
     * @param {object} owner Face-local incidence.
     * @param {object} settings Face projection settings.
     * @param {object} record Retained projection of the face, with the current private import as `lifetime` and the `inputs` of its last
     *     projection. Only read here.
     * @param {boolean} ordinaryProjection Whether an unmodified projector owns the full endpoint continuation. Every curve
     *     except a line or circle needs that, because its projection reads the endpoints of the preceding curve.
     * @returns {import('./types.mjs').ProjectionInputs|null} Ordered inputs, or null when a separate projection must run. The inputs of
     *     the last projection are returned themselves when nothing can have changed.
     */
    static #captureProjectionInputs(owner, settings, record, ordinaryProjection) {
        const lifetime = record.lifetime
        let generatedChords = true
        const values = [
            owner.faceId,
            owner.faceSameSense,
            settings.workingLengthScale ?? settings.lengthUnitScale,
            settings.modelPrecision,
            settings.repairPrecision,
            settings.computedPlaneAngleUnitScale
        ]
        // This projector starts with its own empty UV continuation. An explicit STEP vertex
        // parameter map, however, can override an untrimmed spline's 3D limits at any time.
        const parameterCache = settings.stepEdgeParameterCache
        if (parameterCache && (Object.getPrototypeOf(parameterCache) !== Map.prototype || Reflect.ownKeys(parameterCache).length)) {
            return null
        }
        const isFinal = !parameterCache && StepMeshingScope.hasCompleteTopology()
        if (
            isFinal &&
            record.inputs?.isFinal &&
            record.inputs.ordinaryProjection === ordinaryProjection &&
            values.every((value, index) => Object.is(value, record.inputs.values[index]))
        ) {
            // Only the settings can differ from the last request. The edges stay as they are once the topology is complete.
            return record.inputs
        }
        let transferSettings
        for (const [index, edges] of owner.faceBoundEdges.entries()) {
            values.push(edges.length, owner.faceBoundSameSenses[index])
            for (const edge of edges) {
                // A pcurve transferred from another owner has separate coefficients and transfer history.
                if (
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
                const analytic = curve?.type === 'line' || curve?.type === 'circle'
                // The seam between two patches of a cylinder has a generated curve without a STEP descriptor. The patch
                // publishes it together with its pcurve.
                const owned =
                    StepMeshingScope.capturePrivateStepGeometryInput(curve) === lifetime ||
                    (curve && edge.composedCylinderPcurve?.sourceCurve === edge.curve)
                if (!owned || (!analytic && !ordinaryProjection)) {
                    return null
                }
                generatedChords &&= analytic && !edge.pcurve && !edge.composedCylinderPcurve
                values.push(
                    edge,
                    edge.id,
                    curve,
                    edge.pcurve,
                    edge.pcurve?.curve,
                    edge.composedCylinderPcurve,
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
                values.push(edge.curveType, edge.pcurveProjectionScale)
                for (const range of [edge.workingParameterRange, edge.transferredParameterRange, projectionRange]) {
                    if (
                        range != null &&
                        (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || range[0] > range[1])
                    ) {
                        return null
                    }
                    values.push(range?.[0], range?.[1])
                }
                if (curve.type === 'bspline_curve' && !edge.transferredParameterRange) {
                    transferSettings ??= {
                        ...settings,
                        lengthUnitScale: Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
                    }
                    values.push(...CylinderWirePcurveContext.resolveCylinderOwnerDomain(edge, curve, transferSettings))
                }
            }
        }
        return { values, generatedChords, ordinaryProjection, isFinal }
    }

    /**
     * Creates the splitters of an unchanged wire for all edges that the mesher can request.
     * @param {{entries: {edge: object, pcurve: object, workingCurve: object}[], workingSurface: object}} context Shifted pcurves of the complete face.
     * @param {number} edgeId Requested edge, which is included for every curve type.
     * @param {object} lifetime Current private import.
     * @param {boolean} allGeneratedChords Whether every pcurve is an endpoint chord whose UV can be read without provenance.
     * @returns {Map<number, ((parameters: number[], curve: object, settings: object, initialNodeCount: number) => number[])|null>}
     *     Splitter by edge id, or null for an edge whose pcurve cannot be evaluated.
     */
    static #createSplitters(context, edgeId, lifetime, allGeneratedChords) {
        const splitters = new Map()
        // The incidence map carries the first occurrence for each face and edge.
        // A later occurrence of a seam has a separate translated representation.
        for (const { edge, pcurve, workingCurve } of context.entries) {
            // Edge discretization asks for the line and circle splitters. Release other edges' fitted
            // control polygons after periodic wire shift correction unless the caller explicitly requested that edge.
            if (splitters.has(edge.id) || (edge.id !== edgeId && workingCurve.type !== 'line' && workingCurve.type !== 'circle')) {
                continue
            }
            const rawLifetime = allGeneratedChords || pcurve.type === 'line' ? lifetime : null
            splitters.set(edge.id, MeshingPcurveOwner.#createSplitter(pcurve, context.workingSurface, rawLifetime))
        }
        return splitters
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

/** Refines circular edge samples at the seams of their owner surfaces. */
export class CircularOwnerSplits {
    /**
     * Retains circular edge splits introduced by owning projected pcurves.
     *
     * Pcurve deflection refinement visits every nonplanar owner after the initial
     * Curve sampling circular walk. Spherical and B-spline generated pcurves can require additional splits
     * even when another owner's pcurve passes, so the refined 3D chain is shared by all faces.
     *
     * @param {object} edge Oriented circular edge.
     * @param {object} settings Meshing settings with owner surfaces.
     * @param {number[][]} points Initial circular edge samples in edge order.
     * @param {object|null} [pcurve=null] Curve that the only face on the edge keeps for this part of it, if it lies on a spline surface.
     * @returns {number[][]} Samples including the owner-induced parameter midpoints.
     */
    static refineCircularEdgeSamplesByOwnerSurfaces(edge, settings, points, pcurve = null) {
        // Replacement children and mesh repair polygons reached this caller after
        // Edge discretization; their independent owner passes have already run.
        if (points.computedSplitSampleChains) {
            return points
        }
        const splitOwners = CircularOwnerSplits.#circularPcurveOwners(edge, settings)
        const circle = AnalyticGeometry.describeCurve(edge?.curve)
        if (circle?.type !== 'circle' || points.length < 2 || splitOwners.length === 0) {
            return points
        }

        const firstParameter = CircleSampleParameters.getRetainedParameter(points[0], circle)
            ?? CircularCurveParameters.projectPointParameter(circle, points[0])
        const nextParameter = CircleSampleParameters.getRetainedParameter(points[1], circle)
            ?? CircularCurveParameters.projectPointParameter(circle, points[1])
        const firstStep = nextParameter - firstParameter
        const localStep = firstStep - Math.round(firstStep / (Math.PI * 2)) * Math.PI * 2
        const reversed = localStep < 0
        // The vertex of a closed circle stands for both ends of the turn. A polygon starts at the end from which it goes on.
        const { startParameter, endParameter } = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
        const origin = reversed ? Math.max(startParameter, endParameter) : Math.min(startParameter, endParameter)
        let previousParameter = null
        const parameters = points.map((point) => {
            let parameter = CircleSampleParameters.getRetainedParameter(point, circle) ?? CircularCurveParameters.projectPointParameter(circle, point)
            if (!Number.isFinite(parameter)) {
                return NaN
            }
            if (previousParameter === null) {
                parameter += Math.PI * 2 * Math.round((origin - parameter) / (Math.PI * 2))
            } else {
                while (reversed && parameter > previousParameter) {
                    parameter -= Math.PI * 2
                }
                while (!reversed && parameter < previousParameter) {
                    parameter += Math.PI * 2
                }
            }
            previousParameter = parameter
            return parameter
        })
        if (parameters.some((parameter) => !Number.isFinite(parameter))) {
            return points
        }
        const omitsClosingPoint = PlanarGeometry.pointsEqual(edge.start, edge.end) && !PlanarGeometry.pointsEqual(points[0], points.at(-1))
        if (omitsClosingPoint) {
            parameters.push(parameters[0] + (reversed ? -1 : 1) * Math.PI * 2)
        }
        const refined = CircularOwnerSplits.#splitCircularOwnerParameters(edge, circle, settings, parameters, splitOwners, { pcurve })
        if (refined.length === parameters.length) {
            return points
        }

        const retainedPoints = new Map(points.map((point, index) => [parameters[index], point]))
        return (omitsClosingPoint ? refined.slice(0, -1) : refined).map(
            (parameter) => retainedPoints.get(parameter)
                ?? CircleSampleParameters.retainParameter(AnalyticGeometry.evaluateCirclePoint(circle, parameter), circle, parameter)
        )
    }

    /**
     * Applies edge discretization to each physical replacement before publishing its shared polygon.
     * Child parameters increase along the 3D curve even when its occurrence reverses the combined polygon.
     * @param {object} edge Source edge occurrence.
     * @param {object} circle Supporting 3D curve.
     * @param {object} settings Meshing parameters and ordered incidence.
     * @param {object[][]} children Initial curve sampling chains in their copied 3D curve domains.
     * @returns {object[][]} Physical polygons after every owning pcurve has refined its original node prefix.
     */
    static refinePhysicalCirclePolygons(edge, circle, settings, children) {
        const owners = CircularOwnerSplits.#circularPcurveOwners(edge, settings)
        if (!owners.length) {
            return children
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
        const piecesByOwner = new Map()
        for (const owner of owners) {
            if (owner.surface.type === 'sphere') {
                const pieces = SphericalCircleOwnerCuts.resolveOwnerPieces(owner, edge.id, settings)
                if (pieces.length) {
                    piecesByOwner.set(owner, pieces)
                }
            }
        }
        return children.map((chain) => {
            const parameters = chain.map((sample) => sample.parameter)
            const ends = [parameters[0], parameters.at(-1)]
            const childSettings = resolveEdgeEndpointDeflectionSettings(
                { start: chain[0].position, end: chain.at(-1).position },
                circle,
                settings,
                ends
            )
            const updated = CircularOwnerSplits.#splitCircularOwnerParameters(edge, circle, childSettings, parameters, owners, {
                nodeCount: parameters.length,
                piecesByOwner
            })
            if (updated.length === parameters.length) {
                return chain
            }
            const kept = new Map(parameters.map((parameter, index) => [parameter, chain[index]]))
            return updated.map((parameter) => {
                const existing = kept.get(parameter)
                if (existing) {
                    return existing
                }
                const position = WorkingPoint.retain(
                    AnalyticGeometry.evaluateCirclePoint(circle, parameter),
                    AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter),
                    scale
                )
                return { parameter, position: CircleSampleParameters.retainParameter(position, circle, parameter) }
            })
        })
    }

    /**
     * Refines the curve sampling parameter sequence of a shared circular trim on a sphere.
     * The current face already projected its wire in transfer order, including pole endpoint repairs.
     * @param {object} edge Circular topological edge occurrence on the sphere.
     * @param {object} circle Transferred circular geometry.
     * @param {object} surface Current sphere.
     * @param {object} settings Meshing and projection settings.
     * @param {number[]} parameters Original curve sampling curve parameters in edge orientation.
     * @param {Function|null} evaluateUv Current face's stored pcurve evaluator.
     * @returns {number[]|null} Shared parameters, or null for a single owner.
     */
    static refineSharedSphericalCircleParameters(edge, circle, surface, settings, parameters, evaluateUv) {
        const owners = CircularOwnerSplits.#circularPcurveOwners(edge, settings)
        if (owners.length < 2) {
            return null
        }
        // Curve tessellator reads the pcurves attached to this located edge.
        // An incidence table from another placement can retain the same STEP identifiers.
        const owner = owners.find((entry) => entry.edge === edge && entry.surface === surface) ?? owners.find((entry) => {
            if (!StoredPcurveOwner.surfacesMatchExactly(entry.surface, surface)) {
                return false
            }
            /**
             * An independent topology copy preserves the oriented endpoints of this located edge.
             * @param {unknown} member Member used by the operation.
             * @returns {boolean} Whether the operation succeeds.
             */
            const matches = (member) => member === edge || StoredPcurveOwner.orientedEdgeOccurrencesMatch(member, edge)
            return matches(entry.edge) || entry.faceBoundEdges?.some((bound) => bound.some(matches))
        })
        if (!owner) {
            return null
        }
        return CircularOwnerSplits.#splitCircularOwnerParameters(edge, circle, settings, parameters, owners, {
            nodeCount: parameters.length,
            sphere: { owner, evaluateUv }
        })
    }

    /**
     * Applies segment subdivision on the stored 2D curve and transferred surface.
     * Spherical UVs are angles. The sphere origin, radius and edge budget already use working units.
     * @param {number[]} parameters Current physical edge stations.
     * @param {object} circle Supporting circle.
     * @param {object} surface Owning spherical support in document coordinates.
     * @param {object} settings Unhalved edge budget and transfer scale.
     * @param {Function} evaluator Stored pcurve with raw point evaluation and adaptor evaluation.
     * @param {number} initialNodeCount Original curve sampling node count before any owner's refinement.
     * @param {Function} [onSegmentEvaluation] Receives the exact split predicates in working units.
     * @returns {number[]} Stations after evaluating this owner.
     */
    static splitSphericalOwnerCircleParameters(
        parameters, circle, surface, settings, evaluator, initialNodeCount, onSegmentEvaluation
    ) {
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = scale === 1
            ? surface
            : { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const ownsWorkingDeflection =
            Number.isFinite(settings.workingLinearDeflection) && settings.workingDeflectionSource === settings.linearDeflection
        const deflection = ownsWorkingDeflection ? settings.workingLinearDeflection : settings.linearDeflection * scale
        const workingSettings = TangentialDeflection.workingSplitSettings(settings, scale, deflection)
        return TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, circle, workingSurface, workingSettings, {
            evaluation: { pcurve: evaluator.surfacePcurve, evaluateParameters: evaluator.evaluateRaw, evaluateUv: evaluator },
            initialNodeCount,
            onSegmentEvaluation
        })
    }

    /**
     * Selects supported nonplanar pcurves in reverse order of surface type.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
     * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #circularPcurveOwners(edge, settings) {
        const owners = settings?.edgeOwnerSamplingInputs?.get(edge?.id) ?? []
        return orderMeshingPcurveOwners(
            owners.filter((owner) => ['sphere', 'bspline_surface', 'cylinder', 'cone'].includes(owner.surface?.type))
        )
    }

    /**
     * Measures the widest interval of a monotonic station list.
     * @param {number[]} parameters Curve parameters in traversal order.
     * @returns {number} Largest distance between consecutive parameters, or NaN when one is not a number.
     */
    static #widestInterval(parameters) {
        let widest = 0
        for (let index = 1; index < parameters.length; index += 1) {
            widest = Math.max(widest, Math.abs(parameters[index] - parameters[index - 1]))
        }
        return widest
    }

    /**
     * Finds the whole turns between the stations of a part and the curve that an owner keeps for the edge.
     * Topology repair stores a part behind the closing point of the circle in the natural turn of the circle, and the part of an edge can
     * keep the curve of the whole edge.
     * @param {object} circle Circle below the edge.
     * @param {number[]} parameters Stations of the part.
     * @param {number[]} domain Parameters between which the curve of the owner runs.
     * @returns {number} Distance to the same places on this curve.
     */
    static #measureOwnerTurns(circle, parameters, domain) {
        return PeriodicReplacementRange.measureTurns(circle, 0.5 * (parameters[0] + parameters.at(-1)), domain)
    }

    /**
     * Divides stations that lie some whole turns beside the curve of an owner.
     * @param {number[]} parameters Stations of the edge or of one of its parts.
     * @param {number} turns Distance to the same places on the curve of the owner.
     * @param {(placed: number[]) => number[]} divide Adds the stations that the owner needs on its curve.
     * @returns {number[]} The given stations and the new ones between them.
     */
    static #divideInTurn(parameters, turns, divide) {
        if (turns === 0) {
            return divide(parameters)
        }
        const places = new Map(parameters.map((parameter) => [parameter + turns, parameter]))
        return divide([...places.keys()]).map((parameter) => places.get(parameter) ?? parameter - turns)
    }

    /**
     * Projects the whole edge of an owner onto its spline surface.
     * @param {{edge: object, surface: object}} owner Face on the edge.
     * @param {object} settings Meshing settings of this face.
     * @returns {object|undefined} Curve in the parameters of the surface, if there is one.
     */
    static #projectOntoSpline({ edge, surface }, settings) {
        const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
            edge,
            surface,
            settings,
            [edge.start, edge.end],
            {
                endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
                reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
            }
        )
        return samples[0]?.pcurve
    }

    /**
     * Applies each owner's segment subdivision pass to the evolving edge discretization.
     * @param {object} edge Edge occurrence, or a part of one, with its physical `id`.
     * @param {object} circle Supporting circle in document coordinates.
     * @param {object} settings Meshing settings with the deflection of the edge and the transfer scale.
     * @param {number[]} parameters Stations of the 3D curve in either direction.
     * @param {object[]} splitOwners Faces whose curves can need further stations, in the order in which mesh generation visits them.
     * @param {object} [known={}] What the caller already knows about the edge.
     * @param {number} [known.nodeCount] Number of stations before any owner added one. By default, it follows from the arc.
     * @param {{owner: object, evaluateUv: Function}} [known.sphere] Ball that has already projected this part itself.
     * @param {Map<object, object[]>} [known.piecesByOwner] Parts of the circle on the balls that divide it.
     * @param {object|null} [known.pcurve] Curve that the only face on the edge keeps for this part of it.
     * @returns {number[]} The given stations and those that the owners need between them.
     */
    static #splitCircularOwnerParameters(edge, circle, settings, parameters, splitOwners, known = {}) {
        const { nodeCount, sphere, piecesByOwner } = known
        // Some callers already supply meshing's halved precise curve deflection. The shared
        // split helper expects the edge deflection and halves it once itself.
        const splitSettings = EdgeSamplingSettings.usesPreciseCurveMeshingSettings(settings)
            ? { ...settings, linearDeflection: settings.linearDeflection * 2 }
            : settings
        let refined = parameters.slice()
        const scale = Number(settings.lengthUnitScale) || 1
        const deflection = Number(splitSettings.workingDeflectionSource) === Number(splitSettings.linearDeflection)
            ? splitSettings.workingLinearDeflection : splitSettings.linearDeflection * scale
        // Added stations only divide an interval, so the widest original interval decides for every later owner.
        const step = CircularOwnerSplits.#widestInterval(parameters)
        const walkedOwners = splitOwners.filter((owner) => !CoaxialCircleStations.areSufficient(owner, circle, step, settings, deflection))
        if (walkedOwners.length === 0) {
            return refined
        }
        // The 3D curve is sampled before any owning pcurve. Later owners
        // retain its node-count prefix even when a preceding B-spline owner added nodes.
        const initialNodeCount =
            nodeCount ??
            CircularRailSampling.resolveCurveLevelCircleSegmentCount(
                circle.radius,
                Math.abs(parameters.at(-1) - parameters[0]),
                splitSettings
            ) + 1
        const lowParameter = Math.min(parameters[0], parameters.at(-1))
        const highParameter = Math.max(parameters[0], parameters.at(-1))
        for (const owner of walkedOwners) {
            const ownerSettings = resolveFaceRepairSettings(owner, settings)
            let turns = 0
            let evaluation
            if (owner.surface.type === 'bspline_surface') {
                const pcurve = known.pcurve ?? CircularOwnerSplits.#projectOntoSpline(owner, ownerSettings)
                evaluation = buildRetainedPcurveEvaluation(pcurve)
                turns = evaluation ? CircularOwnerSplits.#measureOwnerTurns(circle, parameters, pcurve.domain) : 0
            } else if (['cylinder', 'cone'].includes(owner.surface.type)) {
                const split = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, edge.id, ownerSettings)
                if (!split) {
                    continue
                }
                const workingSettings = TangentialDeflection.workingSplitSettings(splitSettings, scale, deflection)
                // Segment refinement evaluates only the stored 2D curve on the working surface.
                // Its angular parameters do not require a separate scaled 3D curve.
                const { startParameter, endParameter } = CircularRailSampling.resolveTransferredEdgeRange(owner.edge, circle, ownerSettings)
                turns = CircularOwnerSplits.#measureOwnerTurns(circle, parameters, [startParameter, endParameter])
                refined = CircularOwnerSplits.#divideInTurn(refined, turns, (stations) =>
                    split(stations, circle, workingSettings, initialNodeCount)
                )
                continue
            } else {
                let evaluator
                if (piecesByOwner?.has(owner)) {
                    // Both ranges come from the same cuts, but a rounding error can separate them.
                    const child = piecesByOwner
                        .get(owner)
                        .find(({ domain }) => domain[0] - 1e-9 <= lowParameter && highParameter <= domain[1] + 1e-9)
                    evaluator = child?.evaluator
                } else if (owner === sphere?.owner) {
                    evaluator = sphere.evaluateUv
                } else {
                    evaluator = SphericalWirePcurves.resolveWireOwnerPcurve(owner, ownerSettings)
                    if (evaluator) {
                        turns = CircularOwnerSplits.#measureOwnerTurns(circle, parameters, evaluator.surfacePcurve.domain)
                    } else {
                        // This projection is made for the given stations.
                        const projectionSettings = sphere && ownerSettings.sphericalProjectionContext
                            ? { ...ownerSettings, sphericalProjectionContext: null } : ownerSettings
                        evaluator = SphericalCircleProjection.buildProjectedCircleUvEvaluator(
                            circle, owner.surface, lowParameter, highParameter, projectionSettings
                        )
                    }
                }
                if (evaluator) {
                    refined = CircularOwnerSplits.#divideInTurn(refined, turns, (stations) =>
                        CircularOwnerSplits.splitSphericalOwnerCircleParameters(
                            stations,
                            circle,
                            owner.surface,
                            splitSettings,
                            evaluator,
                            initialNodeCount
                        )
                    )
                }
                continue
            }
            if (evaluation) {
                refined = CircularOwnerSplits.#divideInTurn(refined, turns, (stations) =>
                    TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(stations, circle, owner.surface, splitSettings, {
                        evaluation,
                        initialNodeCount
                    })
                )
            }
        }
        return refined
    }
}

/**
 * Joins the parts into which the seams of closed surfaces divide an ellipse.
 * @param {object} edge Whole edge.
 * @param {{position: number[], parameter: number}[][]} chains Points of each part along the curve. Every part names its interval on the
 *     whole edge as `sourceDomain`.
 * @returns {number[][]} Points in the direction of the edge, without the repeated end of a closed edge. The list also carries the parts.
 */
export function joinEllipseParts(edge, chains) {
    const points = chains.flatMap((chain, index) => (index === 0 ? chain : chain.slice(1)).map(({ position }) => position))
    if (edge.startVertexId != null && edge.startVertexId === edge.endVertexId) {
        points.pop()
    }
    Object.defineProperty(points, 'computedSplitSampleChains', { value: chains })
    return edge.curveMatchesEdgeOrientation === false ? points.reverse() : points
}

/**
 * Refines the shared ellipse polygon through every supported retained owner pcurve.
 * Pcurve deflection refinement runs after curve sampling for all curve types;
 * an ellipse's accurate 3D polygon alone does not bound the surface at UV midpoints.
 * A seam divides the ellipse into parts. Each of them is refined between its own ends.
 * @param {object} edge Oriented topological ellipse.
 * @param {object} settings Edge budget and all incident face occurrences.
 * @param {number[][]} points Initial curve sampling polygon in edge orientation, with its parts when a seam divides the edge.
 * @returns {number[][]} Shared polygon including surface-driven insertions.
 */
export function refineEllipseEdgeSamplesByOwnerSurfaces(edge, settings, points) {
    const ellipse = AnalyticGeometry.describeCurve(edge?.curve)
    if (ellipse?.type !== 'ellipse' || points.length < 2) {
        return points
    }
    const owners = orderMeshingPcurveOwners(
        (settings?.edgeOwnerSamplingInputs?.get(edge.id) ?? []).filter((owner) => owner.surface?.type === 'bspline_surface')
    )
    if (owners.length === 0) {
        return points
    }
    const chains = points.computedSplitSampleChains
    let parameters = points.map((point) => EllipseSampleParameters.getRetainedParameter(point, ellipse))
    if (parameters.some((parameter) => !Number.isFinite(parameter))) {
        return points
    }
    // Loop sampling omits a closed edge's terminal vertex. Curve tessellation
    // snapshots both endpoints before splitting every pcurve, including the
    // closing interval of a reversed ellipse.
    const domain = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
    const terminal = domain?.[edge.curveMatchesEdgeOrientation === false ? 0 : 1]
    const closed = edge.startVertexId != null && edge.startVertexId === edge.endVertexId
    const restoreTerminal = closed && Number.isFinite(terminal) && parameters.at(-1) !== terminal
    if (restoreTerminal) {
        parameters = [...parameters, terminal]
    }
    // The points of a part have the parameters of the first turn. The pcurves have those of the whole edge.
    const initial = chains?.map(moveToEdgeInterval) ?? [parameters]
    const splitSettings = EdgeSamplingSettings.usesPreciseCurveMeshingSettings(settings)
        ? { ...settings, linearDeflection: settings.linearDeflection * 2 }
        : settings
    let refined = initial
    for (const owner of owners) {
        const ownerSettings = resolveFaceRepairSettings(owner, settings)
        const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
            owner.edge,
            owner.surface,
            ownerSettings,
            [owner.edge.start, owner.edge.end],
            {
                endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(owner.edge, ownerSettings, owner.surface),
                reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(owner.edge, ownerSettings, owner.surface)
            }
        )
        const evaluation = buildRetainedPcurveEvaluation(samples[0]?.pcurve)
        if (!evaluation) {
            continue
        }
        refined = refined.map((part, index) =>
            TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(part, ellipse, owner.surface, splitSettings, {
                evaluation,
                // The mesher records this count before visiting the first pcurve owner.
                initialNodeCount: initial[index].length
            })
        )
    }
    if (refined.every((part, index) => part.length === initial[index].length)) {
        return points
    }
    if (chains) {
        return joinEllipseParts(
            edge,
            chains.map((chain, index) => {
                const known = new Map(initial[index].map((parameter, position) => [parameter, chain[position]]))
                const turn = chain[0].parameter - initial[index][0]
                const samples = refined[index].map(
                    (parameter) => known.get(parameter) ?? sampleTransferredEllipse(ellipse, parameter + turn, settings)
                )
                samples.sourceDomain = chain.sourceDomain
                return samples
            })
        )
    }
    const retainedPoints = new Map(points.map((point, index) => [parameters[index], point]))
    if (restoreTerminal) {
        refined[0].pop()
    }
    return refined[0].map((parameter) => retainedPoints.get(parameter) ?? sampleTransferredEllipse(ellipse, parameter, settings).position)
}

/**
 * Lists the parameters of one part of an ellipse on its whole edge.
 * @param {{parameter: number}[]} chain Points of the part, with its interval on the whole edge as `sourceDomain`.
 * @returns {number[]} Increasing parameters from the first to the last end of the interval.
 */
function moveToEdgeInterval(chain) {
    const [first, last] = chain.sourceDomain
    const turn = first - chain[0].parameter
    return chain.map(({ parameter }, index) => (index === 0 ? first : index === chain.length - 1 ? last : parameter + turn))
}

/**
 * Adds a point to the polygon of an ellipse.
 * @param {object} ellipse Curve of the edge in document units.
 * @param {number} parameter Parameter of the new point.
 * @param {object} settings Unit transfer settings.
 * @returns {{position: number[], parameter: number}} Point that keeps its parameter and its transferred position.
 */
function sampleTransferredEllipse(ellipse, parameter, settings) {
    const position = evaluateTransferredEllipsePoint(ellipse, parameter, settings)
    return { position: EllipseSampleParameters.retainParameter(position, ellipse, parameter), parameter }
}
