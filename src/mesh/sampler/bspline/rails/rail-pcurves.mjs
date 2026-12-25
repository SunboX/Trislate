import { CylinderStoredPcurve } from '../../cylinder/edge-pcurves.mjs'
import { TransferredEdgeRange, resolveStepNonperiodicConicWorkingRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { PcurveEvaluation } from './curve-on-surface-evaluation.mjs'
import { BsplineRailSampling } from './sampling-core.mjs'
import { buildRetainedPcurveEvaluation } from '../../pcurves/owner-pcurves.mjs'
import { buildStoredPcurveEvaluation } from '../../pcurves/stored/boundary.mjs'
import { buildPlanarBsplinePcurve } from '../../../../brep/planar/geometry/pcurves.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { NumberRows, LongLists } from '../../../../runtime/data-utils.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { resolveCylinderPcurveDomain } from '../../cylinder/wire-pcurve-context.mjs'
import { WorkingUv } from '../../geometry/working-point.mjs'
import { resolveTransferredLineDirection } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/wire-domain.mjs'

/**
 * Projects the authoritative stored pcurve before any polygon is tessellated.
 * Boundary analysis needs this geometry and range for support boxes without a mesh budget.
 * @param {object} edge Source B-spline edge occurrence.
 * @param {object} curve Source curve descriptor.
 * @param {object} surface Hosting surface descriptor.
 * @param {object} settings Transfer precision, owner context and units.
 * @param {object} [options={}] Optional retained evaluation and endpoint seeds.
 * @returns {{evaluation:object|null,domain:number[]|null,endpointProjectionSeeds:object}} Stored projection, increasing edge range and shared endpoint seeds.
 */
export function projectBsplineEdgePcurve(edge, curve, surface, settings, options = {}) {
    const trimmedDomain = PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
    // Reconstruction can derive the 3D spline from this occurrence's pcurve. Meshing
    // discretizes the stored curve on its selected seam bank at the polygon parameters.
    if (!options.retainedEvaluation && edge.composedCylinderPcurve) {
        const evaluation = CylinderStoredPcurve.resolveComposedPcurveEvaluation(edge, surface, settings, trimmedDomain)
        if (evaluation) {
            return { evaluation, domain: trimmedDomain, endpointProjectionSeeds: null }
        }
    }
    const projectionEdge = TransferredEdgeRange.resolvePcurveProjectionEdge(edge)
    const projectionDomain =
        projectionEdge === edge ? trimmedDomain : PcurveEvaluation.resolveEdgeTrimmedDomain(projectionEdge, curve, settings)
    const projectionEndpointSeeds =
        options.endpointProjectionSeeds ?? BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    const debugProjectedPcurveEdge =
        typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(edge?.id ?? '')
    if (debugProjectedPcurveEdge) {
        console.error(
            'DEBUG_PROJECTED_PCURVE_STATE',
            JSON.stringify({
                edgeId: edge?.id ?? null,
                trimmedDomain,
                reverseProjectionWalk:
                    options.reverseProjectionWalk ??
                    BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface),
                projectionEndpointSeeds
            })
        )
    }
    const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
    const evaluation =
        options.retainedEvaluation ??
        (surface?.type === 'bspline_surface' && edge?.pcurve ? buildStoredPcurveEvaluation(edge, surface, settings) : null) ??
        (surface?.type === 'plane' && retainedRange
            ? buildPlanarBsplinePcurve(curve, surface, { adaptorBounds: retainedRange })
            : PcurveEvaluation.shouldUseGenericBsplineEvaluation(surface)
              ? // The projection fields are evaluated here, in their former order, and merged into the
                // settings copies resolveOwnerEvaluation builds; it no longer needs a separate full copy.
                PcurveEvaluation.resolveOwnerEvaluation(projectionEdge, curve, surface, settings, undefined, {
                    debugEdgeId: edge?.id ?? null,
                    trimmedDomain: projectionDomain,
                    reverseProjectionWalk:
                        options.reverseProjectionWalk ??
                        BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface),
                    endpointProjectionSeeds: projectionEndpointSeeds,
                    endpointProjectionCache:
                        options.endpointProjectionCache ??
                        BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface)
                })
              : null)
    const projectedEndpointUvs = resolveStoredPcurveEndpointUvs(
        surface.type === 'cone' && BsplineRailSampling.resolveExplicitStoredPcurveProjectionCache(settings, surface) !== null
            ? (evaluation?.pcurve?.workingUnitPcurve ?? evaluation?.pcurve)
            : evaluation?.pcurve
    )
    if (projectedEndpointUvs && !options.retainedEvaluation && !evaluation?.pcurve?.usesAnalyticProjection) {
        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, projectedEndpointUvs, surface)
    }
    if (debugProjectedPcurveEdge) {
        console.error(
            'DEBUG_PROJECTED_PCURVE_RESULT',
            JSON.stringify({
                edgeId: edge?.id ?? null,
                projectedEndpointUvs,
                pcurveDebugEndpointProjectionSeeds: evaluation?.pcurve?.debugEndpointProjectionSeeds ?? null
            })
        )
    }
    return { evaluation, domain: trimmedDomain, endpointProjectionSeeds: projectionEndpointSeeds }
}

