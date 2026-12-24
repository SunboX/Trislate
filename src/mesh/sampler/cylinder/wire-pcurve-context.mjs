import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { EllipseCylinderPcurve } from '../pcurves/ellipse-pcurves.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { CylinderSplineCuts } from './periodic-spline-cuts.mjs'
import { PeriodicReplacementRange } from '../periodic/seam-edge-sampling.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { evaluateProjectionCurveEndpoints } from '../bspline/rails/rail-pcurves.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/wire-domain.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { AnalyticCurveProjection } from '../pcurves/analytic-pcurves.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { ConeEndpointPcurve } from '../cone/wire-pcurves.mjs'
import { CylinderStoredPcurve, CylinderEndpointPcurve } from './edge-pcurves.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { SphericalCircleProjection } from '../sphere/patches/boundaries/circle-transfer.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { resolveTrimmedCurveParameterRange } from '../geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { replayOwnedGeneratedCylinderWirePcurves } from './boundary-pcurves.mjs'
import { buildPeriodicBsplineChains } from '../periodic/seam-cuts.mjs'
import { hasCallbackSetting } from '../sampling/edge-settings.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/owner-pcurves.mjs'

/**
 * Resolves the same transferred interval for active and lazy analytic cylinder projection.
 * @param {object} edge Oriented source edge.
 * @param {object} curve Circle or line descriptor in document coordinates.
 * @param {object} settings Shared-edge and transfer settings.
 * @returns {{domain:number[], lineWorkingRange:number[]|null, workingCurveDomain:number[]|undefined}|null} Retained interval.
 */
export function resolveCylinderPcurveDomain(edge, curve, settings) {
    if (curve?.type === 'circle') {
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings)
        return {
            domain: sortedNumericRange([range.startParameter, range.endParameter]),
            lineWorkingRange: null,
            workingCurveDomain: undefined
        }
    }
    if (curve?.type !== 'line') {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const direction = resolveTransferredLineDirection(curve, scale)
    // 3D line parameters are retained in transfer units. A document-unit division
    // followed by multiplication can change the endpoint's last bit.
    const retainedWorkingRange = edge.workingParameterScale === scale ? edge.workingParameterRange : null
    const lineWorkingRange =
        (retainedWorkingRange
            ? edge.curveMatchesEdgeOrientation === false
                ? retainedWorkingRange.toReversed()
                : retainedWorkingRange.slice()
            : null) ??
        TransferredEdgeRange.resolveEdgeParameterRange(edge)?.map((value) => value * scale) ??
        [edge.start, edge.end].map((point) =>
            point.reduce((sum, value, axis) => sum + (value * scale - curve.origin[axis] * scale) * direction[axis], 0)
        )
    const workingCurveDomain = sortedNumericRange(lineWorkingRange.slice())
    return {
        domain: workingCurveDomain.map((value) => value / scale),
        lineWorkingRange,
        workingCurveDomain
    }
}

/**
 * Sorts an owned interval in place by `(first, last) => first - last`, as `Array.prototype.sort` would.
 *
 * Parameter intervals hold two values. For a dense pair the sort performs a single comparison of the
 * second value against the first and swaps them only for a negative result. The unary plus applies the
 * same ToNumber to that difference, so NaN (an equal pair, kept in order) and a BigInt operand (a
 * TypeError) behave identically. An undefined entry is ordered last without a comparison. Any other
 * length or a holey pair uses the library sort.
 * @param {unknown[]} values Interval owned by the caller; reordered and returned.
 * @returns {unknown[]} The same array in increasing order.
 */
export function sortedNumericRange(values) {
    if (values.length !== 2 || !(0 in values) || !(1 in values)) {
        return values.sort((first, last) => first - last)
    }
    const first = values[0]
    const last = values[1]
    if (first === undefined || (last !== undefined && +(last - first) < 0)) {
        values[0] = last
        values[1] = first
    }
    return values
}

