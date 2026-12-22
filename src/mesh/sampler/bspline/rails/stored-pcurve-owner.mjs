import { NumberRows } from '../../../../runtime/number-rows.mjs'

/** Matches stored pcurve owners by support and oriented edge occurrence. */
export class StoredPcurveOwner {
    /**
     * Finds the face-owner record containing one exact oriented-edge occurrence.
     *
     * @param {object} edge Oriented edge descriptor.
     * @param {Map<number, object[]>} ownerMap Face-owner records by topological edge id.
     * @param {object|null} surface Face-local surface used to disambiguate shared edge occurrences.
     * @returns {object|null} Matching face owner or `null`.
     * @internal
     */
    static findProjectionOwner(edge, ownerMap, surface = null) {
        // Prefer the exact occurrence before the structural fallback. One edge can have the same
        // orientation on both owning faces while still requiring a separate surface-local UV cache.
        for (const owner of ownerMap.get(edge?.id) ?? []) {
            if ((owner?.faceBoundEdges ?? []).some((boundEdges) => (boundEdges ?? []).some((candidate) => candidate === edge))) {
                return owner
            }
        }

        for (const owner of ownerMap.get(edge?.id) ?? []) {
            if (
                (!surface || StoredPcurveOwner.surfacesMatchExactly(owner?.surface, surface)) &&
                (owner?.faceBoundEdges ?? []).some((boundEdges) =>
                    (boundEdges ?? []).some(
                        (candidate) => candidate === edge || StoredPcurveOwner.orientedEdgeOccurrencesMatch(candidate, edge)
                    )
                )
            ) {
                return owner
            }
        }

        return null
    }

    /**
     * Compares the transferred geometry and parameter frame of a face-local projection surface.
     *
     * Part extraction can rematerialize surface descriptors, so identity alone is insufficient. The
     * control net and parameterization distinguish the owning surface without names or tolerances.
     *
     * @param {object|null|undefined} left First surface descriptor.
     * @param {object|null|undefined} right Second surface descriptor.
     * @returns {boolean} Whether both descriptors represent the same exact projection surface.
     * @internal
     */
    static surfacesMatchExactly(left, right) {
        if (left?.type === 'linear_extrusion' && right?.type === left.type) {
            return (
                StoredPcurveOwner.#storedPcurveValuesMatchExactly(left.extrusionVector, right.extrusionVector) &&
                Object.keys(left.basisCurve ?? {}).length === Object.keys(right.basisCurve ?? {}).length &&
                Object.keys(left.basisCurve ?? {}).every((key) =>
                    StoredPcurveOwner.#storedPcurveValuesMatchExactly(left.basisCurve[key], right.basisCurve[key])
                )
            )
        }
        if (['cylinder', 'cone', 'sphere'].includes(left?.type) && left.type === right?.type) {
            return (
                left.radius === right.radius &&
                left.semiAngle === right.semiAngle &&
                ['origin', 'xAxis', 'yAxis', 'zAxis'].every((key) => StoredPcurveOwner.#storedPcurveValuesMatchExactly(left[key], right[key]))
            )
        }
        return (
            left?.type === right?.type &&
            left?.sourceKind === right?.sourceKind &&
            left?.uDegree === right?.uDegree &&
            left?.vDegree === right?.vDegree &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.uDomain, right?.uDomain) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.vDomain, right?.vDomain) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.uKnotVector, right?.uKnotVector) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.vKnotVector, right?.vKnotVector) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.weights, right?.weights) &&
            StoredPcurveOwner.#storedPcurveValuesMatchExactly(left?.controlPoints, right?.controlPoints)
        )
    }

    /**
     * Reports whether two independently materialized edge objects represent the same oriented occurrence.
     *
     * Part-instance extraction clones the face topology after the document owner map is built, so object
     * identity is not stable across the two views. The topological edge id alone is also insufficient
     * because the opposite owning face stores a separately oriented occurrence. Vertex ids, orientation,
     * and exact transferred endpoints together identify the face-local occurrence without depending on
     * a fixture or surface family.
     *
     * @param {object|null|undefined} left First oriented edge occurrence.
     * @param {object|null|undefined} right Second oriented edge occurrence.
     * @returns {boolean} Whether both values identify the same oriented occurrence.
     * @internal
     */
    static orientedEdgeOccurrencesMatch(left, right) {
        return (
            Number.isFinite(left?.id) &&
            left.id === right?.id &&
            left?.startVertexId === right?.startVertexId &&
            left?.endVertexId === right?.endVertexId &&
            left?.curveMatchesEdgeOrientation === right?.curveMatchesEdgeOrientation &&
            StoredPcurveOwner.#storedPcurvePointsMatchExactly(left?.start, right?.start) &&
            StoredPcurveOwner.#storedPcurvePointsMatchExactly(left?.end, right?.end)
        )
    }

    /**
     * Compares nested numeric surface data without stringification or tolerance rounding.
     *
     * @param {unknown} left First value.
     * @param {unknown} right Second value.
     * @returns {boolean} Whether both nested values are exactly equal.
     * @private
     */
    static #storedPcurveValuesMatchExactly(left, right) {
        if (Array.isArray(left) || Array.isArray(right)) {
            return (
                Array.isArray(left) &&
                Array.isArray(right) &&
                left.length === right.length &&
                (NumberRows.isRow(right)
                    ? StoredPcurveOwner.#matchesRow(left, right)
                    : left.every((value, index) => StoredPcurveOwner.#storedPcurveValuesMatchExactly(value, right[index])))
            )
        }
        return left === right
    }

    /**
     * Compares a list with a row of numbers. Nested lists are read elsewhere: one indexed read for both
     * would convert every later axis, knot vector and pole it meets into an array of references, and with
     * them the geometry of all further imports in the same worker.
     *
     * @param {unknown[]} left List with the length of `right`.
     * @param {number[]} right Row of numbers.
     * @returns {boolean} Whether every slot holds exactly the number of the row.
     * @private
     */
    static #matchesRow(left, right) {
        return left.every((value, index) => value === right[index])
    }

    /**
     * Compares two transferred Cartesian points without introducing a geometric tolerance.
     *
     * @param {number[]|null|undefined} left First point.
     * @param {number[]|null|undefined} right Second point.
     * @returns {boolean} Whether both coordinate arrays are exactly equal.
     * @private
     */
    static #storedPcurvePointsMatchExactly(left, right) {
        return (
            Array.isArray(left) &&
            Array.isArray(right) &&
            left.length === right.length &&
            left.every((coordinate, index) => coordinate === right[index])
        )
    }
}
