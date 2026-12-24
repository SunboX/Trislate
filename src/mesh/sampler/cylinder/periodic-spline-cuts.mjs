import { PlanarCurveIntersections } from '../../../brep/intersections/curve-intersections.mjs'
import { BsplineEvaluationTrace } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { ConeRange } from '../bands/conical/cone-range.mjs'
import { CylinderWirePcurveContext } from './wire-pcurve-context.mjs'
import { SphericalPoleSeam } from '../sphere/patches/boundaries/periodic-seams.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint, WorkingUv, evaluateTransferredEllipsePoint } from '../geometry/working-point.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { CylinderBoundaryPcurves } from './boundary-pcurves.mjs'
import { AnalyticCurveTessellation } from '../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { EdgeSamplingSettings, hasCallbackSetting } from '../sampling/edge-settings.mjs'
import { PeriodicSeam } from '../periodic/missing-seam.mjs'
import { PcurveRailSampling } from '../bspline/rails/curve-on-surface-sampling.mjs'
import { PeriodicReplacementRange } from '../periodic/seam-edge-sampling.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import {
    resolvePeriodicCutEndpoint,
    PeriodicCutPlacement,
    SplineCutRecords,
    SplineDivision,
    resolvePeriodicGridLineCutParameters
} from '../periodic/seam-cuts.mjs'
import { RepeatedWire } from '../periodic/wire-domain.mjs'
import { intersectMonotonePcurveWithVerticalLine } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { evaluateTrimmedPeriodicPcurveUv } from '../pcurves/analytic-pcurves.mjs'
import { sampleProjectedLineEdge } from '../sampling/projected-line-samples.mjs'
import { NumericOrder, LongLists } from '../../../runtime/data-utils.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameters.mjs'

/** Splits projected cylinder splines at periodic cuts. */
export class CylinderSplineCuts {
    static #ownerContexts = new WeakMap()