/**
 * Reports whether the working-unit copy of a curve would hold exactly the values of its source.
 *
 * Multiplying a binary64 value by one returns that value unchanged, including signed zeros,
 * infinities and NaN. At unit scale the transferred copy therefore equals the descriptor
 * field by field. `BsplineCurve.evaluateParametricPosition` (default options) and
 * `CurveGeometry.evaluatePoint` read descriptor fields only, keep no identity-keyed state and
 * return newly owned points, so the descriptor itself can stand in for the copy. The guards keep
 * every input on the copying path whose copy construction could behave differently.
 *
 * @param {object} curve Source-coordinate curve descriptor.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {boolean} `true` when the descriptor can be evaluated without a working copy.
 */
function isWorkingCurveIdentical(curve, scale) {
    if (scale !== 1) {
        return false
    }
    if (curve.type === 'bspline_curve') {
        return Array.isArray(curve.controlPoints)
    }
    return (curve.type === 'line' || curve.type === 'circle' || curve.type === 'ellipse') && Array.isArray(curve.origin)
}

/**
 * Transfers one curve descriptor into working units before point evaluation.
 *
 * An operation-owned STEP descriptor is read-only for its scope, so its transferred copy is a
 * function of the descriptor and `scale` alone. Rails evaluate the same edge curve once per owner
 * and phase; `StepGeometryScope.resolveDerivedGeometry` builds that copy once per scope instead.
 * The variant string distinguishes every scale (binary64 to string is round-trip exact). Both
 * endpoint evaluators read descriptor fields only and keep no identity-keyed state (see
 * `isWorkingCurveIdentical`), and the copy never leaves this module, so the shared frozen copy
 * yields exactly the points of a fresh one. Foreign descriptors are rebuilt on every call.
 *
 * @param {object} curve Source-coordinate curve descriptor; not mutated.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {object} The descriptor itself when its working copy would be identical, otherwise a
 * descriptor whose coordinates and lengths are multiplied by `scale`, shared within the scope for owned sources.
 */
function resolveWorkingCurve(curve, scale) {
    if (isWorkingCurveIdentical(curve, scale)) {
        return curve
    }
    return StepGeometryScope.resolveDerivedGeometry(curve, 'projection-endpoint-working:' + scale, () => buildWorkingCurve(curve, scale))
}

/**
 * Builds the working-unit copy of one curve descriptor.
 *
 * @param {object} curve Source-coordinate curve descriptor; not mutated.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {object} New descriptor whose coordinates and lengths are multiplied by `scale`.
 */
