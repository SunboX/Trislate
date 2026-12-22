import { PeriodicReplacementRange } from '../periodic/replacement-range.mjs'
import { evaluateTrimmedPeriodicPcurveUv } from '../pcurves/trimmed-pcurve-evaluation.mjs'

/** Expands analytic wires and orders their transferred physical edge occurrences. */
export class AnalyticPhysicalWire {
    /**
     * Shares the final 3D curve polygons while copying this support's 2D curve onto each physical ellipse child.
     * Wire splitting keeps the forward source intervals even when edge range copy moves
     * one 3D curve into its natural period. Edge discretization evaluates its own edge range alignment pcurve there.
     * @param {object} edge Source ellipse occurrence.
     * @param {object[][]|null} polygons Physical increasing 3D curve polygons, with pre-copy source intervals.
     * @param {object[]} parents Original pcurve occurrences already on this support before later edge splits.
     * @param {number} workingScale Conversion from document to working lengths.
     * @returns {object[]|null} topology replacement children in occurrence order, or no recorded physical split.
     */
    static projectEllipseChildPolygons(edge, polygons, parents, workingScale) {
        if (!polygons || polygons.length < 2 || !polygons.every((polygon) => polygon.sourceDomain)) {
            return null
        }
        const reversed = edge.curveMatchesEdgeOrientation === false
        const vertices = [reversed ? edge.endVertexId : edge.startVertexId]
        for (let index = 1; index < polygons.length; index += 1) {
            vertices.push(`${edge.id}:cut:${index}`)
        }
        vertices.push(reversed ? edge.startVertexId : edge.endVertexId)

        const children = polygons.map((polygon, index) => {
            // Wire splitting compares pcurve parameters with parameter tolerance.
            const parent = parents.find(
                ({ sourceDomain }) => polygon.sourceDomain[0] >= sourceDomain[0] - 1e-9 && polygon.sourceDomain[1] <= sourceDomain[1] + 1e-9
            )
            if (!parent) {
                return null
            }
            const pcurve = parent.pcurve ?? parent.samples[0].pcurve
            const first = polygon[0].curveParameterValue ?? polygon[0].parameter
            const last = polygon.at(-1).curveParameterValue ?? polygon.at(-1).parameter
            let copied = { pcurve, domain: parent.domain }
            if (first !== parent.domain[0] || last !== parent.domain[1]) {
                const period = 2 * Math.PI
                const offset = period * Math.round((parent.domain[0] - parent.sourceDomain[0]) / period)
                const interval = polygon.sourceDomain.map((parameter, endpoint) =>
                    parameter === parent.sourceDomain[endpoint] ? parent.domain[endpoint] : parameter + offset
                )
                copied = PeriodicReplacementRange.copyPeriodicPcurveRange(pcurve, parent.domain, interval, period)
            }
            const samples = polygon.map(({ position, parameter, curveParameterValue }) => {
                const station = curveParameterValue ?? parameter
                return {
                    position,
                    parameter: station,
                    pcurve: copied.pcurve,
                    uv: evaluateTrimmedPeriodicPcurveUv(copied.pcurve, station, copied.domain)
                }
            })
            if (reversed) {
                samples.reverse()
            }
            return {
                samples,
                edge: {
                    ...edge,
                    physicalEdgeIdentity: `${edge.id}:piece:${index}`,
                    physicalSourceStart: polygon.sourceDomain[0],
                    transferredParameterRange: copied.domain.slice(),
                    workingParameterRange: copied.domain.slice(),
                    workingParameterScale: workingScale,
                    start: samples[0].position,
                    end: samples.at(-1).position,
                    startVertexId: vertices[reversed ? index + 1 : index],
                    endVertexId: vertices[reversed ? index : index + 1]
                }
            }
        })
        if (children.some((child) => !child)) {
            return null
        }
        return reversed ? children.reverse() : children
    }

