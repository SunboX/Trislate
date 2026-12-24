import { trimMatchingDomainPcurve } from '../pcurves/shared-parameters.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { listBsplineParts } from '../bspline/owner-seams.mjs'
import { PeriodicSeam } from './missing-seam.mjs'
import { hasCallbackSetting, EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { EllipseSampleParameters, CircleSampleParameters } from '../sampling/edge-sample-parameters.mjs'
import { WorkingPoint, evaluateTransferredEllipsePoint } from '../geometry/working-point.mjs'
import { AnalyticCurveTessellation } from '../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { RepeatedWire } from './wire-domain.mjs'
import { TorusMeridianPcurveContext } from '../torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { CircularOwnerSplits } from '../pcurves/owner-pcurves.mjs'
import { SphericalCircleOwnerCuts } from '../sphere/patches/boundaries/periodic-seams.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { ConeRange } from '../bands/conical/cone-range.mjs'
import { WireHealingTolerances } from '../wires/mesh-repair-tolerance-map.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import {
    findSeamVertex,
    hasElementarySeam,
    listFreeformCircleCuts,
    resolvePeriodicLineCutParameters,
    resolvePeriodicMissingSeamEllipseCuts
} from './seam-cuts.mjs'
import { resolveToroidalCircleOwnerCutSamples } from '../torus/trimmed-faces/periodic-latitude-band.mjs'
import { PcurveWireOrder } from '../pcurves/wire-order.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { pcurveWireArea } from '../../../brep/topology/wires/wire-vertices.mjs'
import { resolveCylinderPcurveDomain } from '../cylinder/wire-pcurve-context.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'

/** Places copied periodic curve intervals into the retained edge range. */
export class PeriodicReplacementRange {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Copies one curve representation's interval through range fractions.
     * Edge range copy evaluates the endpoints even for alpha=0,beta=1;
     * the rounded upper endpoint is observable on generated seam representations.
     * @param {number} first Original representation's lower parameter.
     * @param {number} last Original representation's upper parameter.
     * @param {number} from Replacement's lower source parameter.
     * @param {number} to Replacement's upper source parameter.
     * @returns {number[]} Copied representation interval.
     */
    static copyEdgeReplacementRange(first, last, from, to) {
        const span = last - first
        return [first + ((from - first) / span) * span, first + ((to - first) / span) * span]
    }

    /**
     * Copies a periodic replacement edge's interval in transfer operation order.
     * Edge parameter transfer computes fractions in the original range;
     * Edge range copy evaluates those fractions before periodic placement.
     * @param {number} first Original edge first parameter.
     * @param {number} last Original edge last parameter.
     * @param {number} from Replacement lower parameter before range copying.
     * @param {number} to Replacement upper parameter before range copying.
     * @param {number} period Natural curve period.
     * @param {number} [origin=0] First parameter of the natural curve interval. Only a spline curve can have another one than zero.
     * @returns {number[]} Copied replacement interval.
     */
    static copyRange(first, last, from, to, period, origin = 0) {
        const copied = PeriodicReplacementRange.copyEdgeReplacementRange(first, last, from, to)
        return PeriodicReplacementRange.placeRange(copied, [origin, origin + period], period)
    }

    /**
     * Finds the whole turns between a part of a closed curve and the edge from which it was cut. Edge range copy stores a part behind the
     * closing point of the curve in the natural interval of the curve.
     * @param {object} curve Curve of the edge.
     * @param {number} parameter Parameter on the part.
     * @param {number[]} range Parameters at both ends of the whole edge.
     * @returns {number} Distance to the same place on the whole edge. It is zero for a curve without a period.
     */
    static measureTurns(curve, parameter, [first, last]) {
        const period = ['circle', 'ellipse'].includes(curve.type) ? 2 * Math.PI : curve.periodic ? curve.domain[1] - curve.domain[0] : 0
        return period ? period * Math.round((0.5 * (first + last) - parameter) / period) : 0
    }

    /**
     * Places a copied curve representation's own range on its natural basis interval as in edge range copy.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @param {number[]} basisDomain Basis domain used by the operation.
     * @param {number} [period] Period in the current parameter space.
     * @returns {number[]} Value.
     */
    static placeRange(range, basisDomain, period = basisDomain[1] - basisDomain[0]) {
        const [lower, upper] = range
        const [first, last] = basisDomain
        if ((Math.abs(lower - first) > 1e-9 && lower < first) || lower >= last) {
            const difference = lower - 0.5 * (first + last)
            const distance = Math.abs(difference)
            const shift = distance <= 0.5 * period ? 0 : (difference > 0 ? -period : period) * Math.trunc(distance / period + 0.5)
            return [lower + shift, upper + shift]
        }
        return range
    }