function buildWorkingCurve(curve, scale) {
    if (curve.type === 'bspline_curve') {
        return { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
    }
    return {
        ...curve,
        origin: curve.origin.map((value) => value * scale),
        ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
        ...(['ellipse', 'hyperbola'].includes(curve.type)
            ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale }
            : {}),
        ...(curve.type === 'parabola' ? { focalLength: curve.focalLength * scale } : {})
    }
}

/**
 * Evaluates the 3D curve endpoints retained by pcurve construction's projection cache in working units.
 * STEP transfers curve coordinates before point evaluation. Scaling an evaluated endpoint changes the
 * distance ordering between a closed conic's independently evaluated first and last points.
 * @param {object} curve Source-coordinate curve descriptor.
 * @param {number[]} domain Retained parameter interval; only its first two entries are evaluated.
 * @param {number} scale Working units per source coordinate unit.
 * @param {boolean} [workingParameters=false] Whether the interval already uses the transferred parameter units.
 * @returns {{first: number[], last: number[]}} Newly owned working 3D curve endpoint values; an
 * entry is `undefined` when `domain` has no parameter for it.
 */
export function evaluateProjectionCurveEndpoints(curve, domain, scale, workingParameters = false) {
    const workingCurve = resolveWorkingCurve(curve, scale)
    const isBspline = curve.type === 'bspline_curve'
    // A line or parabola parameter is a length and is transferred with the coordinates.
    const scalesParameter = !isBspline && !workingParameters && (curve.type === 'line' || curve.type === 'parabola')
    let first
    let last
    // The first endpoint is evaluated before the last, in the order of the retained interval.
    if (domain.length > 0) {
        const parameter = scalesParameter ? domain[0] * scale : domain[0]
        first = isBspline ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter) : CurveGeometry.evaluatePoint(workingCurve, parameter)
    }
    if (domain.length > 1) {
        const parameter = scalesParameter ? domain[1] * scale : domain[1]
        last = isBspline ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter) : CurveGeometry.evaluatePoint(workingCurve, parameter)
    }
    return { first, last }
}

/** Matches stored pcurve owners by support and oriented edge occurrence. */
export class StoredPcurveOwner {
    // Edges by identity for each list of face bounds. The owner map holds these lists unchanged for the whole mesh build.
    static #edgesByBounds = new WeakMap()

    /**
     * Finds the first edge of a face which has the identity of another edge and passes a test.
     * A search through all edges of the face would make each walk along a long border quadratic, so they are grouped once.
     * @param {(object[]|null)[]|null|undefined} bounds Edge occurrences of each wire.
     * @param {object} edge Edge whose identity is searched.
     * @param {(candidate: object) => boolean} matches Test of an occurrence with this identity.
     * @returns {object|undefined} First matching occurrence in wire order.
     * @internal
     */
    static findOccurrence(bounds, edge, matches) {
        if (!bounds) {
            return undefined
        }
        let edgesById = StoredPcurveOwner.#edgesByBounds.get(bounds)
        if (!edgesById) {
            edgesById = LongLists.group(
                bounds.flatMap((edges) => edges ?? []),
                (candidate) => candidate?.id
            )
            StoredPcurveOwner.#edgesByBounds.set(bounds, edgesById)
        }
        return edgesById.get(edge?.id)?.find(matches)
    }

    /**
     * Creates the projection state of one edge occurrence.
     * @param {boolean} reverse Whether the projection starts at the end of the source curve.
     * @param {(object|null)[]} [endpointSeedSources] Projections of the preceding edge that both ends continue.
     * @param {object|null} [edge=null] Oriented edge occurrence owned by the state.
     * @param {object|null} [surface=null] Face-local projection surface.
     * @returns {import('../../periodic/types.mjs').ProjectorContinuation} State without projected endpoints.
     * @internal
     */
    static createWalkState(reverse, endpointSeedSources = [null, null], edge = null, surface = null) {
        return {
            reverse,
            endpointSeedSources,
            endpointUvs: null,
            edge,
            surface,
            preparing: false,
            replaced: false
        }
    }

