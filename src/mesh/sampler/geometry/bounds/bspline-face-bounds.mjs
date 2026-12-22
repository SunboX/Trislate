import { BsplinePcurveBounds } from '../../bspline/pcurve-bounds.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BoundsMath } from './bounds-utils.mjs'
import { evaluateBsplineSurfaceGrid } from '../../../../brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { bsplineSurfaceBoundingBoxCache } from './bounds-state.mjs'

/** Resolves trimmed B-spline UV bounds and the control support for the spatial box. */
export class BsplineFaceBounds {
    // Surface bounding box expansion uses parameter tolerance conversion(linear tolerance),
    // which precision defines as 0.01 * 1e-7 rather than the 3D coincidenceTolerance.
    static #SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Resolves the raw ordered box for one trimmed B-spline face.
     *
     * The bounding routine restricts trimmed B-spline surface bounds to the poles whose basis support overlaps the
     * trimmed UV window. Using the full control net makes the JavaScript shape box too wide on the
     * compact shoulder faces and shifts the global deflection that controls retained donor steps.
     *
     * @param {object} face Topology face descriptor.
     * @param {object|null} [resolvedSurface=null] Optional pre-resolved B-spline surface descriptor.
     * @param {object} [options={}] Transfer precision, working units and complete face scope.
     * @returns {{min: number[], max: number[]}|null} Ordered raw B-spline face box or `null`.
     */
    static resolveSurfaceBoundingBox(face, resolvedSurface = null, options = {}) {
        if (face && bsplineSurfaceBoundingBoxCache.has(face)) {
            return BoundsMath.clone(bsplineSurfaceBoundingBoxCache.get(face))
        }

        const surface = resolvedSurface ?? AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (surface?.type !== 'bspline_surface') {
            if (face) {
                bsplineSurfaceBoundingBoxCache.set(face, null)
            }
            return null
        }

        if ((surface.controlPoints?.length ?? 0) === 0 || (surface.controlPoints?.[0]?.length ?? 0) === 0) {
            if (face) {
                bsplineSurfaceBoundingBoxCache.set(face, null)
            }
            return null
        }

        const points = BsplineFaceBounds.#resolveBsplineSurfaceBoundingPoints(face, surface, options)
        const boundingBox = {
            min: [Infinity, Infinity, Infinity],
            max: [-Infinity, -Infinity, -Infinity]
        }

        for (const point of points) {
            BoundsMath.accumulatePoint(point, boundingBox.min, boundingBox.max)
        }

        const result = Number.isFinite(boundingBox.min[0]) ? boundingBox : null
        if (face) {
            bsplineSurfaceBoundingBoxCache.set(face, BoundsMath.clone(result))
        }
        return result
    }

    /**
     * Returns the ordered support points that drive one face's raw bounding box.
     *
     * shape bounding box expansion applies placement before the final axis-aligned box is computed. Transforming
     * an already axis-aligned local box overestimates rotated B-spline labels, so callers that apply a
     * placement need the actual support poles instead of only the local min/max pair.
     *
     * @param {object} face Topology face descriptor.
     * @param {object|null} [resolvedSurface=null] Optional pre-resolved surface descriptor.
     * @param {object} [options={}] Transfer precision, working units and complete face scope.
     * @returns {number[][]} Local support points for placed bounding-box accumulation.
     */
    static resolveFaceBoundingBoxSupportPoints(face, resolvedSurface = null, options = {}) {
        if (face?.storedTriangulation) {
            return face.storedTriangulation.positions
        }
        const surface = resolvedSurface ?? AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (surface?.type !== 'bspline_surface') {
            return []
        }

        if ((surface.controlPoints?.length ?? 0) === 0 || (surface.controlPoints?.[0]?.length ?? 0) === 0) {
            return []
        }

        return BsplineFaceBounds.#resolveBsplineSurfaceBoundingPoints(face, surface, options)
    }