    /**
     * Copies a periodic 3D curve interval and retains its edge range alignment spline representation.
     * Edge range copy normalizes the 3D curve range before edge range alignment
     * segments and reparameterizes the nonperiodic pcurve when the ranges differ.
     * @param {object} pcurve Complete retained pcurve, including optional working coordinates.
     * @param {number[]} originalDomain Original periodic 3D curve interval.
     * @param {number[]} interval Replacement interval before copying.
     * @param {number} period 3D curve natural period.
     * @param {boolean} [deferMatchingDomain=false] Retain the untrimmed pcurve for the later shared parameterization repair.
     * @param {number} [origin=0] First parameter of the natural curve interval.
     * @returns {{domain: number[], pcurve: object}} Copied 3D curve range and stored pcurve.
     */
    static copyPeriodicPcurveRange(pcurve, originalDomain, interval, period, deferMatchingDomain = false, origin = 0) {
        const domain = PeriodicReplacementRange.copyRange(...originalDomain, ...interval, period, origin)
        let retained = {
            ...pcurve,
            domain: interval.slice(),
            ...(pcurve.workingUnitPcurve ? { workingUnitPcurve: { ...pcurve.workingUnitPcurve, domain: interval.slice() } } : {})
        }
        // Edge range alignment uses linear tolerance for the unchanged-range check.
        if (domain.some((value, index) => Math.abs(value - interval[index]) > 1e-7)) {
            const deferred = { curve: retained.workingUnitPcurve ?? retained, interval: interval.slice(), domain: domain.slice() }
            const working = trimMatchingDomainPcurve(deferred.curve, interval, domain, 1e-7)
            retained = retained.workingUnitPcurve
                ? {
                      ...working,
                      domain,
                      workingUnitPcurve: working,
                      parameterScaleFactor: retained.parameterScaleFactor,
                      ...(working.controlPoints
                          ? {
                                controlPoints: working.controlPoints.map((point) =>
                                    point.map((value, axis) => value / (retained.parameterScaleFactor?.[axis] ?? 1))
                                )
                            }
                          : {
                                origin: working.origin.map((value, axis) => value / (retained.parameterScaleFactor?.[axis] ?? 1)),
                                direction: working.direction.map((value, axis) => value / (retained.parameterScaleFactor?.[axis] ?? 1))
                            })
                  }
                : working
            if (deferMatchingDomain && deferred.curve.type === 'bspline_curve') {
                retained.deferredMatchingDomain = deferred
            }
        }
        return { domain, pcurve: retained }
    }

    /**
     * Applies topology replacement's ordered physical cuts, retaining the working vertices created by each owner.
     * Before projection, edge range copy copies the 3D curve alone. Subsequent owners also copy
     * an already-placed pcurve. Each stage takes fractions relative to its current parent.
     * @param {object[]} pieces Increasing-parameter pieces with their underlying curve ranges and oriented end vertices.
     * @param {object|null} shared Ordered owner cuts and physical seam vertices.
     * @returns {object[]} Physical children in the same traversal order as their parents.
     */
    static applyCircleRangeReplacements(pieces, shared) {
        for (const stage of shared?.stages ?? []) {
            if (!stage.cuts.length) {
                continue
            }
            pieces = pieces.flatMap((piece) => PeriodicReplacementRange.#replaceInterval(piece, stage.cuts, shared.seamVertices))
        }
        return pieces
    }

    /**
     * Copies the current parent interval at cuts inside its periodic branch.
     * @param {object} piece Input piece supplying `domain`, `vertices`, pcurve.
     * @param {unknown} cuts Cuts used by the operation.
     * @param {Map<unknown, unknown>} vertices Vertices used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #replaceInterval(piece, cuts, vertices) {
        const [first, last] = piece.domain
        const middle = 0.5 * (first + last)
        const interior = []
        for (const source of cuts) {
            const parameter = source + PERIOD * Math.round((middle - source) / PERIOD)
            if (parameter > first + PeriodicReplacementRange.#PARAMETRIC_COINCIDENCE_TOLERANCE && parameter < last - PeriodicReplacementRange.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                interior.push({ parameter, position: vertices.get(source) })
            }
        }
        if (!interior.length) {
            return [piece]
        }
        interior.sort((a, b) => a.parameter - b.parameter)
        const bounds = [{ parameter: first, position: piece.vertices[0] }, ...interior, { parameter: last, position: piece.vertices[1] }]
        return bounds.slice(1).map((end, index) => {
            const start = bounds[index]
            const interval = [start.parameter, end.parameter]
            const copy = piece.pcurve
                ? PeriodicReplacementRange.copyPeriodicPcurveRange(piece.pcurve, piece.domain, interval, PERIOD)
                : { domain: PeriodicReplacementRange.copyRange(first, last, ...interval, PERIOD) }
            return {
                ...piece,
                domain: copy.domain,
                sourceDomain: [index === 0 ? piece.sourceDomain[0] : start.parameter, end.parameter === last ? piece.sourceDomain[1] : end.parameter],
                vertices: [start.position, end.position],
                ...(copy.pcurve ? { pcurve: { ...copy.pcurve, domain: copy.domain } } : {}),
                wasCut: true
            }
        })
    }
}


const PERIOD = 2 * Math.PI

/** Shares face repair wire preparations among circular edges in one physical owner traversal. */
export class PeriodicOwnerWalk {
    // Faces whose wires leave no seam open, by the list of wires that all incidences of a face share.
    static #seamless = new WeakMap()
    static #SEAMLESS = { anchor: NaN, edgePcurves: () => [] }

    /**
     * Starts a scratch table for an uninterrupted read of private STEP owner wires. Topology repair
     * publishes new topology and tolerances between face visits, so each caller discards
     * this table before changing settings, publishing a repair or visiting another face.
     * @param {object} surface Read-only transferred support for this traversal.
     * @param {object} settings Projection settings held fixed throughout the traversal.
     * @param {WeakMap|undefined} [retainedEvaluations] Completed checker evaluations when privately owned by this traversal.
     * @returns {WeakMap<object, object>|null} Prepared wires by owner bounds, or null for observable projection state.
     */
    static begin(surface, settings, retainedEvaluations) {
        if (
            !StepMeshingScope.hasPrivateStepGeometryInput(surface) ||
            settings.retainedPcurveEvaluations !== retainedEvaluations ||
            settings.periodicPcurveOccurrences ||
            settings.storedPcurveProjectionCache ||
            settings.sphericalProjectionContext ||
            PcurveCache.isProjectionTracing() ||
            hasCallbackSetting(settings)
        ) {
            return null
        }
        return new WeakMap()
    }

    /**
     * Describes the face of an owner.
     * @param {object} owner Owner record with the orientation and the ordered wires of its face.
     * @returns {{id: number, sameSense: boolean, bounds: {edges: object[], sameSense: boolean}[]}} Face with its ordered wires.
     */
    static describeFace(owner) {
        return {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses?.[index] !== false }))
        }
    }

    /**
     * Returns what the current walk or an earlier visit has derived from the wires of an owner, or derives it. All edges of the face ask
     * for the same.
     * @template T
     * @param {string} kind Name of the derived value.
     * @param {object} owner Owner record with the orientation and the ordered wires of its face.
     * @param {object} settings Transfer units and projection settings.
     * @param {WeakMap<object[][], Map<string, unknown>>|null} preparedOwners Values that the current walk has derived, by the wires of a
     *     face. Nothing changes the wires before its end.
     * @param {function(object, object): T} derive Derives the value from the face and the settings that it receives.
     * @returns {T} Shared value, which the callers only read.
     */
    static derive(kind, owner, settings, preparedOwners, derive) {
        const { surface, faceBoundEdges } = owner
        const walked = preparedOwners?.get(faceBoundEdges)
        if (walked?.has(kind)) {
            return walked.get(kind)
        }
        const face = PeriodicOwnerWalk.describeFace(owner)
        const context = [face.id, face.sameSense !== false, owner.representationPrecision]
        for (const { edges, sameSense } of face.bounds) {
            context.push(edges.length, sameSense)
        }
        const derived = RepeatedWire.resolve(kind, surface, faceBoundEdges, context, settings, (faceSettings) => derive(face, faceSettings))
        if (walked) {
            walked.set(kind, derived)
        } else {
            preparedOwners?.set(faceBoundEdges, new Map([[kind, derived]]))
        }
        return derived
    }

    /**
     * Reads the wires of this physical owner at its current transfer revision, in working units.
     * @param {object} owner Incident cylindrical or conical face from the owner map.
     * @param {number} period Surface U period.
     * @param {object} settings Working-unit and projection context of this query.
     * @param {WeakMap|null} [preparedOwners] Owner wires retained only for this read-only traversal and recursion path.
     * @returns {{anchor: number, edgePcurves: function(number): object[]}} Seam anchor and access to the repaired pcurves of each physical edge.
     */
    static prepare(owner, period, settings, preparedOwners) {
        const bounds = owner.faceBoundEdges
        const previous = preparedOwners?.get(bounds)
        if (previous) {
            return previous
        }
        if (bounds && PeriodicOwnerWalk.#seamless.get(bounds) === owner.surface) {
            return PeriodicOwnerWalk.#SEAMLESS
        }
        const ownerFace = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: (owner.faceBoundEdges ?? []).map((edges, index) => ({
                edges,
                sameSense: owner.faceBoundSameSenses?.[index] !== false,
                // Natural boundary insertion expands a singular VERTEX_LOOP into its
                // degenerate periodic wire before missing seam repair chooses a cut.
                ...(Array.isArray(owner.faceBoundVertices?.[index])
                    ? {
                          loopType: 'vertex',
                          vertex: owner.faceBoundVertices[index],
                          periodicConicalApex: owner.faceBoundPeriodicConicalApices?.[index]
                      }
                    : {})
            }))
        }
        const prepared = PeriodicSeam.preparePeriodicMissingSeam(ownerFace, owner.surface, period, {
            ...settings,
            includeSingleClosedRail: true
        })
        if (bounds) {
            preparedOwners?.set(bounds, prepared)
            if (PeriodicSeam.collectSeamRails(ownerFace, owner.surface).length === 0) {
                PeriodicOwnerWalk.#seamless.set(bounds, owner.surface)
            }
        }
        return prepared
    }
}