/**
 * Projects the physical ellipse replacements already present when an owner is healed.
 * Face repair applies its topology replacement context before wire repair creates missing pcurves.
 * Each donated piece therefore receives its own pcurve construction sample lattice;
 * trimming a pcurve interpolated over the unsplit source curve changes that fit.
 * @param {object} edge Original shared ellipse occurrence.
 * @param {object} surface Cylindrical owner surface.
 * @param {object} settings Projection and shared owner context.
 * @param {number} faceId Current healing owner.
 * @param {boolean} reversed Whether the working wire traverses decreasing curve parameters.
 * @param {{onlyReplaced?: boolean}} [options={}] Skip projection when this owner still uses the original edge.
 * @returns {object[]|null} Projected physical chains in increasing parameter order.
 */
export function buildPeriodicCylinderEllipseChains(edge, surface, settings, faceId, reversed, options = {}) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    let domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
    const cuts = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, domain, settings, faceId)
    const copiedDomain = cuts.computedCopiedDomain ?? domain
    if (options.onlyReplaced && !cuts.length && copiedDomain.every((value, index) => value === domain[index])) {
        return null
    }
    domain = copiedDomain
    const parameters = [domain[0], ...cuts.map((cut) => cut.parameter).sort((first, last) => first - last), domain[1]]
    const intervals = parameters.slice(1).map((last, index) => [parameters[index], last])
    const originalSeeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    // 3D edge sampling substitutes the topological vertices for both
    // polygon endpoints. Topology replacement retains those vertices when an adjacent
    // periodic owner replaces an ellipse with independently projected pieces.
    const endpoints = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
    const chains = []
    const ordered = reversed ? intervals.toReversed() : intervals
    let previous = null
    let projectorCache = null
    for (const [sourceFirst, sourceLast] of ordered) {
        // Topology replacement copies each periodic 3D curve range before the next owner creates
        // its pcurve. A piece beyond 2pi is evaluated on its copied [0,2pi]
        // representative; an unwrapped equivalent changes point evaluation and the new fit.
        const [first, last] =
            cuts.length > 0
                ? PeriodicReplacementRange.copyRange(...domain, sourceFirst, sourceLast, Math.PI * 2)
                : [sourceFirst, sourceLast]
        const endpointProjectionSeeds = [
            sourceFirst === domain[0] ? originalSeeds[0] : null,
            sourceLast === domain[1] ? originalSeeds[1] : null
        ]
        if (previous) {
            if (sourceFirst === previous.sourceDomain[1]) {
                endpointProjectionSeeds[0] = previous.samples.at(-1).uv
            }
            if (sourceLast === previous.sourceDomain[0]) {
                endpointProjectionSeeds[1] = previous.samples[0].uv
            }
        }
        const pcurve = EllipseCylinderPcurve.buildProjectedPcurve(curve, surface, first, last, {
            ...settings,
            endpointProjectionSeeds,
            ...(projectorCache ? { endpointProjectionCache: projectorCache } : {})
        })
        if (!pcurve) {
            return null
        }
        const samples = [first, last].map((parameter, index) => ({
            parameter,
            pcurve,
            uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter),
            position:
                cuts.find((cut) => cut.parameter === (index === 0 ? sourceFirst : sourceLast))?.position ??
                (index === 0 && sourceFirst === domain[0] ? endpoints[0] : index === 1 && sourceLast === domain[1] ? endpoints[1] : null) ??
                AnalyticGeometry.evaluateEllipsePoint(curve, parameter)
        }))
        if (surface.type === 'cylinder' && chains.length + 1 < ordered.length) {
            // Pcurve construction stores both projected UVs before interpolation and keeps their
            // working 3D points. Closed physical children may meet at both ends, including
            // a closing vertex whose two parameter values differ by an entire period.
            const working = pcurve.workingUnitPcurve ?? pcurve
            const uv = working.projectionEndpointUvs
            if (uv) {
                const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
                const xyz = evaluateProjectionCurveEndpoints(curve, [first, last], scale)
                const prior =
                    projectorCache ?? settings.endpointProjectionCache ?? BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface)
                projectorCache = CylinderWirePcurveContext.updateProjectionEndpointCache(prior ?? [], xyz, uv)
            } else {
                projectorCache = null
            }
        }
        previous = { edge, curve, domain: [first, last], sourceDomain: [sourceFirst, sourceLast], samples, reversed }
        chains.push(previous)
    }
    // Periodic placement changes parameters, while replacement child storage
    // retains the original interval order independently of traversal direction.
    chains.sort((first, last) => first.sourceDomain[0] - last.sourceDomain[0])
    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, [chains[0].samples[0].uv, chains.at(-1).samples.at(-1).uv], surface)
    return chains
}

