import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'

/**
 * Classifies a closed convex planar shell by its supporting half-spaces.
 * This is the exact convex case of solid repair's infinite-point and hole
 * classification: exterior shells face outwards and enclosed shells inwards.
 * The caller must first verify closure by shared topological edge ownership.
 * @param {object[]} faces Connected, closed shell faces.
 * @param {number} tolerance Classification tolerance in source coordinates.
 * @returns {{outward: boolean, contains: Function}|null} Consistent shell orientation and containment predicate.
 */
export function describeConvexShell(faces, tolerance) {
    if (!faces.length || faces.some((face) => face.bounds.some((bound) => bound.edges.some((edge) => edge.curveType !== 'LINE')))) {
        return null
    }
    const points = faces.flatMap((face) => face.bounds.flatMap((bound) => bound.edges.map((edge) => edge.start)))
    const center = [0, 1, 2].map((axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length)
    const planes = []
    const orientations = new Set()
    for (const face of faces) {
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        if (surface?.type !== 'plane') {
            return null
        }
        const side = signedDistance(center, surface.origin, surface.zAxis)
        if (Math.abs(side) <= tolerance) {
            return null
        }
        const normal = surface.zAxis.map((value) => (side < 0 ? value : -value))
        if (points.some((point) => signedDistance(point, surface.origin, normal) > tolerance)) {
            return null
        }
        orientations.add(side < 0 === (face.sameSense !== false))
        planes.push({ origin: surface.origin, normal })
    }
    if (orientations.size !== 1) {
        return null
    }
    return {
        outward: orientations.has(true),
        /**
         * Tests every vertex against the verified convex shell's supporting planes.
         * @param {unknown[]} otherFaces Other faces used by the operation.
         * @returns {boolean} Whether the operation succeeds.
         */
        contains(otherFaces) {
            return otherFaces.every((face) =>
                face.bounds.every((bound) =>
                    bound.edges.every((edge) =>
                        planes.every(({ origin, normal }) => signedDistance(edge.start, origin, normal) <= tolerance)
                    )
                )
            )
        }
    }
}

/**
 * Computes the signed distance to a plane with a unit normal.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @param {number[]} origin Origin used by the operation.
 * @param {number[]} normal Normal used by the operation.
 * @returns {number} Value.
 */
function signedDistance(point, origin, normal) {
    return normal.reduce((sum, value, axis) => sum + value * (point[axis] - origin[axis]), 0)
}
