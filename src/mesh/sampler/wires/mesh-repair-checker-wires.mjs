import { PlanarAnalyticPcurve } from '../../../brep/planar/geometry/analytic-pcurve.mjs'
import { PlanarWireReversal } from '../../../brep/planar/wires/wire-orientation-state.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { transferPolyloopLine } from '../../../brep/curves/polyloop-line.mjs'
import { haveCommonEdgeVertex } from '../../../brep/topology/wires/edge-common-vertex.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-chain-utils.mjs'
import { PlanarAmplificationCurves } from '../planar/amplification-curves.mjs'
import { buildPlanarBsplinePcurve } from '../planar/curve-pcurve.mjs'

/**
 * Builds the discrete wires that mesh boundary repair hands to face boundary validation: each pcurve's UV nodes at
 * the parameters of its current 3D curve polygon, after boundary repair has connected the endpoints in wire order.
 */
export class MeshRepairCheckerWires {
    /**
     * Builds stored-parameter pcurve chains and copies mesh repair endpoint ownership.
     * A face with retained checker wires (B-spline and extrusion supports) evaluates those pcurves; a planar
     * face projects each 3D curve interval onto its plane. Physical replacement intervals follow the occurrence order.
     * @param {{surface: object, checkerWires?: Array<Array<{edge: object, evaluation: {evaluateUv: (parameter: number) => number[]}, uvScale?: number[]}>>, faceSameSense?: boolean, faceBoundSameSenses?: boolean[], faceBoundLocalWireOrientations?: string[]}} face
     * Checked face; `checkerWires`, when present, holds the retained pcurve of each occurrence per wire.
     * @param {object[]} bound Edge occurrences of the wire in stored order (read on the planar path only).
     * @param {number} boundIndex Index of the wire among the face's wires.
     * @param {Map<number, {curve?: object|null, start?: number, end?: number, parameters: number[], curveParameterValues?: number[], parts?: object[]}>} curves
     * Current discrete edges by physical identity, each optionally split into replacement intervals with their own `key`.
     * @param {{lengthUnitScale?: number, vertexToleranceById?: Map<number, number>}} settings Working units and shape tolerances of the checker.
     * @returns {{edgeId: number|symbol, points: number[][]}[]} One chain per physical interval in wire order, with working-unit
     * UV nodes in stored parameter order and connected endpoints.
     */
    static build(face, bound, boundIndex, curves, settings) {
        if (face.checkerWires) {
            const wire = face.checkerWires[boundIndex]
            const chains = wire.flatMap(({ edge, evaluation, uvScale }, index) => {
                const parts = MeshRepairCheckerWires.#orderPhysicalParts(curves.get(edge.id), edge)
                return parts.map((part, partIndex) => ({
                    edgeId: part.key ?? edge.id,
                    topologyConnected:
                        (partIndex > 0 || haveCommonEdgeVertex(wire[(index + wire.length - 1) % wire.length].edge, edge, settings)) &&
                        (partIndex < parts.length - 1 || haveCommonEdgeVertex(edge, wire[(index + 1) % wire.length].edge, settings)),
                    points: part.parameters.map((parameter) => {
                        const uv = evaluation.evaluateUv(parameter)
                        return uvScale ? (WorkingUv.read(uv, uvScale) ?? uv.map((v, i) => v * uvScale[i])) : uv
                    })
                }))
            })
            return MeshRepairCheckerWires.#connectChainEndpoints(chains)
        }
        const ordered = bound.flatMap((edge, index) => {
            const entry = curves.get(edge.id)
            const scale = Number(settings.lengthUnitScale) || 1
            const pcurve =
                entry.curve?.type === 'bspline_curve'
                    ? buildPlanarBsplinePcurve(
                          { ...entry.curve, controlPoints: entry.curve.controlPoints.map((row) => row.map((value) => value * scale)) },
                          { ...face.surface, origin: face.surface.origin.map((value) => value * scale) },
                          { adaptorBounds: [entry.start, entry.end] }
                      )
                    : (transferPolyloopLine(edge, face.surface, scale)?.pcurve ??
                      PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(entry.curve, face.surface, settings, {
                          adaptorBounds: [entry.start, entry.end]
                      }))
            const parts = MeshRepairCheckerWires.#orderPhysicalParts(entry, edge)
            /**
             * Evaluates the UV nodes of one physical interval at its stored 3D curve parameters.
             * @param {{parameters: number[], curveParameterValues?: number[]}} part Edge or replacement interval.
             * @returns {number[][]} Working-unit UV node per parameter, in stored order.
             */
            const makePoints = (part) =>
                part.parameters.map((parameter, index) => {
                    const curveParameterValue = part.curveParameterValues?.[index] ?? parameter
                    // The discrete wire already owns its UV samples. Mesh repair
                    // connects only their endpoints. The wire checker uses UV coordinates exclusively.
                    if (pcurve) {
                        return pcurve.evaluateUv(curveParameterValue)
                    }
                    const position = entry.curve
                        ? PlanarAmplificationCurves.evaluateCurvePoint(entry.curve, curveParameterValue)
                        : parameter === 0
                          ? edge.start
                          : edge.end
                    return AnalyticGeometry.projectToSurface(face.surface, position).map((value) => value * scale)
                })
            return parts.map((part, partIndex) => ({ edgeId: part.key ?? edge.id, points: makePoints(part), edge, index, partIndex }))
        })
        const reversed = PlanarWireReversal.resolvePlanarOwnerWireReversal(face, boundIndex)
        if (reversed) {
            ordered.reverse()
        }
        return MeshRepairCheckerWires.#connectChainEndpoints(MeshRepairCheckerWires.#orderChains(ordered, reversed, settings))
    }