    /**
     * Cuts a stored pcurve against shell assembly's vertical periodic boundaries.
     * Its complete basis survives edge range copy; each new physical ellipse or B-spline
     * edge is tessellated independently over its retained interval before healing.
     * @param {object} chain Physical curve with its complete stored spline pcurve.
     * @param {number} seam Periodic patch's lower U.
     * @param {object} surface Periodic analytic support in document coordinates.
     * @param {object} settings Edge tessellation settings.
     * @param {number|null} [faceId=null] Current physical face for shared-edge projection.
     * @param {number} [compositionPeriod] Span between the two prepared composite grid joints.
     * @returns {object[]|null} Replacement physical edge pieces, or an unsupported curve family.
     */
    static splitPeriodicCylinderSplineChain(chain, seam, surface, settings, faceId = null, compositionPeriod = seam + PERIOD - seam) {
        if (!['line', 'ellipse', 'bspline_curve'].includes(chain.curve.type)) {
            return null
        }
        const pcurve = chain.samples[0].pcurve
        const ownerCuts = SplineDivision.listCuts(chain.edge, chain.domain, settings)
        const allIntersections = Number.isFinite(seam)
            ? CylinderSplineCuts.resolvePeriodicPcurveIntersections(pcurve, chain.domain, seam, compositionPeriod)
            : []
        const retainedJunctions = []
        const intersections = allIntersections.filter((intersection) => {
            const endpoint =
                chain.curve.type === 'bspline_curve' ? resolvePeriodicCutEndpoint(chain, intersection, surface, settings) : null
            if (endpoint === null) {
                return true
            }
            retainedJunctions.push({ parameter: chain.domain[endpoint], lineParameter: intersection.lineParameter })
            return false
        })
        const cuts = [
            ...chain.domain,
            ...ownerCuts.map((cut) => cut.parameter),
            ...intersections.map((intersection) => intersection.parameter)
        ]
        cuts.sort((first, last) => first - last)
        const uniqueCuts = cuts.filter((value, index) => index === 0 || value - cuts[index - 1] > 1e-9)
        const intervals = uniqueCuts.slice(1).map((last, index) => [uniqueCuts[index], last])
        if (chain.reversed) {
            const owners = settings.edgeOwnerSamplingInputs?.get(chain.edge.id) ?? []
            const index = faceId === null ? -1 : owners.findIndex((owner) => owner.faceId === faceId)
            const laterOwners = index < 0 ? [] : owners.slice(index + 1)
            const late = ownerCuts.filter(
                (cut) =>
                    laterOwners.some((owner) => owner.faceId === cut.faceId) &&
                    !intersections.some((intersection) => Math.abs(intersection.parameter - cut.parameter) <= 1e-9)
            )
            const groups = []
            for (const interval of intervals) {
                if (groups.length && late.some((cut) => Math.abs(cut.parameter - interval[0]) <= 1e-9)) {
                    groups.at(-1).push(interval)
                } else {
                    groups.push([interval])
                }
            }
            // Wire splitting records the replacement container in forward order. Topology replacement
            // composes its children's signs without reversing the stored child list.
            intervals.splice(0, intervals.length, ...groups.reverse().flat())
        }
        return intervals.map((interval) => {
            const [first, last] = interval
            const copied =
                chain.curve.type === 'ellipse' && (Number.isFinite(seam) || intervals.length > 1)
                    ? PeriodicReplacementRange.copyPeriodicPcurveRange(pcurve, chain.domain, interval, PERIOD, Number.isFinite(seam))
                    : {
                          domain:
                              Number.isFinite(seam) || intervals.length > 1
                                  ? PeriodicReplacementRange.copyEdgeReplacementRange(...chain.domain, first, last)
                                  : [first, last],
                          pcurve
                      }
            const copiedDomain = copied.domain
            const basis = copied.pcurve
            const endpoints = copiedDomain.map((parameter) => ({
                parameter,
                pcurve: basis,
                uv: ProjectedPcurveEvaluation.evaluateUv(basis, parameter)
            }))
            const middleU = ProjectedPcurveEvaluation.evaluateUv(basis, 0.5 * (copiedDomain[0] + copiedDomain[1]))[0]
            const difference = middleU - (seam + PERIOD / 2)
            const shift =
                !Number.isFinite(seam) || Math.abs(difference) <= PERIOD / 2
                    ? 0
                    : (difference > 0 ? -PERIOD : PERIOD) * Math.floor(Math.abs(difference) / PERIOD + 0.5)
            CylinderBoundaryPcurves.translateOrderedPcurveChain(endpoints, shift)
            const retained = endpoints[0].pcurve
            let parameters
            let evaluatedSamples = null
            if (chain.curve.type === 'ellipse') {
                parameters = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(
                    chain.curve,
                    copiedDomain[0],
                    copiedDomain[1],
                    EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
                )
            } else if (chain.curve.type === 'line') {
                evaluatedSamples = sampleProjectedLineEdge(chain.edge, surface, settings, basis, { domain: copiedDomain })
                if (chain.edge.curveMatchesEdgeOrientation === false) {
                    evaluatedSamples.reverse()
                }
                parameters = evaluatedSamples.map((sample) => sample.parameter)
            } else {
                const edge = {
                    ...TransferredEdgeRange.limitEdge(chain.edge, copiedDomain),
                    start: AnalyticGeometry.evaluateSurface(
                        surface,
                        ProjectedPcurveEvaluation.evaluateUv(basis, chain.edge.curveMatchesEdgeOrientation === false ? last : first)
                    ).position,
                    end: AnalyticGeometry.evaluateSurface(
                        surface,
                        ProjectedPcurveEvaluation.evaluateUv(basis, chain.edge.curveMatchesEdgeOrientation === false ? first : last)
                    ).position
                }
                const evaluation = {
                    pcurve: basis,
                    /**
                     * Evaluates the copied interval without refitting its complete stored basis.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                     */
                    evaluateUv(parameter) {
                        return ProjectedPcurveEvaluation.evaluateUv(basis, parameter)
                    }
                }
                evaluatedSamples = PcurveRailSampling.sampleBsplineEdgeSamplesFromEvaluation(
                    edge,
                    chain.curve,
                    surface,
                    settings,
                    evaluation,
                    {
                        parameterOrder: 'curve'
                    }
                )
                parameters = evaluatedSamples.map((sample) => sample.parameter)
            }
            return {
                ...chain,
                domain: copiedDomain,
                // Shell assembly locates the cutting-line vertex on the original pcurve.
                // Edge range copy can subsequently move a periodic 3D curve child to another turn.
                compositionSourceDomain: interval,
                // Wire splitting along a line moves a temporary 2D curve into the cutting grid. Shell wire collection
                // passes the unchanged physical curve to periodic wire shift correction.
                ...(shift !== 0 ? { compositionPcurve: basis } : {}),
                samples: parameters.map((parameter, index) => {
                    const uv = evaluateTrimmedPeriodicPcurveUv(retained, parameter, copiedDomain)
                    const sourceParameter = index === 0 ? first : index === parameters.length - 1 ? last : parameter
                    const cutEndpoint =
                        (index === 0 || index === parameters.length - 1) &&
                        sourceParameter > chain.domain[0] + 1e-9 &&
                        sourceParameter < chain.domain[1] - 1e-9
                    const sharedCut = cutEndpoint && ownerCuts.find((cut) => Math.abs(cut.parameter - sourceParameter) < 1e-9)
                    return {
                        parameter,
                        pcurve: retained,
                        uv,
                        compositionLineParameter: [...intersections, ...retainedJunctions].find(
                            (intersection) => intersection.parameter === sourceParameter
                        )?.lineParameter,
                        position:
                            (index > 0 && index < parameters.length - 1 ? evaluatedSamples?.[index].position : null) ??
                            chain.samples.find((sample) => sample.parameter === sourceParameter)?.position ??
                            (sharedCut
                                ? sharedCut.position
                                : cutEndpoint
                                  ? CylinderSplineCuts.#evaluatePeriodicCutSurfacePoint(surface, pcurve, sourceParameter, settings)
                                  : chain.curve.type === 'ellipse'
                                    ? evaluateTransferredEllipsePoint(chain.curve, parameter, settings)
                                    : chain.curve.type === 'line'
                                      ? CurveGeometry.evaluatePoint(chain.curve, parameter)
                                      : BsplineCurve.evaluateDerivatives(chain.curve, parameter, 0)[0])
                    }
                })
            }
        })
    }