    /**
     * Resolves the trimmed UV range of one B-spline face from its boundary pcurves.
     *
     * UV bounding box expansion bounds the stored pcurve of every edge, clips it against the natural
     * surface domain and unites the boxes. Only a face without edges or without pcurves gets the
     * natural bounds of its surface.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} surface B-spline surface descriptor.
     * @param {object} [options={}] Transfer precision, working units and complete face scope.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}} Face-local UV range.
     * @internal
     */
    static resolveSurfaceTrimmedUvBounds(face, surface, options = {}) {
        return (
            BsplinePcurveBounds.resolve(face, surface, options) ?? {
                uMin: surface.uDomain?.[0] ?? 0,
                uMax: surface.uDomain?.[1] ?? 0,
                vMin: surface.vDomain?.[0] ?? 0,
                vMax: surface.vDomain?.[1] ?? 0
            }
        )
    }

    /**
     * Applies active control point range calculation for one trimmed parameter interval.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} degree Spline degree for the axis.
     * @param {number} poleCount Number of poles on the axis.
     * @param {number} firstParameter Trimmed interval start.
     * @param {number} lastParameter Trimmed interval end.
     * @param {{periodic?:boolean,knots?:number[],multiplicities?:number[]}} [options={}] Unique-knot storage.
     * @returns {number[]} Pole indices whose basis support overlaps the trimmed range.
     * @internal
     */
    static resolveSurfaceSupportPoleIndices(knotVector, degree, poleCount, firstParameter, lastParameter, options = {}) {
        const domainStart = knotVector[degree]
        const domainEnd = knotVector[knotVector.length - degree - 1]
        if (firstParameter <= domainStart && lastParameter >= domainEnd) {
            return Array.from({ length: poleCount }, (_, index) => index)
        }
        const periodic = options.periodic === true
        const knots = options.knots ?? [...new Set(knotVector)].filter((knot) => !periodic || (knot >= domainStart && knot <= domainEnd))
        const multiplicities = options.multiplicities ?? knots.map((knot) => knotVector.filter((value) => value === knot).length)
        let firstKnot = -1
        let lastKnot = -1
        for (let index = 0; index < knots.length; index += 1) {
            // Knot interval search's dichotomy uses strict <, retaining the preceding
            // interval when a trim parameter equals an interior unique knot.
            if (knots[index] < firstParameter) {
                firstKnot = index
            }
            if (knots[index] < lastParameter) {
                lastKnot = index
            }
        }
        firstKnot = Math.max(0, Math.min(knots.length - 1, firstKnot))
        lastKnot = Math.max(0, Math.min(knots.length - 1, lastKnot + 1))
        // Control point index subtracts the first multiplicity for periodic
        // storage, and degree+1 for a nonperiodic control net.
        const shift = periodic ? multiplicities[0] : degree + 1
        const firstPole = Math.max(0, multiplicities.slice(0, firstKnot + 1).reduce((sum, value) => sum + value, 0) - shift)
        let lastPole = multiplicities.slice(0, lastKnot + 1).reduce((sum, value) => sum + value, 0) - shift + degree - multiplicities[lastKnot]
        if (!periodic) {
            lastPole = Math.min(lastPole, poleCount - 1)
        }
        return Array.from({ length: Math.max(0, lastPole - firstPole + 1) }, (_, index) => (firstPole + index) % poleCount)
    }

    /**
     * Resolves the exact point set used by to bound one trimmed B-spline surface.
     *
     * surface bounds uses a support-pole convex hull while all trim parameters stay inside the
     * underlying surface bounds. If any trim parameter lies outside those bounds, it evaluates a
     * uniform grid on the analytic continuation instead. Keeping this branch shared between local and
     * placed boxes avoids transforming an already axis-aligned box.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} surface B-spline surface descriptor.
     * @param {object} [options={}] Transfer precision, working units and complete face scope.
     * @returns {number[][]} Surface points accumulated into the ordered bounding box.
     * @private
     */
    static #resolveBsplineSurfaceBoundingPoints(face, surface, options = {}) {
        const trimmedUvBounds = BsplineFaceBounds.resolveSurfaceTrimmedUvBounds(face, surface, options)
        if (options.workingGeometryOutput) {
            const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
            if (scale !== 1) {
                surface = {
                    ...surface,
                    controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                }
            }
        }
        if (BsplineFaceBounds.#bsplineTrimBoundsUseGrid(surface, trimmedUvBounds)) {
            return BsplineFaceBounds.#sampleBsplineSurfaceBoundingGrid(surface, trimmedUvBounds)
        }

