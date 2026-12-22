import { resolveBsplineSurfaceEvaluationContext } from '../evaluation/surface-evaluation-context.mjs'
import { evaluateBsplineIsoLattice } from '../projection/iso-lattice.mjs'

const boundaryIsosByContext = new WeakMap()

/**
 * Retains boundary iso geometry and a conservative bounding box in a surface operation.
 * Surface bounding box calculation uses 3D curve bounding box expansion with linear tolerance.
 * Intersect the sampled bounds with the control point hull before adding the tolerance.
 * The expanded full hull therefore proves a subset of the box rejection decisions,
 * without approximating the curve or excluding any curve the implementation projects.
 * @param {object} surface B-spline support.
 * @param {0|1} fixedAxis Fixed parameter axis.
 * @param {0|1} side Lower or upper natural boundary.
 * @returns {{isoCurve: object|null, min: number[], max: number[]}|null} Internal read-only boundary geometry.
 */
export function resolveBsplineBoundaryIso(surface, fixedAxis, side) {
    const context = resolveBsplineSurfaceEvaluationContext(surface)?.resolveSurface(surface)
    let entries = context ? boundaryIsosByContext.get(context) : null
    if (entries?.[fixedAxis * 2 + side]) {
        return entries[fixedAxis * 2 + side]
    }
    const domain = fixedAxis === 0 ? surface.uDomain : surface.vDomain
    const isoCurve = evaluateBsplineIsoLattice(surface, fixedAxis, domain[side])
    if (!isoCurve || isoCurve.weights?.some((weight) => !Number.isFinite(weight) || weight <= 0)) {
        return null
    }
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (const pole of isoCurve.poles) {
        for (let axis = 0; axis < 3; axis += 1) {
            if (!Number.isFinite(pole[axis])) {
                return null
            }
            min[axis] = Math.min(min[axis], pole[axis])
            max[axis] = Math.max(max[axis], pole[axis])
        }
    }
    // Expanded bounding box limits expands its coordinates by the stored linear tolerance gap.
    for (let axis = 0; axis < 3; axis += 1) {
        min[axis] -= 1e-7
        max[axis] += 1e-7
    }
    const entry = { isoCurve, min, max }
    if (context) {
        if (!entries) {
            entries = new Array(4)
            boundaryIsosByContext.set(context, entries)
        }
        entries[fixedAxis * 2 + side] = entry
    }
    return entry
}

/**
 * Returns bounding box distance to a point for a finite, closed box.
 * @param {{ isoCurve: object|null, min: number[], max: number[] }} box Input box supplying `min`, `max`.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @returns {number} Value.
 */
export function boundaryIsoBoxDistance(box, point) {
    let squareDistance = 0
    for (let axis = 0; axis < 3; axis += 1) {
        const delta =
            point[axis] < box.min[axis] ? box.min[axis] - point[axis] : point[axis] > box.max[axis] ? point[axis] - box.max[axis] : 0
        squareDistance += delta * delta
    }
    return Math.sqrt(squareDistance)
}
