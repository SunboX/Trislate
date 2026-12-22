/**
 * Orders pcurve owners as appended by shape selection during meshing.
 *
 * Reverse surface-type ordering groups other surfaces, tori, spheres, cones, cylinders,
 * then planes, preserving traversal order within each bucket. Transfer-time wire
 * healing precedes that sort and must retain its independent owner order.
 * @param {object[]} owners Transferred owner occurrences in topology traversal order.
 * @returns {object[]} Independent stable meshing-order list.
 */
export function orderMeshingPcurveOwners(owners) {
    return owners.toSorted((first, last) => meshingSurfaceOrder(first.surface) - meshingSurfaceOrder(last.surface))
}

/**
 * Returns the surface bucket for traversing the mesh in reverse order of surface type.
 * @param {object} surface Transferred surface descriptor.
 * @returns {number} Stable bucket index.
 * @private
 */
function meshingSurfaceOrder(surface) {
    switch (surface?.type) {
        case 'torus': {
            return 1
        }
        case 'sphere': {
            return 2
        }
        case 'cone': {
            return 3
        }
        case 'cylinder': {
            return 4
        }
        case 'plane': {
            return 5
        }
        default: {
            return 0
        }
    }
}
