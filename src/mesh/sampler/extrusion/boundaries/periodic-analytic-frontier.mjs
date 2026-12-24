import { WorkingPoint, WorkingUv } from '../../geometry/working-point.mjs'
import { BsplineWireShifts } from '../../bspline/wires/shifts.mjs'
import { CylinderBoundaryPcurves } from '../../cylinder/boundary-pcurves.mjs'
import { ProjectedPcurveEvaluation } from '../../bspline/projected-pcurves/iso-pcurve.mjs'
import { evaluateTrimmedPeriodicPcurveUv } from '../../pcurves/analytic-pcurves.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-parameters.mjs'
import { findSeamVertex } from '../../periodic/seam-cuts.mjs'

/** Resolves and triangulates the boundaries of periodically trimmed extrusions. */
export class PeriodicExtrusionBoundary {
    /**
     * Refreshes a piece's topological sample order after seam coordinates change.
     *
     * @param {{curveSamples: object[], topologySamples: object[], topologyForward: boolean}} piece Edge piece.
     * @returns {void}
     * @internal
     */
    static refreshPieceTopologySamples(piece) {
        piece.topologySamples = piece.topologyForward ? piece.curveSamples : piece.curveSamples.slice().reverse()
    }

    /**
     * Inserts one unique split strictly inside a source parameter interval.
     *
     * @param {number[]} parameters Mutable sorted split list.
     * @param {number} parameter Candidate split.
     * @param {number[]} range Source interval.
     * @returns {void}
     * @internal
     */
    static insertInteriorParameter(parameters, parameter, range) {
        if (
            !Number.isFinite(parameter) ||
            parameter <= range[0] + 1e-9 ||
            parameter >= range[1] - 1e-9 ||
            parameters.some((candidate) => Math.abs(candidate - parameter) <= 1e-9)
        ) {
            return
        }
        parameters.push(parameter)
        parameters.sort((first, second) => first - second)
    }

    /**
     * Takes over the vertices at which the seams of all faces divide a circle. The first face there creates a vertex. All others keep it
     * together with its parameter.
     * @param {object} circle Shared circle.
     * @param {{seamVertices: Map<number, number[]>}} shared Divided circle with its vertices by their parameters.
     * @param {Map<number, number[]>} positions Vertices of this band by the parameters of its splits. The shared ones join or replace them.
     * @param {(number[] & {computedIntersections: {parameter: number}[]})[]} lists Sorted splits with their intersections, first those of
     *     all faces, then those of the faces before this one. They change.
     * @param {number[]} range Source interval.
     * @param {{repairPrecision?: number, modelPrecision?: number, lengthUnitScale?: number}} settings Unit and precision of the face.
     * @returns {void}
     */
    static adoptSharedSplits(circle, { seamVertices }, positions, lists, range, settings) {
        for (const [own, position] of [...positions]) {
            const parameter = findSeamVertex(circle, seamVertices, own, position, settings)
            if (parameter === null) {
                continue
            }
            positions.delete(own)
            for (const parameters of lists) {
                const index = parameters.indexOf(own)
                if (index !== -1) {
                    parameters.splice(index, 1)
                    PeriodicExtrusionBoundary.insertInteriorParameter(parameters, parameter, range)
                }
                for (const intersection of parameters.computedIntersections) {
                    if (intersection.parameter === own) {
                        intersection.parameter = parameter
                    }
                }
            }
        }
        for (const [parameter, position] of seamVertices) {
            PeriodicExtrusionBoundary.insertInteriorParameter(lists[0], parameter, range)
            positions.set(parameter, position)
        }
    }