    /**
     * Finds the face-owner record containing one exact oriented-edge occurrence.
     *
     * @param {object} edge Oriented edge descriptor.
     * @param {Map<number, object[]>} ownerMap Face-owner records by topological edge id.
     * @param {object|null} surface Face-local surface used to disambiguate shared edge occurrences.
     * @returns {object|null} Matching face owner or `null`.
     * @internal
     */
    static findProjectionOwner(edge, ownerMap, surface = null) {
        // Prefer the exact occurrence before the structural fallback. One edge can have the same
        // orientation on both owning faces while still requiring a separate surface-local UV cache.
        for (const owner of ownerMap.get(edge?.id) ?? []) {
            if (StoredPcurveOwner.findOccurrence(owner?.faceBoundEdges, edge, (candidate) => candidate === edge)) {
                return owner
            }
        }

        for (const owner of ownerMap.get(edge?.id) ?? []) {
            if (
                (!surface || StoredPcurveOwner.surfacesMatchExactly(owner?.surface, surface)) &&
                StoredPcurveOwner.findOccurrence(
                    owner?.faceBoundEdges,
                    edge,
                    (candidate) => candidate === edge || StoredPcurveOwner.orientedEdgeOccurrencesMatch(candidate, edge)
                )
            ) {
                return owner
            }
        }

        return null
    }

    /**
     * Compares the transferred geometry and parameter frame of a face-local projection surface.
     *
     * Part extraction can rematerialize surface descriptors, so identity alone is insufficient. The
     * control net and parameterization distinguish the owning surface without names or tolerances.
     *
     * @param {object|null|undefined} left First surface descriptor.
     * @param {object|null|undefined} right Second surface descriptor.
     * @returns {boolean} Whether both descriptors represent the same exact projection surface.
     * @internal
     */
    static surfacesMatchExactly(left, right) {
        if (left?.type === 'linear_extrusion' && right?.type === left.type) {
            return (
                StoredPcurveOwner.#storedPcurveValuesMatchExactly(left.extrusionVector, right.extrusionVector) &&
                Object.keys(left.basisCurve ?? {}).length === Object.keys(right.basisCurve ?? {}).length &&
                Object.keys(left.basisCurve ?? {}).every((key) =>
                    StoredPcurveOwner.#storedPcurveValuesMatchExactly(left.basisCurve[key], right.basisCurve[key])
                )
            )
        }
        if (['cylinder', 'cone', 'sphere'].includes(left?.type) && left.type === right?.type) {
            return (
                left.radius === right.radius &&
                left.semiAngle === right.semiAngle &&
                ['origin', 'xAxis', 'yAxis', 'zAxis'].every((key) => StoredPcurveOwner.#storedPcurveValuesMatchExactly(left[key], right[key]))
            )
        }
        return (
            left?.type === right?.type &&
            left?.sourceKind === right?.sourceKind &&
            left?.uDegree === right?.uDegree &&
            left?.vDegree === right?.vDegree &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.uDomain, right?.uDomain) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.vDomain, right?.vDomain) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.uKnotVector, right?.uKnotVector) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.vKnotVector, right?.vKnotVector) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.weights, right?.weights) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.controlPoints, right?.controlPoints)
        )
    }

    /**
     * Reports whether two independently materialized edge objects represent the same oriented occurrence.
     *
     * Part-instance extraction clones the face topology after the document owner map is built, so object
     * identity is not stable across the two views. The topological edge id alone is also insufficient
     * because the opposite owning face stores a separately oriented occurrence. Vertex ids, orientation,
     * and exact transferred endpoints together identify the face-local occurrence without depending on
     * a fixture or surface family.
     *
     * @param {object|null|undefined} left First oriented edge occurrence.
     * @param {object|null|undefined} right Second oriented edge occurrence.
     * @returns {boolean} Whether both values identify the same oriented occurrence.
     * @internal
     */
    static orientedEdgeOccurrencesMatch(left, right) {
        return (
            Number.isFinite(left?.id) &&
            left.id === right?.id &&
            left?.startVertexId === right?.startVertexId &&
            left?.endVertexId === right?.endVertexId &&
            left?.curveMatchesEdgeOrientation === right?.curveMatchesEdgeOrientation &&
            StoredPcurveOwner.#storedPcurvePointsMatchExactly(left?.start, right?.start) &&
            StoredPcurveOwner.#storedPcurvePointsMatchExactly(left?.end, right?.end)
        )
    }

    /**
     * Compares nested numeric surface data without stringification or tolerance rounding.
     *
     * @param {unknown} left First value.
     * @param {unknown} right Second value.
     * @returns {boolean} Whether both nested values are exactly equal.
     * @private
     */
    static #storedPcurveValuesMatchExactly(left, right) {
        if (Array.isArray(left) || Array.isArray(right)) {
            return (
                Array.isArray(left) &&
                Array.isArray(right) &&
                left.length === right.length &&
                (NumberRows.isRow(right)
                    ? StoredPcurveOwner.#matchesRow(left, right)
                    : left.every((value, index) => StoredPcurveOwner.#storedPcurveValuesMatchExactly(value, right[index])))
            )
        }
        return left === right
    }

    /**
     * Compares a list with a row of numbers. Nested lists are read elsewhere: one indexed read for both
     * would convert every later axis, knot vector and pole it meets into an array of references, and with
     * them the geometry of all further imports in the same worker.
     *
     * @param {unknown[]} left List with the length of `right`.
     * @param {number[]} right Row of numbers.
     * @returns {boolean} Whether every slot holds exactly the number of the row.
     * @private
     */
    static #matchesRow(left, right) {
        return left.every((value, index) => value === right[index])
    }

    /**
     * Compares two transferred Cartesian points without introducing a geometric tolerance.
     *
     * @param {number[]|null|undefined} left First point.
     * @param {number[]|null|undefined} right Second point.
     * @returns {boolean} Whether both coordinate arrays are exactly equal.
     * @private
     */
    static #storedPcurvePointsMatchExactly(left, right) {
        return (
            Array.isArray(left) &&
            Array.isArray(right) &&
            left.length === right.length &&
            left.every((coordinate, index) => coordinate === right[index])
        )
    }
}

