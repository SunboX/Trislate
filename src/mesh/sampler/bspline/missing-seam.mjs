import { BsplineWireShifts, alignBsplineWireParameters } from './wires/shifts.mjs'
import { BsplineWireOrientation, selectBsplineSeamAnchor, resolveBsplineComposedCutEndpoint } from './owner-seams.mjs'
import { StraightPcurve } from './projected-pcurves/straight-pcurve.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { CylinderBoundaryPcurves } from '../cylinder/boundary-pcurves.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { PeriodicReplacementRange } from '../periodic/seam-edge-sampling.mjs'
import { findSeamVertex, readSharedDivision } from '../periodic/seam-cuts.mjs'
import { TangentialDeflection } from './rails/tangential-deflection.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { resolvePlanarBsplineBounds } from '../../../brep/planar/geometry/bspline-bounds.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { measureSharedParameterPcurveTolerance, trimMatchingDomainPcurve } from '../pcurves/shared-parameters.mjs'
import { transferBsplineFaceWires } from '../../../brep/topology/wires/edge-curves.mjs'
import { adjustPeriodicParameterRange } from '../../../brep/curves/curve-transfer.mjs'
import { recordComposedSmallEdgeRemoval, resolveFaceRepairSettings } from '../wires/shape-tolerances.mjs'
import { resolveBsplineSurfaceClosure } from '../../../brep/surfaces/bspline/surface-domain.mjs'
import { intersectMonotonePcurveWithLine } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/owner-pcurves.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { evaluateBsplineIsoLattice } from '../../../brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { PcurveWireOrder } from '../pcurves/wire-order.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-parameters.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/** Composes B-spline boundary chains across a missing periodic seam. */
export class BsplineSeamComposition {
    /**
     * Composes two periodic-open NURBS rails on a singly closed support.
     * Wire validation detects winding before mesh repair closes endpoints.
     * Missing seam repair chooses a stored endpoint; shell assembly splits the opposite
     * pcurve, translates physical children and inserts the exact support iso.
     * Ordered rail edges are split at wire-level seam crossings; the ordinary
     * transfer path remains available when the intersection graph is unsupported.
     * @param {object} face Source face and oriented bounds.
     * @param {object} surface B-spline support.
     * @param {object} settings Working transfer precision and meshing budget.
     * @param {{projectionOnly?: boolean, ownCutsOnly?: boolean}} [options={}] Whether only physical endpoint/pcurve geometry is required,
     *     and whether the caller reads only edges that no other face divides. The points of all other edges are then not shared.
     * @returns {object[]|null} Composed classifier wires, or an unsupported topology.
     */
    static compose(face, surface, settings, options = {}) {
        if (surface?.type !== 'bspline_surface' || !(face.bounds?.length >= 2) || face.bounds.some((bound) => !bound.edges?.length)) {
            return null
        }
        settings = {
            ...resolveFaceRepairSettings(face, settings),
            bsplineMissingSeamCompositionActive: true,
            bsplineSeamProjectionOnly: options.projectionOnly === true,
            bsplineSeamOwnCutsOnly: options.ownCutsOnly === true
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const precision = Math.max(Number(settings.repairPrecision ?? settings.modelPrecision) || 0, 1e-7 / scale)
        const closed = [0, 1].map((axis) => resolveBsplineSurfaceClosure(surface, axis, precision, 1e-7 / scale).closed)
        if (closed.filter(Boolean).length !== 1) {
            return null
        }
        const axis = closed.findIndex(Boolean)
        const row = 1 - axis
        const domain = axis === 0 ? surface.uDomain : surface.vDomain
        let period = domain[1] - domain[0]
        const candidates = face.bounds.map((bound) => {
            const reversed = (face.sameSense !== false) !== (bound.sameSense !== false)
            let chains = BsplineSeamComposition.#sampleMissingSeamRail(bound.edges, surface, settings)
            if (chains.some((chain) => chain.length < 2 || !chain[0].pcurve)) {
                return null
            }
            // Transfer's edge curve repair and wire repair both run periodic wire shift correction.
            for (let pass = 0; pass < 2; pass += 1) {
                chains = BsplineWireShifts.fix(bound.edges, chains, surface, settings, reversed)
            }
            const samples = chains.flat()
            let winding = 0
            for (const chain of chains) {
                winding += reversed ? chain[0].uv[axis] - chain.at(-1).uv[axis] : chain.at(-1).uv[axis] - chain[0].uv[axis]
            }
            return {
                bound,
                isPeriodOpen: Math.abs(Math.abs(winding) - period) < 0.1 * period,
                edge: bound.edges[0],
                parts: chains.map((samples, index) => ({ edge: bound.edges[index], samples })),
                faceId: face.id,
                chains,
                samples,
                reversed,
                winding
            }
        })
        if (candidates.some((rail) => !rail)) {
            return null
        }
        const rails = candidates.filter((rail) => rail.isPeriodOpen)
        const otherWires = candidates.filter((rail) => !rail.isPeriodOpen)
        if (rails.length !== 2) {
            return null
        }
        // Missing seam repair classifies each remaining wire on a single-wire forward face
        // and reverses outer wires before shell assembly loads and reorders them.
        for (const wire of otherWires) {
            const outer = BsplineWireOrientation.isWireOuter({
                owner: { faceSameSense: true, faceBoundSameSenses: [!wire.reversed] },
                boundIndex: 0,
                edges: wire.bound.edges,
                chains: wire.chains
            })
            if (outer === null) {
                return null
            }
            wire.preComposeReverse = outer
        }
        if (Math.sign(rails[0].winding) === Math.sign(rails[1].winding)) {
            rails[1].reversed = !rails[1].reversed
            rails[1].winding = -rails[1].winding
        }
        const centers = rails.map((rail) => {
            const curve = rail.samples[0].pcurve
            const points = rail.parts.flatMap((part) => part.samples[0].pcurve.controlPoints ?? [part.samples[0].uv, part.samples.at(-1).uv])
            return 0.5 * (LongLists.minimum(points.map((point) => point[row])) + LongLists.maximum(points.map((point) => point[row])))
        })
        const isneg = Math.sign(rails[0].winding) * (axis === 0 ? 1 : -1)
        if ((centers[1] - centers[0]) * isneg < 0) {
            for (const rail of rails) {
                rail.reversed = !rail.reversed
            }
        }
        const selectedSeam = selectBsplineSeamAnchor(rails, axis, domain[0], period)
        // Missing seam repair constructs a rectangularly trimmed surface. Its trim range assignment
        // applies periodic interval adjustment before shell assembly receives the grid.
        const [anchor, patchEnd] = adjustPeriodicParameterRange([selectedSeam, selectedSeam + period], domain)
        // Shell assembly uses the actual grid span, whose subtraction can round
        // differently from the original support's periodic interval.
        period = patchEnd - anchor
        // Wire splitting along a line leaves a separate contractible wire intact only when its
        // complete pcurve bounds avoid both seam copies. Defer intersecting wires
        // to the general path until their split graph can be replayed here.
        for (const wire of otherWires) {
            for (const chain of wire.chains) {
                const bounds = BsplineSeamComposition.#pcurveBounds(chain)
                if (
                    !bounds ||
                    !Number.isFinite(bounds.min[axis]) ||
                    !Number.isFinite(bounds.max[axis]) ||
                    bounds.min[axis] <= anchor + 1e-9 ||
                    bounds.max[axis] >= patchEnd - 1e-9
                ) {
                    return null
                }
            }
        }
        const pieces = rails.map((rail) => {
            if (rail.parts.length === 1) {
                return BsplineSeamComposition.#splitRail(rail, surface, settings, axis, anchor, period)
            }
            const orderedParts = rail.reversed ? rail.parts.toReversed() : rail.parts
            const junctions = BsplineSeamComposition.#resolveWireJunctionEvents(orderedParts, rail.reversed, axis, anchor, period)
            const subparts = orderedParts.map((part) =>
                BsplineSeamComposition.#splitRail({ ...rail, ...part, junctionEvents: junctions.get(part) ?? [] }, surface, settings, axis, anchor, period)
            )
            if (subparts.some((part) => !part)) {
                return null
            }
            const joined = subparts.flat()
            joined.computedSeamRows = subparts.flatMap((part) => part.computedSeamRows ?? [])
            joined.seamVertex = subparts.find((part) => part.seamVertex)?.seamVertex
            return joined
        })
        if (pieces.some((rail) => !rail)) {
            return null
        }
        // A rail that turns back at the seam meets it more often than it crosses it. The seam starts at the crossing.
        for (const rail of pieces) {
            if (!BsplineSeamComposition.#keepSeamCrossing(rail, axis, anchor, period)) {
                return null
            }
        }
        // Merge the two parameter values of a closed vertex by
        // averaging their row parameters, rather than choosing one endpoint.
        const rows = pieces.map((rail) => {
            // A crossing within parameter tolerance of an endpoint remains a line event even
            // when wire splitting along a line retains the existing physical vertex and edge range.
            if (rail.computedSeamRows?.length) {
                return rail.computedSeamRows.reduce((sum, value) => sum + value, 0) / rail.computedSeamRows.length
            }
            const ends = rail
                .flatMap((piece) =>
                    [piece.samples[0], piece.samples.at(-1)].map((sample) => ({
                        ...sample,
                        uv: sample.uv.map((value, coordinate) => (coordinate === axis ? value + (piece.placementShift ?? 0) : value))
                    }))
                )
                .filter((sample) => Math.abs(sample.uv[axis] - anchor) < 1e-9 || Math.abs(sample.uv[axis] - anchor - period) < 1e-9)
            return ends.reduce((sum, sample) => sum + sample.uv[row], 0) / ends.length
        })
        if (!rows.every(Number.isFinite)) {
            return null
        }
        const seams = BsplineSeamComposition.#buildSeams(
            surface,
            { ...settings, bsplineSeamProjectionOnly: true },
            axis,
            anchor,
            period,
            rows,
            pieces.map((rail) => rail.seamVertex)
        )
        if (!seams) {
            return null
        }
        const entries = [...pieces[0], ...pieces[1], ...seams]
        // Shell wire collection begins with the first non-external segment and connects its
        // endpoint in UV. The singly periodic monotone graph has one continuation.
        const [starts, ends] = [false, true].map((isLast) =>
            entries.map((entry) => BsplineSeamComposition.#orderingEndpoint(entry, isLast, axis))
        )
        const ordered = PcurveWireOrder.resolveNearestOrder(starts, ends, axis).map((index) => entries[index])
        // The initial cut yields two coincident seam pcurves.
        // Shift the second pcurve by one period before adjusting the wire.
        // The edge orientation determines which pcurve each occurrence uses.
        for (const entry of seams) {
            const seamCoordinate = entry.samples[0].uv[axis]
            const target = entry.reversed ? anchor : anchor + period
            if (target !== seamCoordinate) {
                CylinderBoundaryPcurves.translateOrderedPcurveChain(entry.samples, target - seamCoordinate, axis)
            }
        }
        const edges = ordered.map((entry) => entry.edge)
        const oriented = ordered.map(BsplineSeamComposition.#orientedSamples)
        // Repair the wire on the original support before transforming its
        // coordinates into the trimmed patch's local frame.
        const shifted = BsplineWireShifts.fix(edges, oriented, surface, settings)
        const seamEdges = new Set(seams.map((entry) => entry.edge))
        const lastSeamIndex = edges.findLastIndex((edge) => seamEdges.has(edge))
        if (lastSeamIndex < 0) {
            return null
        }
        // Keep the representation on the original support. Reconstruct the 3D seam
        // from the last shifted occurrence, whose pcurve is stored first.
        const seamAnchor = shifted[lastSeamIndex][0].pcurve.origin[axis]
        const coordinates = shifted.flatMap((samples) => {
            const evaluation = buildRetainedPcurveEvaluation(samples[0].pcurve)
            const first = Math.min(samples[0].parameter, samples.at(-1).parameter)
            const last = Math.max(samples[0].parameter, samples.at(-1).parameter)
            // Bound the pcurve using the first, midpoint and rounded final parameters.
            return [0, 1, 2].map((index) => evaluation.evaluateParameters(first + index * ((last - first) / 2))[axis])
        })
        const middle = 0.5 * (LongLists.minimum(coordinates) + LongLists.maximum(coordinates))
        const placement = BsplineSeamComposition.#adjustByPeriod(middle, 0.5 * (anchor + patchEnd), patchEnd - anchor)
        if (placement !== 0) {
            for (const samples of shifted) {
                CylinderBoundaryPcurves.translateOrderedPcurveChain(samples, placement, axis)
            }
        }
        // Build the physical seam from the stored original-support pcurve, then
        // attach its samples to the transformed occurrences on the trimmed face.
        const computedSeams = BsplineSeamComposition.#buildSeams(
            surface,
            settings,
            axis,
            seamAnchor,
            period,
            rows,
            pieces.map((rail) => rail.seamVertex)
        )
        if (!computedSeams) {
            return null
        }
        for (let index = 0; index < edges.length; index += 1) {
            if (!seamEdges.has(edges[index])) {
                continue
            }
            const pcurve = shifted[index][0].pcurve
            const ascending = shifted[index][0].parameter <= shifted[index].at(-1).parameter
            const physicalSamples = ascending ? computedSeams[0].samples : computedSeams[0].samples.toReversed()
            shifted[index] = physicalSamples.map((sample) => ({
                ...sample,
                pcurve,
                uv: axis === 0 ? [pcurve.origin[0], sample.parameter] : [sample.parameter, pcurve.origin[1]]
            }))
            edges[index].curveDescriptor = computedSeams[0].edge.curveDescriptor
        }
        // An edge keeps the points of a common division when its projection is replaced. The other faces on the edge have the same.
        const polygons = new Map()
        for (const [index, { edge, reversed, isShared }] of ordered.entries()) {
            if (isShared) {
                polygons.set(edge, reversed ? shifted[index].toReversed() : shifted[index])
            }
        }
        const repaired = alignBsplineWireParameters(edges, shifted, surface, settings, (parts, support, context, options) =>
            BsplineSeamComposition.#sampleMissingSeamRail(parts, support, context, { ...options, polygons })
        )
        for (let i = 0; i < shifted.length; i += 1) {
            if (repaired[i] !== shifted[i]) {
                shifted[i] = ordered[i].reversed ? repaired[i].toReversed() : repaired[i]
            }
        }
        // A newly reconstructed seam starts with a tolerance of 1e-5 in working
        // units. Aligning the edge parameters can raise the tolerance to cover
        // the deviation of the composed pcurves.
        let computedHealedTolerance = 1e-5
        const effectiveSupportSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
        for (let index = 0; index < edges.length; index += 1) {
            const edge = edges[index]
            const sourceCurve = AnalyticGeometry.describeCurve(edge.curve)
            if (!sourceCurve) {
                continue
            }
            const transfer = transferParametricEdge(edge, { lengthUnitScale: scale }, sourceCurve)
            const pcurve = shifted[index][0]?.pcurve
            if (!transfer?.curve || !pcurve || !transfer.range) {
                continue
            }
            const tolerance = measureSharedParameterPcurveTolerance(transfer.curve, effectiveSupportSurface, pcurve.workingUnitPcurve ?? pcurve, {
                domain: transfer.range
            })
            if (Number.isFinite(tolerance)) {
                computedHealedTolerance = Math.max(computedHealedTolerance, tolerance)
            }
        }
        // Shape traversal runs wire ordering after small-edge cleanup and trim placement;
        // a remaining UV gap can rotate the meshing visit of a connected wire.
        const visit = EdgeSampleChainUtils.orderConnectedWire(shifted)
        const meshingEdges = visit.map((chain) => edges[chain.sourceIndex])
        const chains = visit.map((chain, sourceIndex) => ({
            ...chain,
            sourceIndex,
            reversed: chain.reversed !== ordered[chain.sourceIndex].reversed
        }))
        const healed = EdgeSampleChainUtils.healOrderedWire(chains)
        const classifierLoop = healed.flatMap((chain) => chain.samples.slice(0, -1))
        const adaptorBounds = []
        adaptorBounds[axis] = [anchor, anchor + period]
        const orientationRecords = [
            { owner: { faceSameSense: true, faceBoundSameSenses: [true] }, boundIndex: 0, edges: meshingEdges, chains: shifted }
        ]
        for (const wire of otherWires) {
            // Missing seam repair's pre-composition reversal changes the wire's side
            // before wire orientation correction classifies the composed face.
            const composedReversed = wire.reversed !== wire.preComposeReverse
            orientationRecords.push({
                owner: { faceSameSense: true, faceBoundSameSenses: [!composedReversed] },
                boundIndex: 0,
                edges: wire.bound.edges,
                chains: wire.chains
            })
        }
        const disposition = otherWires.length ? BsplineWireOrientation.resolveMultiwireDisposition(orientationRecords) : { reversed: [false], groups: [[0]] }
        if (
            !disposition ||
            disposition.reversed[0] ||
            disposition.groups.length !== 1 ||
            disposition.groups[0][0] !== 0 ||
            disposition.groups[0].length !== orientationRecords.length
        ) {
            return null
        }
        const reversals = disposition.reversed
        // Face repair disables wire gap repair until after missing seam repair. Replaying
        // the raw open rails as closed wires would inflate their shared tolerances.
        const deferredLackingWires = new WeakSet(rails.map((wire) => wire.bound.edges))
        // The seam does not divide the other wires. Their edges have the points that all faces share.
        const wireSettings = { ...settings, bsplineMissingSeamCompositionActive: false, computedDeferredLackingWires: deferredLackingWires }
        const additional = otherWires.map(({ bound, chains, reversed }, index) => {
            if (options.projectionOnly || options.ownCutsOnly) {
                return { healedEdgeSampleChains: chains.map((samples) => ({ samples })) }
            }
            return BsplineSurfaceWire.sampleWireReplay(bound, surface, wireSettings, {
                computedOrientationReversed: reversals[index + 1],
                preComposeReversed: otherWires[index].preComposeReverse,
                computedOriginalReversed: reversed,
                computedComposeRebuiltReversed: reversed && bound.shellWireRebuilt === true,
                faceSameSense: face.sameSense !== false,
                closePcurveGaps: true,
                isOuterWire: false,
                deferAllocation: true
            })
        })
        if (additional.some((wire) => !wire)) {
            return null
        }
        return [
            {
                edges: meshingEdges,
                classifierLoop,
                healedEdgeSampleChains: healed,
                isOuterWire: true,
                lackingPcurveJunctionCount: 0,
                adaptorBounds,
                computedHealedTolerance: computedHealedTolerance / scale
            },
            ...additional
        ]
    }

    /**
     * Returns the whole-period shift to the nearest equivalent parameter.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static #adjustByPeriod(value, target, period) {
        const difference = value - target
        if (Math.abs(difference) <= 0.5 * period) {
            return 0
        }
        return (difference > 0 ? -period : period) * Math.trunc(Math.abs(difference) / period + 0.5)
    }

    /**
     * Returns a physical polygon in its wire occurrence direction.
     * @param {object} entry Entry selected from the current index or cache with `samples`, reversed.
     * @returns {unknown} Value produced by the current operation.
     */
    static #orientedSamples(entry) {
        return entry.reversed ? entry.samples.toReversed() : entry.samples
    }

