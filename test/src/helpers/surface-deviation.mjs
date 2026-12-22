import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { GeometryMath } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'

/** Samples every nonempty knot interval, including both ends of the source patch. */
function axisStations(knots, degree) {
    const stations = []
    for (let i = 1; i < knots.length; i++) {
        for (let j = 0; j < degree; j++) stations.push(knots[i - 1] + ((knots[i] - knots[i - 1]) * j) / degree)
    }
    return [...stations, knots.at(-1)]
}

/** Yields each public triangle's centroid after converting it back into the STEP representation's units. */
function* triangleCentroids(face, coordinateScale) {
    for (let i = 0; i < face.indices.length; i += 3) {
        const [a, b, c] = face.indices.slice(i, i + 3).map((node) => face.positions[node])
        yield a.map((value, axis) => ((value + b[axis] + c[axis]) * coordinateScale) / 3)
    }
}

/**
 * Bounds the distance from each rendered triangle center to the original B-spline surface from above.
 * Each witness is an evaluated point on the natural surface, independent of the transferred trim or polygon.
 * @param {object} face Geometry from extractPublicFace.
 * @param {object} surface Original B-spline surface descriptor.
 * @param {number} [coordinateScale=1] Output length unit expressed in STEP source units.
 * @returns {number} Largest measured gap in STEP source units.
 */
export function maxTriangleSurfaceDeviation(face, surface, coordinateScale = 1) {
    const seeds = []
    const vStations = axisStations(surface.vKnots, surface.vDegree)
    for (const u of axisStations(surface.uKnots, surface.uDegree)) {
        for (const v of vStations) {
            const uv = [u, v]
            seeds.push({ uv, point: BsplineSurface.evaluatePoint(surface, uv) })
        }
    }
    let largest = 0
    for (const point of triangleCentroids(face, coordinateScale)) {
        let best = seeds[0]
        let distance = GeometryMath.pointDistanceSquared(point, best.point)
        for (const seed of seeds) {
            const gap = GeometryMath.pointDistanceSquared(point, seed.point)
            if (gap < distance) {
                best = seed
                distance = gap
            }
        }
        const solution = BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeed(surface, point, best.uv)
        const witness = BsplineSurface.evaluatePoint(surface, solution.uv)
        largest = Math.max(largest, Math.min(distance, GeometryMath.pointDistanceSquared(point, witness)))
    }
    return Math.sqrt(largest)
}

/**
 * Certifies off-surface triangles from below for a clamped B-spline. Each knot span lies inside
 * the convex hull of its active control points, and therefore inside their axis-aligned box.
 * @param {object} face Geometry from extractPublicFace.
 * @param {object} surface Original clamped surface with positive basis weights.
 * @param {number} [coordinateScale=1] Output length unit expressed in STEP source units.
 * @returns {number} Maximum distance from a triangle center to the union of the span boxes.
 */
export function maxTriangleControlHullGap(face, surface, coordinateScale = 1) {
    const { controlPoints, uDegree, vDegree, uKnotVector, vKnotVector } = surface
    const boxes = []
    for (let u = uDegree; u < controlPoints.length; u++) {
        if (uKnotVector[u] === uKnotVector[u + 1]) continue
        for (let v = vDegree; v < controlPoints[0].length; v++) {
            if (vKnotVector[v] === vKnotVector[v + 1]) continue
            const poles = controlPoints.slice(u - uDegree, u + 1).flatMap((row) => row.slice(v - vDegree, v + 1))
            boxes.push([0, 1, 2].map((axis) => {
                const values = poles.map((point) => point[axis])
                return [Math.min(...values), Math.max(...values)]
            }))
        }
    }
    let largest = 0
    for (const point of triangleCentroids(face, coordinateScale)) {
        let closest = Infinity
        for (const box of boxes) {
            const gap = box.reduce((sum, [lo, hi], axis) => sum + Math.max(lo - point[axis], point[axis] - hi, 0) ** 2, 0)
            closest = Math.min(closest, gap)
        }
        largest = Math.max(largest, closest)
    }
    return Math.sqrt(largest)
}