        const uPoleCount = surface.controlPoints?.length ?? 0
        const vPoleCount = surface.controlPoints?.[0]?.length ?? 0
        const uIndices = BsplineFaceBounds.resolveSurfaceSupportPoleIndices(
            surface.uKnotVector,
            surface.uDegree,
            uPoleCount,
            trimmedUvBounds.uMin,
            trimmedUvBounds.uMax,
            { periodic: surface.uPeriodic, knots: surface.uKnots, multiplicities: surface.uMultiplicities }
        )
        const vIndices = BsplineFaceBounds.resolveSurfaceSupportPoleIndices(
            surface.vKnotVector,
            surface.vDegree,
            vPoleCount,
            trimmedUvBounds.vMin,
            trimmedUvBounds.vMax,
            { periodic: surface.vPeriodic, knots: surface.vKnots, multiplicities: surface.vMultiplicities }
        )
        const points = []
        for (const uIndex of uIndices) {
            for (const vIndex of vIndices) {
                const point = surface.controlPoints?.[uIndex]?.[vIndex]
                if (Array.isArray(point) && point.length >= 3) {
                    points.push(point)
                }
            }
        }

        return points
    }

    /**
     * Reports whether the solver falls back from its B-spline convex hull to continuation-grid evaluation.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number}} bounds Trimmed adaptor range.
     * @returns {boolean} Whether any trim limit lies outside the underlying geometry domain.
     * @private
     */
    static #bsplineTrimBoundsUseGrid(surface, bounds) {
        const uDomain = surface?.uDomain ?? [0, 0]
        const vDomain = surface?.vDomain ?? [0, 0]
        return (
            bounds.uMin < uDomain[0] - BsplineFaceBounds.#SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE ||
            bounds.uMax > uDomain[1] + BsplineFaceBounds.#SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE ||
            bounds.vMin < vDomain[0] - BsplineFaceBounds.#SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE ||
            bounds.vMax > vDomain[1] + BsplineFaceBounds.#SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE
        )
    }

    /**
     * Samples the uniform B-spline continuation grid used by surface bounds.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number}} bounds Trimmed adaptor range.
     * @returns {number[][]} Evaluated continuation-grid points.
     * @private
     */
    static #sampleBsplineSurfaceBoundingGrid(surface, bounds) {
        const uSampleCount = BsplineFaceBounds.#resolveBsplineSurfaceBoundingSampleCount(surface.uDegree, surface.uKnots?.length ?? 0)
        const vSampleCount = BsplineFaceBounds.#resolveBsplineSurfaceBoundingSampleCount(surface.vDegree, surface.vKnots?.length ?? 0)
        const uParameters = Array.from(
            { length: uSampleCount },
            (_, index) => bounds.uMin + ((bounds.uMax - bounds.uMin) * index) / (uSampleCount - 1)
        )
        const vParameters = Array.from(
            { length: vSampleCount },
            (_, index) => bounds.vMin + ((bounds.vMax - bounds.vMin) * index) / (vSampleCount - 1)
        )
        // Surface bounds delegates continuation bounds to surface grid evaluator;
        // basis summation changes the relative meshing budget even at identical UVs.
        return evaluateBsplineSurfaceGrid(surface, uParameters, vParameters).flat()
    }

    /**
     * Resolves the bounded grid size for one B-spline surface axis.
     *
     * @param {number} degree B-spline degree on the axis.
     * @param {number} uniqueKnotCount Number of unique knots on the axis.
     * @returns {number} Uniform grid sample count, capped like surface bounds.
     * @private
     */
    static #resolveBsplineSurfaceBoundingSampleCount(degree, uniqueKnotCount) {
        return Math.max(2, Math.min(50, 2 * (degree + 1) * Math.max(uniqueKnotCount - 1, 1)))
    }
}
