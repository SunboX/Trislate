// Infinite parameter test accepts half of infinity cutoff.
const INFINITE_PARAMETER = 1e100

// Basis curves whose 3D curve parameter range is unbounded until a trimmed curve limits it.
const UNBOUNDED_PROFILES = new Set(['line', 'parabola', 'hyperbola'])

/**
 * Tests whether the support has an unbounded parameter domain during face repair.
 *
 * Surface parameter bounds reports infinite limits for planes, cylinders, cones and linear extrusions, and for
 * surfaces of revolution whose meridian is unbounded. Only a rectangularly trimmed surface limits them.
 * Natural boundary insertion builds natural boundaries for an empty face on a finite support and leaves it without
 * wires otherwise, and surface bounding box expansion opens the bounding box of such a face.
 * @param {object|null} surface Support descriptor of the transferred face.
 * @returns {boolean} Whether a face without wires keeps an infinite parameter range on this support.
 */
export function hasInfiniteParameterDomain(surface) {
    switch (surface?.type) {
        case 'plane':
        case 'cylinder':
        case 'cone':
        case 'linear_extrusion': {
            if (isFiniteDomain(surface.uDomain) && isFiniteDomain(surface.vDomain)) {
                return false
            }
            // A meridian line revolved into a cylinder or cone can carry the trim of its source curve.
            return !isFiniteDomain(surface.sourceSurfaceOfRevolution?.basisCurve?.domain)
        }
        case 'surface_of_revolution':
            return (
                UNBOUNDED_PROFILES.has(surface.basisCurve?.type) &&
                !isFiniteDomain(surface.basisCurve.domain) &&
                !(isFiniteDomain(surface.uDomain) && isFiniteDomain(surface.vDomain))
            )
        default:
            return false
    }
}

/**
 * Tests one parameter interval against infinite parameter test.
 * @param {number[]|null|undefined} domain First and last parameter, when the support stores them.
 * @returns {boolean} Whether both limits exist and are finite.
 */
function isFiniteDomain(domain) {
    return domain?.length === 2 && Math.abs(domain[0]) < INFINITE_PARAMETER && Math.abs(domain[1]) < INFINITE_PARAMETER
}