    /**
     * Creates an allocator that retains curve-processing order while reusing shared vertices.
     *
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Mutable allocated boundary list.
     * @returns {(sample: {position: number[], uv: number[]}) => number} Sample allocator.
     * @internal
     */
    static createBoundarySampleAllocator(boundaryLoop) {
        return (sample) => {
            const existingIndex = boundaryLoop.findIndex(
                (candidate) =>
                    PeriodicExtrusionBoundary.squaredDistance2(candidate.uv, sample.uv) <= 1e-18 && PeriodicExtrusionBoundary.#squaredDistance3(candidate.position, sample.position) <= 1e-16
            )
            if (existingIndex !== -1) {
                return existingIndex
            }

            boundaryLoop.push({
                position: WorkingPoint.copy(sample.position, sample.position.slice()),
                uv: WorkingUv.clone(sample.uv)
            })
            return boundaryLoop.length - 1
        }
    }

    /**
     * Resolves the U period for the extrusion basis.
     *
     * @param {object} surface Linear-extrusion surface descriptor.
     * @returns {number} Positive U period.
     * @internal
     */
    static resolveAnalyticExtrusionBasisPeriod(surface) {
        const domain = surface?.basisCurve?.domain ?? [0, FULL_PERIOD]
        return Math.max(Math.abs((Number(domain[1]) || FULL_PERIOD) - (Number(domain[0]) || 0)), FULL_PERIOD)
    }

    /**
     * Compares scalar parameters with the face-healing tolerance.
     *
     * @param {number} first First parameter.
     * @param {number} second Second parameter.
     * @returns {boolean} Whether the parameters coincide.
     * @internal
     */
    static isNearParameter(first, second) {
        return Number.isFinite(first) && Number.isFinite(second) && Math.abs(first - second) <= 1e-8
    }

