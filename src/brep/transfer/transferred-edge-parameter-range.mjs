/** Resolves transferred edge parameter ranges and the corresponding pcurve projection edge. */
export class TransferredEdgeRange {
    /**
     * Reads the curve interval retained by STEP transfer or topology healing.
     *
     * The retained topology access range belongs to the underlying curve and is independent of the
     * topological vertex coordinates. Topology repair can move or share a vertex without changing that
     * interval. Traversal reversal changes its order, never its values.
     *
     * @param {object|null|undefined} edge Transferred oriented edge.
     * @param {'edge'|'curve'} [parameterOrder='edge'] Requested traversal order.
     * @returns {number[]|null} Valid retained parameters, or null when endpoint projection is required.
     */
    static resolveEdgeParameterRange(edge, parameterOrder = 'edge') {
        const range = edge?.transferredParameterRange
        if (!TransferredEdgeRange.#isValidRange(range)) {
            return null
        }
        return parameterOrder !== 'curve' && edge.curveMatchesEdgeOrientation === false ? [range[1], range[0]] : range.slice()
    }

    /**
     * Reads a transferred interval before any source-unit divide/multiply round trip.
     * @param {object|null|undefined} edge Transferred oriented edge.
     * @param {number} scale Requested working length scale.
     * @param {'edge'|'curve'} [parameterOrder='edge'] Requested traversal order.
     * @returns {number[]|null} Retained working parameters for this scale, or null.
     */
    static resolveWorkingEdgeParameterRange(edge, scale, parameterOrder = 'edge') {
        if (edge?.workingParameterScale !== scale) {
            return null
        }
        // Same result as resolveEdgeParameterRange on a spread copy of the edge with
        // transferredParameterRange replaced by this working interval. That copy holds only the
        // edge's own enumerable orientation flag, so read the flag that way instead of copying.
        const range = edge.workingParameterRange
        if (!TransferredEdgeRange.#isValidRange(range)) {
            return null
        }
        const reversed =
            parameterOrder !== 'curve' &&
            Object.prototype.propertyIsEnumerable.call(edge, 'curveMatchesEdgeOrientation') &&
            edge.curveMatchesEdgeOrientation === false
        return reversed ? [range[1], range[0]] : range.slice()
    }

    /**
     * Checks for a finite, non-decreasing parameter pair.
     * @param {unknown} range Candidate interval.
     * @returns {boolean} Whether the candidate is a two-element array of finite increasing parameters.
     */
    static #isValidRange(range) {
        return Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) && !(range[0] > range[1])
    }

    /**
     * Reads the range in effect when this owner's pcurve was first projected.
     * Wire assignment to surface patches can subsequently copy the 3D curve range without rebuilding that pcurve.
     * @param {object} edge Final topological edge occurrence.
     * @returns {object} Edge descriptor retaining its projection-stage interval.
     */
    static resolvePcurveProjectionEdge(edge) {
        const range = edge?.pcurveProjectionWorkingRange
        if (!Array.isArray(range) || !range.every(Number.isFinite)) {
            return edge
        }
        const scale = edge.pcurveProjectionScale
        const parameterScale = ['LINE', 'PARABOLA'].includes(edge.curveType) ? scale : 1
        return {
            ...edge,
            transferredParameterRange: range.map((value) => value / parameterScale),
            workingParameterRange: range,
            workingParameterScale: scale
        }
    }
}