/**
 * Samples the final physical ellipse pieces donated by periodic cylindrical owners.
 * Shell assembly intersects stored owner pcurves; a projected U=0 ray or the
 * curve's natural periodic seam does not determine a topological replacement.
 * Each replacement retains its own copied range and tangential-deflection walk.
 * @param {object} edge Shared ellipse occurrence.
 * @param {object} ellipse Original analytic supporting ellipse.
 * @param {object} settings Projection, owner and edge discretization context.
 * @returns {number[][]|null} Topological polygon with physical parameter provenance, or no cuts.
 */
export function samplePeriodicMissingSeamEllipseEdge(edge, ellipse, settings) {
    const { domain, cuts } = resolvePeriodicMissingSeamEllipseCuts(edge, ellipse, settings)
    if (cuts.length === 0) {
        // Wire assignment to surface patches replaces uncut incident edges too. Keep their copied 3D curve
        // interval when another owner has already applied that topology replacement context.
        if (!cuts.computedCopiedDomain?.some((value, index) => value !== domain[index])) {
            return null
        }
        return AnalyticCurveTessellation.sampleEllipseWithTangentialDeflection(
            TransferredEdgeRange.limitEdge(edge, cuts.computedCopiedDomain),
            ellipse,
            settings
        )
    }
    const bounds = [domain[0], ...cuts.map((cut) => cut.parameter).sort((first, last) => first - last), domain[1]]
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const forward = edge.curveMatchesEdgeOrientation !== false
    const chains = bounds.slice(1).map((last, index) => {
        const first = bounds[index]
        const [from, to] = PeriodicReplacementRange.copyRange(...domain, first, last, Math.PI * 2)
        const parameters = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, from, to, edgeSettings)
        const samples = parameters.map((parameter, pointIndex) => {
            const originalParameter = pointIndex === 0 ? first : pointIndex === parameters.length - 1 ? last : null
            const cut = originalParameter === null ? null : cuts.find((candidate) => candidate.parameter === originalParameter)
            const vertex =
                originalParameter === domain[0]
                    ? forward
                        ? edge.start
                        : edge.end
                    : originalParameter === domain[1]
                      ? forward
                          ? edge.end
                          : edge.start
                      : null
            const position = cut
                ? WorkingPoint.copy(cut.position, cut.position.slice())
                : vertex
                  ? WorkingPoint.copy(vertex, vertex.slice())
                  : evaluateTransferredEllipsePoint(ellipse, parameter, settings)
            EllipseSampleParameters.retainParameter(position, ellipse, parameter)
            return { position, parameter }
        })
        // Edge range copy uses the source interval before the 3D curve is moved into its natural period.
        samples.sourceDomain = [first, last]
        return samples
    })
    const points = chains.flatMap((chain, index) => (index === 0 ? chain : chain.slice(1)).map((sample) => sample.position))
    if (edge.startVertexId != null && edge.startVertexId === edge.endVertexId) {
        points.pop()
    }
    Object.defineProperty(points, 'computedSplitSampleChains', { value: chains })
    return forward ? points : points.reverse()
}

