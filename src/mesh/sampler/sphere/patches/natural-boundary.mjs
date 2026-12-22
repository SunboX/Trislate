import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { SphericalTriangles } from './triangles.mjs'
import { SphericalSeam } from './boundaries/periodic-seams.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { resolveSphericalTriangulationPoints } from './triangulation-points.mjs'
import { createUvNodeRegistry } from '../../triangulation/uv-node-registry.mjs'
import { resolveNaturalBoundIntervals } from '../../geometry/bounds/natural-bound-intervals.mjs'
import { wireArea } from '../../planar/loops/wire-area.mjs'
import {
    resolveSphericalMeridianParameters,
    evaluateSphericalMeridianSample,
    approximateSphericalMeridianCurve
} from './boundaries/meridian.mjs'

/**
 * Adds the natural spherical outer wire when an isolated closed trim removes a hole.
 *
 * Natural boundary insertion selects a free periodic cut from the stored pcurve hull,
 * creates the full sphere's two meridian occurrences and two degenerate pole edges, and
 * preserves the original negative wire as an inner constraint. Meshing registers those
 * physical frontier identities before it inserts the ordinary sphere range-splitter lattice.
 * @param {object} face Circular spherical face.
 * @param {object} surface Spherical support.
 * @param {object} settings Working unit and mesh tolerances.
 * @param {object[]} boundary Projected circular wire with physical-chain metadata.
 * @returns {object|null} Natural-bound mesh, or null when the existing wire is an outer bound.
 */