    /**
     * Expands retained shell assembly curve polygons before wire ordering and healing.
     * Topology replacement flattens replacement children in stored order; shape traversal then reverses
     * the composed working wire as a whole. Each child keeps its own increasing 3D curve
     * polygon and its own endpoint ownership in mesh repair.
     * @param {object[]} edges Original topological occurrences.
     * @param {object[][]} chains Projected and shifted samples in occurrence order.
     * @param {Map<number, number[][]|{edge:object,samples:object[]}[]>} splitRanges Polygon-index ranges or physical children.
     * @returns {{edges: object[], chains: object[][], sourceIndexes: number[]}} Physical occurrences and source bindings.
     */
    static expandPhysicalWire(edges, chains, splitRanges) {
        const physicalEdges = []
        const physicalChains = []
        const sourceIndexes = []
        for (const [sourceIndex, edge] of edges.entries()) {
            const samples = chains[sourceIndex]
            const ranges = splitRanges.get(sourceIndex)
            if (ranges?.[0]?.samples) {
                for (const child of ranges) {
                    physicalEdges.push(child.edge)
                    physicalChains.push(child.samples)
                    sourceIndexes.push(sourceIndex)
                }
                continue
            }
            if (!ranges || ranges.length < 2) {
                physicalEdges.push(edge)
                physicalChains.push(samples)
                sourceIndexes.push(sourceIndex)
                continue
            }
            const reversed = samples[0].parameter > samples.at(-1).parameter
            // Wire splitting along a line visits pieces along the source occurrence. Preserve that
            // child order before shape traversal composes the enclosing wire reversal.
            const pieces = [...ranges.entries()]
            if (reversed) {
                pieces.reverse()
            }
            for (const [pieceIndex, [lower, upper]] of pieces) {
                const first = reversed ? samples.length - 1 - upper : lower
                const last = reversed ? samples.length - 1 - lower : upper
                const piece = samples.slice(first, last + 1)
                physicalEdges.push({
                    ...edge,
                    physicalEdgeIdentity: `${edge.id}:piece:${pieceIndex}`,
                    start: piece[0].position,
                    end: piece.at(-1).position,
                    startVertexId: first === 0 ? edge.startVertexId : `${edge.id}:cut:${first}`,
                    endVertexId: last === samples.length - 1 ? edge.endVertexId : `${edge.id}:cut:${last}`
                })
                physicalChains.push(piece)
                sourceIndexes.push(sourceIndex)
            }
        }
        return { edges: physicalEdges, chains: physicalChains, sourceIndexes }
    }

    /**
     * Reverses the order of parent wire occurrences while retaining each stored physical child list.
     * @param {object[]} edges Published physical occurrences before shape traversal processes the enclosing wire.
     * @returns {number[]} Physical edge indices in forward-face allocation order.
     */
    static reversedParentOrder(edges) {
        const order = []
        let end = edges.length
        while (end > 0) {
            let first = end - 1
            const parent = edges[first].physicalParentOccurrence
            while (parent && first > 0 && edges[first - 1].physicalParentOccurrence === parent) {
                first--
            }
            for (let index = first; index < end; index++) {
                order.push(index)
            }
            end = first
        }
        return order
    }

    /**
     * Wire splitting stores children in the forward 3D curve direction.
     * Reversing the published wire reverses its parents while preserving each replacement's child order.
     * @param {object[]} edges Parent occurrences before replacement.
     * @param {{sourceIndexes: number[], chains: object[][]}} physical Expanded occurrences and their sampled endpoints.
     * @param {boolean} reverseWire Whether shape traversal traverses the parent wire in reverse.
     * @returns {number[]} Physical indices in composed working wire order.
     */
    static orderPhysicalChildren(edges, physical, reverseWire) {
        const childrenByParent = edges.map(() => [])
        for (const [index, parent] of physical.sourceIndexes.entries()) {
            childrenByParent[parent].push(index)
        }
        const parents = reverseWire ? AnalyticPhysicalWire.reversedParentOrder(edges) : null
        // Topology replacement stores a parent's children in original parameter order. A copied
        // 3D curve can start at zero after a full turn even though it followed the cut.
        /**
         * Reads the unwrapped lower interval from the physical occurrence.
         * @param {number} index Zero-based index in the current sequence.
         * @returns {unknown} Value produced by the current operation.
         */
        const sourceStart = (index) =>
            physical.edges?.[index]?.physicalSourceStart ??
            Math.min(physical.chains[index][0].parameter, physical.chains[index].at(-1).parameter)
        const groups = parents ? parents.map((parent) => childrenByParent[parent]) : childrenByParent
        return groups.flatMap((children) => children.sort((a, b) => sourceStart(a) - sourceStart(b)))
    }
}