    /**
     * Sorts the intervals of a planar wire by their UV endpoints, as mesh initialization does before boundary repair.
     * Cutting a shared edge inserts its children in the order of the owner that was cut. A neighbor which visits the
     * edge the other way round stores them in the wrong sequence.
     * @param {{edgeId: number|symbol, points: number[][], edge: object, index: number, partIndex: number}[]} chains Intervals in the
     * traversal of the forward face, each with the occurrence and part it stems from.
     * @param {boolean} reversed Whether this traversal runs against the stored occurrences.
     * @param {{lengthUnitScale?: number, vertexToleranceById?: Map<number, number>}} settings Working units and vertex tolerances.
     * @returns {{edgeId: number|symbol, points: number[][], topologyConnected: boolean}[]} Intervals in wire order.
     */
    static #orderChains(chains, reversed, settings) {
        const order = EdgeSampleChainUtils.orderWireIndices(
            chains.map(({ edge, points }) => {
                const ends = [{ uv: points[0] }, { uv: points.at(-1) }]
                return (edge.curveMatchesEdgeOrientation === false) === reversed ? ends : ends.reverse()
            })
        )
        const sorted = order.length === chains.length ? order.map(({ sourceIndex }) => chains[sourceIndex]) : chains
        // Boundary repair joins endpoints only when the current topological edge has a common vertex with both
        // neighbors. A repaired open chain must retain its unmatched endpoints instead of closing in UV.
        const joined = sorted.map((chain, position) => {
            const next = sorted[(position + 1) % sorted.length]
            const [first, second] = reversed ? [next, chain] : [chain, next]
            return (
                (first.index === second.index && second.partIndex === first.partIndex + 1) ||
                MeshRepairCheckerWires.#sharesVertex(first.edge, second.edge, settings)
            )
        })
        return sorted.map(({ edgeId, points }, position) => ({
            edgeId,
            points,
            topologyConnected: joined.at(position - 1) && joined[position]
        }))
    }

    /**
     * Orders replacement intervals as the edge occurrence is visited.
     * @param {{parts?: object[]}} entry Discrete edge; without `parts` it is its own single interval.
     * @param {{startVertexId?: number, endVertexId?: number, curveMatchesEdgeOrientation?: boolean}} edge Edge occurrence. A
     * reversed open occurrence visits the intervals backwards; a closed edge keeps their curve order.
     * @returns {object[]} Intervals in occurrence order; `entry.parts` itself or a reversed copy.
     */
    static #orderPhysicalParts(entry, edge) {
        const parts = entry.parts ?? [entry]
        const closed = Number.isFinite(edge.startVertexId) && edge.startVertexId === edge.endVertexId
        return edge.curveMatchesEdgeOrientation === false && !closed ? parts.toReversed() : parts
    }

    /**
     * Joins the closest endpoints of adjacent discrete pcurves in wire order.
     * Only the first and last node of each pcurve can move, and
     * EdgeSampleChainUtils.healOwnedEndpointCopies reads and replaces nothing else. Each chain lends it
     * two endpoint records over its own UV list and takes the connected UVs back; a chain with fewer
     * than two nodes lends them all, which keeps the healer's early return for such a wire.
     * @param {{edgeId: number|symbol, topologyConnected: boolean, points: number[][]}[]} chains Chains in wire order. Each
     * receives a `samples` field and its `points` list receives the connected endpoint UVs.
     * @returns {{edgeId: number|symbol, points: number[][]}[]} Checker wire with each pcurve's UV nodes in stored order.
     */
    static #connectChainEndpoints(chains) {
        for (const chain of chains) {
            const points = chain.points
            chain.samples = points.length >= 2 ? [{ uv: points[0] }, { uv: points[points.length - 1] }] : points.map((uv) => ({ uv }))
        }
        EdgeSampleChainUtils.healOwnedEndpointCopies(chains)
        return chains.map(({ edgeId, points, samples }) => {
            if (points.length >= 2) {
                points[0] = samples[0].uv
                points[points.length - 1] = samples[1].uv
            }
            return { edgeId, points }
        })
    }

    /**
     * Applies shared vertex lookup's identity and summed spatial tolerance checks.
     * @param {{id: number, startVertexId?: number, endVertexId?: number, start: number[], end: number[], vertexTolerances?: number[]}} first
     * Earlier edge occurrence of the wire, in source units.
     * @param {{id: number, startVertexId?: number, endVertexId?: number, start: number[], end: number[], vertexTolerances?: number[]}} second
     * Later edge occurrence of the wire, in source units.
     * @param {{lengthUnitScale?: number, vertexToleranceById?: Map<number, number>}} settings Working units and vertex tolerances.
     * @returns {boolean} Whether both occurrences share a vertex; false when any vertex identity is not finite.
     */
    static #sharesVertex(first, second, settings) {
        const firstStartId = first.startVertexId
        const firstEndId = first.endVertexId
        const secondStartId = second.startVertexId
        const secondEndId = second.endVertexId
        if (
            !Number.isFinite(firstStartId) ||
            !Number.isFinite(firstEndId) ||
            !Number.isFinite(secondStartId) ||
            !Number.isFinite(secondEndId)
        ) {
            return false
        }
        // An edge compared with itself only has a common vertex when it is closed.
        // Otherwise a one-edge open wire must keep its two distinct UV endpoints.
        if (first.id === second.id) {
            return firstStartId === firstEndId
        }
        // Topological shape identity: SameValueZero and === agree on the four finite identifiers.
        if (firstStartId === secondStartId || firstStartId === secondEndId || firstEndId === secondStartId || firstEndId === secondEndId) {
            return true
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const secondTolerance = Math.max(
            MeshRepairCheckerWires.#vertexTolerance(second, 0, scale, settings),
            MeshRepairCheckerWires.#vertexTolerance(second, 1, scale, settings)
        )
        // The shared-vertex test compares each endpoint of the first edge with both of the second, in this order.
        const secondStart = second.start
        const secondEnd = second.end
        for (let index = 0; index < 2; index += 1) {
            const point = index === 0 ? first.start : first.end
            const limit = MeshRepairCheckerWires.#vertexTolerance(first, index, scale, settings) + secondTolerance
            if (
                PlanarAmplificationCurves.pointDistance(point, secondStart) < limit ||
                PlanarAmplificationCurves.pointDistance(point, secondEnd) < limit
            ) {
                return true
            }
        }
        return false
    }

    /**
     * Reads the stored shared vertex tolerance before mesh repair runs: topological tolerance of one
     * edge vertex, at least linear tolerance in source units, including the retained edge copy.
     * @param {{vertexTolerances?: number[], startVertexId: number, endVertexId: number}} edge Edge occurrence.
     * @param {number} index Vertex slot: 0 for the start vertex, 1 for the end vertex.
     * @param {number} scale Working units per source length unit.
     * @param {{vertexToleranceById?: Map<number, number>}} settings Shape tolerance maps of this checker.
     * @returns {number} Source-unit vertex tolerance.
     */
    static #vertexTolerance(edge, index, scale, settings) {
        return Math.max(
            1e-7 / scale,
            edge.vertexTolerances?.[index] ?? 0,
            settings.vertexToleranceById?.get(index === 0 ? edge.startVertexId : edge.endVertexId) ?? 0
        )
    }
}
