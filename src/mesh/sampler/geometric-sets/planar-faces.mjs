import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { StructuredBsplinePolygon } from '../bspline/polygons/sample.mjs'
import { DelaunayTriangles } from '../bspline/polygons/triangle-cleanup.mjs'

/**
 * Samples a finite plane through face construction's natural iso edges.
 * Edges are created at Umin, Vmin, Umax, Vmax and registered in increasing
 * curve parameter order; occurrence orientation affects their directed links.
 * @param {object} face Natural planar face.
 * @param {object} surface Plane with finite U/V domains.
 * @param {object} settings Working length conversion.
 * @returns {object} Triangulated planar frontier.
 */
export function sampleGeometricSetPlanarFace(face, surface, settings) {
    const domains = [surface.uDomain, surface.vDomain]
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale) }
    const samples = []
    const identities = new Map()
    const constraints = []
    for (let end = 0; end < 2; end += 1) {
        for (let fixedAxis = 0; fixedAxis < 2; fixedAxis += 1) {
            const edge = domains[1 - fixedAxis].map((parameter) => {
                const uv = []
                uv[fixedAxis] = domains[fixedAxis][end]
                uv[1 - fixedAxis] = parameter
                const key = uv.join(',')
                if (!identities.has(key)) {
                    const working = AnalyticGeometry.evaluateSurface(
                        workingSurface,
                        uv.map((value) => value * scale)
                    ).position
                    identities.set(key, samples.length)
                    samples.push({
                        uv,
                        position: WorkingPoint.retain(
                            working.map((value) => value / scale),
                            working,
                            scale
                        )
                    })
                }
                return identities.get(key)
            })
            constraints.push(fixedAxis === end ? edge.toReversed() : edge)
        }
    }
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
        samples.map((sample) => sample.uv),
        [],
        {
            constraintMode: 'replay',
            retainReplayState: false,
            boundaryInsertionOrder: 'sum',
            constraintEdges: constraints,
            constraintBoundaryEdges: constraints,
            applyReplayFrontierAdjust: true,
            preserveReplayTriangleOrder: true
        }
    )
    return DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, samples, triangulation, null, {
        triangleOrientation: 'parametric-winding'
    })
}