    /**
     * Resolves vertical-line intersections within a complete stored pcurve basis.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {(number|undefined)[]} domain Admissible parameter range for the operation.
     * @param {number} seam Seam used by the operation.
     * @returns {number[]} Periodic pcurve cut parameters.
     */
    static resolvePeriodicPcurveCutParameters(pcurve, domain, seam) {
        return CylinderSplineCuts.resolvePeriodicPcurveIntersections(pcurve, domain, seam).map(
            (intersection) => intersection.parameter
        )
    }

    /**
     * Retains both shell assembly intersection parameters before copied-edge endpoint evaluation.
     * 2D curve intersection's line parameter comes from its complete curve adaptor; the newly
     * trimmed pcurve's local position evaluation can round the same point differently.
     * @param {object} pcurve Stored periodic pcurve.
     * @param {number[]} domain Increasing retained edge range.
     * @param {number} seam Vertical cutting-line coordinate.
     * @param {number} [compositionPeriod] Span between the actual joint coordinates of the prepared patch.
     * @param {boolean} [includesEnds=false] Whether to report crossings that are closer to an end than the parameter tolerance.
     * @returns {{parameter: number, lineParameter: number}[]} Crossing parameters, strictly interior ones unless the ends are included.
     */
    static resolvePeriodicPcurveIntersections(pcurve, domain, seam, compositionPeriod = seam + PERIOD - seam, includesEnds = false) {
        if (pcurve.type === 'line') {
            return resolvePeriodicGridLineCutParameters(pcurve, domain, seam, compositionPeriod, includesEnds).map((parameter) => ({
                parameter,
                // 2D intersection results stores the ordinate in the transferred 2D curve coordinate
                // system, including cone slant V and extrusion working units.
                lineParameter: ProjectedPcurveEvaluation.evaluateParameters(pcurve.workingUnitPcurve ?? pcurve, parameter)[1]
            }))
        }
        const source = pcurve.workingUnitPcurve ?? pcurve
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        const untraced = !flags.curveCache && !flags.isoCache
        // A curve strictly between two adjacent grid lines has no crossing. Most owners of a shared
        // spline lie there, so test its pole box before comparing or solving anything.
        if (untraced && PeriodicCutPlacement.excludesSpline(source, domain, seam, compositionPeriod)) {
            return []
        }
        /**
         * Tells whether the caller wants a crossing.
         * @param {{parameter: number}} cut Crossing within the edge range.
         * @returns {boolean} Whether it is far enough from both ends.
         */
        const isWanted = ({ parameter }) => includesEnds || (parameter > domain[0] + 1e-9 && parameter < domain[1] - 1e-9)
        const query = untraced ? SplineCutRecords.find(source, domain, seam, compositionPeriod) : null
        if (query?.cuts) {
            return SplineCutRecords.copy(query.cuts.filter(isWanted))
        }
        const hull = source.controlPoints
        const minimum = LongLists.minimum(hull.map((point) => point[0]))
        const maximum = LongLists.maximum(hull.map((point) => point[0]))
        const vMin = LongLists.minimum(hull.map((point) => point[1])) - 1
        const vMax = LongLists.maximum(hull.map((point) => point[1])) + 1
        const shift = PeriodicCutPlacement.shift(minimum, seam, compositionPeriod)
        let working = { ...source, controlPoints: hull.map(([u, v]) => [u + shift, v, 0]) }
        const upperDifference = maximum + shift - seam
        const nextShift = upperDifference > 0 ? -compositionPeriod : compositionPeriod
        const iterations = Math.trunc(1 + Math.abs(upperDifference) / compositionPeriod)
        const cuts = []
        for (let iteration = 0; iteration < iterations; iteration += 1) {
            // Shell assembly translates the stored coefficients before intersection.
            // Solving at seam + n*period against an untranslated basis loses the
            // root's rounding, which later determines endpoint ownership.
            const adaptor = {
                ...working,
                /**
                 * Evaluates the stored 2D curve for polygon intersection.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {unknown} Value produced by the current operation.
                 */
                value(parameter) {
                    return this.derivatives(parameter).point
                },
                /**
                 * Retains the complete translated basis during axis-line intersection.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {{ point: number[], d1: number[], d2: number[] }} Value.
                 */
                derivatives(parameter) {
                    const [point, d1, d2] = BsplineCurve.evaluateDerivatives(working, parameter, 2)
                    return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
                }
            }
            const line = {
                type: 'line',
                domain: [vMin, vMax],
                /**
                 * Evaluates the vertical cutting line.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Value produced by the current operation.
                 */
                value(parameter) {
                    return [seam, parameter]
                },
                /**
                 * Supplies the line's constant derivative.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {{ point: unknown[], d1: number[], d2: number[] }} Value.
                 */
                derivatives(parameter) {
                    return { point: [seam, parameter], d1: [0, 1], d2: [0, 0] }
                }
            }
            const implicitRoots = intersectMonotonePcurveWithVerticalLine(working, domain, seam)
            const naturalDomain = [working.knotVector[working.degree], working.knotVector[working.knotVector.length - working.degree - 1]]
            const parameters =
                implicitRoots ??
                PlanarCurveIntersections.intersect(line, line.domain, adaptor, domain, { tolerance: 1e-10 }).points.map((point) => point[1])
            const completeAdaptor = { ...working, domain: naturalDomain }
            for (const parameter of parameters) {
                // Intersection parameter recovery evaluates the parametric
                // adaptor, then asks the implicit line for its parameter.
                // A two-curve Newton ordinate can differ by one ulp even
                // when its curve parameter already equals the root.
                const lineParameter = BsplineCurve.evaluateAdaptorPoint(completeAdaptor, parameter, naturalDomain)[1]
                cuts.push({ parameter, lineParameter })
            }
            working = { ...working, controlPoints: working.controlPoints.map(([u, v]) => [u + nextShift, v, 0]) }
        }
        if (query) {
            SplineCutRecords.retain(query, cuts)
        }
        return cuts.filter(isWanted)
    }

