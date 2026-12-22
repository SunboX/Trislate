import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { collectTriangulationNodes } from '../../triangulation/triangulation-commit.mjs'

/**
 * Evaluates interior toroidal nodes on transferred geometry before mesh storage.
 * Toroidal U/V remain angular after STEP unit conversion. Scaling the radii and
 * origin before torus point evaluation preserves cancellation residues in placed frames.
 * The frontier keeps the physical edge polygons allocated by the caller.
 * @param {object} surface Toroidal support in source units.
 * @param {boolean} sameSense Face orientation.
 * @param {object[]} boundary Registered frontier.
 * @param {object} triangulation Retained UV nodes and triangle connectivity.
 * @param {object} settings Transfer settings.
 * @param {object|null} [options=null] Existing surface sample options.
 * @returns {object} Surface sample carrying transferred interior XYZ.
 */
export function buildToroidalPolygonSample(surface, sameSense, boundary, triangulation, settings, options = null) {
    // Mesh generation binds frontier nodes first and interior nodes on their first triangle reference.
    const committed = collectTriangulationNodes(
        triangulation.indices,
        boundary.map((_, index) => index)
    )
    triangulation = {
        ...triangulation,
        positions: committed.sourceIndices.map((index) => triangulation.positions[index]),
        indices: committed.indices
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = buildWorkingToroidalSurface(surface, scale)
    const interior = triangulation.positions.slice(boundary.length).map((uv) => {
        const point = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
        return WorkingPoint.retain(
            point.map((value) => value / scale),
            point,
            scale
        )
    })
    return DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, sameSense, boundary, triangulation, interior, {
        ...options,
        indexedOutput: settings.indexedOutput
    })
}

/**
 * Transfers the toroidal placement and lengths before any surface or iso-curve evaluation.
 * @param {object} surface Source toroidal support.
 * @param {number} scale Working units per source unit.
 * @returns {object} Working support.
 */
export function buildWorkingToroidalSurface(surface, scale) {
    return {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        majorRadius: surface.majorRadius * scale,
        minorRadius: surface.minorRadius * scale
    }
}
