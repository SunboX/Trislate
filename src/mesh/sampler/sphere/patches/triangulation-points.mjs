import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'

/**
 * Stores spherical mesh nodes in working units.
 * Scale the radius before evaluating the sphere's angular
 * products. Scaling a point after evaluation changes single-precision area-vector
 * accumulation in vertex normal calculation, even at identical UVs.
 * @param {object} surface Source-unit spherical support.
 * @param {object[]} frontier Registered physical edge samples.
 * @param {object} retained Retained UV nodes and their original evaluation UVs.
 * @param {object} settings Transfer scale and meshing settings.
 * @returns {number[][]} Stored working-unit XYZ nodes before face-location conversion.
 */
export function resolveSphericalTriangulationPoints(surface, frontier, retained, settings) {
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        radius: surface.radius * scale
    }
    return retained.positions.map((uv, index) =>
        frontier[index]
            ? (WorkingPoint.read(frontier[index].position, scale) ?? frontier[index].position.map((value) => value * scale))
            : AnalyticGeometry.evaluateSurface(workingSurface, retained.nodeEvaluationUvs?.[index] ?? uv).position
    )
}