/** Resolves and samples a circular wire edge around a missing seam. */
export class PeriodicCircleSeam {
    /**
     * Reuses the physical owner wires from face repair during one read-only shell assembly walk.
     * Endpoint continuation histories and traced visits perform their ordinary reads.
     * @param {object} surface Transferred support of the current wire walk.
     * @param {object} settings Fixed working units, edge topology and projection state.
     * @returns {{preparedOwners: WeakMap}|undefined} Optional working-wire preparations.
     */
    static createCircleWireWalkOptions(surface, settings) {
        if (settings.activeHealingFaceIds || !WireHealingTolerances.hasShapeToleranceReader(settings.edgeOwnerSamplingInputs, settings.edgeToleranceById)) {
            return undefined
        }
        const preparedOwners = PeriodicOwnerWalk.begin(surface, settings)
        return preparedOwners ? { preparedOwners } : undefined
    }

    /**
     * Samples circular edges split by an analytic owner's missing periodic seam.
     *
     * Missing seam repair passes the selected wire endpoint to shell assembly.
     * Each resulting edge has a separate parameter range and its own
     * minimum number of arc samples and angular step. Multiplying a whole-edge count loses
     * both that per-interval floor and the seam vertex's exact curve parameter.
     *
     * @param {object} edge Circular topological edge.
     * @param {object} circle Analytic circle descriptor.
     * @param {object} settings Meshing budget and shared face-owner records.
     * @param {{preparedOwners: WeakMap}} [walk] Read-only owner preparations for the current shell assembly walk.
     * @returns {number[][]|null} Retained edge chain, or null when no seam splits it.
     */
    static sampleMissingSeamEdge(edge, circle, settings, walk) {
        if (circle?.type !== 'circle') {
            return null
        }
        const split = PeriodicCircleSeam.resolveMissingSeamCuts(edge, circle, settings, walk)
        if (!split) {
            return null
        }
        // Shell assembly publishes each cut as a vertex shared by its replacement edges.
        for (const point of split.seamVertices.values()) {
            WorkingPoint.markRetainedPhysicalVertex(point, Number(settings.lengthUnitScale) || 1)
        }
        const composed = split.composer && listBsplineParts(split.composer, edge, settings, [split.first, split.last])
        const splitSampleChains = composed
            ? composed.map(({ samples }) =>
                  samples.map(({ position, parameter }) => ({
                      position: CircleSampleParameters.retainParameter(WorkingPoint.copy(position, position.slice()), circle, parameter),
                      parameter
                  }))
              )
            : CircularOwnerSplits.refinePhysicalCirclePolygons(
                  edge,
                  circle,
                  settings,
                  PeriodicCircleSeam.#sampleParts(edge, circle, split, settings)
              )
        const points = []
        const splitSampleRanges = []
        for (const chain of splitSampleChains) {
            const start = points.length ? points.length - 1 : 0
            const samples = points.length ? chain.slice(1) : chain
            points.push(...samples.map((sample) => sample.position))
            splitSampleRanges.push([start, points.length - 1])
        }
        // Shell assembly's replacements remain distinct boundary representation edges. Curve allocation
        // visits those pieces in wire order, while each individual piece is sampled
        // in increasing 3D-curve parameter order. Retain their actual sample spans.
        Object.defineProperty(points, 'computedSplitSampleRanges', { value: splitSampleRanges })
        Object.defineProperty(points, 'computedSplitSampleChains', { value: splitSampleChains })
        return split.range.sweep < 0 ? points.reverse() : points
    }