    /**
     * Face repair passes the repaired temporary face straight to shell assembly. The vertical cutting line can read
     * its stored elliptical sections, circular isoparameters, and spline rails with a complete physical transfer.
     * @param {object} face Oriented donor bounds.
     * @param {object} surface Private cylindrical support in document units.
     * @param {object} settings Unit and projection context of this face visit.
     * @param {Map<object,object>} wires Complete repaired wires from the current missing seam repair call.
     * @returns {object|null} The retained working curves, or null if a second full wire transfer is needed.
     */
    static readPeriodicConicDonorWires(face, surface, settings, wires) {
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
        const entries = []
        for (const bound of face.bounds) {
            const wire = wires.get(bound)
            if (!wire?.occurrences.length) {
                return null
            }
            const edges = new Map(bound.edges.map((edge) => [edge.id, edge]))
            if (edges.size !== bound.edges.length) {
                return null
            }
            const reversed = (face.sameSense !== false) !== (bound.sameSense !== false)
            const ordered = reversed ? wire.occurrences.toReversed() : wire.occurrences
            const represented = new Set()
            for (const occurrence of ordered) {
                const edge = edges.get(occurrence.sourceEdgeId)
                if (!edge || edge.pcurve || edge.composedCylinderPcurve || occurrence.parameters?.length !== 2) {
                    return null
                }
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                const pcurve = occurrence.pcurve?.workingUnitPcurve ?? (scale === 1 ? occurrence.pcurve : null)
                const transferredSpline = curve.type === 'bspline_curve' && PeriodicSeam.hasCompleteSplineRepresentations(wire)
                if (!pcurve || (!transferredSpline && curve.type !== 'ellipse' && !(curve.type === 'circle' && pcurve.type === 'line'))) {
                    return null
                }
                if (pcurve.type !== 'bspline_curve' && pcurve.type !== 'line') {
                    return null
                }
                entries.push({ edge, pcurve, domain: NumericOrder.ascending(occurrence.parameters) })
                represented.add(edge)
            }
            if (represented.size !== edges.size) {
                return null
            }
        }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        return { entries, workingSurface, workingUnitScale: scale }
    }

