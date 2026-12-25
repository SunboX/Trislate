import { PeriodicOwnerWalk, PeriodicReplacementRange } from './seam-edge-sampling.mjs'
import { PeriodicUv, RepeatedWire, resolvePeriodicAnalyticEdgeDomain } from './wire-domain.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { EllipseExtrema } from '../../../brep/surfaces/analytic/conics.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { ConeEndpointPcurve } from '../cone/wire-pcurves.mjs'
import { EllipseCylinderPcurve } from '../pcurves/ellipse-pcurves.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { SphericalCircleOwnerCuts } from '../sphere/patches/boundaries/periodic-seams.mjs'
import { CylinderBoundaryPcurves } from '../cylinder/boundary-pcurves.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { projectBsplineEdgePcurve } from '../bspline/rails/rail-pcurves.mjs'
import { CylinderEndpointPcurve } from '../cylinder/edge-pcurves.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { resolveCylinderPcurveDomain, buildPeriodicCylinderEllipseChains } from '../cylinder/wire-pcurve-context.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolveToroidalCircleOwnerCuts } from '../torus/trimmed-faces/periodic-latitude-band.mjs'
import { buildPeriodicBsplineChains, listFreeformCircleCuts, resolvePeriodicLineCutParameters } from './seam-cuts.mjs'
import { hasCallbackSetting } from '../sampling/edge-settings.mjs'
import { NumericOrder, PeriodicOrder, LongLists } from '../../../runtime/data-utils.mjs'

/** Resolves the retained anchors and sampled edges of a repaired periodic seam. */
export class PeriodicSeam {
    static #completeSplineWires = new WeakSet()
    // Wires that close without a turn around their surface, by edge list. A repair moves a wire only within its tolerance and
    // never changes how often it winds, so this answer outlives the exact pcurves that led to it.
    static #closedWires = new WeakMap()
    static #occurrencesByEdge = new WeakMap()

    /**
     * Whether missing seam repair retained every spline as one complete, independently transferred physical edge.
     * @param {object} wire Repaired wire returned by the seam-selection pass.
     * @returns {boolean} True when shell assembly may read the original stored spline representations on this wire.
     */
    static hasCompleteSplineRepresentations(wire) {
        return PeriodicSeam.#completeSplineWires.has(wire)
    }

