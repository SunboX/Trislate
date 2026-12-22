import { ExtrusionRailGeometry } from '../extrusion/boundaries/rail-utils.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CircularBoundGeometry } from '../geometry/circular-bound-descriptors.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { TriangleRefinement } from '../triangulation/triangle-refinement.mjs'

/** Builds surface parameter columns and adaptively extends them. */
export class SurfaceUvColumns {
    /**
     * Recursively subdivides one structured surface column until its chordal error fits the requested deflection.
     *
     * @param {object} surface Surface descriptor.
     * @param {{position: number[], uv: number[]}} startSample Column start sample.
     * @param {{position: number[], uv: number[]}} endSample Column end sample.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {number} depth Current recursive depth.
     * @param {{position: number[], uv: number[]}[]} samples Output sample list. Accepted spans append only their end sample.
     * @internal
     * @returns {void}
     */
    static appendAdaptiveSurfaceColumn(surface, startSample, endSample, settings, depth, samples) {
        const midpoint = {
            uv: TriangleRefinement.midpointUv(startSample.uv, endSample.uv)
        }
        const midpointEvaluation = AnalyticGeometry.evaluateSurface(surface, midpoint.uv)
        midpoint.position = midpointEvaluation.position

        if (
            depth < 8 &&
            CircularRailSampling.pointDistance(midpoint.position, TriangleRefinement.midpoint3(startSample.position, endSample.position)) >
                Math.max(Number(settings?.linearDeflection) || 0, 1e-6)
        ) {
            SurfaceUvColumns.appendAdaptiveSurfaceColumn(surface, startSample, midpoint, settings, depth + 1, samples)
            SurfaceUvColumns.appendAdaptiveSurfaceColumn(surface, midpoint, endSample, settings, depth + 1, samples)
            return
        }

        samples.push(endSample)
    }

    /**
     * Builds the U columns used for clipped UV-grid tessellation on one periodic surface patch.
     *
     * @param {{uv: number[]}[]} loop Boundary loop in unwrapped UV coordinates.
     * @param {object} surface Analytic surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number[]} Sorted U coordinates.
     * @internal
     */
    static buildSurfaceUvColumns(loop, surface, settings) {
        if (surface.type === 'torus') {
            return SurfaceUvColumns.#buildToroidalUvColumns(loop, surface, settings)
        }

        const uValues = loop.map((sample) => sample.uv[0])
        const uMin = Math.min(...uValues)
        const uMax = Math.max(...uValues)
        if (!Number.isFinite(uMin) || !Number.isFinite(uMax) || uMax - uMin < 1e-9) {
            return []
        }

        const referenceRadius =
            surface.type === 'sphere'
                ? surface.radius
                : surface.type === 'cylinder'
                  ? surface.radius
                  : surface.type === 'cone'
                    ? ExtrusionRailGeometry.estimateTrimmedStripRadius(surface, loop)
                    : surface.minorRadius
        const targetSweep = surface.type === 'torus' ? Math.PI * 2 : uMax - uMin
        const segmentCount = Math.max(4, CircularRailSampling.resolveCircleSegmentCount(Math.max(referenceRadius, 1e-6), targetSweep, settings))
        const columns = new Set([PlanarGeometry.roundedCoordinate(uMin), PlanarGeometry.roundedCoordinate(uMax)])
        for (let segmentIndex = 0; segmentIndex <= segmentCount; segmentIndex += 1) {
            columns.add(PlanarGeometry.roundedCoordinate(CircularBoundGeometry.lerp(uMin, uMax, segmentIndex / segmentCount)))
        }

        return [...columns].map((value) => Number(value)).sort((left, right) => left - right)
    }

    /**
     * Builds ordered U columns for one toroidal trimmed patch.
     *
     * The solver derives torus surface nodes from the trimmed UV spans, the torus minor radius in V,
     * and the torus major-plus-minor radius in U instead of reusing the generic full-period
     * circle buckets. Mirroring that U count keeps torus slab density tied to the actual face.
     *
     * @param {{uv: number[]}[]} loop Boundary loop in unwrapped UV coordinates.
     * @param {object} surface Toroidal surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number[]} Sorted toroidal U coordinates.
     * @private
     */
    static #buildToroidalUvColumns(loop, surface, settings) {
        const uValues = loop.map((sample) => sample.uv[0])
        const vValues = loop.map((sample) => sample.uv[1])
        const uMin = Math.min(...uValues)
        const uMax = Math.max(...uValues)
        const vMin = Math.min(...vValues)
        const vMax = Math.max(...vValues)
        const uSpan = uMax - uMin
        const vSpan = vMax - vMin
        if (
            !Number.isFinite(uMin) ||
            !Number.isFinite(uMax) ||
            !Number.isFinite(vMin) ||
            !Number.isFinite(vMax) ||
            uSpan < 1e-9 ||
            vSpan < 1e-9
        ) {
            return []
        }

        const oldDv = CircularRailSampling.resolveArcAngularStep(surface.minorRadius, settings)
        const nbV = Math.max(Math.trunc(vSpan / oldDv), 2)
        let du = CircularRailSampling.resolveArcAngularStep(surface.majorRadius + surface.minorRadius, settings)
        const diagonalStep = Math.sqrt(du * du + oldDv * oldDv)
        if (diagonalStep < 1e-9) {
            return []
        }

        du *= Math.min(oldDv, du) / diagonalStep
        let nbU = Math.max(Math.trunc(uSpan / Math.max(du, 1e-9)), 2)
        nbU = Math.max(nbU, Math.trunc((nbV * uSpan * surface.majorRadius) / (vSpan * Math.max(surface.minorRadius, 1e-9)) / 5))

        return Array.from({ length: nbU + 2 }, (unusedValue, columnIndex) => CircularBoundGeometry.lerp(uMin, uMax, columnIndex / (nbU + 1)))
    }
}