    /**
     * Reuses physical replacements introduced by periodic owners of the shared edge.
     * The optional face boundary follows topology replacement's chronological healing context:
     * only predecessors can donate cuts before a new owner chooses its seam.
     * @param {object} edge Shared ellipse or B-spline edge.
     * @param {number[]} domain Original increasing curve range.
     * @param {object} settings Working units and shared owner topology.
     * @param {number|null} [beforeFaceId=null] Current healing owner, or all owners.
     * @returns {object[]} Interior parameters and their authoritative shared vertices.
     */
    static resolvePeriodicCylinderOwnerCuts(edge, domain, settings, beforeFaceId = null) {
        const ownerMap = settings.edgeOwnerSamplingInputs
        if (!(ownerMap instanceof Map)) {
            return []
        }
        const cuts = []
        const owners = ownerMap.get(edge.id) ?? []
        const currentIndex = beforeFaceId === null ? -1 : owners.findIndex((owner) => owner.faceId === beforeFaceId)
        const donors = currentIndex < 0 ? owners : owners.slice(0, currentIndex)
        for (const owner of donors) {
            if (!['cylinder', 'cone', 'sphere'].includes(owner.surface?.type)) {
                continue
            }
            const state =
                owner.surface.type === 'cylinder' && !PcurveCache.isProjectionTracing()
                    ? StepMeshingScope.getPrivateStepGeometryState(owner.surface)
                    : null
            // The original graph cache belongs to caller-owned and diagnostic inputs. A
            // retained wire belongs to both the immutable descriptor and this transfer.
            const cache = state ? (state.periodicDonorContexts ??= new WeakMap()) : CylinderSplineCuts.#ownerContexts
            let contexts = cache.get(ownerMap)
            if (!contexts) {
                contexts = new Map()
                cache.set(ownerMap, contexts)
            }
            const key = `${owner.faceId}|${settings.lengthUnitScale}|${settings.modelPrecision}|${settings.repairPrecision}`
            if (contexts.get(key)?.preparing !== false) {
                // The first request also heals this owner. A repeated request only reads the finished context.
                RepeatedWire.markOpenRead()
            }
            if (!contexts.has(key)) {
                // Only an uncached owner reads its oriented bounds. The owner records are plain data built by
                // EdgePointAccess, so skipping this read for a cached key changes no value or exception.
                const face = {
                    id: owner.faceId,
                    sameSense: owner.faceSameSense,
                    bounds: owner.faceBoundEdges.map((edges, index) => ({
                        edges,
                        sameSense: owner.faceBoundSameSenses[index] !== false,
                        ...(Array.isArray(owner.faceBoundVertices?.[index])
                            ? {
                                  loopType: 'vertex',
                                  vertex: owner.faceBoundVertices[index],
                                  periodicConicalApex: owner.faceBoundPeriodicConicalApices?.[index]
                              }
                            : {})
                    }))
                }
                // Topology replacement owner preparation can recursively request a preceding owner.
                // Publish its in-progress identity before traversing that dependency graph.
                contexts.set(key, { seam: NaN, context: null, preparing: true })
                const spherical = owner.surface.type === 'sphere'
                const sphericalContext = spherical
                    ? CylinderWirePcurveContext.buildContext(face, owner.surface, {
                          ...settings,
                          replaySharedEdgeReplacements: true,
                          samplePolygons: false
                      })
                    : null
                const wires =
                    state &&
                    !settings.periodicPcurveOccurrences &&
                    !settings.storedPcurveProjectionCache &&
                    !settings.activeHealingFaceIds?.size &&
                    !hasCallbackSetting(settings)
                        ? new Map()
                        : null
                const seam = spherical
                    ? CylinderSplineCuts.#resolveSphericalSingularOwnerSeam(sphericalContext, face)
                    : PeriodicSeam.resolvePeriodicMissingSeamAnchor(
                          face,
                          owner.surface,
                          PERIOD,
                          { ...settings, includeSingleClosedRail: true },
                          wires
                      )
                const retained =
                    wires && Number.isFinite(seam)
                        ? CylinderSplineCuts.readPeriodicConicDonorWires(face, owner.surface, settings, wires)
                        : null
                contexts.set(key, {
                    seam,
                    context: spherical
                        ? Number.isFinite(seam)
                            ? sphericalContext
                            : null
                        : Number.isFinite(seam)
                          ? (retained ??
                            CylinderWirePcurveContext.buildContext(face, owner.surface, {
                                ...settings,
                                replaySharedEdgeReplacements: true,
                                samplePolygons: false
                            }))
                          : null,
                    preparing: false
                })
            }
            const { seam, context } = contexts.get(key)
            if (context?.entries.some((entry) => entry.edge.id === edge.id)) {
                // Wire assignment to surface patches copies even an unsplit edge before pcurve reassignment.
                // Edge range copy evaluates first + beta*(last-first), including beta=1.
                // Later owners project that copied 3D curve interval independently.
                const previousRange = cuts.computedCopiedDomain ?? domain
                cuts.computedCopiedDomain = PeriodicReplacementRange.copyEdgeReplacementRange(...previousRange, ...previousRange)
            }
            if (globalThis.process?.env?.TRACE_CAD_PERIODIC_SPLINE_CUT_EDGE === String(edge.id)) {
                console.error(
                    'TRACE_PERIODIC_SPLINE_CUT_OWNER',
                    JSON.stringify({
                        edgeId: edge.id,
                        faceId: owner.faceId,
                        seam,
                        entries: context?.entries
                            .filter((entry) => entry.edge.id === edge.id)
                            .map(({ domain, pcurve }) => ({ domain, pcurve }))
                    })
                )
            }
            for (const entry of context?.entries.filter((entry) => entry.edge.id === edge.id && entry.pcurve?.controlPoints) ?? []) {
                for (const intersection of CylinderSplineCuts.#readDonorCutParameters(entry, seam, owner.surface)) {
                    // Endpoint reuse reads the donor occurrence's current vertices and tolerances.
                    RepeatedWire.readEdge(entry.edge, settings)
                    const curve = AnalyticGeometry.describeCurve(entry.edge.curve)
                    const parameter = intersection + PeriodicReplacementRange.measureTurns(curve, intersection, domain)
                    const sourcePcurve = {
                        ...entry.pcurve,
                        parameterScaleFactor: entry.pcurve.parameterScaleFactor ? [1, entry.pcurve.parameterScaleFactor[1] * context.workingUnitScale] : null,
                        controlPoints: entry.pcurve.controlPoints.map(([u, v]) => [u, v / context.workingUnitScale, 0])
                    }
                    const reusedEndpoint =
                        curve.type === 'bspline_curve' && owner.surface.type !== 'sphere'
                            ? resolvePeriodicCutEndpoint(
                                  { edge: entry.edge, curve, domain: entry.domain, samples: [{ pcurve: sourcePcurve }] },
                                  { parameter: intersection },
                                  owner.surface,
                                  settings
                              )
                            : null
                    if (reusedEndpoint !== null) {
                        continue
                    }
                    if (
                        parameter <= domain[0] + 1e-9 ||
                        parameter >= domain[1] - 1e-9 ||
                        cuts.some((cut) => Math.abs(cut.parameter - parameter) < 1e-9)
                    ) {
                        continue
                    }
                    // Wire splitting along a line lifts 2D curve point evaluation directly.
                    // The adaptor's polynomial cache belongs to later mesh sampling
                    // and can produce a different authoritative shared cut vertex.
                    const uv = ProjectedPcurveEvaluation.evaluateParameters(entry.pcurve, intersection)
                    const surfaceUv = entry.pcurve.parameterScaleFactor ? WorkingUv.read(uv, entry.pcurve.parameterScaleFactor) : null
                    const workingPoint =
                        owner.surface.type === 'cone' && surfaceUv
                            ? ConeRange.evaluatePoint(context.workingSurface, surfaceUv)
                            : AnalyticGeometry.evaluateSurface(context.workingSurface, uv).position
                    if (globalThis.process?.env?.TRACE_CAD_PERIODIC_SPLINE_CUT_EDGE === String(edge.id)) {
                        console.error(
                            'TRACE_PERIODIC_SPLINE_CUT_VERTEX',
                            JSON.stringify({
                                edgeId: edge.id,
                                faceId: owner.faceId,
                                parameter,
                                uv,
                                surfaceUv,
                                workingPoint,
                                surface: context.workingSurface
                            })
                        )
                    }
                    cuts.push({
                        parameter,
                        faceId: owner.faceId,
                        position: WorkingPoint.retain(
                            workingPoint.map((value) => value / context.workingUnitScale),
                            workingPoint,
                            context.workingUnitScale
                        )
                    })
                }
            }
        }
        return cuts
    }