    /**
     * Samples the parts of a divided circle before its faces refine them.
     * @param {object} edge Whole edge.
     * @param {object} circle Supporting circle.
     * @param {object} split Cuts and vertices from `resolveMissingSeamCuts`.
     * @param {object} settings Meshing budget and working units.
     * @returns {{position: number[], parameter: number}[][]} Points of each part along the circle.
     */
    static #sampleParts(edge, circle, { range, first, last, period, cuts, seamVertices }, settings) {
        const parameters = [first, ...cuts.sort((left, right) => left - right), last]
        const reverse = range.sweep < 0
        const firstPoint = reverse ? edge.end : edge.start
        const lastPoint = reverse ? edge.start : edge.end
        const chains = []
        for (let index = 0; index < parameters.length - 1; index += 1) {
            const from = parameters[index]
            const to = parameters[index + 1]
            const start = index === 0 ? firstPoint : seamVertices.get(from)
            const end = index === parameters.length - 2 ? lastPoint : seamVertices.get(to)
            const [computedFrom, computedTo] = PeriodicReplacementRange.copyRange(first, last, from, to, period)
            const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, computedTo - computedFrom, settings)
            const part = AnalyticCurveTessellation.sampleCircleWithCount(
                circle,
                WorkingPoint.copy(start, start.slice()),
                count,
                false,
                WorkingPoint.copy(end, end.slice()),
                computedTo - computedFrom,
                count,
                computedFrom,
                computedTo,
                Number(settings.lengthUnitScale) || 1
            )
            chains.push(
                part.map((position) => ({
                    position,
                    parameter: CircleSampleParameters.getRetainedParameter(position, circle)
                }))
            )
        }
        return chains
    }

    /**
     * Resolves shell assembly's interior circular cuts before allocating tessellation nodes.
     * Splitting protects both original endpoint vertices with topology replacements;
     * incident edges must therefore copy their curve ranges even when they are uncut.
     * @param {object} edge Original circular edge.
     * @param {object} circle Supporting circular curve.
     * @param {object} settings Working scale and complete shared owner records.
     * @param {{beforeFaceId?: number, includeStages?: boolean, preparedOwners?: WeakMap}} [options={}] Owner prefix, diagnostic stages,
     * and optional face preparations private to a read-only topology replacement or shell assembly walk.
     * @returns {object|null} Cut parameters and physical vertices, or null for an uncut edge. If only one spline face divides the circle,
     *     its composition prepares the parts, and `composer` is its owner record.
     */
    static resolveMissingSeamCuts(edge, circle, settings, options = {}) {
        const { beforeFaceId = null, includeStages = false, preparedOwners = null } = options
        if (circle?.type !== 'circle') {
            return null
        }
        const stages = includeStages ? [] : null
        const owners = settings?.edgeOwnerSamplingInputs?.get(edge.id) ?? []
        const index = beforeFaceId === null ? owners.length : owners.findIndex((owner) => owner.faceId === beforeFaceId)
        if (index <= 0) {
            return null
        }
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
        const first = Math.min(range.startParameter, range.endParameter)
        const last = Math.max(range.startParameter, range.endParameter)
        const period = Math.PI * 2
        const cuts = []
        const seamVertices = new Map()
        // Cuts of spline surfaces. Their curves meet the seam a little beside the exact parameter.
        const splineVertices = new Map()
        // Faces with a seam on the circle, also where several of them share a vertex.
        const cutters = new Set()
        /**
         * Divides the circle at the seam of another surface. Its exact parameter replaces the one of a spline surface at the same vertex.
         * @param {object} owner Face with this seam.
         * @param {number} parameter Circle parameter of the vertex.
         * @param {number[]} position Vertex on the seam of the current owner.
         * @returns {void}
         */
        const divide = (owner, parameter, position) => {
            cutters.add(owner)
            if (cuts.some((cut) => Math.abs(cut - parameter) <= 1e-9)) {
                return
            }
            const replaced = findSeamVertex(splineVertices, position, settings)
            if (replaced === null) {
                cuts.push(parameter)
                seamVertices.set(parameter, position)
                return
            }
            cuts[cuts.indexOf(replaced)] = parameter
            seamVertices.set(parameter, seamVertices.get(replaced))
            seamVertices.delete(replaced)
            splineVertices.delete(replaced)
        }
        for (let ownerIndex = 0; ownerIndex < index; ownerIndex++) {
            const owner = owners[ownerIndex]
            stages?.push({ faceId: owner.faceId, start: cuts.length })
            if (owner.surface?.type === 'sphere') {
                const sphereCuts = SphericalCircleOwnerCuts.resolveOwnerCuts(owner, edge.id, [first, last], settings, preparedOwners)
                for (const { parameter, position } of sphereCuts) {
                    divide(owner, parameter, WorkingPoint.copy(position, position.slice()))
                }
                continue
            }
            if (owner.surface?.type === 'torus') {
                const partEnds = TorusMeridianPcurveContext.listPartEnds(owner, edge.id, settings, preparedOwners)
                for (const { parameter: end, vertex } of partEnds) {
                    const parameter = end + PeriodicReplacementRange.measureTurns(circle, end, [first, last])
                    if (parameter > first + 1e-9 && parameter < last - 1e-9) {
                        // Edge splitting already created this physical vertex before edge range copy
                        // and wire coefficient shifts. Reuse its transferred XYZ rather
                        // than evaluating the final pcurve again in source units.
                        divide(owner, parameter, WorkingPoint.copy(vertex, vertex.slice()))
                    }
                }
                const samples = resolveToroidalCircleOwnerCutSamples(owner, edge.id, [first, last], settings, preparedOwners)
                for (const { parameter, position } of samples) {
                    divide(owner, parameter, position)
                }
                continue
            }
            if (owner.surface?.type === 'bspline_surface' || owner.surface?.type === 'linear_extrusion') {
                const isSpline = owner.surface.type === 'bspline_surface'
                for (const { parameter, position } of listFreeformCircleCuts(edge, circle, owner, [first, last], settings)) {
                    const shared = findSeamVertex(seamVertices, position, settings)
                    cutters.add(owner)
                    if (shared === null || (!isSpline && splineVertices.has(shared))) {
                        divide(owner, parameter, WorkingPoint.copy(position, position.slice()))
                        if (isSpline) {
                            splineVertices.set(parameter, position)
                        }
                    }
                }
                continue
            }
            if (!['cone', 'cylinder'].includes(owner.surface?.type) || owner.faceBoundCount < 2) {
                continue
            }
            const axisDot = circle.zAxis.reduce((sum, value, index) => sum + value * owner.surface.zAxis[index], 0)
            if (Math.abs(Math.abs(axisDot) - 1) > 1e-12) {
                continue
            }
            const prepared = PeriodicOwnerWalk.prepare(owner, period, settings, preparedOwners)
            const seam = prepared.anchor
            if (!Number.isFinite(seam)) {
                continue
            }
            const cosine = Trigonometry.cos(seam)
            const sine = Trigonometry.sin(seam)
            const ray = owner.surface.xAxis.map((value, index) => value * cosine + owner.surface.yAxis[index] * sine)
            const cosineComponent = ray.reduce((sum, value, index) => sum + value * circle.xAxis[index], 0)
            const sineComponent = ray.reduce((sum, value, index) => sum + value * circle.yAxis[index], 0)
            const occurrences = prepared.edgePcurves(edge.id)
            for (const occurrence of occurrences.length ? occurrences : [{ pcurve: null, domain: [first, last] }]) {
                const pcurve = occurrence.pcurve
                const workingPcurve = pcurve?.workingUnitPcurve ?? pcurve
                const anchor = Trigonometry.atan2(sineComponent, cosineComponent)
                const intersections =
                    workingPcurve?.type === 'line' ? resolvePeriodicLineCutParameters(workingPcurve, occurrence.domain, seam, period) : []
                if (workingPcurve?.type !== 'line') {
                    for (let turn = Math.ceil((first - anchor) / period); anchor + turn * period < last; turn += 1) {
                        intersections.push(anchor + turn * period)
                    }
                }
                for (const intersection of intersections) {
                    const parameter = intersection + PeriodicReplacementRange.measureTurns(circle, intersection, [first, last])
                    if (parameter > first + 1e-9 && parameter < last - 1e-9 && cuts.every((cut) => Math.abs(cut - parameter) > 1e-9)) {
                        // Shell assembly constructs split vertices from the owner's continuous
                        // pcurve on its surface, before tessellating either replacement edge.
                        const point = AnalyticGeometry.evaluateCirclePoint(circle, parameter)
                        const uv =
                            pcurve?.type === 'line'
                                ? StraightPcurve.evaluateSurfaceCurve(pcurve, intersection)
                                : AnalyticGeometry.projectToSurface(owner.surface, point)
                        if (pcurve?.type !== 'line') {
                            uv[0] = PeriodicCircleSeam.#resolveContinuousOwnerSeamParameter(owner, edge.id, seam)
                        }
                        const position = AnalyticGeometry.evaluateSurface(owner.surface, uv).position
                        const scale = Number(settings.lengthUnitScale) || 1
                        const workingSurface = {
                            ...owner.surface,
                            origin: owner.surface.origin.map((value) => value * scale),
                            radius: owner.surface.radius * scale
                        }
                        const workingUv =
                            workingPcurve?.type === 'line'
                                ? StraightPcurve.evaluateSurfaceCurve(workingPcurve, intersection)
                                : [uv[0], uv[1] * scale]
                        const workingPoint =
                            owner.surface.type === 'cone' && workingPcurve?.type === 'line'
                                ? ConeRange.evaluatePoint(workingSurface, workingUv)
                                : AnalyticGeometry.evaluateSurface(workingSurface, workingUv).position
                        divide(owner, parameter, WorkingPoint.retain(position, workingPoint, scale))
                    }
                }
            }
        }
        if (!cuts.length) {
            return null
        }
        const [cutter] = cutters
        const isComposed = cutters.size === 1 && cutter.surface.type === 'bspline_surface' && !hasElementarySeam(owners)
        const result = { range, first, last, period, cuts, seamVertices, composer: isComposed ? cutter : null }
        if (stages) {
            result.stages = stages.map((stage, index) => ({ faceId: stage.faceId, cuts: cuts.slice(stage.start, stages[index + 1]?.start) }))
        }
        return result
    }

    /**
     * Retains the seam representative on the owner's continuous pcurve wire.
     *
     * Periodic wire shift correction translates adjacent pcurves by complete periods.
     * Shell assembly evaluates the split vertex on that retained branch, so replacing
     * an upper boundary by zero loses the surface-evaluation rounding.
     *
     * @param {object} owner Periodic face-owner record for the edge occurrence.
     * @param {number} edgeId Shared source edge identity.
     * @param {number} seam Principal surface seam parameter.
     * @returns {number} Seam parameter on the continuously unwrapped source wire.
     * @private
     */
    static #resolveContinuousOwnerSeamParameter(owner, edgeId, seam) {
        const period = Math.PI * 2
        let previousEnd = null
        for (const edge of owner.boundEdges ?? []) {
            let start = AnalyticGeometry.projectToSurface(owner.surface, edge.start)[0]
            const end = AnalyticGeometry.projectToSurface(owner.surface, edge.end)[0]
            let delta = (end - start) % period
            if (delta > Math.PI) {
                delta -= period
            } else if (delta < -Math.PI) {
                delta += period
            }
            const circle = edge.curveType === 'CIRCLE' ? AnalyticGeometry.describeCurve(edge.curve) : null
            if (circle?.type === 'circle') {
                const axisDot = circle.zAxis.reduce((sum, value, index) => sum + value * owner.surface.zAxis[index], 0)
                delta = CircularRailSampling.resolveTransferredEdgeRange(edge, circle).sweep * (axisDot < 0 ? -1 : 1)
            }
            if (previousEnd !== null) {
                start += Math.round((previousEnd - start) / period) * period
            }
            previousEnd = start + delta
            if (edge.id === edgeId) {
                return seam + Math.round(((start + previousEnd) * 0.5 - seam) / period) * period
            }
        }
        return seam
    }
}

