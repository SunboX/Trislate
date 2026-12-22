/** Internal constants and shared object caches for the specialized bounding modules. */
export const DEFAULT_BOUNDING_BOX_GAP = 1e-7
export const GEOMETRY_DEFAULT_BOUNDING_BOX_RATIO = 0.001
export const FULL_TURN = Math.PI * 2
export const TORUS_BND_COS_PI_OVER_8 = Math.cos(Math.PI / 8)
// Keep this cosine as a literal because evaluating cos(π/4) rounds one ULP higher.
const TORUS_BND_COS_PI_OVER_4 = 0.70710678118654746
export const TORUS_BND_RADIUS_MULTIPLIERS = [
    1,
    TORUS_BND_COS_PI_OVER_4,
    0,
    -TORUS_BND_COS_PI_OVER_4,
    -1,
    -TORUS_BND_COS_PI_OVER_4,
    0,
    TORUS_BND_COS_PI_OVER_4
]
export const TORUS_BND_Z_MULTIPLIERS = [
    0,
    TORUS_BND_COS_PI_OVER_4,
    1,
    TORUS_BND_COS_PI_OVER_4,
    0,
    -TORUS_BND_COS_PI_OVER_4,
    -1,
    -TORUS_BND_COS_PI_OVER_4
]
export const faceBoundingBoxCache = new WeakMap()
export const bsplineSurfaceBoundingBoxCache = new WeakMap()
/**
 * Measured box gaps by physical edge occurrence: a chain of records, one per owner surface and budget.
 * Edges normally have a single record, so a lookup compares five fields instead of building a key string.
 * @type {WeakMap<object, {surfaceEntity: object, deflection: number|null, precision: number|null, workingScale: number|null,
 * ownerId: unknown, gap: number, next: object|undefined}>}
 */
export const planarBoundaryEdgeToleranceGapCache = new WeakMap()