    /**
     * Creates an edge splitting vertex from the original stored pcurve before edge range copy and mesh healing.
     * @param {object} surface Source periodic support.
     * @param {object} pcurve Original coefficient representation.
     * @param {number} parameter Intersection parameter before interval copying.
     * @param {object} settings Working-unit context.
     * @returns {number[]} Source-coordinate point retaining authoritative transferred XYZ.
     */
    static #evaluatePeriodicCutSurfacePoint(surface, pcurve, parameter, settings) {
        const scale = Number(settings.lengthUnitScale) || 1
        const uv = ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
        const surfaceUv = pcurve.parameterScaleFactor ? WorkingUv.read(uv, pcurve.parameterScaleFactor) : null
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const workingUv = surfaceUv ?? [
            uv[0],
            surface.type === 'sphere'
                ? uv[1]
                : surface.type === 'cone'
                  ? uv[1] * (scale / Trigonometry.cos(surface.semiAngle))
                  : uv[1] * scale
        ]
        const point =
            surface.type === 'cone'
                ? ConeRange.evaluatePoint(workingSurface, workingUv)
                : AnalyticGeometry.evaluateSurface(workingSurface, workingUv).position
        return WorkingPoint.retain(
            point.map((value) => value / scale),
            point,
            scale
        )
    }

    /**
     * Wire splitting along a line intersects a retained donor occurrence once before wire splitting records its replacements.
     * The donor's private entry fixes both its 2D curve range and its owner's seam. Keep only its numerical roots;
     * endpoint tolerance checks, chronological filtering and new lifted vertices belong to each caller.
     * @param {object} entry Repaired pcurve occurrence from the donor's completed wire context.
     * @param {number} seam Vertical boundary of that context.
     * @param {object} surface Transferred donor support.
     * @returns {number[]} Read-only parameters in original intersection order.
     */
    static #readDonorCutParameters(entry, seam, surface) {
        const state = StepMeshingScope.getUnobservedGeometryState(surface)
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        if (!state || !PcurveCache.getPreparedTransferStorage() || flags.curveCache || flags.isoCache) {
            return CylinderSplineCuts.resolvePeriodicPcurveCutParameters(entry.pcurve, entry.domain, seam)
        }
        const parameters = (state.periodicDonorParameters ??= new WeakMap())
        let roots = parameters.get(entry)
        if (!roots) {
            roots = CylinderSplineCuts.resolvePeriodicPcurveCutParameters(entry.pcurve, entry.domain, seam)
            parameters.set(entry, roots)
        }
        return roots
    }

    /**
     * Resolves missing seam repair's generated spherical pole edge for one open U wire.
     * Face repair creates its opposite degenerate U line over [0,2*pi]; its zero
     * endpoint competes with common endpoints in the seam search. Two open wires require
     * their actual mutual endpoint search and are left to that separate path.
     * @param {object|null} context Stored owner pcurves.
     * @param {object} face Original owner wires.
     * @returns {number} Pole seam, or NaN without the singular-wire contract.
     */
    static #resolveSphericalSingularOwnerSeam(context, face) {
        if (!context) {
            return NaN
        }
        const open = face.bounds.filter((bound) => {
            const entries = context.entries.filter((entry) => bound.edges.includes(entry.edge))
            const winding = entries.reduce((sum, entry) => sum + entry.samples.at(-1).uv[0] - entry.samples[0].uv[0], 0)
            return Math.abs(Math.abs(winding) - PERIOD) < 0.1 * PERIOD
        })
        if (open.length !== 1) {
            return NaN
        }
        const entries = context.entries.filter((entry) => open[0].edges.includes(entry.edge))
        return SphericalPoleSeam.resolvePoleSeamAnchor(entries.at(-1).samples.at(-1).uv[0])
    }
}

