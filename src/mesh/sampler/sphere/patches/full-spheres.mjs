import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { SphericalTriangles } from './triangles.mjs'
import { SphericalSeam } from './boundaries/periodic-seams.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'

/**
 * Meshes the natural boundary created for a vertex-loop-only spherical face.
 * Natural boundary insertion delegates to face construction: its
 * Constant-U isoline circle is one physical meridian with two pcurve occurrences, joined by
 * degenerate pole edges. Mesh generation registers those occurrences before the
 * Sphere domain subdivision lattice and Delaun's metric U+V insertion passes.
 * @param {object} face Source face and orientation.
 * @param {object} surface Spherical supporting geometry.
 * @param {object} settings Edge, face and working-unit settings.
 * @returns {object} Frontier mesh, or an empty unsupported sample.
 */
export function sampleFullSphericalVertexLoopFace(face, surface, settings) {
    const bounds = face?.bounds ?? []
    if (
        surface?.type !== 'sphere' ||
        (face.computedNaturalBoundary !== true &&
            (!bounds.length || !bounds.every((bound) => bound.loopType === 'vertex' && !bound.edges?.length)))
    ) {
        return PlanarGeometry.createEmptySample()
    }

    const first = -Math.PI / 2
    const last = Math.PI / 2
    const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(surface.radius, last - first, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings))
    const step = (last - first) / count
    const parameters = [first]
    let parameter = first
    for (let index = 1; index < count; index += 1) {
        parameter += step
        parameters.push(parameter)
    }
    parameters.push(last)
    // The meridian at U = 0 is an exact circle. A C1
    // approximation is needed only when topology repair adds a missing trim meridian.
    const meridian = { type: 'circle', origin: surface.origin, radius: surface.radius, xAxis: surface.xAxis, yAxis: surface.zAxis }
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingMeridian = { ...meridian, origin: workingSurface.origin, radius: workingSurface.radius }
    const left = parameters.map((v) => ({
        position: WorkingPoint.retain(AnalyticGeometry.evaluateCirclePoint(meridian, v), AnalyticGeometry.evaluateCirclePoint(workingMeridian, v), scale),
        uv: [0, v]
    }))
    const right = parameters.map((v, index) => ({
        position: WorkingPoint.copy(left[index].position, left[index].position.slice()),
        uv: [Math.PI * 2, v]
    }))
    // Both pole pcurve representatives survive even though their XYZs coincide.
    for (const index of [0, parameters.length - 1]) {
        const position = WorkingPoint.retain(
            AnalyticGeometry.evaluateSurface(surface, left[index].uv).position,
            AnalyticGeometry.evaluateSurface(workingSurface, left[index].uv).position,
            scale
        )
        left[index].position = position
        right[index].position = WorkingPoint.copy(position, position.slice())
    }
    const boundary = [...left, ...right]
    const uvs = boundary.map((sample) => sample.uv)
    const cycle = [...left.map((_, index) => left.length - 1 - index), ...right.map((_, index) => left.length + index)]
    const domain = cycle.map((index) => uvs[index])
    const interior = SphericalTriangles.resolveSurfaceNodeSourceUvs(domain, surface, settings, uvs)
    const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, uvs, settings)
    if (!interior || !geometryScale) {
        return PlanarGeometry.createEmptySample()
    }
    const constraints = []
    // The meridian is one mesh edge with two pcurves. Mesh generation allocates
    // both increasing-parameter walks before visiting either pole edge.
    for (let index = 1; index < left.length; index += 1) {
        constraints.push([index, index - 1])
    }
    for (let index = left.length + 1; index < boundary.length; index += 1) {
        constraints.push([index - 1, index])
    }
    constraints.push([0, left.length])
    constraints.push([boundary.length - 1, left.length - 1])
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(uvs, interior, {
        constraintMode: 'replay',
        retainReplayState: false,
        constraintEdges: constraints,
        constraintBoundaryEdges: constraints,
        geometryScale,
        boundaryInsertionOrder: 'sum',
        interiorInsertionOrder: 'sum'
    })
    const retained = SphericalTriangles.collectReplayNodes(triangulation, boundary.length)
    const workingUnitPositions = retained.positions.map((uv, index) =>
        boundary[index]
            ? WorkingPoint.read(boundary[index].position, scale)
            : AnalyticGeometry.evaluateSurface(workingSurface, retained.nodeEvaluationUvs[index] ?? uv).position
    )
    const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, boundary, retained, null, {
        triangleOrientation: 'parametric-winding',
        preserveVertices: true
    })
    return { ...sample, workingUnitPositions, retainedBoundaryVertexCount: boundary.length }
}