    /**
     * Computes squared 2D point distance.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Squared distance.
     * @internal
     */
    static squaredDistance2(first, second) {
        return (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2
    }

    /**
     * Emits opt-in replay diagnostics for one periodic analytic extrusion face.
     *
     * @param {object} face Face descriptor.
     * @param {{boundaryLoop: object[], constraintEdges: number[][], domainBoundaryUvs: number[][]}} boundary Healed boundary.
     * @param {object|null} triangulation Deflection replay result.
     * @param {object|null} [context=null] Optional live geometry and owner inputs for diagnostic replay.
     * @returns {void}
     * @internal
     */
    static tracePeriodicAnalyticLinearExtrusionReplay(face, boundary, triangulation, context = null) {
        if (!PeriodicExtrusionBoundary.shouldTracePeriodicAnalyticLinearExtrusionReplay(face)) {
            return
        }
        globalThis.__periodicAnalyticExtrusionReplayDebugResult = { face, boundary, triangulation, ...context }

        console.error(
            'TRACE_PERIODIC_ANALYTIC_EXTRUSION',
            JSON.stringify({
                faceId: face.id,
                boundaryCount: boundary.boundaryLoop.length,
                boundaryUvs: boundary.boundaryLoop.map((sample) => sample.uv),
                boundaryPositions: boundary.boundaryLoop.map((sample) => sample.position),
                constraintEdges: boundary.constraintEdges,
                physicalPcurves: boundary.retainedPhysicalChains
                    ?.filter((chain) => chain.piece)
                    .map((chain) => ({
                        edgeId: chain.piece.edge.id,
                        domain: chain.piece.domain,
                        reversed: chain.reversed,
                        pcurve: chain.samples[0].pcurve,
                        samples: chain.samples.map((sample) => ({ parameter: sample.parameter, uv: sample.uv }))
                    })),
                domainBoundaryUvs: boundary.domainBoundaryUvs,
                rangeScale: triangulation?.rangeScale ?? null,
                preControlNodeCount: triangulation?.preControlPositions?.length ?? 0,
                preControlUvs: triangulation?.preControlPositions ?? [],
                preControlTriangleCount: (triangulation?.preControlIndices?.length ?? 0) / 3,
                preControlIndices: triangulation?.preControlIndices ?? [],
                preControlTriangleOrders: triangulation?.preControlTriangleOrders ?? [],
                iterationCandidateCounts: triangulation?.iterationCandidateCounts ?? [],
                iterationNodeCounts: (triangulation?.controlIterationTriangulations ?? []).map((entry) => entry.positions.length),
                iterationUvs: (triangulation?.controlIterationTriangulations ?? []).map((entry) => entry.positions),
                iterationIndices: (triangulation?.controlIterationTriangulations ?? []).map((entry) => entry.indices),
                replayOutcomes: (triangulation?.controlIterationTriangulations ?? []).map((entry) => entry.replayOutcomes ?? []),
                interiorCount: triangulation?.interiorUvs?.length ?? 0,
                finalNodeCount: triangulation?.positions?.length ?? 0,
                finalTriangleCount: (triangulation?.indices?.length ?? 0) / 3
            })
        )
    }

    /**
     * Reports an explicitly selected analytic-extrusion diagnostic face.
     * @param {object} face Transferred face or face occurrence being processed with `id`.
     * @returns {boolean} Whether the input meets the trace periodic analytic linear extrusion replay condition.
     */
    static shouldTracePeriodicAnalyticLinearExtrusionReplay(face) {
        const tracedFaceIds = new Set(
            String(globalThis.process?.env?.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS ?? '')
                .split(',')
                .map((value) => Number.parseInt(value, 10))
                .filter(Number.isInteger)
        )
        return tracedFaceIds.has(Number(face?.id))
    }

    /**
     * Computes squared 3D point distance.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Squared distance.
     * @private
     */
    static #squaredDistance3(first, second) {
        return (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2 + (first[2] - second[2]) ** 2
    }
}

const FULL_PERIOD = Math.PI * 2

/**
 * Composes physical analytic extrusion rails in wire and shared-seam order.
 * Shell assembly preserves the first original edge when joining open bounds. Mesh generation
 * then allocates increasing 3D curve polygons and both seam pcurves at their first occurrence.
 * @param {object} face Source face containing two open periodic rails.
 * @param {object[]} lower Increasing-U lower rail pieces.
 * @param {object[]} upper Increasing-U upper rail pieces.
 * @param {object} settings Source-to-working parameter conversion.
 * @param {number} cut Lower periodic patch bound.
 * @param {number} period Supporting curve period.
 * @param {object} surface Original periodic extrusion support.
 * @param {number[]} [trimmedDomain=[cut,cut+period]] Independently adjusted rectangular patch bounds.
 * @returns {object} Physical frontier, oriented constraints and classifier range samples.
 */
export function buildPeriodicAnalyticExtrusionFrontier(
    face,
    lower,
    upper,
    settings,
    cut,
    period,
    surface,
    trimmedDomain = [cut, cut + period]
) {
    const { ordered, scale, seamIdentity } = composePeriodicAnalyticExtrusionWire(
        face, lower, upper, settings, cut, surface, trimmedDomain
    )
    const healed = EdgeSampleChainUtils.healOrderedWire(
        ordered.map((chain) => ({
            ...chain,
            samples: chain.samples.map((sample) => ({
                ...sample,
                uv: WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
            }))
        }))
    )
    ordered.forEach((chain, index) => {
        chain.samples = healed[index].samples.map((sample) => ({
            ...sample,
            uv: WorkingUv.retain([sample.uv[0], sample.uv[1] / scale], sample.uv, [1, scale])
        }))
        if (chain.piece) {
            chain.piece.curveSamples = chain.samples
            PeriodicExtrusionBoundary.refreshPieceTopologySamples(chain.piece)
        }
    })
    const boundaryLoop = []
    const allocate = PeriodicExtrusionBoundary.createBoundarySampleAllocator(boundaryLoop)
    const registered = new Set()
    const constraints = []
    for (const chain of ordered) {
        const group = chain.identity === seamIdentity ? ordered.filter((record) => record.identity === seamIdentity) : [chain]
        for (const record of group) {
            if (registered.has(record)) {
                continue
            }
            registered.add(record)
            const nodes = record.samples.map(allocate)
            for (let index = 1; index < nodes.length; index += 1) {
                if (nodes[index - 1] === nodes[index]) {
                    continue
                }
                constraints.push(record.reversed ? [nodes[index], nodes[index - 1]] : [nodes[index - 1], nodes[index]])
            }
        }
    }
    const domainBoundaryUvs = ordered
        .flatMap((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples).slice(0, -1))
        .map((sample) => sample.uv)
    return {
        boundaryLoop,
        uDomain: trimmedDomain.slice(),
        constraintEdges: constraints,
        rangeScaleSourceUvs: domainBoundaryUvs,
        domainBoundaryUvs,
        boundaryInsertionOrder: 'sum',
        controlConstraintMode: 'replay',
        controlInsertionOrder: 'sum',
        retainedPhysicalChains: ordered
    }
}

/**
 * Builds the stored pcurve occurrences after shell assembly orders the rails, inserts
 * both seam pcurves, and dispatches the resulting wire into the trimmed UV patch.
 * Both the boundary analysis bounds walk and the subsequent mesher read these occurrences.
 * @param {object} face Original periodic extrusion face.
 * @param {object[]} lower Increasing-U lower rail pieces.
 * @param {object[]} upper Increasing-U upper rail pieces.
 * @param {object} settings Transfer units and wire tolerance context.
 * @param {number} cut Selected periodic seam.
 * @param {object} surface Original extrusion support.
 * @param {number[]} trimmedDomain Adjusted U limits of the replacement patch.
 * @returns {{ordered: object[], scale: number, seamIdentity: object}} Occurrences in the wire traversal.
 */
export function composePeriodicAnalyticExtrusionWire(face, lower, upper, settings, cut, surface, trimmedDomain) {
    const scale = Number(settings.lengthUnitScale) || 1
    /**
     * Reads an oriented rail extremity without reversing its 3D curve polygon.
     * @param {object} entry Entry selected from the current index or cache with `piece`, forward.
     * @param {boolean} last Last flag in the calculation.
     * @returns {unknown} Value produced by the current operation.
     */
    const endpoint = (entry, last) => entry.piece.topologySamples[last === entry.forward ? entry.piece.topologySamples.length - 1 : 0]
    const leftLow = endpoint(lower[0], false)
    const rightLow = endpoint(lower.at(-1), true)
    const leftHigh = endpoint(upper[0], false)
    const rightHigh = endpoint(upper.at(-1), true)
    /**
     * Reads the independently retained line ordinate.
     * @param {object} sample Input sample supplying `uv`, `compositionLineParameter`.
     * @returns {unknown} Value produced by the current operation.
     */
    const workingV = (sample) => sample.compositionLineParameter ?? WorkingUv.read(sample.uv, [1, scale])?.[1] ?? sample.uv[1] * scale
    const seamV = [0.5 * (workingV(leftLow) + workingV(rightLow)), 0.5 * (workingV(leftHigh) + workingV(rightHigh))]
    const seamIdentity = {}
    /**
     * Builds one constant-U pcurve of the shared generated seam.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {unknown} low Low used by the operation.
     * @param {unknown} high High used by the operation.
     * @param {boolean} reversed Whether the occurrence runs in the opposite direction to the stored curve.
     * @returns {{ identity: {}, reversed: unknown, samples: unknown[] }} Value.
     */
    const seam = (u, low, high, reversed) => ({
        identity: seamIdentity,
        reversed,
        samples: [low, high].map((sample, index) => ({
            ...sample,
            parameter: seamV[index],
            pcurve: {
                type: 'line',
                origin: [u, 0, 0],
                direction: [0, 1 / scale, 0],
                domain: seamV.slice(),
                workingUnitPcurve: { type: 'line', origin: [u, 0, 0], direction: [0, 1, 0], domain: seamV.slice() },
                parameterScaleFactor: [1, scale]
            },
            uv: WorkingUv.retain([u, seamV[index] / scale], [u, seamV[index]], [1, scale])
        }))
    })
    const wire = [
        ...lower.map(({ piece, forward }) => ({ piece, reversed: forward !== piece.topologyForward, samples: piece.curveSamples })),
        seam(trimmedDomain[1], rightLow, rightHigh, false),
        ...upper
            .toReversed()
            .map(({ piece, forward }) => ({ piece, reversed: forward === piece.topologyForward, samples: piece.curveSamples })),
        seam(cut, leftLow, leftHigh, true)
    ]
    for (const chain of wire) {
        if (chain.identity === seamIdentity) {
            chain.samples[1].pcurve = chain.samples[0].pcurve
        }
    }
    const firstBound = face.bounds[0]
    const reverseSource = (face.sameSense !== false) !== (firstBound.sameSense !== false)
    const originalEdge = firstBound.edges[reverseSource ? firstBound.edges.length - 1 : 0]
    const candidates = wire.filter((chain) => chain.piece?.edge.id === originalEdge.id)
    const firstPiece = candidates.toSorted((first, last) =>
        first.reversed
            ? (last.piece.sourceInterval ?? last.piece.domain)[1] - (first.piece.sourceInterval ?? first.piece.domain)[1]
            : (first.piece.sourceInterval ?? first.piece.domain)[0] - (last.piece.sourceInterval ?? last.piece.domain)[0]
    )[0]
    const firstIndex = wire.indexOf(firstPiece)
    const ordered = [...wire.slice(firstIndex), ...wire.slice(0, firstIndex)]
    composePeriodicExtrusionPcurves(ordered, surface, settings, trimmedDomain)
    return { ordered, scale, seamIdentity }
}

/**
 * Applies shell assembly's complete-wire centering before patch reassignment.
 * The original support uses its natural period; wire assignment to surface patches then translates by
 * the grid interval's computed width, preserving both coefficient transforms.
 * @param {object[]} wire Stored wire chains with increasing 3D curve sample order.
 * @param {object} surface Original support.
 * @param {object} settings Working units and shape-healing precision.
 * @param {[number, number]} interval Lower periodic cutting line and the corresponding upper bound.
 * @returns {void} Replaces samples in the supplied wire with their aligned pcurves.
 */
function composePeriodicExtrusionPcurves(wire, surface, settings, [cut, upper]) {
    // Rail ordering uses periodic representatives, but the mesher translates the
    // original stored coefficients only when periodic wire shift correction joins this complete wire.
    for (const chain of wire) {
        if (chain.piece?.unplacedCurveSamples) {
            chain.samples = chain.piece.unplacedCurveSamples
        }
    }
    const edges = wire.map((chain) => ({
        ...(chain.piece?.edge ?? {}),
        start: (chain.reversed ? chain.samples.at(-1) : chain.samples[0]).position,
        end: (chain.reversed ? chain.samples[0] : chain.samples.at(-1)).position
    }))
    const shifted = BsplineWireShifts.fix(
        edges,
        wire.map((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples)),
        surface,
        settings
    )
    wire.forEach((chain, index) => {
        chain.samples = chain.reversed ? shifted[index].toReversed() : shifted[index]
    })
    const bounds = [Infinity, -Infinity]
    for (const chain of wire) {
        const pcurve = chain.samples[0].pcurve
        const first = chain.samples[0].parameter
        const last = chain.samples.at(-1).parameter
        for (const parameter of [first, 0.5 * (first + last), last]) {
            const u = ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)[0]
            bounds[0] = Math.min(bounds[0], u)
            bounds[1] = Math.max(bounds[1], u)
        }
    }
    const width = upper - cut
    const difference = 0.5 * (bounds[0] + bounds[1]) - 0.5 * (cut + upper)
    const shift =
        Math.abs(difference) <= 0.5 * width ? 0 : (difference > 0 ? -width : width) * Math.floor(Math.abs(difference) / width + 0.5)
    if (shift) {
        for (const chain of wire) {
            CylinderBoundaryPcurves.translateOrderedPcurveChain(chain.samples, shift)
        }
    }
    for (const chain of wire) {
        const domain = chain.piece?.domain ?? chain.samples[0].pcurve.domain
        for (const sample of chain.samples) {
            sample.uv = evaluateTrimmedPeriodicPcurveUv(sample.pcurve, sample.parameter, domain)
        }
    }
}