export function sampleSphericalNaturalBoundary(face, surface, settings, boundary) {
    const chains = boundary.projectedChains
    if (!chains?.length) {
        return null
    }
    const analyticEdges = chains.map((chain, index) => ({
        pcurve: { ...chain[0].projectedUvEvaluator.surfacePcurve, evaluateUv: chain[0].projectedUvEvaluator },
        first: Math.min(chain[0].parameter, chain.at(-1).parameter),
        last: Math.max(chain[0].parameter, chain.at(-1).parameter),
        reversed: face.bounds[0].edges[index].curveMatchesEdgeOrientation === false
    }))
    const hasDegenerated = boundary.retainedPhysicalChains.length !== chains.length || face.bounds[0].edges.some((edge) => edge.degenerated) ||
        face.bounds[0].publishedWireSurfaceType === 'plane'
    const ids = face.bounds[0].edges.map((e) => e.id),
        hasSeam = ids.some((id, index) => id && ids.indexOf(id) !== index)
    if (hasDegenerated || hasSeam || wireArea({ face, analyticEdges }) >= 0) {
        return null
    }
    const hull = chains.flatMap((c) =>
        c[0].projectedUvEvaluator.surfacePcurve.type === 'line' ? c.map((s) => s.uv) : c[0].projectedUvEvaluator.surfacePcurve.controlPoints
    )
    const wireBounds = [0, 1].map((axis) => [Math.min(...hull.map((point) => point[axis])), Math.max(...hull.map((point) => point[axis]))])
    const selection = resolveNaturalBoundIntervals(
        [
            [0, Math.PI * 2],
            [-Math.PI / 2, Math.PI / 2]
        ],
        [wireBounds],
        [true, false]
    )
    if (!selection) {
        return null
    }
    const [[cut, rightU], [vmin, vmax]] = selection.bounds
    const shift = selection.wireShifts[0]
    if (Math.abs(cut) >= 1e-9) {
        // Natural boundary insertion moves the new outer wire with UV wire translation's
        // recompute3d flag. 3D edge curve reconstruction uses at least 1e-5
        // working tolerance; mesh deflection raises the face budget to
        // twice that edge tolerance while retaining the original edge budget.
        const scale = Number(settings.lengthUnitScale) || 1
        settings = {
            ...settings,
            faceChordTolerance: Math.max(settings.faceChordTolerance ?? settings.linearDeflection, 2e-5 / scale)
        }
    }
    // 3D curve reconstruction uses the first stored seam pcurve. Face construction stores
    // its upper-U branch first, and UV wire translation translates both occurrences
    // before the second rebuild. Preserve that rotation when a cut is shifted.
    const supportU = Math.abs(cut) < 1e-9 ? cut : rightU
    const parameters = resolveSphericalMeridianParameters(surface, vmin, vmax, settings, supportU, [cut, rightU])
    if (parameters.length < 2) {
        return null
    }
    const approx = approximateSphericalMeridianCurve(surface, vmin, vmax, settings, supportU)
    const left = parameters.map((v) => evaluateSphericalMeridianSample(surface, [cut, v], approx, vmin, vmax, supportU))
    const right = parameters.map((v) => evaluateSphericalMeridianSample(surface, [rightU, v], approx, vmin, vmax, supportU))
    // Face construction creates the pole vertices with surface point evaluation. When a natural
    // boundary is shifted, UV wire translation recomputes those shared vertices from
    // the translated pcurves, independently of the meridian approximation.
    const unitScale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * unitScale), radius: surface.radius * unitScale }
    const vertexU = Math.abs(cut) < 1e-9 ? 0 : rightU
    for (const [index, v] of [[0, vmin], [left.length - 1, vmax]]) {
        const point = AnalyticGeometry.evaluateSurface(surface, [vertexU, v]).position
        WorkingPoint.retain(point, AnalyticGeometry.evaluateSurface(workingSurface, [vertexU, v]).position, unitScale)
        left[index].position = point
        right[index].position = point
    }
    const outer = [...left, ...right],
        outerCycle = [...left.map((_, i) => left.length - 1 - i), ...right.map((_, i) => left.length + i)]
    const inner = boundary.retainedPhysicalChains.flatMap((chain) =>
        chain.slice(0, -1).map((sample) => ({
            ...sample,
            uv: sample.uv.map((value, axis) => value + shift[axis])
        }))
    )
    const outerUvs = outerCycle.map((index) => outer[index].uv)
    const innerUvs = inner.map((sample) => sample.uv)
    const ranges = outer.map((sample) => sample.uv)
    const interior = SphericalTriangles.resolveSurfaceNodeSourceUvs(outerUvs, surface, settings, ranges, [innerUvs])
    if (!interior) {
        return null
    }
    const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, ranges, settings)
    if (!geometryScale) {
        return null
    }
    const registry = createSphericalFrontierRegistry(surface, geometryScale, settings)
    const full = []
    /**
     * Registers one physical pcurve node, retaining the first stored XYZ/UV owner.
     * @param {object} sample Input sample supplying `uv`.
     * @returns {unknown} Value produced by the current operation.
     */
    function register(sample) {
        const index = registry.register(
            sample.uv.map(
                (value, axis) =>
                    (value - [geometryScale.rangeU, geometryScale.rangeV][axis][0]) / [geometryScale.deltaU, geometryScale.deltaV][axis]
            )
        )
        if (index === full.length) {
            full.push(sample)
        }
        return index
    }
    const outerIndices = outer.map(register)
    // Mesh generation visits pcurve samples in increasing curve parameter. The edge
    // orientation reverses each link's direction, independently of link allocation order.
    const constraints = []
    for (let index = 1; index < left.length; index++) {
        constraints.push([outerIndices[index], outerIndices[index - 1]])
    }
    for (let index = left.length + 1; index < outer.length; index++) {
        constraints.push([outerIndices[index - 1], outerIndices[index]])
    }
    constraints.push([outerIndices[0], outerIndices[left.length]])
    constraints.push([outerIndices.at(-1), outerIndices[left.length - 1]])
    for (const chain of boundary.retainedPhysicalChains) {
        const reversed = chain[0].parameter > chain.at(-1).parameter
        const samples = (reversed ? chain.slice().reverse() : chain).map((sample) => ({
            ...sample,
            uv: sample.uv.map((value, axis) => value + shift[axis])
        }))
        // Mesh generation registers each increasing 3D curve walk before orienting its links.
        const indices = samples.map(register)
        for (let index = 1; index < indices.length; index++) {
            if (indices[index - 1] !== indices[index]) {
                constraints.push(reversed ? [indices[index], indices[index - 1]] : [indices[index - 1], indices[index]])
            }
        }
    }
    const uvs = full.map((sample) => sample.uv)
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(uvs, interior, {
        constraintMode: 'replay',
        retainReplayState: false,
        geometryScale,
        constraintEdges: constraints,
        constraintBoundaryEdges: constraints,
        boundaryInsertionOrder: 'sum',
        interiorInsertionOrder: 'sum'
    })

    const retained = SphericalTriangles.collectReplayNodes(triangulation, full.length)
    const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, full, retained, null, {
        triangleOrientation: 'parametric-winding',
        preserveVertices: true
    })
    sample.workingUnitPositions = resolveSphericalTriangulationPoints(surface, full, retained, settings)
    sample.retainedBoundaryVertexCount = full.length
    return sample
}

/**
 * Creates the UV node registry for a spherical patch.
 * @param {object} surface Spherical support.
 * @param {object} geometryScale Range-splitter face basis.
 * @param {object} settings Working unit and face tolerance.
 * @returns {object} Coordinate-based frontier registry.
 */
function createSphericalFrontierRegistry(surface, geometryScale, settings) {
    const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const radius = surface.radius * (Number(settings.lengthUnitScale) || 1)
    const ratio = radius > 1e-7 ? faceTolerance / (2 * radius) : 0
    const resolution = ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : 2 * Math.PI
    const ranges = [geometryScale.rangeU, geometryScale.rangeV]
    const deltas = [geometryScale.deltaU, geometryScale.deltaV]
    const tolerances = ranges.map(([first, last]) => Math.max(Math.min(1e-5, 1.1 * resolution), 1e-7 * (last - first)))
    return createUvNodeRegistry(tolerances[0] / deltas[0], tolerances[1] / deltas[1], {
        cellSizeU: (14 * tolerances[0]) / deltas[0],
        cellSizeV: (14 * tolerances[1]) / deltas[1]
    })
}