    /**
     * Applies the missing-seam selection for two open periodic wires among optional hole wires.
     *
     * missing seam repair first orients both wires with the face, makes their periodic walks
     * contraversal, and places the artificial seam at the common edge endpoint closest to U=0. The
     * strict magnitude comparison is observable for symmetric endpoints: projected conic endpoints
     * retain the tiny analytic-curve rounding difference that decides which side of zero wins.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} surface Hosting periodic surface.
     * @param {number} period Surface period.
     * @param {{includeSingleClosedRail?: boolean, edgeOwnerSamplingInputs?: Map<number, object[]>, activeHealingFaceIds?: Set<number>}} [options={}] Missing-seam topology options.
     * @param {Map<object, object|null>|null} [retainedWires=null] Invocation-local repaired wire output.
     * @param {Map<number, boolean>|null} [retainedDirections=null] Repaired cumulative directions by edge identity.
     * @returns {number} Ordered normalized cut parameter, or `NaN` when ambiguous.
     */
    static resolvePeriodicMissingSeamAnchor(face, surface, period, options = {}, retainedWires = null, retainedDirections = null) {
        if (
            (face?.bounds?.length ?? 0) < 2 ||
            (surface?.type !== 'cylinder' && surface?.type !== 'cone' && surface?.type !== 'linear_extrusion') ||
            !Number.isFinite(period) ||
            period <= 0
        ) {
            return NaN
        }

        const bounds = PeriodicSeam.collectSeamRails(face, surface)
        if (bounds.length === 0) {
            return NaN
        }
        let wires = PeriodicSeam.#repairWires(bounds, face, surface, period, options.includeSingleClosedRail === true, options)
        for (let index = 0; index < wires.length; index += 1) {
            retainedWires?.set(bounds[index], wires[index])
            if (wires[index] && !PeriodicSeam.#isPeriodOpenWire(wires[index], period)) {
                PeriodicSeam.#closedWires.set(bounds[index].edges, surface)
            }
        }
        if (face.bounds.length === 2 && wires.some((wire) => !wire)) {
            return NaN
        }

        const periodicWireIndexes = wires
            .map((wire, index) => (PeriodicSeam.#isPeriodOpenWire(wire, period) ? index : -1))
            .filter((index) => index !== -1)
        if (typeof process !== 'undefined' && process?.env?.TRACE_CAD_PERIODIC_MISSING_SEAM === String(face?.id ?? '')) {
            console.error('TRACE_PERIODIC_MISSING_SEAM', JSON.stringify({ faceId: face?.id ?? null, wires, periodicWireIndexes }))
        }
        if (periodicWireIndexes.length === 1) {
            if (face.bounds.length !== 2) {
                return NaN
            }
            // Topology repair can synthesize a collapsed companion only at a singular surface.
            // A cylinder has no such singularity, so one periodic wire is insufficient.
            if (surface?.type === 'cylinder') {
                return NaN
            }

            const anchorWire = wires[1 - periodicWireIndexes[0]]
            let capParameter = NaN
            for (const occurrence of anchorWire.occurrences) {
                const candidate = PeriodicSeam.#normalizeSignedPeriodicParameter(occurrence.endUv[0], period)
                if (!Number.isFinite(capParameter) || Math.abs(candidate) < Math.abs(capParameter)) {
                    capParameter = candidate
                }
            }
            return Number.isFinite(capParameter) ? PeriodicUv.wrapPositive(capParameter, period) : NaN
        }
        if (periodicWireIndexes.length !== 2) {
            return NaN
        }

        // Missing seam repair selects the two wires open in periodic UV.
        // Additional contractible hole wires remain on the face but do not choose
        // the seam; shell assembly still splits their shared edges at that seam.
        wires = periodicWireIndexes.map((index) => wires[index])

        if (Math.sign(wires[0].periodicDelta) === Math.sign(wires[1].periodicDelta)) {
            wires[1] = PeriodicSeam.#reversePeriodicWire(wires[1])
        }

        const firstRow = PeriodicSeam.#averagePeriodicWireRow(wires[0])
        const secondRow = PeriodicSeam.#averagePeriodicWireRow(wires[1])
        if ((secondRow - firstRow) * Math.sign(wires[0].periodicDelta) < 0) {
            wires = wires.map((wire) => PeriodicSeam.#reversePeriodicWire(wire))
        }

        if (retainedDirections) {
            const edges = new Map(face.bounds.flatMap((bound) => bound.edges).map((edge) => [edge.id, edge]))
            const records = wires.flatMap((wire) => wire.occurrences)
            if (records.every((occurrence) => occurrence.parameters?.length === 2 && edges.has(occurrence.sourceEdgeId))) {
                for (const occurrence of records) {
                    // The retained pcurve traversal already incorporates the STEP EDGE_CURVE same_sense flag.
                    // Topology traversal composes the repaired wire direction with its face orientation.
                    const forward = occurrence.parameters[1] > occurrence.parameters[0]
                    retainedDirections.set(occurrence.sourceEdgeId, forward === (face.sameSense !== false))
                }
            }
        }
        let commonParameter = NaN
        const companions = wires[1].occurrences.map(({ startUv }) => startUv[0])
        const order = new PeriodicOrder(companions, period)
        for (const occurrence of wires[0].occurrences) {
            const candidate = PeriodicSeam.#normalizeSignedPeriodicParameter(occurrence.endUv[0], period)
            const [closest] = order.listClosest(candidate)
            const isCommon = PeriodicUv.measureDistance(candidate, companions[closest.index], period) < 1e-9
            if (isCommon && (!Number.isFinite(commonParameter) || Math.abs(candidate) < Math.abs(commonParameter))) {
                commonParameter = candidate
            }
        }

        if (Number.isFinite(commonParameter)) {
            return PeriodicUv.wrapPositive(commonParameter, period)
        }
        // Missing seam repair's foundU=1 branch keeps the nearest endpoint even when
        // neither wire shares it; shell assembly then splits the opposite rail.
        const endpoints = wires.flatMap((wire) =>
            wire.occurrences.map((occurrence) => PeriodicSeam.#normalizeSignedPeriodicParameter(occurrence.endUv[0], period))
        )
        const closest = endpoints.reduce((best, candidate) => (Math.abs(candidate) < Math.abs(best) ? candidate : best), Infinity)
        return Number.isFinite(closest) ? PeriodicUv.wrapPositive(closest, period) : NaN
    }

    /**
     * Lists the wires of a face that can select its missing seam.
     * @param {object} face Topology face descriptor.
     * @param {object} surface Hosting periodic surface.
     * @returns {object[]} Bounds that wind around the surface or were not examined before, empty when they cannot leave a seam open.
     */
    static collectSeamRails(face, surface) {
        const rails = face.bounds.filter((bound) => PeriodicSeam.#closedWires.get(bound.edges) !== surface)
        if (rails.length > 1) {
            return rails
        }
        // One rail and a singular point of a cone or an extrusion can still form a pair, and then the other wire selects the seam.
        return rails.length === 1 && face.bounds.length === 2 && surface.type !== 'cylinder' ? face.bounds : []
    }

    /**
     * Repairs wires of a face for the seam search, or reads the result of an identical repair.
     * @param {object[]} bounds Wires to repair, in the order of the face.
     * @param {object} face Topology face descriptor.
     * @param {object} surface Hosting periodic surface.
     * @param {number} period Surface period.
     * @param {boolean} includeSingleClosedRail Whether to retain one closed edge as a periodic wire.
     * @param {object} options Shared owner topology and projection context.
     * @returns {({occurrences: object[], periodicDelta: number}|null)[]} Repaired wires, with null for an unsupported one.
     */
    static #repairWires(bounds, face, surface, period, includeSingleClosedRail, options) {
        return PeriodicSeam.#repeat('periodic', bounds, face, surface, period, includeSingleClosedRail, options, (settings) => {
            // A predecessor shared by multiple circles is healed against the same active face path.
            // A nested owner starts its own walk because its set of eligible predecessors differs.
            const owners = settings.edgeOwnerSamplingInputs && PeriodicOwnerWalk.begin(surface, settings)
            return bounds.map((bound) =>
                PeriodicSeam.#buildFaceOrientedPeriodicWire(bound, face, surface, period, includeSingleClosedRail, settings, owners)
            )
        })
    }

    /**
     * Returns what an earlier visit has derived from wires of a face, or derives it.
     * @template T
     * @param {string} kind Name of the derived value.
     * @param {object[]} bounds Wires on which the value depends, in the order of the face.
     * @param {object} face Topology face descriptor.
     * @param {object} surface Hosting periodic surface.
     * @param {number} period Surface period.
     * @param {boolean} includeSingleClosedRail Whether to retain one closed edge as a periodic wire.
     * @param {object} options Shared owner topology and projection context.
     * @param {function(object): T} derive Derives the value with the settings that it receives.
     * @returns {T} Shared value, which the callers only read.
     */
    static #repeat(kind, bounds, face, surface, period, includeSingleClosedRail, options, derive) {
        const context = [face.id, face.sameSense !== false, period, includeSingleClosedRail]
        for (const { edges, sameSense, loopType, vertex, vertexId, periodicConicalApex } of bounds) {
            const vertexTolerance = options.vertexToleranceById?.get(vertexId)
            context.push(edges?.length, sameSense !== false, loopType, vertex, vertexTolerance, periodicConicalApex)
        }
        const wires = bounds.map((bound) => bound.edges ?? [])
        return RepeatedWire.resolve(kind, surface, wires, context, options, derive)
    }

    /**
     * Identifies the two existing period-open wires that missing seam repair can join.
     * Reading their winding alone suffices for the mesher's outer-edge-count test.
     * @param {object} face Topological face with oriented bounds, including singular vertex loops.
     * @param {object} surface Periodic support.
     * @param {number} period Support's U period.
     * @param {object} settings Owner and transfer context.
     * @returns {boolean} Whether the face has a pair of rails open in periodic UV.
     */
    static hasPeriodicSeamRailPair(face, surface, period, settings) {
        let openWires = 0
        for (const bound of face.bounds) {
            const wire = PeriodicSeam.#buildFaceOrientedPeriodicWire(bound, face, surface, period, true, settings)
            if (PeriodicSeam.#isPeriodOpenWire(wire, period)) {
                openWires += 1
            }
        }
        return openWires === 2
    }

    /**
     * Retains the exact repaired wires used to select a missing seam for shell assembly.
     * Missing seam repair applies its topology replacement context once and passes that
     * face to shell assembly. Reconstructing the
     * same wire again for each intersection repeats projection and recursive owner
     * healing. This context belongs only to this invocation; no mutable projector or
     * repaired pcurve is shared across independent faces or later repair stages.
     * @param {object} face Current periodic owner face.
     * @param {object} surface Current support.
     * @param {number} period Surface period.
     * @param {object} [options={}] Complete owner and projection context.
     * @returns {{anchor: number, edgePcurves: function(number): object[]}} Seam and retained edge occurrences.
     */
    static preparePeriodicMissingSeam(face, surface, period, options = {}) {
        const includeSingleClosedRail = options.includeSingleClosedRail === true
        /**
         * Selects the seam and keeps the wires that decided it.
         * @param {object} settings Complete owner and projection context.
         * @returns {{anchor: number, edgePcurves: function(number): object[]}} Seam and retained edge occurrences.
         */
        const prepare = (settings) => {
            const wires = new Map()
            const seamOptions = { ...settings, includeSingleClosedRail }
            const anchor = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, seamOptions, wires)
            return {
                anchor,
                /**
                 * Reads the physical pcurves retained on the face used for seam selection.
                 * @param {number} edgeId Source edge whose physical replacements are requested.
                 * @returns {object[]} Repaired pcurve and parameter interval for each occurrence, in wire order.
                 */
                edgePcurves(edgeId) {
                    const bound = face.bounds.find((candidate) => candidate.edges.some((edge) => edge.id === edgeId))
                    if (!bound || !['cylinder', 'cone'].includes(surface?.type)) {
                        return []
                    }
                    // The intersection API also supports a single closed rail even when
                    // anchor selection did not request it. Preserve that fallback path.
                    const wire = wires.get(bound) ?? PeriodicSeam.#repairWires([bound], face, surface, period, true, settings)[0]
                    return PeriodicSeam.#periodicWireEdgePcurves(wire, edgeId)
                }
            }
        }
        // All circles of a neighboring wire ask for the same seam. A face with one wire has none.
        return face.bounds.length < 2
            ? prepare(options)
            : PeriodicSeam.#repeat('periodic seam', face.bounds, face, surface, period, includeSingleClosedRail, options, prepare)
    }