// Preserve callers while sharing the same shell assembly interval algorithm.

/**
 * Retains curve tessellation's point evaluation values after STEP transfers the circle frame and radius.
 * Edge discretization replaces the first and last samples with topological vertices. Keep those
 * coordinates, and keep the original source samples used by pcurve projection unchanged.
 * @param {object} edge Circular topological edge occurrence.
 * @param {number[][]} points Parameter-bearing polygon in source coordinates.
 * @param {object} settings Working-unit meshing settings.
 * @param {number[]|null} [curveParameterValues=null] Parameters in a physical replacement's copied curve range.
 * @returns {number[][]} Original polygon with transferred XYZ provenance.
 */
export function retainTransferredCircularPolygon(edge, points, settings, curveParameterValues = null) {
    if (points.computedSplitSampleChains?.length) {
        for (const chain of points.computedSplitSampleChains) {
            const positions = chain.map((sample) => sample.position)
            retainTransferredCircularPolygon(
                { ...edge, start: positions[0], end: positions.at(-1) },
                positions,
                settings,
                chain.map((sample) => sample.curveParameterValue)
            )
        }
        return points
    }
    const circle = AnalyticGeometry.describeCurve(edge.curve)
    if (circle?.type !== 'circle') {
        return points
    }
    const scale = Number(settings?.lengthUnitScale) || 1
    // The transferred circle is only needed for interior samples evaluated from a stored
    // parameter, so build it on first use. Its fields and scaled values are unchanged.
    let workingCircle = null
    let interiorPoints = null
    const lastIndex = points.length - 1
    for (let index = 0; index < points.length; index += 1) {
        const point = points[index]
        const vertex = index === 0 && sameCoordinates(point, edge.start)
            || index === lastIndex && sameCoordinates(point, edge.end)
        const parameter = curveParameterValues?.[index] ?? CircleSampleParameters.getRetainedParameter(point, circle)
        if (vertex || Number.isFinite(parameter)) {
            const physicalVertex = WorkingPoint.isRetainedPhysicalVertex(point, scale)
            let working
            if (vertex || physicalVertex) {
                working = WorkingPoint.read(point, scale) ?? point.map((value) => value * scale)
            } else {
                if (!workingCircle) {
                    workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
                    interiorPoints = workingCircleStations(circle, scale)
                }
                // A diagnostic can expose the curve during a wire walk. From then on
                // evaluate the working frame again, including observable axis changes.
                if (interiorPoints && !StepMeshingScope.hasUnobservedMeshingInput()) {
                    interiorPoints = null
                }
                // Circle point evaluation preserves the sign of a zero parameter. Map keys conflate both signs.
                working = interiorPoints && parameter !== 0 ? interiorPoints.get(parameter) : null
                if (!working) {
                    working = AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter)
                    if (interiorPoints && parameter !== 0) {
                        interiorPoints.set(parameter, working)
                    }
                }
            }
            WorkingPoint.retain(point, working, scale, null, null, physicalVertex)
        }
    }
    return points
}

