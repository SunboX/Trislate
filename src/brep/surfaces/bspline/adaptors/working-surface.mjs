import { StepMeshingScope } from '../../../transfer/private-step-meshing-scope.mjs'

const workingSurfaces = new WeakMap()

/**
 * Retains a B-spline control net after STEP unit transfer.
 * Scaling poles before iso extraction or cached point evaluation preserves arithmetic.
 * @param {object} surface Immutable B-spline descriptor in document units.
 * @param {number} scale Source-to-working-coordinate length factor.
 * @returns {object} Original descriptor at unit scale, or its cached scaled net.
 */
export function resolveOrderedWorkingBsplineSurface(surface, scale) {
    if (!Number.isFinite(scale) || scale === 1) {
        return surface
    }
    let cached = workingSurfaces.get(surface)
    if (!cached || cached.scale !== scale) {
        cached = {
            scale,
            surface: StepMeshingScope.recordWorkingSurface(surface, {
                ...surface,
                controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((component) => component * scale)))
            })
        }
        workingSurfaces.set(surface, cached)
    }
    return cached.surface
}