/**
 * Distinguishes supplied pcurves retained by pcurve validation from regenerated analytic owners.
 * Rejected supplied curves enter the same stateful projector as missing pcurves;
 * their endpoint cache must therefore seed the following generated curve.
 * @param {object} edge Source edge occurrence.
 * @param {object} surface Owner support.
 * @param {object} settings Transfer precision and units.
 * @returns {boolean} Whether the supplied representation bypasses generated projection.
 * @private
 */
export function retainsSuppliedOwnerPcurve(edge, surface, settings) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (surface?.type === 'bspline_surface') {
        // Pcurve validation's independent replacement trial precedes the face wire's
        // generated-pcurve cache. Rejected supplied curves participate in that
        // later cache exactly like missing curves.
        return (
            buildStoredPcurveEvaluation(edge, surface, {
                ...settings,
                edgeOwnerSamplingInputs: null,
                storedPcurveProjectionCache: [],
                storedPcurveProjectionSurface: surface
            }) !== null
        )
    }
    if (surface?.type !== 'cylinder' || !['circle', 'line'].includes(curve?.type)) {
        return true
    }
    const interval = resolveCylinderPcurveDomain(edge, curve, settings)
    if (!interval) {
        return true
    }
    return (
        CylinderStoredPcurve.buildStoredCylinderPcurve(
            edge,
            surface,
            {
                ...settings,
                workingCurveDomain: interval.workingCurveDomain
            },
            interval.domain
        ) !== null
    )
}

