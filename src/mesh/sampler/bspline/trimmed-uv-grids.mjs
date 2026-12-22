import { SurfaceUvColumns } from './structured-columns.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineGridControls } from './grids/trimmed-grid-controls.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { TriangleRefinement } from '../triangulation/triangle-refinement.mjs'
import { RingStitchingUtils } from '../bands/ring-stitching-utils.mjs'

/**
 * Tessellates a trimmed support through consecutive UV sweep intervals.
 * @param {object} surface Parametric support.
 * @param {boolean} sameSense Face orientation.
 * @param {object[]} loop Oriented trim samples.
 * @param {object} settings Meshing settings.
 * @returns {object} Sampled mesh.
 */
export function sampleTrimmedSurfaceUvGrid(surface, sameSense, loop, settings) {
    const uColumns = SurfaceUvColumns.buildSurfaceUvColumns(loop, surface, settings)
    if (uColumns.length < 2) {
        return PlanarGeometry.createEmptySample()
    }

    const positions = []
    const normals = []
    const indices = []
    const vertexLookup = new Map()

    /**
     * Resolves a stable vertex index for one UV sample.
     *
     * @param {{uv: number[]}} sample UV sample.
     * @returns {number} Vertex index.
     */
    function resolveVertexIndex(sample) {
        const key = TriangleRefinement.trimmedUvKey(sample.uv)
        if (vertexLookup.has(key)) {
            return vertexLookup.get(key)
        }

        const evaluation = AnalyticGeometry.evaluateSurface(surface, sample.uv)
        const index = positions.length
        positions.push(evaluation.position)
        normals.push(sameSense ? evaluation.normal : evaluation.normal.map((value) => -value))
        vertexLookup.set(key, index)
        return index
    }

    for (let slabIndex = 0; slabIndex < uColumns.length - 1; slabIndex += 1) {
        const uMin = uColumns[slabIndex]
        const uMax = uColumns[slabIndex + 1]
        if (uMax - uMin < 1e-9) {
            continue
        }

        const uMid = (uMin + uMax) / 2
        const intersections = PlanarGeometry.collectSweepIntersections([loop], uMid)
        intersections.sort((left, right) => left.mid.uv[1] - right.mid.uv[1])
        for (let intervalIndex = 0; intervalIndex + 1 < intersections.length; intervalIndex += 2) {
            const lower = intersections[intervalIndex]
            const upper = intersections[intervalIndex + 1]
            const firstColumn = BsplineGridControls.buildTrimmedSurfaceIntervalColumn(surface, lower, upper, uMin, settings)
            const secondColumn = BsplineGridControls.buildTrimmedSurfaceIntervalColumn(surface, lower, upper, uMax, settings)
            if (firstColumn.length < 2 || secondColumn.length < 2) {
                continue
            }

            const firstColumnIndices = firstColumn.map((sample) => resolveVertexIndex(sample))
            const secondColumnIndices = secondColumn.map((sample) => resolveVertexIndex(sample))
            RingStitchingUtils.pushTriangles(indices, positions, normals, firstColumnIndices, secondColumnIndices)
        }
    }

    return {
        positions,
        normals,
        indices
    }
}