/**
 * Retrieves the interior points of one unobserved transferred circle at its current length scale.
 * 3D edge sampling stores one XYZ per parameter for use by all incident pcurves.
 * Physical replacement vertices keep their independent vertex position registration.
 * @param {object} circle Source circle descriptor from this mesh operation.
 * @param {number} scale Working units per source unit.
 * @returns {Map<number, number[]>|null} Private points, or null for geometry that can be observed or edited.
 */
function workingCircleStations(circle, scale) {
    const state = StepMeshingScope.getUnobservedGeometryState(circle)
    if (!state) {
        return null
    }
    if (state.circularWorkingPolygon?.scale !== scale) {
        state.circularWorkingPolygon = { scale, points: new Map() }
    }
    return state.circularWorkingPolygon.points
}

/**
 * Checks whether every component of a polygon sample equals the matching topological vertex
 * component with `===`, in axis order, without allocating a comparison closure.
 * @param {number[]} point Polygon sample in source coordinates.
 * @param {number[]} vertex Topological edge endpoint in source coordinates.
 * @returns {boolean} Whether each sample component equals the vertex component.
 */
function sameCoordinates(point, vertex) {
    for (let axis = 0; axis < point.length; axis += 1) {
        if (point[axis] !== vertex[axis]) {
            return false
        }
    }
    return true
}

/** Resolves periodic sample vertices and repairs wire orientation. */
export class PeriodicWireTopology {
    /**
     * Resolves an original physical endpoint on an independently trimmed periodic occurrence.
     * Shell assembly joins topological vertex identities before any meshing UV registry exists;
     * a retained endpoint can have different pcurve coordinates on its incident edges.
     * @param {object} chain Physical source edge and supporting curve.
     * @param {object} sample Retained sample with its original 3D curve parameter.
     * @param {object} settings Working unit and transfer precision.
     * @returns {number|null} Original source vertex identity, or an interior cut.
     */
    static resolveSampleVertexId(chain, sample, settings) {
        if (Number.isFinite(sample.computedVertexId)) {
            return sample.computedVertexId
        }
        const edge = chain.edge
        if (!edge?.start || !edge?.end) {
            return null
        }
        const info = resolveCylinderPcurveDomain(edge, chain.curve, settings)
        const domain =
            info?.workingCurveDomain ??
            info?.domain ??
            TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ??
            transferParametricEdge(edge, settings)?.range
        const endpoint = domain?.findIndex((parameter) => Math.abs(parameter - sample.parameter) <= 1e-9) ?? -1
        const vertices =
            edge.curveMatchesEdgeOrientation === false ? [edge.endVertexId, edge.startVertexId] : [edge.startVertexId, edge.endVertexId]
        return endpoint >= 0 ? (vertices[endpoint] ?? null) : null
    }

