import { WorkingPoint } from '../../geometry/working-point.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'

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