    /**
     * Uses patch placement for graph connectivity while retaining the original pcurve for wire assignment to surface patches.
     * @param {object} entry Entry selected from the current index or cache with `placementShift`.
     * @param {boolean} last Last flag in the calculation.
     * @param {number} axis Axis used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #orderingEndpoint(entry, last, axis) {
        const samples = BsplineSeamComposition.#orientedSamples(entry)
        const uv = (last ? samples.at(-1) : samples[0]).uv.slice()
        uv[axis] += entry.placementShift ?? 0
        return uv
    }

    /**
     * Splits one stored pcurve at the patch boundaries and retains the solver ranges.
     * @param {object} rail Input rail supplying `edge`, `samples`, `junctionEvents`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `workingRepairPrecision`, `repairPrecision`.
     * @param {number} axis Axis used by the operation.
     * @param {number} anchor Anchor used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {{ edge: unknown, samples: unknown, reversed: boolean, placementShift: number }[]|null} Value, or null when unavailable.
     */
    static #splitRail(rail, surface, settings, axis, anchor, period) {
        const source = rail.samples[0].pcurve
        const evaluation = buildRetainedPcurveEvaluation(source)
        if (!evaluation) {
            return null
        }
        const original = [rail.samples[0].parameter, rail.samples.at(-1).parameter].sort((a, b) => a - b)
        const cuts = []
        const events = []
        const endpointUvs = original.map((parameter) => evaluation.evaluateParameters(parameter))
        const endpointDeviations = endpointUvs.map((uv) => {
            const coordinate = uv[axis] + BsplineSeamComposition.#adjustByPeriod(uv[axis], anchor, period)
            return coordinate - anchor
        })
        const endpointCodes = endpointDeviations.map((deviation) => (Math.abs(deviation) <= 1e-10 ? 0 : Math.sign(deviation)))
        // Wire splitting along a line keeps its cutting line fixed and translates the actual curve
        // coefficients. Moving the line instead changes the implicit residual and
        // Newton root at near-endpoint intersections. The axis extrema of a monotone curve are
        // its two retained parameter endpoints. A curve that turns back reaches further.
        const endpointCoordinates = original.map((parameter) => evaluation.evaluateParameters(parameter)[axis])
        const bounds = BsplineSeamComposition.#pcurveBounds(rail.samples)
        let minimum = LongLists.minimum(endpointCoordinates)
        let maximum = LongLists.maximum(endpointCoordinates)
        if (bounds?.min[axis] < minimum - 1e-9 || bounds?.max[axis] > maximum + 1e-9) {
            minimum = Math.min(minimum, bounds.min[axis])
            maximum = Math.max(maximum, bounds.max[axis])
        }
        // A complete ring that starts at the seam line reaches it at both ends as well, but does not run along it.
        const isAlongSeam =
            maximum - minimum < 1e-9 && Math.abs(minimum + BsplineSeamComposition.#adjustByPeriod(minimum, anchor, period) - anchor) < 1e-9
        const initialShift = BsplineSeamComposition.#adjustByPeriod(minimum, 0.5 * (anchor - period + anchor), period)
        const maximumDeviation = maximum + initialShift - anchor
        const nextShift = maximumDeviation > 0 ? -period : period
        const iterations = Math.trunc(1 + Math.abs(maximumDeviation) / period)
        let intersectionCurve = BsplineSeamComposition.#translateIntersectionCurve(source, axis, initialShift)
        for (let index = 0; index < iterations; index += 1) {
            let roots
            if (isAlongSeam) {
                // The whole piece lies on the seam line. Only its two ends are places where the seam can start.
                roots = []
            } else if (source.type === 'line') {
                roots = intersectionCurve.direction[axis] ? [(anchor - intersectionCurve.origin[axis]) / intersectionCurve.direction[axis]] : []
            } else {
                const origin = [0, 0]
                origin[axis] = anchor
                const direction = [0, 0]
                direction[1 - axis] = 1
                roots = intersectMonotonePcurveWithLine(intersectionCurve, original, { origin, direction }, { allowNonMonotone: true })
            }
            if (!roots) {
                return null
            }
            const translatedEndpoints = endpointUvs.map((uv) =>
                uv.map((value, coordinate) => (coordinate === axis ? value + initialShift + index * nextShift : value))
            )
            for (const root of roots) {
                if (root < original[0] - 1e-9 || root > original[1] + 1e-9) {
                    continue
                }
                const point =
                    source.type === 'line'
                        ? buildRetainedPcurveEvaluation(intersectionCurve).evaluateParameters(root)
                        : BsplineCurve.evaluateAdaptorPoint(intersectionCurve, root)
                // Intersection position classification compares UV distances to the
                // endpoints of the intersection domain independently of the parameter tolerance.
                const atEndpoint = translatedEndpoints.some((uv) => Math.sqrt((point[0] - uv[0]) ** 2 + (point[1] - uv[1]) ** 2) <= 1e-10)
                if (!atEndpoint || endpointCodes.every((code) => code !== 0)) {
                    events.push({ parameter: Math.max(original[0], Math.min(original[1], root)), row: point[1 - axis] })
                }
            }
            if (index + 1 < iterations) {
                intersectionCurve = BsplineSeamComposition.#translateIntersectionCurve(intersectionCurve, axis, nextShift)
            }
        }
        const reversed = rail.reversed !== (rail.edge.curveMatchesEdgeOrientation === false)
        events.sort((a, b) => (reversed ? -1 : 1) * (a.parameter - b.parameter))
        const firstEndpoint = reversed ? 1 : 0
        const lastEndpoint = 1 - firstEndpoint
        // A single-edge closed wire has its junction after the intersector events.
        // Shell assembly keeps that final direct-point evaluation junction when removing duplicates.
        if (
            rail.junctionEvents === undefined &&
            (endpointCodes[lastEndpoint] === 0 || endpointCodes[lastEndpoint] !== endpointCodes[firstEndpoint]) &&
            Math.abs(endpointDeviations[0] - endpointDeviations[1]) < 0.5 * period
        ) {
            const firstDeviation = endpointDeviations[lastEndpoint]
            const secondDeviation = endpointDeviations[firstEndpoint]
            const firstRow = endpointUvs[lastEndpoint][1 - axis]
            const secondRow = endpointUvs[firstEndpoint][1 - axis]
            const row =
                Math.abs(firstDeviation) < 1e-9
                    ? Math.abs(secondDeviation) < 1e-9
                        ? 0.5 * (firstRow + secondRow)
                        : firstRow
                    : Math.abs(secondDeviation) < 1e-9
                      ? secondRow
                      : firstDeviation * secondDeviation > 0
                        ? 0.5 * (firstRow + secondRow)
                        : (firstRow * secondDeviation - secondRow * firstDeviation) / (secondDeviation - firstDeviation)
            events.push({ parameter: original[lastEndpoint], row })
        }
        if (rail.junctionEvents) {
            events.push(...rail.junctionEvents)
        }
        events.sort((a, b) => (reversed ? -1 : 1) * (a.parameter - b.parameter))
        // Closed-mode duplicate removal also identifies the first and last parameters
        // as the same physical vertex, while preserving the later event's row value.
        let previous = events.at(-1)
        for (let index = 0; index < events.length;) {
            const event = events[index]
            if (event === previous) {
                break
            }
            const sharedParameter = Math.abs(event.parameter - previous.parameter) < 1e-9
            const sameClosedVertex =
                rail.junctionEvents === undefined &&
                Math.abs(previous.parameter - original[lastEndpoint]) < 1e-9 &&
                Math.abs(event.parameter - original[firstEndpoint]) < 1e-9
            if (sharedParameter || sameClosedVertex) {
                events.splice(index, 1)
            } else {
                previous = events[index++]
            }
        }
        const seamRows = events.map((event) => event.row)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
        const curve = AnalyticGeometry.describeCurve(rail.edge.curve)
        /**
         * Evaluates the patch directly for a new physical vertex, independently of the adaptor cache used later by meshing.
         * @param {number} parameter Place on the edge.
         * @returns {number[]} Point of the surface with its working coordinates.
         */
        const locateVertex = (parameter) => {
            const working = CachedSurfaceEvaluation.evaluateLocalDerivativeState(workingSurface, evaluation.evaluateParameters(parameter), {
                clampUv: false,
                derivativeOrder: 0
            }).point
            return WorkingPoint.retain(
                working.map((value) => value / scale),
                working,
                scale
            )
        }
        const readsOwnCuts = settings.bsplineSeamProjectionOnly || settings.bsplineSeamOwnCutsOnly
        const sharedSettings = { ...settings, bsplineMissingSeamCompositionActive: false }
        const division = readsOwnCuts ? null : readSharedDivision(rail.edge, curve, { faceId: rail.faceId, surface }, sharedSettings)
        const reusedVertices = new Map()
        const seamRoots = events.map(({ parameter }) => {
            const shared = division ? findSeamVertex(curve, division.seamVertices, parameter, locateVertex(parameter), settings) : null
            if (shared === null) {
                return parameter
            }
            reusedVertices.set(shared, division.seamVertices.get(shared))
            return shared
        })
        // Cuts that reuse the vertex at an end of the edge separate only tiny pieces.
        let isWhole = true
        for (const root of seamRoots) {
            if (root <= original[0] + 1e-9 || root >= original[1] - 1e-9 || cuts.some((cut) => Math.abs(cut - root) < 1e-9)) {
                continue
            }
            const endpoint = resolveBsplineComposedCutEndpoint(
                rail,
                curve,
                workingSurface,
                evaluation,
                original,
                root,
                axis,
                period,
                scale
            )
            if (endpoint) {
                reusedVertices.set(root, endpoint.position)
            }
            if (!endpoint?.discardCut) {
                cuts.push(root)
                isWhole &&= Boolean(endpoint)
            }
        }
        // Wire splitting along a line creates a physical vertex for each interior cut. A coincident
        // tessellation sample is not that vertex and can have a different 3D value.
        const cutVertices = new Map(reusedVertices)
        const parameters = [original[0], ...cuts.sort((a, b) => a - b), original[1]]
        const intervals = parameters.slice(1).map((last, index) => [parameters[index], last])
        const result = []
        for (const interval of intervals) {
            const rawRange = PeriodicReplacementRange.copyEdgeReplacementRange(...original, ...interval)
            // Edge copy clears edge range alignment and shared parameterization when the
            // replacement range starts outside the periodic basis curve's domain.
            const normalizedPeriodicRange = ['circle', 'ellipse'].includes(curve.type) && (rawRange[0] < -1e-9 || rawRange[0] >= 2 * Math.PI)
            const copied =
                curve.periodic || ['circle', 'ellipse'].includes(curve.type)
                    ? PeriodicReplacementRange.copyPeriodicPcurveRange(
                          source,
                          original,
                          interval,
                          curve.domain?.[1] - curve.domain?.[0] || 2 * Math.PI,
                          normalizedPeriodicRange || rail.edge.sharedParameter === false,
                          curve.domain?.[0] ?? 0
                      )
                    : { domain: PeriodicReplacementRange.copyEdgeReplacementRange(...original, ...interval), pcurve: source }
            const endpoints = interval.map((parameter) => {
                if (reusedVertices.has(parameter)) {
                    return reusedVertices.get(parameter)
                }
                const retained =
                    parameter === original[0] || parameter === original[1]
                        ? rail.samples.find((sample) => sample.parameter === parameter)
                        : null
                if (retained) {
                    return retained.position
                }
                return locateVertex(parameter)
            })
            for (let index = 0; index < interval.length; index += 1) {
                if (cuts.includes(interval[index])) {
                    cutVertices.set(interval[index], endpoints[index])
                }
            }
            let removedSmallChild = false
            if (endpoints[0] === endpoints[1]) {
                // Keep vertices fixed while repairing short edges on the seam.
                // Remove a closed child only when its 3D curve midpoint is
                // within the face precision of its one shared physical vertex.
                const workingCurve = { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
                const midpoint = BsplineCurve.evaluateParametricPosition(workingCurve, 0.5 * (interval[0] + interval[1]))
                const precision = Number(settings.workingRepairPrecision) || Number(settings.repairPrecision) * scale
                const vertex = WorkingPoint.read(endpoints[0], scale) ?? endpoints[0].map((value) => value * scale)
                removedSmallChild = midpoint.reduce((sum, value, axis) => sum + (value - vertex[axis]) ** 2, 0) <= precision * precision
                if (removedSmallChild) {
                    recordComposedSmallEdgeRemoval(settings, rail.faceId, rail.edge.id, interval)
                }
            }
            if (removedSmallChild) {
                continue
            }
            const matches = rail.edge.curveMatchesEdgeOrientation !== false
            const edge = {
                ...TransferredEdgeRange.limitEdge(rail.edge, copied.domain),
                sharedParameter: normalizedPeriodicRange ? false : rail.edge.sharedParameter,
                // Wire splitting along a line creates distinct topology records even when the pieces share
                // one source STEP edge. Only actual seam occurrences share a topology record.
                physicalEdgeIdentity: intervals.length > 1 ? {} : (rail.edge.physicalEdgeIdentity ?? rail.edge.id),
                start: endpoints[matches ? 0 : 1],
                end: endpoints[matches ? 1 : 0]
            }
            let shared = division?.readSamples(interval, matches)
            const isMainPiece = isWhole && interval[1] - interval[0] > 0.5 * (original[1] - original[0])
            if (!shared && isMainPiece && cuts.length > 0) {
                // The other faces do not divide the edge and have all of its points. Here its end can lie at a cut beside the vertex.
                shared = rail.samples.map((sample) => ({
                    ...sample,
                    parameter: Math.min(Math.max(sample.parameter, interval[0]), interval[1])
                }))
            }
            const turn = copied.domain[0] - interval[0]
            if (shared && Math.abs(turn) > 1e-7) {
                // The part of a closed curve is stored one turn beside its place on the whole edge.
                shared = shared.map((sample) => ({ ...sample, parameter: sample.parameter + turn }))
            }
            let samples = BsplineSeamComposition.#sampleMissingSeamRail([edge], surface, settings, {
                retainedPcurves: new Map([[edge, copied.pcurve]]),
                polygons: shared && new Map([[edge, shared]])
            })[0]
            const middle = evaluation.evaluateParameters(0.5 * (interval[0] + interval[1]))[axis]
            const isReversed = (rail.edge.curveMatchesEdgeOrientation === false) !== rail.reversed
            let side = anchor + 0.5 * period
            if (isAlongSeam) {
                // The face lies to the left of its border. That decides at which end of the patch a piece along the seam bounds the face.
                const rise = evaluation.evaluateParameters(interval[1])[1 - axis] - evaluation.evaluateParameters(interval[0])[1 - axis]
                side = (rise > 0 !== isReversed) === (axis === 0) ? anchor + period : anchor
            }
            const shift = BsplineSeamComposition.#adjustByPeriod(middle, side, period)
            // Source-oriented chains become increasing physical-curve polygons here.
            if (samples[0].parameter > samples.at(-1).parameter) {
                samples = samples.toReversed()
            }
            edge.start = endpoints[0]
            edge.end = endpoints[1]
            edge.curveMatchesEdgeOrientation = true
            result.push({ edge, samples, reversed: isReversed, placementShift: shift, isShared: Boolean(shared) })
        }
        const ordered = rail.reversed !== (rail.edge.curveMatchesEdgeOrientation === false) ? result.toReversed() : result
        ordered.computedSeamRows = seamRows
        const root = seamRoots[0]
        if (Number.isFinite(root)) {
            const endpoint = rail.samples.find((sample) => Math.abs(sample.parameter - root) < 1e-9)
            const cut = ordered.flatMap((piece) => piece.samples).find((sample) => sample.parameter === root)
            ordered.seamVertex = cutVertices.get(root) ?? endpoint?.position ?? cut?.position
        }
        return ordered
    }

    /**
     * Limits the seam rows of a rail to the place where it changes from one end of the patch to the other.
     * Everywhere else a rail that meets the seam line returns to the same side, and its pieces stay connected without a seam.
     * @param {object[] & {computedSeamRows?: number[], seamVertex?: number[]}} rail Placed pieces in traversal order. Its seam
     *     rows and seam vertex are replaced when the rail also touches the seam line.
     * @param {number} axis Periodic surface coordinate.
     * @param {number} anchor Coordinate of the seam line.
     * @param {number} period Support period.
     * @returns {boolean} Whether at most one seam starts at this rail.
     */
    static #keepSeamCrossing(rail, axis, anchor, period) {
        const junctions = rail.map((piece, index) => {
            const end = BsplineSeamComposition.#orderingEndpoint(piece, true, axis)
            const start = BsplineSeamComposition.#orderingEndpoint(rail[(index + 1) % rail.length], false, axis)
            return {
                row: 0.5 * (end[1 - axis] + start[1 - axis]),
                crossing: Math.abs(end[axis] - start[axis]) > 0.5 * period,
                onSeam: Math.abs(BsplineSeamComposition.#adjustByPeriod(end[axis], anchor, period) + end[axis] - anchor) < 1e-9,
                position: BsplineSeamComposition.#orientedSamples(piece).at(-1).position
            }
        })
        const crossings = junctions.filter((junction) => junction.crossing)
        const touches = junctions.filter((junction) => junction.onSeam && !junction.crossing)
        if (!touches.length) {
            return true
        }
        if (crossings.length !== 1) {
            return false
        }
        const [{ row: crossingRow, position }] = crossings
        rail.computedSeamRows = (rail.computedSeamRows ?? []).filter((row) =>
            touches.every((touch) => Math.abs(row - crossingRow) < Math.abs(row - touch.row))
        )
        rail.seamVertex = position
        return true
    }

    /**
     * Applies cut events in forward wire traversal order.
     * @param {object[]} parts Ordered physical rail edges and pcurve samples.
     * @param {boolean} wireReversed Wire orientation in the support face.
     * @param {number} axis Periodic surface coordinate.
     * @param {number} anchor Composing line coordinate.
     * @param {number} period Support period.
     * @returns {Map<object, object[]>} Junction intersections owned by each rail edge.
     */
    static #resolveWireJunctionEvents(parts, wireReversed, axis, anchor, period) {
        const records = parts.map((part) => {
            const evaluation = buildRetainedPcurveEvaluation(part.samples[0].pcurve)
            const parameters = [part.samples[0].parameter, part.samples.at(-1).parameter].sort((a, b) => a - b)
            const reversed = wireReversed !== (part.edge.curveMatchesEdgeOrientation === false)
            const firstParameter = parameters[reversed ? 1 : 0],
                lastParameter = parameters[reversed ? 0 : 1]
            /**
             * Evaluates the point at the requested parameter.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {{ uv: unknown, deviation: number, code: number }} Value.
             */
            const point = (parameter) => {
                const uv = evaluation.evaluateParameters(parameter).slice()
                uv[axis] += BsplineSeamComposition.#adjustByPeriod(uv[axis], anchor, period)
                const deviation = uv[axis] - anchor
                return { uv, deviation, code: deviation > 1e-10 ? 1 : deviation < -1e-10 ? -1 : 0 }
            }
            return { part, firstParameter, lastParameter, first: point(firstParameter), last: point(lastParameter) }
        })
        const result = new Map()
        /**
         * Computes append for missing seam.
         * @param {object} record Input record supplying `part`.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {{ uv: unknown, deviation: number, code: number }} first First operand with `code`, `deviation`, `uv`.
         * @param {{ uv: unknown, deviation: number, code: number }} second Second operand with `deviation`, `code`, `uv`.
         * @returns {void}
         */
        const append = (record, parameter, first, second) => {
            if (!(first.code === 0 || first.code !== second.code) || Math.abs(first.deviation - second.deviation) >= 0.5 * period) {
                return
            }
            const a = first.deviation,
                b = second.deviation,
                x = first.uv[1 - axis],
                y = second.uv[1 - axis]
            const row =
                Math.abs(a) < 1e-9
                    ? Math.abs(b) < 1e-9
                        ? 0.5 * (x + y)
                        : x
                    : Math.abs(b) < 1e-9
                      ? y
                      : a * b > 0
                        ? 0.5 * (x + y)
                        : (x * b - y * a) / (b - a)
            const list = result.get(record.part) ?? []
            list.push({ parameter, row })
            result.set(record.part, list)
        }
        for (let i = 1; i < records.length; i++) {
            append(records[i], records[i].firstParameter, records[i].first, records[i - 1].last)
        }
        const first = records[0],
            last = records.at(-1)
        append(last, last.lastParameter, last.last, first.first)
        return result
    }

    /**
     * Translates a copy of the cut pcurve without changing the source representation.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `origin`.
     * @param {unknown} axis Axis used by the operation.
     * @param {number} shift Shift used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #translateIntersectionCurve(curve, axis, shift) {
        if (shift === 0) {
            return curve
        }
        /**
         * Applies the selected coordinate translation.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @returns {number[]} Value produced by the current operation.
         */
        const translated = (point) => point.map((value, coordinate) => value + (coordinate === axis ? shift : 0))
        return curve.controlPoints
            ? { ...curve, controlPoints: curve.controlPoints.map(translated) }
            : { ...curve, origin: translated(curve.origin) }
    }

    /**
     * Extracts the exact 3D isoline and creates both pcurve occurrences of the same physical edge.
     * @param {object} surface Support surface descriptor for this operation with `vDomain`, `uDomain`.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `bsplineSeamProjectionOnly`.
     * @param {number} axis Axis used by the operation.
     * @param {number} anchor Anchor used by the operation.
     * @param {number} period Period in the current parameter space.
     * @param {object[]} rows Rows used by the operation.
     * @param {object[]} vertices Vertices used by the operation.
     * @returns {object[]|null} Seams, or null when unavailable.
     */
    static #buildSeams(surface, settings, axis, anchor, period, rows, vertices) {
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
        const iso = evaluateBsplineIsoLattice(workingSurface, axis, anchor)
        if (!iso) {
            return null
        }
        const initialDomain = [LongLists.minimum(rows), LongLists.maximum(rows)]
        // Isoparametric 3D curve reconstruction clips the iso trim to the natural support,
        // then affine knot rescaling restores the complete pcurve interval.
        const naturalDomain = axis === 0 ? surface.vDomain : surface.uDomain
        const limits = [Math.max(initialDomain[0], naturalDomain[0]), Math.min(initialDomain[1], naturalDomain[1])]
        const workingCurve = trimMatchingDomainPcurve(
            { type: 'bspline_curve', ...iso, controlPoints: iso.poles, domain: axis === 0 ? surface.vDomain : surface.uDomain },
            limits,
            initialDomain
        )
        // Rescale the knot interval affinely when constructing the seam's 3D spline.
        // Its accumulated end knot can round past the requested edge endpoint;
        // subsequent edge healing uses the actual generated curve interval.
        const domain = [
            workingCurve.knotVector[workingCurve.degree],
            workingCurve.knotVector[workingCurve.knotVector.length - workingCurve.degree - 1]
        ]
        workingCurve.domain = domain.slice()
        const curve = {
            ...workingCurve,
            controlPoints: workingCurve.controlPoints.map((point) => point.map((value) => value / scale)),
            workingUnitCurve: workingCurve,
            workingCurveScale: scale
        }
        const parameters = settings.bsplineSeamProjectionOnly
            ? domain.slice()
            : TangentialDeflection.resolveBsplineParameters(curve, domain[0], domain[1], settings)
        const identity = {}
        const result = []
        for (const coordinate of [anchor, anchor + period]) {
            const origin = [0, 0, 0]
            origin[axis] = coordinate
            const direction = [0, 0, 0]
            direction[1 - axis] = 1
            const pcurve = { type: 'line', origin, direction, domain }
            const samples = parameters.map((parameter, index) => {
                const working = BsplineCurve.evaluatePoint(workingCurve, parameter)
                // Use the stored vertex coordinates for both ends of the edge,
                // even when the generated 3D curve approximates their support slightly.
                const endpoint =
                    index === 0
                        ? vertices[rows[0] <= rows[1] ? 0 : 1]
                        : index === parameters.length - 1
                          ? vertices[rows[0] <= rows[1] ? 1 : 0]
                          : null
                const position =
                    endpoint ??
                    WorkingPoint.retain(
                        working.map((value) => value / scale),
                        working,
                        scale
                    )
                return { parameter, pcurve, position, uv: axis === 0 ? [coordinate, parameter] : [parameter, coordinate] }
            })
            const reversed = axis === 0 ? coordinate === anchor : coordinate !== anchor
            result.push({
                samples,
                reversed,
                edge: {
                    id: 0,
                    physicalIdentity: identity,
                    curveDescriptor: curve,
                    curveMatchesEdgeOrientation: true,
                    transferredParameterRange: domain,
                    start: samples[0].position,
                    end: samples.at(-1).position
                }
            })
        }
        return result
    }

    /**
     * Uses the same retained transfer for geometric bounds without a meshing-dependent polygon.
     * @param {unknown} edges Edges used by the operation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `bsplineSeamProjectionOnly`.
     * @param {{ retainedPcurves: Map<unknown, unknown> }} [options={}] Optional overrides for this operation.
     * @returns {unknown} Value produced by the current missing seam rail.
     */
    static #sampleMissingSeamRail(edges, surface, settings, options = {}) {
        return settings.bsplineSeamProjectionOnly
            ? (transferBsplineFaceWires({ bounds: [{ edges }] }, surface, settings, options)?.[0]?.chains ?? [])
            : BsplineSurfaceWire.sampleRawPcurveChains(edges, surface, settings, options)
    }

    /**
     * Bounds a transferred line or B-spline pcurve over its edge range.
     * @param {object[]} chain Transferred pcurve endpoint samples.
     * @returns {{min: number[], max: number[]}|null} Two-dimensional bounds, if supported.
     */
    static #pcurveBounds(chain) {
        const pcurve = chain[0]?.pcurve
        const range = [chain[0]?.parameter, chain.at(-1)?.parameter].sort((a, b) => a - b)
        if (!range.every(Number.isFinite)) {
            return null
        }
        if (pcurve?.type === 'bspline_curve') {
            return resolvePlanarBsplineBounds(pcurve, range[0], range[1], 0)
        }
        if (pcurve?.type !== 'line') {
            return null
        }
        const endpoints = range.map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter))
        return {
            min: [0, 1].map((axis) => LongLists.minimum(endpoints.map((point) => point[axis]))),
            max: [0, 1].map((axis) => LongLists.maximum(endpoints.map((point) => point[axis])))
        }
    }
}