const PERIOD = Math.PI * 2

/**
 * Measures an ellipse which the missing seam of its cylindrical owner cuts into several physical edges.
 *
 * Curve projection onto a surface interpolates the pcurve of an ellipse through 23 projected points.
 * Approximation error check probes 23 stations of the edge range, so on the complete edge every station
 * is an interpolation node and the deviation vanishes. Missing seam repair lets shell assembly cut
 * the edge where its pcurve crosses the new seam. The children keep the trimmed pcurve of the complete edge, and
 * Edge parameter alignment probes each of them on its own range. Those stations lie between the nodes and
 * report the interpolation error, which topology repair stores as the tolerance of the child edge.
 *
 * @param {object} edge Owner-local edge occurrence.
 * @param {object} surface Owner support in document coordinates.
 * @param {{owningFace?: object, workingLengthScale?: number, lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number}} [options={}]
 * Owner face and transfer context.
 * @returns {number} Largest child tolerance in document units, or zero when the owner keeps the edge complete.
 */
export function resolveEllipseSeamSplitTolerance(edge, surface, options = {}) {
    const face = options.owningFace
    const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
    // Missing seam repair looks for two wires which are open in the periodic direction.
    if (surface?.type !== 'cylinder' || curve?.type !== 'ellipse' || !(face?.bounds?.length > 1)) {
        return 0
    }
    const lengthUnitScale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const seam = PeriodicSeam.preparePeriodicMissingSeam(face, surface, PERIOD, {
        ...options,
        lengthUnitScale,
        includeSingleClosedRail: true
    })
    if (!Number.isFinite(seam.anchor)) {
        return 0
    }

    const scale = LengthUnitUtils.workingUnitScale(lengthUnitScale)
    const workingCurve = {
        ...curve,
        origin: curve.origin.map((value) => value * scale),
        majorRadius: curve.majorRadius * scale,
        minorRadius: curve.minorRadius * scale
    }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    let tolerance = 0
    for (const { pcurve, domain } of seam.edgePcurves(edge.id)) {
        const cuts = CylinderSplineCuts.resolvePeriodicPcurveCutParameters(pcurve, domain, seam.anchor)
        if (cuts.length === 0) {
            continue
        }
        const limits = [domain[0], ...NumericOrder.ascending(cuts), domain[1]]
        for (let index = 1; index < limits.length; index += 1) {
            const child = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, pcurve.workingUnitPcurve ?? pcurve, {
                domain: [limits[index - 1], limits[index]]
            })
            tolerance = Math.max(tolerance, child ?? 0)
        }
    }
    return tolerance / scale
}