/** Resolves owner ranges and tracks the cylinder wire endpoint projection cache. */
export class CylinderWirePcurveContext {
    /**
     * Builds periodic analytic pcurves after forward-wire coefficient translations.
     *
     * Periodic wire shift correction runs before edge validation measures each stored
     * curve. Period-equivalent analytic UVs can yield different rounded XYZ, so the
     * wire's complete coefficient history belongs to the owner tolerance context.
     * @param {object} face Transferred face topology.
     * @param {object} surface Cylindrical or conical support in document coordinates.
     * @param {object} [options={}] Working length and projection precision. `replaySharedEdgeReplacements`
     * selects the post-topology replacement context used by shell assembly, rather than original-edge tolerance validation.
     * @param {{allGeneratedChords:boolean}|null} [meshingRead=null] Coefficient-only curve on a surface lookup. Records whether every
     * projected representation came from pcurve construction's analytic endpoint chord.
     * @returns {{entries:object[],workingSurface:object,workingUnitScale:number}|null} Shifted working pcurves.
     */
    static buildContext(face, surface, options = {}, meshingRead = null) {
        if (!['cylinder', 'cone', 'sphere'].includes(surface?.type) || !face?.bounds?.length) {
            return null
        }
        const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
        const settings = { ...options, lengthUnitScale: scale }
        const workingOptions = {
            ...options,
            // The STEP reader already normalized this curve's direction in working coordinates.
            workingCurveAlreadyTransferred: true,
            lengthUnitScale: 1,
            modelPrecision: options.modelPrecision === undefined ? undefined : options.modelPrecision * scale,
            repairPrecision: options.repairPrecision === undefined ? undefined : options.repairPrecision * scale,
            sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() }
        }
        let endpointCache = []
        if (surface.type !== 'sphere') {
            // A projection reads its options before it returns and never keeps them. The walk below
            // therefore updates the endpoint continuation of this private record in place.
            if (surface.type === 'cylinder') {
                workingOptions.endpointProjectionCache = endpointCache
            }
            workingOptions.endpointProjectionSeeds = null
        }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const entries = []
        let projectionPolicy = null
        /**
         * Snapshots diagnostics and callback state for this synchronous context.
         * @returns {unknown} Value produced by the current projection policy.
         */
        const resolveProjectionPolicy = () => {
            if (projectionPolicy === null) {
                projectionPolicy = {
                    tracing: CylinderWirePcurveContext.isWireProjectionTracing(),
                    hasCallback: hasCallbackSetting(workingOptions),
                    // workingOptions is a private literal copy;
                    // all three tolerance/scale fields above are own data properties.
                    hasStableToleranceInputs: true,
                    hasPrivateEndpointCache: true
                }
            }
            return projectionPolicy
        }
        for (const bound of face.bounds) {
            const edges = bound.edges ?? []
            const wireEntries = []
            const reverseWorkingWire = ((face.sameSense === false) !== bound.sameSense) === false
            // Topology repair generates pcurves on the forward face wire. Projection cache
            // chronology therefore reverses together with the working wire.
            for (const edge of reverseWorkingWire ? edges.toReversed() : edges) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                if (!['line', 'circle', 'ellipse', 'bspline_curve'].includes(curve?.type)) {
                    return null
                }
                if (['ellipse', 'bspline_curve'].includes(curve.type) && options.replaySharedEdgeReplacements === true) {
                    if (meshingRead) {
                        meshingRead.allGeneratedChords = false
                    }
                    const reverseWire = (face.sameSense !== false) !== (bound.sameSense !== false)
                    const reversed = (edge.curveMatchesEdgeOrientation === false) !== reverseWire
                    const pieces = (curve.type === 'ellipse' ? buildPeriodicCylinderEllipseChains : buildPeriodicBsplineChains)(
                        edge,
                        surface,
                        settings,
                        face.id,
                        reversed,
                        { samplePolygon: options.samplePolygons !== false }
                    )
                    if (!pieces) {
                        return null
                    }
                    // Topology replacement keeps the replacement container's stored child order;
                    // its orientation composes with each child's traversal separately.
                    for (const piece of pieces) {
                        const stored = piece.samples[0].pcurve
                        const workingCurve = CylinderWirePcurveContext.#scaleCylinderOwnerCurve(curve, piece.domain, scale)
                        const points = evaluateProjectionCurveEndpoints(workingCurve, piece.domain, 1)
                        const endpointUvs = stored.workingUnitPcurve?.projectionEndpointUvs ?? stored.projectionEndpointUvs
                        if (endpointUvs) {
                            endpointCache = CylinderWirePcurveContext.updateProjectionEndpointCache(endpointCache, points, endpointUvs)
                        }
                        const pcurve =
                            surface.type === 'cone'
                                ? {
                                      ...stored,
                                      // The context's public V is already a working-unit axial
                                      // distance. Keep the stored slant-distance curve
                                      // for direct evaluation during topology repair to avoid a cosine round trip.
                                      workingUnitPcurve: stored.workingUnitPcurve ?? null,
                                      parameterScaleFactor: stored.parameterScaleFactor ? [1, stored.parameterScaleFactor[1] / scale] : null,
                                      ...(stored.type === 'line'
                                          ? {
                                                origin: stored.origin.map((value, axis) => (axis === 1 ? value * scale : value)),
                                                direction: stored.direction.map((value, axis) => (axis === 1 ? value * scale : value))
                                            }
                                          : { controlPoints: stored.controlPoints.map(([u, v]) => [u, v * scale, 0]) })
                                  }
                                : (stored.workingUnitPcurve ?? stored)
                        const parameters = edge.curveMatchesEdgeOrientation === false ? piece.domain.toReversed() : piece.domain
                        const samples = [parameters[0], 0.5 * (parameters[0] + parameters[1]), parameters[1]].map((parameter) => ({
                            parameter,
                            pcurve,
                            uv:
                                pcurve.type === 'line'
                                    ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                                    : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
                        }))
                        wireEntries.push({ edge, domain: piece.domain, pcurve, samples })
                    }
                    continue
                }
                const lineDomain = curve.type === 'line' ? resolveCylinderPcurveDomain(edge, curve, settings) : null
                const domain = lineDomain?.domain ?? CylinderWirePcurveContext.resolveCylinderOwnerDomain(edge, curve, settings)
                if (!domain?.every(Number.isFinite)) {
                    return null
                }
                const workingCurve = CylinderWirePcurveContext.#scaleCylinderOwnerCurve(curve, domain, scale)
                if (lineDomain) {
                    workingCurve.domain = lineDomain.workingCurveDomain
                }
                let workingDomain = workingCurve.domain
                const projectionEdge = TransferredEdgeRange.resolvePcurveProjectionEdge(edge)
                const projectionLineDomain =
                    projectionEdge !== edge && curve.type === 'line'
                        ? resolveCylinderPcurveDomain(projectionEdge, curve, settings)
                        : null
                const projectionDomain =
                    projectionEdge === edge
                        ? domain
                        : (projectionLineDomain?.domain ??
                          CylinderWirePcurveContext.resolveCylinderOwnerDomain(projectionEdge, curve, settings))
                const projectionCurve =
                    projectionEdge === edge
                        ? workingCurve
                        : CylinderWirePcurveContext.#scaleCylinderOwnerCurve(curve, projectionDomain, scale)
                if (projectionLineDomain) {
                    projectionCurve.domain = projectionLineDomain.workingCurveDomain
                }
                const points = evaluateProjectionCurveEndpoints(projectionCurve, projectionCurve.domain, 1)
                if (surface.type !== 'sphere') {
                    const precision = Number(workingOptions.repairPrecision ?? workingOptions.modelPrecision) || 1e-7
                    if (surface.type === 'cylinder') {
                        workingOptions.endpointProjectionCache = endpointCache
                    }
                    workingOptions.endpointProjectionSeeds = [
                        CylinderWirePcurveContext.#cachedEndpointUv(endpointCache, points.first, precision),
                        CylinderWirePcurveContext.#cachedEndpointUv(endpointCache, points.last, precision)
                    ]
                }
                const retained = CylinderStoredPcurve.buildStoredCylinderPcurve(edge, surface, settings, domain)
                if (retained?.edgeDomain) {
                    workingDomain = retained.edgeDomain
                }
                const coneChord =
                    !retained && surface.type === 'cone' && curve.type !== 'bspline_curve'
                        ? ConeEndpointPcurve.buildOrderedPcurve(projectionCurve, workingSurface, workingOptions, projectionCurve.domain)
                        : null
                // The cylindrical ellipse interpolator runs line fitting on this same working range.
                // Keep a caller-supplied alternate interval on the original endpoint path.
                const ellipseChecksChord =
                    workingSurface.type === 'cylinder' &&
                    projectionCurve.type === 'ellipse' &&
                    workingOptions.workingCurveDomain == null &&
                    StepGeometryScope.descriptorOwner(surface) !== null &&
                    StepGeometryScope.descriptorOwner(curve) !== null
                // Curve projection onto a surface selects curve projection for an uneven B-spline before
                // line fitting and interpolation. Its pcurve and endpoint-cache lifetime are independent.
                const byAnalyticProjection =
                    !retained && curve.type === 'bspline_curve'
                        ? AnalyticCurveProjection.build(curve, surface, projectionDomain, settings)?.workingUnitPcurve
                        : null
                const pcurve =
                    retained ??
                    byAnalyticProjection ??
                    (curve.type === 'bspline_curve'
                        ? surface.type === 'cylinder' && !edge.pcurve && projectionEdge === edge
                            ? PcurveCache.resolveOwnedCylinderPcurve(
                                  curve,
                                  surface,
                                  scale,
                                  projectionCurve.domain,
                                  workingOptions,
                                  () =>
                                      PcurveApproximation.build(projectionCurve, workingSurface, {
                                          ...workingOptions,
                                          debugEdgeId: edge.id
                                      }),
                                  resolveProjectionPolicy()
                              )
                            : PcurveApproximation.build(projectionCurve, workingSurface, {
                                  ...workingOptions,
                                  debugEdgeId: edge.id
                              })
                        : ((surface.type === 'sphere' && curve.type === 'circle'
                              ? SphericalCircleProjection.buildProjectedCircleUvEvaluator(
                                    projectionCurve,
                                    workingSurface,
                                    ...projectionCurve.domain,
                                    workingOptions
                                )?.surfacePcurve
                              : surface.type === 'cone'
                                ? coneChord
                                : surface.type === 'cylinder' &&
                                    ['line', 'circle'].includes(curve.type) &&
                                    !edge.pcurve &&
                                    projectionEdge === edge
                                  ? PcurveCache.resolveOwnedCylinderEndpointPcurve(
                                        curve,
                                        surface,
                                        scale,
                                        projectionCurve.domain,
                                        workingOptions,
                                        () =>
                                            CylinderEndpointPcurve.buildOrderedPcurve(
                                                projectionCurve,
                                                workingSurface,
                                                projectionCurve.domain,
                                                workingOptions
                                            ),
                                        resolveProjectionPolicy()
                                    )
                                  : ellipseChecksChord
                                    ? null
                                    : CylinderEndpointPcurve.buildOrderedPcurve(
                                          projectionCurve,
                                          workingSurface,
                                          projectionCurve.domain,
                                          workingOptions
                                      )) ??
                          // Pcurve construction continues with the isoparametric test and
                          // interpolation when line fitting rejects the endpoint chord.
                          (surface.type === 'cylinder' && ['line', 'circle'].includes(curve.type)
                              ? AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(
                                    projectionCurve,
                                    workingSurface,
                                    workingOptions
                                )
                              : surface.type === 'cone' && curve.type === 'line'
                                ? AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(
                                      projectionCurve,
                                      workingSurface,
                                      workingOptions
                                  )
                                : null) ??
                          (curve.type === 'ellipse'
                              ? EllipseCylinderPcurve.buildProjectedPcurve(
                                    projectionCurve,
                                    workingSurface,
                                    ...projectionCurve.domain,
                                    workingOptions
                                )
                              : null)))
                if (!pcurve) {
                    return null
                }
                if (meshingRead && (retained || (!coneChord && !pcurve.endpointLineProjectionState))) {
                    meshingRead.allGeneratedChords = false
                }
                if (!retained && !byAnalyticProjection && ['cylinder', 'cone'].includes(surface.type)) {
                    const endpoints =
                        pcurve.workingUnitPcurve?.projectionEndpointUvs ??
                        pcurve.projectionEndpointUvs ??
                        (pcurve.endpointLineProjectionState
                            ? [pcurve.endpointLineProjectionState.probes[0], pcurve.endpointLineProjectionState.probes[3]]
                            : null)
                    if (endpoints) {
                        endpointCache = CylinderWirePcurveContext.updateProjectionEndpointCache(endpointCache, points, endpoints)
                    }
                }
                const parameters = edge.curveMatchesEdgeOrientation === false ? workingDomain.toReversed() : workingDomain
                // Periodic wire shift correction evaluates its midpoint from the stored curve coefficients.
                // Tolerance consumers also inspect the midpoint sample. A tessellator
                // reading pcurve lookup needs only the resulting coefficients.
                const sampleParameters = meshingRead ? parameters : [parameters[0], 0.5 * (parameters[0] + parameters[1]), parameters[1]]
                const samples = sampleParameters.map((parameter) => ({
                    parameter,
                    pcurve,
                    uv:
                        pcurve.type === 'line'
                            ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                            : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
                }))
                wireEntries.push({ edge, workingCurve, domain: workingDomain, pcurve, samples })
            }
            if (wireEntries.length > 1) {
                // A wire can contain the same edge more than once. Preserve the first
                // occurrence used by indexOf while avoiding repeated scans during sort.
                const firstEdgePositions = new Map()
                for (let index = 0; index < edges.length; index += 1) {
                    if (!firstEdgePositions.has(edges[index])) {
                        firstEdgePositions.set(edges[index], index)
                    }
                }
                wireEntries.sort(
                    (first, second) => (firstEdgePositions.get(first.edge) ?? -1) - (firstEdgePositions.get(second.edge) ?? -1)
                )
            }
            if (globalThis.process?.env?.TRACE_CAD_PERIODIC_WIRE_FACE === String(face.id)) {
                console.error(
                    'TRACE_PERIODIC_WIRE_INPUT',
                    JSON.stringify({
                        faceId: face.id,
                        reverseWorkingWire,
                        entries: wireEntries.map((entry) => ({
                            edgeId: entry.edge.id,
                            domain: entry.domain,
                            pcurve: entry.pcurve,
                            samples: entry.samples
                        }))
                    })
                )
            }
            // Each composed representation has already passed periodic wire shift correction on the physical patch.
            // Replaying it on the source cylinder can move its poles by another period before parameter agreement check.
            if (
                wireEntries.every(
                    (entry) => entry.edge.composedCylinderPcurve && entry.pcurve === entry.edge.composedCylinderPcurve.pcurve
                )
            ) {
                entries.push(...wireEntries)
                continue
            }
            const shifted = replayOwnedGeneratedCylinderWirePcurves(
                wireEntries.map((entry) => entry.edge),
                wireEntries.map((entry) => entry.samples),
                reverseWorkingWire,
                // Edge curve repair shifts the stored curves; Perform shifts them again when
                // newly generated pcurves mark that wire fixed. Both transforms round poles.
                edges.some((edge) => !edge.pcurve) ? 2 : 1
            )
            for (const [index, entry] of wireEntries.entries()) {
                entries.push({ ...entry, pcurve: shifted[index][0].pcurve, samples: shifted[index] })
            }
        }
        return { entries, workingSurface, workingUnitScale: scale }
    }

    /**
     * Reads the UV that pcurve construction's endpoint cache holds for a 3D curve endpoint.
     * @param {{point: number[], uv: number[]}[]} cache Endpoints of the previously projected curve, in cache order.
     * @param {number[]} point Endpoint of the curve about to be projected, in working units.
     * @param {number} precision Projection precision in working units.
     * @returns {number[]|null} UV of the first cached endpoint within the precision, or null.
     */
    static #cachedEndpointUv(cache, point, precision) {
        for (let index = 0; index < cache.length; index += 1) {
            if (CylinderWirePcurveContext.#squaredDistance(cache[index].point, point) < precision * precision) {
                return cache[index].uv ?? null
            }
        }
        return null
    }

    /**
     * Keeps environment-driven projection diagnostics on the full, observable wire path.
     * @returns {boolean} Whether the input meets the wire projection tracing condition.
     */
    static isWireProjectionTracing() {
        return StepMeshingScope.isTracing('TRACE_CAD_')
    }

    /**
     * Applies pcurve construction's two-endpoint cache order after an accepted chord or interpolation.
     * @param {unknown[]} cache Cache used by the operation.
     * @param {{ first: number[], last: number[] }} points Input points supplying `first`, `last`.
     * @param {number[]} endpoints Endpoints used by the operation.
     * @returns {{ point: unknown, uv: unknown }[]} Value.
     */
    static updateProjectionEndpointCache(cache, points, endpoints) {
        let reverse = false
        if (cache.length) {
            // Pcurve construction compares 3D distance and applies a strict linear tolerance limit.
            const firstDistance = Math.sqrt(CylinderWirePcurveContext.#squaredDistance(cache[0].point, points.first))
            const lastDistance = Math.sqrt(CylinderWirePcurveContext.#squaredDistance(cache[0].point, points.last))
            reverse = firstDistance > lastDistance && lastDistance < 1e-7
        }
        const result = [
            { point: points.first, uv: endpoints[0] },
            { point: points.last, uv: endpoints[1] }
        ]
        return reverse ? result : result.reverse()
    }

    /**
     * Resolves transfer-time B-spline parameters or the analytic supporting interval.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `start`, `end`.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current cylinder owner domain.
     */
    static resolveCylinderOwnerDomain(edge, curve, settings) {
        const retained = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        if (retained) {
            return retained
        }
        if (curve.type !== 'bspline_curve') {
            return resolveTrimmedCurveParameterRange(edge, curve, settings)
        }
        const parameters = sortedNumericRange(
            [edge.start, edge.end].map((point) => StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings))
        )
        return parameters.every(Number.isFinite) && parameters[1] > parameters[0] ? parameters : curve.domain.slice()
    }

    /**
     * Transfers geometric lengths while retaining the supporting curve's parameter convention.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `origin`, `radius`.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {object} Value.
     */
    static #scaleCylinderOwnerCurve(curve, domain, scale) {
        if (curve.type === 'bspline_curve') {
            return { ...curve, domain, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
        }
        return {
            ...curve,
            domain: domain.map((parameter) => (curve.type === 'line' ? parameter * scale : parameter)),
            origin: curve.origin.map((value) => value * scale),
            ...(curve.type === 'line' ? { direction: resolveTransferredLineDirection(curve, scale) } : {}),
            ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
            ...(curve.type === 'ellipse' ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {})
        }
    }

    /**
     * Measures endpoint cache distance in 3D point operation order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(first, second) {
        const x = first[0] - second[0],
            y = first[1] - second[1],
            z = first[2] - second[2]
        return x * x + y * y + z * z
    }
}

/**
 * Removes cylinder wires proven small by small wire area check.
 * Its 23-point 3D curve cross-product test precedes the surface-area/length test.
 * For nonrational pcurves, Green's formula bounds cylinder area by half the
 * V control-hull span times U total variation and radius. This proves removal
 * without replacing the signed surface integral by a sampling estimate.
 * @param {object} face Cylinder with multiple transferred wires.
 * @param {object} surface Source-unit cylindrical support.
 * @param {object} settings Working-unit transfer tolerances.
 * @returns {object} Face with removable wires omitted, or the original face.
 */
export function removeSmallCylinderWires(face, surface, settings) {
    if (surface?.type !== 'cylinder' || face.bounds.length < 2) {
        return face
    }
    if (!face.bounds.some((bound) => bound.edges.length && bound.edges.every((edge) => edge.curveType === 'LINE'))) {
        return face
    }
    const context = CylinderWirePcurveContext.buildContext(face, surface, settings)
    if (!context) {
        return face
    }
    const scale = context.workingUnitScale
    const precision =
        Number(settings.workingRepairPrecision) ||
        (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7 / scale) * scale
    const bounds = face.bounds.filter((bound) => {
        const entries = bound.edges.map((edge) => context.entries.find((entry) => entry.edge === edge))
        if (!entries.length || entries.some((entry) => !entry || entry.workingCurve.type !== 'line')) {
            return true
        }
        let variation = 0
        let vMin = Infinity
        let vMax = -Infinity
        const evaluators = []
        for (const entry of entries) {
            const pcurve = entry.pcurve
            const evaluation = buildRetainedPcurveEvaluation(pcurve)
            if (!evaluation || pcurve.weights?.some((value) => value !== 1)) {
                return true
            }
            evaluators.push(evaluation.evaluateUv)
            const controls = pcurve.type === 'line' ? entry.domain.map(evaluation.evaluateUv) : pcurve.controlPoints
            for (let index = 0; index < controls.length; index += 1) {
                vMin = Math.min(vMin, controls[index][1])
                vMax = Math.max(vMax, controls[index][1])
                if (index) {
                    variation += Math.abs(controls[index][0] - controls[index - 1][0])
                }
            }
        }
        const length = entries.reduce((sum, entry) => sum + entry.domain[1] - entry.domain[0], 0)
        const areaBound = 0.5 * context.workingSurface.radius * (vMax - vMin) * variation
        if (!(areaBound < 0.5 * length * precision)) {
            return true
        }
        const centerUv = [0, 0]
        const count = 23 // Sample both endpoints and 21 interior points for the area estimate.
        const inverse = 1 / (count - 1)
        for (let edgeIndex = 0; edgeIndex < entries.length; edgeIndex += 1) {
            const entry = entries[edgeIndex]
            const domain = entry.edge.curveMatchesEdgeOrientation === false ? entry.domain.toReversed() : entry.domain
            const evaluateUv = evaluators[edgeIndex]
            for (let index = 1; index < count; index += 1) {
                const uv = evaluateUv(inverse * ((count - 1 - index) * domain[0] + index * domain[1]))
                centerUv[0] += uv[0]
                centerUv[1] += uv[1]
            }
        }
        const center = AnalyticGeometry.evaluateSurface(
            context.workingSurface,
            centerUv.map((value) => value / (entries.length * (count - 1)))
        ).position
        let previous = null
        let previousPoint = null
        let sampledLength = 0
        const cross = [0, 0, 0]
        for (const entry of entries) {
            const domain = entry.edge.curveMatchesEdgeOrientation === false ? entry.domain.toReversed() : entry.domain
            for (let index = 0; index < count; index += 1) {
                const point = CurveGeometry.evaluatePoint(entry.workingCurve, inverse * ((count - 1 - index) * domain[0] + index * domain[1]))
                const vector = point.map((value, axis) => value - center[axis])
                if (previous) {
                    cross[0] += previous[1] * vector[2] - previous[2] * vector[1]
                    cross[1] += previous[2] * vector[0] - previous[0] * vector[2]
                    cross[2] += previous[0] * vector[1] - previous[1] * vector[0]
                    sampledLength += Math.hypot(...point.map((value, axis) => value - previousPoint[axis]))
                }
                previous = vector
                previousPoint = point
            }
        }
        return !(Math.hypot(...cross) < sampledLength * precision)
    })
    return bounds.length > 0 && bounds.length < face.bounds.length ? { ...face, bounds } : face
}