    /**
     * Applies shared edge replacements already present when the current face is healed.
     *
     * Face repair applies its topology replacement context before selecting seam endpoints. An earlier
     * neighboring owner may therefore donate a new common endpoint on a formerly closed circle.
     * Owner lists retain face traversal order; only predecessors can contribute replacements.
     * @param {object} edge Current edge occurrence.
     * @param {object|null} circle Source curve descriptor.
     * @param {number} faceId Current source face identity.
     * @param {object} options Shared owner topology and active healing context.
     * @param {WeakMap|null} [earlierOwners] Prepared predecessors for this face visit and fixed active path.
     * @returns {number[]} Interior circle parameters introduced by prior owners.
     * @internal
     */
    static resolveEarlierOwnerCircleCuts(edge, circle, faceId, options, earlierOwners) {
        if (circle?.type !== 'circle' || !options.edgeOwnerSamplingInputs) {
            return []
        }
        if (RepeatedWire.isHealing(options, faceId)) {
            return []
        }
        const owners = options.edgeOwnerSamplingInputs.get(edge.id) ?? []
        const currentIndex = owners.findIndex((owner) => owner.faceId === faceId)
        if (currentIndex < 1) {
            return []
        }
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, options)
        const first = Math.min(range.startParameter, range.endParameter)
        const last = Math.max(range.startParameter, range.endParameter)
        // The circle and the elementary surfaces before repeat after a full turn, whatever the period of the current surface is.
        const period = 2 * Math.PI
        const cuts = []
        /**
         * Adds the cuts of one owner. Seams that meet at a vertex divide the circle once.
         * @param {number[]} parameters Circle parameters at the seam of the owner.
         * @returns {void}
         */
        const add = (parameters) => {
            for (const parameter of parameters) {
                if (cuts.every((cut) => Math.abs(cut - parameter) > 1e-9)) {
                    cuts.push(parameter)
                }
            }
        }
        for (const owner of owners.slice(0, currentIndex)) {
            if (owner.surface?.type === 'sphere') {
                add(SphericalCircleOwnerCuts.resolveOwnerCuts(owner, edge.id, [first, last], options).map(({ parameter }) => parameter))
                continue
            }
            if (owner.surface?.type === 'torus') {
                add(resolveToroidalCircleOwnerCuts(owner, edge.id, [first, last], options))
                continue
            }
            if (['linear_extrusion', 'bspline_surface'].includes(owner.surface?.type)) {
                add(listFreeformCircleCuts(edge, circle, owner, [first, last], options).map(({ parameter }) => parameter))
                continue
            }
            if (!['cylinder', 'cone'].includes(owner.surface?.type) || (owner.faceBoundEdges?.length ?? 0) < 2 || RepeatedWire.isHealing(options, owner.faceId)) {
                continue
            }
            const axisDot = circle.zAxis.reduce((sum, value, axis) => sum + value * owner.surface.zAxis[axis], 0)
            if (Math.abs(Math.abs(axisDot) - 1) > 1e-12) {
                continue
            }
            const healing = { ...options, activeHealingFaceIds: new Set([...(options.activeHealingFaceIds ?? []), faceId]) }
            const prepared = PeriodicOwnerWalk.prepare(owner, period, healing, earlierOwners)
            const seam = prepared.anchor
            if (!Number.isFinite(seam)) {
                continue
            }
            const cosine = Trigonometry.cos(seam)
            const sine = Trigonometry.sin(seam)
            const ray = owner.surface.xAxis.map((value, axis) => value * cosine + owner.surface.yAxis[axis] * sine)
            const anchor = Trigonometry.atan2(
                ray.reduce((sum, value, axis) => sum + value * circle.yAxis[axis], 0),
                ray.reduce((sum, value, axis) => sum + value * circle.xAxis[axis], 0)
            )
            // Shell assembly intersects the stored pcurve with its seam line. The
            // spatial ray gives only an equivalent angle and erases line fitting's slope
            // and origin residues before later owners receive the replacement.
            const occurrences = prepared.edgePcurves(edge.id)
            const intersections = occurrences.flatMap((occurrence) => {
                const pcurve = occurrence.pcurve?.workingUnitPcurve ?? occurrence.pcurve
                return pcurve?.type === 'line' ? resolvePeriodicLineCutParameters(pcurve, occurrence.domain, seam, period) : []
            })
            if (!occurrences.length || occurrences.some((occurrence) => occurrence.pcurve?.type !== 'line')) {
                for (let turn = Math.ceil((first - anchor) / period); anchor + turn * period < last - 1e-9; turn += 1) {
                    intersections.push(anchor + turn * period)
                }
            }
            add(intersections.filter((parameter) => parameter > first + 1e-9))
        }
        return cuts
    }

    /**
     * Applies periodic wire orientation before shell face orientation is assessed.
     * @param {object} face Transferred face and original bounds.
     * @param {object} surface Periodic support descriptor.
     * @param {number} period Support period in U.
     * @param {object} [options={}] Working-unit and projection options.
     * @returns {Map<number, boolean>} Repaired cumulative directions by edge identity.
     */
    static resolvePeriodicRepairedWireDirections(face, surface, period, options = {}) {
        const result = new Map()
        PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, { ...options, includeSingleClosedRail: true }, null, result)
        return result
    }

    /**
     * Wire validation accepts a total pcurve displacement within one tenth of a period.
     * @param {{ occurrences: { startUv: number[], endUv: number[] }[], periodicDelta: number }|null} wire Wire with edge occurrences in traversal order.
     * @param {number} period Period in the current parameter space.
     * @returns {boolean} Whether the input meets the period open wire condition.
     */
    static #isPeriodOpenWire(wire, period) {
        return wire && Math.abs(Math.abs(wire.periodicDelta) - period) < period * 0.1
    }

    /**
     * Reads the retained physical intervals of one edge without changing its repaired coefficients.
     * @param {{ occurrences: { startUv: number[], endUv: number[] }[], periodicDelta: number }|null} wire Wire with edge occurrences in traversal order.
     * @param {number} edgeId Edge ID used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #periodicWireEdgePcurves(wire, edgeId) {
        if (!wire) {
            return []
        }
        // Every edge of a long wire asks for its own pcurves.
        let occurrencesByEdge = PeriodicSeam.#occurrencesByEdge.get(wire.occurrences)
        if (!occurrencesByEdge) {
            occurrencesByEdge = LongLists.group(wire.occurrences, (occurrence) => occurrence.sourceEdgeId)
            PeriodicSeam.#occurrencesByEdge.set(wire.occurrences, occurrencesByEdge)
        }
        return (occurrencesByEdge.get(edgeId) ?? [])
            .filter((occurrence) => occurrence.pcurve)
            .map((occurrence) => ({ pcurve: occurrence.pcurve, domain: NumericOrder.ascending(occurrence.parameters) }))
    }

    /**
     * Reports whether a bound is one closed rail that topology repair can split at its companion wire.
     *
     * @param {object|null|undefined} bound Face bound descriptor.
     * @returns {boolean} Whether the bound is a single supported closed curve.
     * @private
     */
    static #isSingleClosedSupportedBound(bound) {
        const edges = bound?.edges ?? []
        return (
            edges.length === 1 &&
            ['circle', 'ellipse', 'bspline_curve'].includes(AnalyticGeometry.describeCurve(edges[0]?.curve ?? null)?.type) &&
            PeriodicSeam.#pointsCoincide(edges[0]?.start, edges[0]?.end)
        )
    }

    /**
     * Builds one face-oriented periodic wire from retained pcurve endpoint intervals.
     *
     * @param {object} bound Face bound descriptor.
     * @param {object} face Hosting face descriptor.
     * @param {object} surface Hosting periodic surface.
     * @param {number} period Surface period.
     * @param {boolean} includeSingleClosedRail Whether to retain one closed edge as a periodic wire.
     * @param {object} options Shared owner topology and recursion context.
     * @param {WeakMap|null} [earlierOwners] Predecessor projections private to the current face and active healing path.
     * @returns {{occurrences: {startUv: number[], endUv: number[]}[], periodicDelta: number}|null} Oriented wire.
     * @private
     */
    static #buildFaceOrientedPeriodicWire(bound, face, surface, period, includeSingleClosedRail, options, earlierOwners) {
        const singularWire = PeriodicSeam.#buildConicalVertexLoopPeriodicWire(bound, face, surface, period, options)
        if (singularWire) {
            return singularWire
        }
        const edges = bound?.edges ?? []
        const isSingleClosedRail = includeSingleClosedRail && PeriodicSeam.#isSingleClosedSupportedBound(bound)
        if (
            edges.length === 0 ||
            (edges.length === 1 && !isSingleClosedRail) ||
            edges.some((edge) => !Array.isArray(edge?.start) || !Array.isArray(edge?.end))
        ) {
            return null
        }

        // Periodic wire shift correction copies coefficient arrays before translating a curve. During private STEP
        // meshing wire validation can therefore read line fitting's retained coefficients and four UV probes.
        const privateChords =
            surface.type === 'cylinder' &&
            StepMeshingScope.hasPrivateStepGeometryInput(surface) &&
            !BsplineRailSampling.resolveExplicitStoredPcurveProjectionCache(options, surface) &&
            !PcurveCache.isProjectionTracing() &&
            !options.debugNewton &&
            !hasCallbackSetting(options)
        // Unset until the first physical spline. An imported occurrence, split, or projection fallback disqualifies this wire.
        let completeSplines
        let occurrences = edges.flatMap((edge) => {
            const retained = options.periodicPcurveOccurrences?.get(edge.id)
            if (retained?.length) {
                completeSplines = false
                return retained.map((occurrence) => ({ ...occurrence, sourceEdgeId: edge.id }))
            }
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (['cylinder', 'cone'].includes(surface.type) && ['bspline_curve', 'ellipse'].includes(curve?.type)) {
                const reversed = (edge.curveMatchesEdgeOrientation === false) !== ((face.sameSense !== false) !== (bound.sameSense !== false))
                const buildChains = curve.type === 'ellipse' ? buildPeriodicCylinderEllipseChains : buildPeriodicBsplineChains
                // Face repair evaluates the current child curve directly.
                // A later transfer projects that child independently on its support.
                const physical = buildChains(edge, surface, options, face.id, reversed, { samplePolygon: false, onlyReplaced: true })
                if (curve.type === 'bspline_curve' && completeSplines !== false) {
                    // Physical cuts can introduce repeated edge occurrences whose seam banks are assigned by missing pcurve construction.
                    completeSplines = physical?.length === 1
                }
                if (physical?.length) {
                    return physical.map((piece) => {
                        const parameters = edge.curveMatchesEdgeOrientation === false ? piece.domain.toReversed() : piece.domain.slice()
                        const pcurve = piece.samples[0].pcurve
                        const [startUv, endUv] = parameters.map((parameter) =>
                            ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
                        )
                        return { startUv, endUv, parameters, pcurve, sourceEdgeId: edge.id, retainsProjectedRange: true }
                    })
                }
            }
            const occurrence = {
                ...PeriodicSeam.#projectEdgeOccurrenceToPeriodicUv(edge, surface, period, options, privateChords),
                sourceEdgeId: edge.id
            }
            const cuts = PeriodicSeam.resolveEarlierOwnerCircleCuts(edge, curve, face.id, options, earlierOwners)
            if (cuts.length === 0) {
                return [occurrence]
            }
            const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, options)
            const parameters = [range.startParameter, ...cuts, range.endParameter]
            if (range.sweep < 0) {
                parameters.sort((first, second) => second - first)
            } else {
                parameters.sort((first, second) => first - second)
            }
            // Topology replacement has replaced the physical circle before this owner projects it.
            // Each interval therefore has its own line fitting probes and coefficients;
            // interpolating the unsplit pcurve endpoints loses those values.
            const projected = parameters
                .slice(1)
                .map((parameter, index) =>
                    PeriodicSeam.#projectGeneratedCylinderPcurveOccurrence(edge, curve, surface, options, privateChords, [parameters[index], parameter])
                )
            if (projected.every((piece) => piece)) {
                return projected.map((piece) => ({ ...piece, sourceEdgeId: edge.id }))
            }
            /**
             * Computes UV at for missing seam.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Value.
             */
            const uvAt = (parameter) =>
                occurrence.startUv.map(
                    (value, axis) => value + ((parameter - range.startParameter) / range.sweep) * (occurrence.endUv[axis] - value)
                )
            return parameters.slice(1).map((parameter, index) => ({
                startUv: uvAt(parameters[index]),
                endUv: uvAt(parameter),
                retainsProjectedRange: true
            }))
        })
        const retainsProjectedMajorArcs = surface?.type === 'linear_extrusion' || surface?.type === 'cone'
        const wireReversed = (face?.sameSense !== false) !== (bound?.sameSense !== false)
        if (['cylinder', 'cone'].includes(surface?.type) && occurrences.every((occurrence) => occurrence.pcurve && occurrence.parameters)) {
            if (wireReversed) {
                occurrences = PeriodicSeam.#reversePeriodicOccurrences(occurrences)
            }
            let chains = occurrences.map((occurrence) =>
                occurrence.parameters.map((parameter, index) => ({
                    parameter,
                    pcurve: occurrence.pcurve,
                    uv: (index === 0 ? occurrence.startUv : occurrence.endUv).slice()
                }))
            )
            // Edge curve repair runs periodic wire shift correction, then Perform runs it again when a new
            // pcurve marked the wire Fixed, even if notched edge repair makes no change.
            // Whole-curve coefficient translations must retain both calls' rounding.
            const passes = edges.some((edge) => !edge.pcurve) ? 2 : 1
            // Missing seam repair reads the endpoint coordinates, then shell assembly uses the retained coefficients.
            // Endpoint probes have no later consumer in transferred units. Projection continuation seeds retain their own UVs.
            // The chains above are fresh, and no curve translated by one pass escapes before the next pass.
            const alignment = { retainWorkingUvs: false, ownedPcurves: passes > 1 ? new Map() : null }
            for (let pass = 0; pass < passes; pass += 1) {
                chains = CylinderBoundaryPcurves.alignOwnedCircularCylinderPcurvePeriods(chains, 0, alignment)
            }
            occurrences = occurrences.map((occurrence, index) => ({
                ...occurrence,
                pcurve: chains[index][0].pcurve,
                startUv: chains[index][0].uv,
                endUv: chains[index].at(-1).uv
            }))
            occurrences = PeriodicSeam.#unwrapPeriodicOccurrenceChain(occurrences, period, true)
        } else {
            completeSplines = false
            occurrences = PeriodicSeam.#unwrapPeriodicOccurrenceChain(occurrences, period, retainsProjectedMajorArcs)
            if (wireReversed) {
                occurrences = PeriodicSeam.#reversePeriodicOccurrences(occurrences)
            }
        }

        const periodicDelta = occurrences.reduce((sum, occurrence) => {
            const rawDelta = occurrence.endUv[0] - occurrence.startUv[0]
            const retainedDelta =
                occurrence.retainsProjectedRange || retainsProjectedMajorArcs || Math.abs(Math.abs(rawDelta) - period) < period * 0.1
                    ? rawDelta
                    : PeriodicSeam.#normalizeSignedPeriodicParameter(rawDelta, period)
            return sum + retainedDelta
        }, 0)
        const wire = { occurrences, periodicDelta }
        if (completeSplines && surface.type === 'cylinder') {
            PeriodicSeam.#completeSplineWires.add(wire)
        }
        return wire
    }

    /**
     * Applies the cone singularity pcurve generated for a transferred VERTEX_LOOP.
     * Surface singularity detection supplies natural U bounds [0, 2pi]
     * at V=-R/sin(angle); degenerate edge repair installs that complete line.
     * An empty nonsingular bound cannot supply a periodic companion or a seam.
     * @param {object} bound Source face bound.
     * @param {object} face Source face orientation.
     * @param {object} surface Analytic support surface.
     * @param {number} period Angular period.
     * @param {object} options Meshing precision in source coordinates.
     * @returns {object|null} Oriented collapsed periodic wire, or no supported singularity.
     */
    static #buildConicalVertexLoopPeriodicWire(bound, face, surface, period, options) {
        if (surface?.type !== 'cone' || bound?.loopType !== 'vertex' || !Array.isArray(bound.vertex)) {
            return null
        }
        const vApex = -surface.radius / Trigonometry.sin(surface.semiAngle)
        if (!Number.isFinite(vApex)) {
            return null
        }
        const axial = vApex * Trigonometry.cos(surface.semiAngle)
        const apex = surface.origin.map((value, axis) => value + surface.zAxis[axis] * axial)
        const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        const precision = Number(options.repairPrecision ?? options.modelPrecision) || 0
        const vertexTolerance = Math.max(1e-7 / scale, options.vertexToleranceById?.get(bound.vertexId) ?? 0)
        const tolerance = precision < vertexTolerance ? 2 * vertexTolerance : precision
        if (Math.hypot(...bound.vertex.map((value, axis) => value - apex[axis])) > tolerance) {
            return null
        }
        const reversed = (face.sameSense !== false) !== (bound.sameSense !== false)
        const first = bound.periodicConicalApex?.originU ?? 0
        const direction = bound.periodicConicalApex?.directionU ?? 1
        const span = bound.periodicConicalApex?.spanU ?? period
        const last = first + direction * span
        const startUv = [reversed ? last : first, vApex]
        const endUv = [reversed ? first : last, vApex]
        return { occurrences: [{ startUv, endUv, retainsProjectedRange: true }], periodicDelta: direction * (reversed ? -span : span) }
    }

    /**
     * Reports whether two retained topology points occupy the same vertex.
     *
     * @param {number[]|null|undefined} first First point.
     * @param {number[]|null|undefined} second Second point.
     * @returns {boolean} Whether the points coincide within STEP topology tolerance.
     * @private
     */
    static #pointsCoincide(first, second) {
        return (
            Array.isArray(first) &&
            Array.isArray(second) &&
            first.length >= 3 &&
            second.length >= 3 &&
            Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]) <= 1e-9
        )
    }

    /**
     * Reconstructs the continuous pcurve interval that assigned to a periodic wire.
     *
     * @param {{startUv: number[], endUv: number[]}[]} occurrences Ordered edge occurrences.
     * @param {number} period Periodic interval length.
     * @param {boolean} retainsProjectedMajorArcs Whether projected endpoint spans over half a period remain explicit.
     * @returns {{startUv: number[], endUv: number[]}[]} Continuously unwrapped cloned occurrences.
     * @private
     */
    static #unwrapPeriodicOccurrenceChain(occurrences, period, retainsProjectedMajorArcs) {
        const unwrapped = []
        for (const occurrence of occurrences) {
            const startUv = occurrence.startUv.slice()
            const endUv = occurrence.endUv.slice()
            const rawDelta = endUv[0] - startUv[0]
            const retainedDelta =
                occurrence.retainsProjectedRange ||
                (retainsProjectedMajorArcs && Math.abs(rawDelta) > period * 0.5) ||
                Math.abs(Math.abs(rawDelta) - period) < 1e-9
                    ? rawDelta
                    : PeriodicSeam.#normalizeSignedPeriodicParameter(rawDelta, period)
            // Wire validation and missing seam repair evaluate the retained pcurve directly.
            // Reconstructing an unchanged endpoint from its span can round away the
            // strict nearest-to-zero comparison between symmetric seam candidates.
            if (retainedDelta !== rawDelta) {
                endUv[0] = startUv[0] + retainedDelta
            }
            if (unwrapped.length > 0) {
                const previousEnd = unwrapped[unwrapped.length - 1].endUv[0]
                const shift = Math.round((previousEnd - startUv[0]) / period) * period
                startUv[0] += shift
                endUv[0] += shift
            }
            unwrapped.push({ ...occurrence, startUv, endUv, retainsProjectedRange: occurrence.retainsProjectedRange })
        }
        return unwrapped
    }

    /**
     * Reads one edge through its retained pcurve interval before resolving surface UVs.
     *
     * A conic midpoint disambiguates short and complementary endpoint intervals. That distinction is
     * required for intersection-curve rails whose paired edges together make one periodic revolution.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Hosting periodic surface.
     * @param {number} period Surface period.
     * @param {object} options Projection settings and shared owner context.
     * @param {boolean} privateChords Whether wire validation owns the projector inputs and only reads the returned curve.
     * @returns {{startUv: number[], endUv: number[]}} Surface UV endpoints on the retained interval.
     * @private
     */
    static #projectEdgeOccurrenceToPeriodicUv(edge, surface, period, options, privateChords) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (surface.type === 'linear_extrusion' && ['circle', 'ellipse'].includes(curve?.type)) {
            const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, options)
            if (domain) {
                const pcurve = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, surface, domain[0], domain[1], {
                    ...options,
                    endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, options, surface)
                })
                if (pcurve) {
                    // Missing seam repair reads 2D curve point evaluation on the retained projection;
                    // reprojecting its 3D endpoints changes the periodic cut's low bits.
                    const parameters = edge.curveMatchesEdgeOrientation === false ? domain.slice().reverse() : domain
                    const [startUv, endUv] = parameters.map((parameter) => ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter))
                    return { startUv, endUv, retainsProjectedRange: true, pcurve, parameters }
                }
            }
        }
        if (curve?.type === 'bspline_curve') {
            const pcurve = edge.pcurve
                ? AnalyticGeometry.describeCurve(edge.pcurve)
                : surface.type === 'linear_extrusion'
                  ? projectBsplineEdgePcurve(edge, curve, surface, options).evaluation?.pcurve
                  : PcurveApproximation.build(curve, surface, options)
            const domain = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ?? curve.domain
            if (pcurve?.type === 'bspline_curve' && domain?.every(Number.isFinite)) {
                // Wire validation sums the stored pcurve endpoints, including a full winding
                // on a single closed source edge. Projected topology vertices coincide
                // and cannot recover this interval or the face-oriented end candidate.
                const uvs = domain.map((parameter) => BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2))
                const [startUv, endUv] = edge.curveMatchesEdgeOrientation === false ? uvs.reverse() : uvs
                return {
                    startUv,
                    endUv,
                    retainsProjectedRange: true,
                    pcurve,
                    parameters: edge.curveMatchesEdgeOrientation === false ? domain.slice().reverse() : domain.slice()
                }
            }
        }
        const generatedCylinderOccurrence = PeriodicSeam.#projectGeneratedCylinderPcurveOccurrence(edge, curve, surface, options, privateChords)
        if (generatedCylinderOccurrence) {
            return generatedCylinderOccurrence
        }
        if (curve?.type !== 'ellipse' && curve?.type !== 'circle') {
            return {
                startUv: PeriodicSeam.#projectPeriodicRailPointToUv(surface, edge.start),
                endUv: PeriodicSeam.#projectPeriodicRailPointToUv(surface, edge.end)
            }
        }

        const curveMatchesEdgeOrientation = edge?.curveMatchesEdgeOrientation !== false
        const curveStartPoint = curveMatchesEdgeOrientation ? edge.start : edge.end
        const curveEndPoint = curveMatchesEdgeOrientation ? edge.end : edge.start
        const resolveParameter =
            curve.type === 'ellipse'
                ? (point) => EllipseExtrema.resolveEllipseClosestParameter(curve, point)
                : (point) => AnalyticGeometry.pointAngleOnCircle(curve, point)
        const evaluatePoint = curve.type === 'ellipse' ? AnalyticGeometry.evaluateEllipsePoint : AnalyticGeometry.evaluateCirclePoint
        const startParameter = resolveParameter(curveStartPoint)
        let endParameter = resolveParameter(curveEndPoint)
        while (endParameter <= startParameter + 1e-12) {
            endParameter += Math.PI * 2
        }

        if (['cone', 'cylinder'].includes(surface.type) && curve.type === 'circle' && PeriodicSeam.#pointsCoincide(curveStartPoint, curveEndPoint)) {
            const firstUv = PeriodicSeam.#projectPeriodicRailPointToUv(surface, curveStartPoint)
            const axisSign = curve.zAxis.reduce((sum, value, index) => sum + value * surface.zAxis[index], 0) < 0 ? -1 : 1
            const lastUv = [firstUv[0] + axisSign * period, firstUv[1]]
            return curveMatchesEdgeOrientation ? { startUv: firstUv, endUv: lastUv } : { startUv: lastUv, endUv: firstUv }
        }

        // A closed ellipse's antipodal midpoint leaves the periodic half-turn
        // direction ambiguous. Quarter-turn probes recover its complete pcurve
        // winding, which wire validation uses to identify an open UV wire.
        const parameters = PeriodicSeam.#pointsCoincide(curveStartPoint, curveEndPoint)
            ? Array.from({ length: 5 }, (unused, index) => startParameter + ((endParameter - startParameter) * index) / 4)
            : [startParameter, (startParameter + endParameter) / 2, endParameter]
        let curveOrderUvs = parameters.map((parameter) => PeriodicSeam.#projectPeriodicRailPointToUv(surface, evaluatePoint(curve, parameter)))
        if (!curveMatchesEdgeOrientation) {
            curveOrderUvs = curveOrderUvs.reverse()
        }
        for (let index = 1; index < curveOrderUvs.length; index += 1) {
            curveOrderUvs[index][0] =
                curveOrderUvs[index - 1][0] + PeriodicSeam.#normalizeSignedPeriodicParameter(curveOrderUvs[index][0] - curveOrderUvs[index - 1][0], period)
        }
        return {
            startUv: curveOrderUvs[0],
            endUv: curveOrderUvs[curveOrderUvs.length - 1]
        }
    }

    /**
     * Evaluates pcurve construction's retained straight cylinder pcurve at the source curve endpoints.
     *
     * Missing seam repair compares 2D curve point evaluation rather than projected topology vertices.
     * On nearly parallel axes their different rounding can select opposite periodic cuts.
     * @param {object} edge Source edge occurrence.
     * @param {object|null} curve Source analytic curve.
     * @param {object} surface Cylinder support.
     * @param {object} options Working units and projection settings.
     * @param {boolean} privateChords Whether wire validation owns the projector inputs and only reads the returned curve.
     * @param {number[]|null} [replacementRange=null] Oriented physical replacement interval.
     * @returns {object|null} Stored-pcurve endpoints, or null when projection is unsupported.
     * @private
     */
    static #projectGeneratedCylinderPcurveOccurrence(edge, curve, surface, options, privateChords, replacementRange = null) {
        if (['cylinder', 'cone'].includes(surface?.type) && curve?.type === 'ellipse') {
            // Missing seam repair probes the stored curve after working-unit projection.
            // Projecting the document-space ellipse endpoints independently can select
            // the other side of a symmetric periodic cut after a unit conversion.
            const seeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, options, surface)
            const pcurve = BsplineRailSampling.readCheckWireEllipse(edge, curve, surface, options, seeds) ??
                EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, curve, surface, { ...options, endpointProjectionSeeds: seeds })
            if (!pcurve) {
                return null
            }
            const parameters = edge.curveMatchesEdgeOrientation === false ? pcurve.domain.toReversed() : pcurve.domain.slice()
            return {
                startUv: ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameters[0]),
                endUv: ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameters[1]),
                pcurve,
                parameters,
                retainsProjectedRange: true
            }
        }
        if (!['cylinder', 'cone'].includes(surface?.type) || !['line', 'circle'].includes(curve?.type)) {
            return null
        }
        const info = resolveCylinderPcurveDomain(edge, curve, options)
        if (!info) {
            return null
        }
        const circularRange = curve.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, options) : null
        let range = replacementRange ?? (circularRange ? [circularRange.startParameter, circularRange.endParameter] : info.lineWorkingRange)
        if (replacementRange && circularRange) {
            // Earlier shell assembly owners already copied and normalized the physical 3D curve range.
            // Projecting the unnormalized interval evaluates different periodic endpoint residues
            // and can move this later owner's selected missing seam by one binary64 step.
            const original = [circularRange.startParameter, circularRange.endParameter].sort((a, b) => a - b)
            const interval = NumericOrder.ascending(replacementRange)
            range = PeriodicReplacementRange.copyRange(...original, ...interval, 2 * Math.PI)
            if (replacementRange[0] > replacementRange[1]) {
                range.reverse()
            }
        }
        const domain = replacementRange ? NumericOrder.ascending(range) : info.domain
        // Pcurve construction projects the transferred curve, before selecting a seam. Rebuilding in
        // document units can change the common endpoint's U even though the physical circles agree.
        const projectionSettings = {
            ...options,
            endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, options, surface)
        }
        let pcurve = null
        if (surface.type === 'cone') {
            pcurve = ConeEndpointPcurve.buildOrderedPcurve(curve, surface, projectionSettings, domain)
        } else {
            // Complete the private settings copy in place instead of spreading it again. Its properties are
            // writable data properties, so each assignment stores the value a second spread would define, at
            // the same key position, with the same evaluation order. No other code holds this copy.
            projectionSettings.endpointProjectionCache = BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(
                edge,
                options,
                surface
            )
            projectionSettings.workingCurveDomain = info.workingCurveDomain
            pcurve = CylinderEndpointPcurve.buildRetainedPcurve(curve, surface, domain, projectionSettings, privateChords)
        }
        if (pcurve?.type !== 'line') {
            return null
        }
        // Pcurve construction retains the repaired endpoint probes before periodic wire shift correction
        // translates the stored line. The next edge continues that periodic branch.
        const probes = pcurve.endpointLineProjectionState?.probes
        if (probes) {
            BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, options, [probes[0], probes[3]], surface)
        }
        return {
            startUv: StraightPcurve.evaluateSurfaceCurve(pcurve, range[0], false),
            endUv: StraightPcurve.evaluateSurfaceCurve(pcurve, range[1], false),
            pcurve,
            parameters: range.slice(),
            // The stored line may walk a major circular arc. Replacing its span by
            // a shortest-angle projection changes wire validation's winding number.
            retainsProjectedRange: true
        }
    }

    /**
     * Reverses one periodic wire and its signed parameter walk.
     *
     * @param {{occurrences: {startUv: number[], endUv: number[]}[], periodicDelta: number}} wire Source wire.
     * @returns {{occurrences: {startUv: number[], endUv: number[]}[], periodicDelta: number}} Reversed wire.
     * @private
     */
    static #reversePeriodicWire(wire) {
        return {
            occurrences: PeriodicSeam.#reversePeriodicOccurrences(wire.occurrences),
            periodicDelta: -wire.periodicDelta
        }
    }

    /**
     * Reverses a sequence of periodic edge occurrences.
     *
     * @param {{startUv: number[], endUv: number[]}[]} occurrences Source occurrences.
     * @returns {{startUv: number[], endUv: number[]}[]} Reversed cloned occurrences.
     * @private
     */
    static #reversePeriodicOccurrences(occurrences) {
        return occurrences
            .slice()
            .reverse()
            .map((occurrence) => ({
                ...occurrence,
                ...(occurrence.parameters ? { parameters: occurrence.parameters.slice().reverse() } : {}),
                startUv: occurrence.endUv.slice(),
                endUv: occurrence.startUv.slice(),
                retainsProjectedRange: occurrence.retainsProjectedRange
            }))
    }

    /**
     * Resolves the average non-periodic parameter of a face-oriented wire.
     *
     * @param {{occurrences: {startUv: number[], endUv: number[]}[]}} wire Periodic wire.
     * @returns {number} Average row parameter.
     * @private
     */
    static #averagePeriodicWireRow(wire) {
        const values = wire.occurrences.flatMap((occurrence) => [occurrence.startUv[1], occurrence.endUv[1]])
        return values.reduce((sum, value) => sum + value, 0) / values.length
    }

    /**
     * Wraps a parameter into the signed interval centered on zero.
     *
     * @param {number} parameter Periodic parameter.
     * @param {number} period Period length.
     * @returns {number} Signed normalized parameter.
     * @private
     */
    static #normalizeSignedPeriodicParameter(parameter, period) {
        let normalized = parameter % period
        if (normalized > period * 0.5) {
            normalized -= period
        } else if (normalized < -period * 0.5) {
            normalized += period
        }
        return normalized
    }

    /**
     * Projects one retained rail point back to its periodic surface coordinates.
     *
     * Cylinders retain their direct analytic projection. Other supported periodic surfaces use
     * the common surface projection, which provides the same curve-on-surface coordinates consumed by
     * the missing-seam wire walk.
     *
     * @param {object} surface Periodic surface descriptor.
     * @param {number[]} position Retained 3D point.
     * @returns {number[]} Surface UV coordinates.
     * @private
     */
    static #projectPeriodicRailPointToUv(surface, position) {
        if (surface?.type !== 'cylinder') {
            return AnalyticGeometry.projectToSurface(surface, position)
        }

        const delta = [position[0] - surface.origin[0], position[1] - surface.origin[1], position[2] - surface.origin[2]]
        const x = delta[0] * surface.xAxis[0] + delta[1] * surface.xAxis[1] + delta[2] * surface.xAxis[2]
        const y = delta[0] * surface.yAxis[0] + delta[1] * surface.yAxis[1] + delta[2] * surface.yAxis[2]
        const v = delta[0] * surface.zAxis[0] + delta[1] * surface.zAxis[1] + delta[2] * surface.zAxis[2]
        return [Math.atan2(y, x), v]
    }
}