/**
 * Reads source-order endpoint UVs retained by the generated-pcurve cache.
 *
 * When line fitting succeeds, the solver caches the raw four-probe endpoint results even if the stored
 * pcurve is subsequently normalized as a line. A rejected line check continues through dense
 * approximation and caches the final stored pcurve endpoints instead.
 *
 * A supplied curve can be longer than its edge. Its own ends then lie outside the edge, so the curve is evaluated
 * at the ends of the interval that the edge uses.
 *
 * @param {object|null|undefined} pcurve Stored pcurve descriptor.
 * @returns {number[][]|null} Source-start and source-end UVs.
 * @private
 */
export function resolveStoredPcurveEndpointUvs(pcurve) {
    const endpointLineProbes = pcurve?.degree === 1 || pcurve?.type === 'line' ? pcurve?.endpointLineProjectionState?.probes : null
    if (
        Array.isArray(endpointLineProbes) &&
        endpointLineProbes.length === 4 &&
        Array.isArray(endpointLineProbes[0]) &&
        Array.isArray(endpointLineProbes[3])
    ) {
        return [WorkingUv.clone(endpointLineProbes[0]), WorkingUv.clone(endpointLineProbes[3])]
    }

    if (pcurve?.projectionEndpointUvs?.length === 2) {
        return pcurve.projectionEndpointUvs.map((uv) => WorkingUv.clone(uv))
    }

    if (pcurve?.edgeDomain) {
        const { evaluateUv } = buildRetainedPcurveEvaluation(pcurve)
        return pcurve.edgeDomain.map((parameter) => evaluateUv(parameter).slice(0, 2))
    }

    const controlPoints = pcurve?.controlPoints
    if (!Array.isArray(controlPoints) || controlPoints.length === 0) {
        return null
    }

    const first = controlPoints[0]
    const last = controlPoints[controlPoints.length - 1]
    if (!Array.isArray(first) || !Array.isArray(last)) {
        return null
    }
    return [first.slice(0, 2), last.slice(0, 2)]
}

/**
 * Resolves the actual 3D curve endpoints the solver stores in its projected-pcurve sample array.
 *
 * @param {object} edge Oriented edge descriptor.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}|null} [settings=null] STEP transfer settings.
 * @param {object|null} [surface=null] Owner support selecting transferred analytic intervals.
 * @returns {{first: number[], last: number[]}|null} Curve-order endpoints or `null`.
 * @private
 */
export function resolveStoredPcurveCurveEndpoints(edge, settings = null, surface = null) {
    let curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
    if (!curve || !Array.isArray(edge?.start) || !Array.isArray(edge?.end)) {
        return null
    }
    if (curve.type === 'line' && TransferredEdgeRange.resolveEdgeParameterRange(edge)) {
        curve = { ...curve, direction: resolveTransferredLineDirection(curve, settings?.lengthUnitScale ?? 1) }
    }
    const scale = Math.abs(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1))

    // Curve projection onto a surface caches the source curve's complete retained interval.
    // A closed conic has separate evaluations at its first and last parameters,
    // even when both topological vertices refer to the same point.
    if (['circle', 'ellipse'].includes(curve.type)) {
        const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        return domain ? evaluateProjectionCurveEndpoints(curve, domain, scale) : null
    }
    if (['hyperbola', 'parabola'].includes(curve.type)) {
        const domain = resolveStepNonperiodicConicWorkingRange(edge, curve, scale).sort((first, last) => first - last)
        return evaluateProjectionCurveEndpoints(curve, domain, scale, true)
    }
    const [startParameter, endParameter] = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
        curve.type === 'bspline_curve'
            ? PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings)
            : CurveGeometry.findClosestParameter(curve, edge.start),
        curve.type === 'bspline_curve'
            ? PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
            : CurveGeometry.findClosestParameter(curve, edge.end)
    ]
    if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter)) {
        return null
    }

    const { first: startPoint, last: endPoint } = evaluateProjectionCurveEndpoints(curve, [startParameter, endParameter], scale)
    return edge.curveMatchesEdgeOrientation === false ? { first: endPoint, last: startPoint } : { first: startPoint, last: endPoint }
}