    /**
     * Applies missing seam repair orientation before shell assembly splits edges.
     * @param {object[]} wires Original projected wires with independently transferred edge occurrences.
     * @param {object} settings Working units and replacement-vertex ownership.
     * @returns {boolean} Whether both open periodic rails and their hole wires could be ordered.
     */
    static repairWireOrientations(wires, settings) {
        // Wire validation accepts a winding within ten percent of the surface period.
        const periodic = wires.filter((wire) => Math.abs(Math.abs(wire.delta) - FULL_TURN) < FULL_TURN * 0.1)
        if (periodic.length !== 2) {
            return false
        }
        /**
         * The two open rails are rebuilt from ordered wire data before boundary wire loading.
         * @param {object} wire Wire with edge occurrences in traversal order with `chains`, `delta`.
         * @returns {void}
         */
        const reverseRail = (wire) => {
            wire.chains.reverse()
            for (const chain of wire.chains) {
                chain.reversed = !chain.reversed
            }
            wire.delta = -wire.delta
        }
        if (Math.sign(periodic[0].delta) === Math.sign(periodic[1].delta)) {
            reverseRail(periodic[1])
        }
        if ((periodic[1].row - periodic[0].row) * periodic[0].delta < 0) {
            periodic.forEach(reverseRail)
        }
        for (const wire of wires) {
            if (periodic.includes(wire)) {
                continue
            }
            const ordered = PeriodicWireTopology.#orderPeriodicHole(wire.chains, settings)
            if (!ordered) {
                return false
            }
            wire.chains = ordered
        }
        return true
    }

    /**
     * Missing seam repair reverses a hole's topological wire occurrence. Boundary wire loading iterates
     * its children in storage order with their inherited orientations, then
     * Wire reordering orders their transferred 3D endpoint vertices.
     * @param {object[]} chains Stored physical edges with increasing-parameter pcurve samples.
     * @param {object} settings Working units and shared-edge replacements.
     * @returns {object[]|null} Signed, reordered edge occurrences.
     */
    static #orderPeriodicHole(chains, settings) {
        const reverseWire = PeriodicWireTopology.#isOuterWire(chains)
        const scale = Number(settings.lengthUnitScale) || 1
        const begins = []
        const ends = []
        for (const chain of chains) {
            const first = PeriodicWireTopology.#workingVertex(chain, chain.samples[0], settings, scale)
            const last = PeriodicWireTopology.#workingVertex(chain, chain.samples.at(-1), settings, scale)
            if (!first || !last) {
                return null
            }
            const reversed = chain.reversed !== reverseWire
            begins.push(reversed ? last : first)
            ends.push(reversed ? first : last)
        }
        const order = PcurveWireOrder.resolveSpatialWireOrder(begins, ends)
        if (order.length !== chains.length) {
            return null
        }
        const occurrences = order.map((index) => {
            const chain = chains[Math.abs(index) - 1]
            return reverseWire !== (index < 0) ? { ...chain, reversed: !chain.reversed } : chain
        })
        if (order.some((index) => index < 0)) {
            // For DONE3, shell assembly checks whether reversing individual edges
            // changed the outer-wire classification and, if necessary, reverses the new ordered wire data.
            const originalIsOuter = reverseWire && PeriodicWireTopology.#isOuterWire(chains, true)
            if (PeriodicWireTopology.#isOuterWire(occurrences) !== originalIsOuter) {
                return occurrences.toReversed().map((chain) => ({ ...chain, reversed: !chain.reversed }))
            }
        }
        return occurrences
    }

    /**
     * Reads vertex position, including the physical vertex supplied by an earlier seam cut.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `edge`, `curve`.
     * @param {object} sample Input sample supplying `position`, `parameter`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current operation.
     */
    static #workingVertex(chain, sample, settings, scale) {
        let point = sample.position
        if (!point) {
            const split = PeriodicCircleSeam.resolveMissingSeamCuts(chain.edge, chain.curve, settings)
            point = split?.seamVertices.get(sample.parameter)
        }
        return point && (WorkingPoint.read(point, scale) ?? point.map((coordinate) => coordinate * scale))
    }

    /**
     * Applies outer boundary test to the bounded, working-unit 2D geometry adaptors.
     * @param {object[]} chains Ordered edge sample chains for the current wire.
     * @param {boolean} [reverseWire=false] Whether to reverse wire.
     * @returns {boolean} Whether the input meets the outer wire condition.
     */
    static #isOuterWire(chains, reverseWire = false) {
        const adaptors = chains.map((chain) => {
            const first = chain.samples[0]
            const curve = first.pcurve.workingUnitPcurve ?? first.pcurve
            const range = [first.parameter, chain.samples.at(-1).parameter]
            const adaptor = {}
            return {
                curve,
                range,
                curveType: curve.type,
                reversed: chain.reversed !== reverseWire,
                /**
                 * Computes value2d for wire topology.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} UV coordinates at the requested curve parameter.
                 */
                value2d: (parameter) =>
                    curve.type === 'line'
                        ? StraightPcurve.evaluateSurfaceCurve(curve, parameter, false)
                        : BsplineCurve.evaluateAdaptorPoint(curve, parameter, range, adaptor)
            }
        })
        return pcurveWireArea(reverseWire ? adaptors.reverse() : adaptors) >= 0
    }
}

const FULL_TURN = Math.PI * 2
