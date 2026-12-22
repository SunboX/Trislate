import { CylinderSupportBounds } from '../sampler/geometry/bounds/cylinder-support-bounds.mjs'
import { PcurveApproximation } from '../sampler/bspline/projected-pcurves/approximation.mjs'
import { EllipseCylinderPcurve } from '../sampler/pcurves/projected-ellipse-cylinder-pcurve.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { CurveGeometry } from '../../brep/surfaces/analytic/vector-utils.mjs'
import { PlacedBounds, PlacementMath } from '../placement/placement-utils.mjs'
import { transformDirection } from '../../brep/placement/direction-transform.mjs'
import { resolveTrimmedRuledAnalyticFaceBoundingUvs } from '../sampler/ruled-surfaces/ruled-analytic-face-bounding-box.mjs'
import { resolveAnalyticExtrusionPcurveBounds } from '../sampler/geometry/bounds/analytic-extrusion-pcurve-bounds.mjs'

/** Accumulates analytic face bounds in their occurrence coordinates. */
export class PlacedAnalyticBounds {
    static #GENERIC_SURFACE_BOUNDING_SAMPLE_COUNT = 33

    /**
     * Adds exact placed support bounds for finite cylindrical and conical face ranges.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} face Face descriptor.
     * @param {object} surface Cylindrical or conical surface descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @param {object} [options={}] Transfer precision and unit context.
     * @returns {boolean} Whether a complete restricted support box was accumulated.
     * @internal
     */
    static accumulatePlacedRuledAnalyticFaceBounds(box, face, surface, matrix, options = {}) {
        const restricted = surface.type === 'cylinder' ? resolveTrimmedRuledAnalyticFaceBoundingUvs(face, surface, options) : null
        if (restricted) {
            // Transform the cylinder before constructing its constant-V circles.
            // Transforming sampled points instead changes rounding in the bounds and relative deflection.
            const placed = {
                ...surface,
                origin: AffineTransform.point(surface.origin, matrix),
                xAxis: transformDirection(surface.xAxis, matrix),
                yAxis: transformDirection(surface.yAxis, matrix),
                zAxis: transformDirection(surface.zAxis, matrix)
            }
            const support = CylinderSupportBounds.resolveCylinderRangeSupportBounds(placed, restricted.uvMin, restricted.uvMax)
            for (const point of [support.min, support.max]) {
                PlacedBounds.accumulateBoundsPoint(box, point)
            }
            return true
        }
        const range = PlacedAnalyticBounds.resolveRuledAnalyticFaceUvRange(face, surface)
        if (!range) {
            PlacedBounds.accumulateFaceBoxCorners(box, face, matrix)
            return false
        }

        const uCandidates = [range.uMin, range.uMax]
        for (let axis = 0; axis < 3; axis += 1) {
            const row = [matrix[axis]?.[0] ?? 0, matrix[axis]?.[1] ?? 0, matrix[axis]?.[2] ?? 0]
            const phase = Math.atan2(PlacementMath.dotVectors(row, surface.yAxis), PlacementMath.dotVectors(row, surface.xAxis))
            PlacementMath.addPeriodicCandidatesInRange(uCandidates, phase, range.uMin, range.uMax)
            PlacementMath.addPeriodicCandidatesInRange(uCandidates, phase + Math.PI, range.uMin, range.uMax)
        }

        for (const u of uCandidates) {
            for (const v of [range.vMin, range.vMax]) {
                PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(AnalyticGeometry.evaluateSurface(surface, [u, v]).position, matrix))
            }
        }
        return false
    }

    /**
     * Resolves a finite UV range for cylindrical or conical bounding.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Cylindrical or conical surface descriptor.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}|null} Ruled analytic UV range.
     * @internal
     */
    static resolveRuledAnalyticFaceUvRange(face, surface) {
        const range = {
            uMin: Infinity,
            uMax: -Infinity,
            vMin: Infinity,
            vMax: -Infinity,
            uValues: []
        }
        let fullPeriod = false

        for (const bound of face?.bounds ?? []) {
            if (bound?.loopType === 'vertex' && Array.isArray(bound.vertex)) {
                PlacedAnalyticBounds.#accumulateRuledAnalyticUvRangePoint(range, surface, bound.vertex)
                fullPeriod = true
            }

            for (const edge of bound?.edges ?? []) {
                const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
                if (
                    curve?.type === 'circle' &&
                    (!Array.isArray(edge.start) || !Array.isArray(edge.end) || PlacementMath.pointsAlmostEqual(edge.start, edge.end))
                ) {
                    fullPeriod = true
                }

                if (curve?.type === 'circle' && Array.isArray(edge.start) && Array.isArray(edge.end)) {
                    const midpoint = PlacedAnalyticBounds.#resolveRuledAnalyticCircularEdgeMidpoint(edge, curve)
                    PlacedAnalyticBounds.#accumulateRuledAnalyticUvRangePoint(range, surface, midpoint)
                }

                const generatedEllipsePcurve = EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, curve, surface)
                for (const uv of generatedEllipsePcurve?.controlPoints ?? []) {
                    PlacedAnalyticBounds.#accumulateRuledAnalyticUvRangeUv(range, uv)
                }
                // Bound the stored 2D B-spline by its control hull. Interpolation can place poles beyond
                // the projection of the 3D curve, increasing the box used to compute relative deflection.
                let storedBsplinePcurve = null
                if (curve?.type === 'bspline_curve') {
                    storedBsplinePcurve = edge.pcurve
                        ? AnalyticGeometry.describeCurve(edge.pcurve)
                        : PcurveApproximation.build(curve, surface)
                }
                for (const uv of storedBsplinePcurve?.controlPoints ?? []) {
                    PlacedAnalyticBounds.#accumulateRuledAnalyticUvRangeUv(range, uv)
                }

                const unprojectedPoles = storedBsplinePcurve ? [] : (curve?.controlPoints ?? [])
                for (const point of [edge?.start, edge?.end, ...unprojectedPoles]) {
                    PlacedAnalyticBounds.#accumulateRuledAnalyticUvRangePoint(range, surface, point)
                }
            }
        }

        if (!Number.isFinite(range.vMin) || !Number.isFinite(range.vMax)) {
            return null
        }

        if (fullPeriod) {
            return {
                uMin: 0,
                uMax: Math.PI * 2,
                vMin: range.vMin,
                vMax: range.vMax
            }
        }

        const periodicRange = PlacedAnalyticBounds.#resolveMinimalPeriodicParameterRange(range.uValues)
        return periodicRange
            ? {
                  uMin: periodicRange[0],
                  uMax: periodicRange[1],
                  vMin: range.vMin,
                  vMax: range.vMax
              }
            : {
                  uMin: 0,
                  uMax: Math.PI * 2,
                  vMin: range.vMin,
                  vMax: range.vMax
              }
    }

    /**
     * Adds placed bounds for a linear-extrusion face whose box comes from its surface range.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} face Face descriptor.
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @internal
     */
    static accumulatePlacedLinearExtrusionFaceBounds(box, face, surface, matrix) {
        const range = PlacedAnalyticBounds.resolveLinearExtrusionFaceUvRange(face, surface)
        if (!range) {
            PlacedBounds.accumulateFaceBoxCorners(box, face, matrix)
            return
        }

        // A linear extrusion uses the same uniform 33-by-33 parameter grid even for a conic profile.
        // The sampled extrema determine the shape box and therefore the relative deflection.
        for (let uIndex = 0; uIndex < PlacedAnalyticBounds.#GENERIC_SURFACE_BOUNDING_SAMPLE_COUNT; uIndex += 1) {
            const u = range.uMin + ((range.uMax - range.uMin) * uIndex) / (PlacedAnalyticBounds.#GENERIC_SURFACE_BOUNDING_SAMPLE_COUNT - 1)
            for (let vIndex = 0; vIndex < PlacedAnalyticBounds.#GENERIC_SURFACE_BOUNDING_SAMPLE_COUNT; vIndex += 1) {
                const v = range.vMin + ((range.vMax - range.vMin) * vIndex) / (PlacedAnalyticBounds.#GENERIC_SURFACE_BOUNDING_SAMPLE_COUNT - 1)
                PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(AnalyticGeometry.evaluateSurface(surface, [u, v]).position, matrix))
            }
        }
    }

    /**
     * Resolves the rectangular surface range the algorithm uses for a closed conic linear extrusion.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Linear-extrusion surface descriptor.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}|null} Surface range or `null`.
     * @internal
     */
    static resolveLinearExtrusionFaceUvRange(face, surface) {
        return resolveAnalyticExtrusionPcurveBounds(face, surface)
    }

    /**
     * Resolves stored-pcurve UV bounds of a B-spline edge projected onto a surface.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Surface descriptor.
     * @returns {{vMin: number, vMax: number, uCoverage: number}|null} Projected range.
     * @internal
     */
    static resolveProjectedBsplineCurveUvRange(edge, curve, surface) {
        const domain = curve.domain?.slice() ?? [0, 0]
        if (!Number.isFinite(domain[0]) || !Number.isFinite(domain[1]) || Math.abs(domain[1] - domain[0]) < 1e-12) {
            return null
        }

        const sampleCount = Math.max(64, Math.min(512, (curve.controlPoints?.length ?? 16) * 8))
        const samples = []
        for (let index = 0; index <= sampleCount; index += 1) {
            const parameter = domain[0] + ((domain[1] - domain[0]) * index) / sampleCount
            samples.push({ parameter, uv: AnalyticGeometry.projectToSurface(surface, CurveGeometry.evaluatePoint(curve, parameter)) })
        }

        for (const point of [edge?.start, edge?.end]) {
            if (Array.isArray(point)) {
                samples.push({ parameter: null, uv: AnalyticGeometry.projectToSurface(surface, point) })
            }
        }

        const usableSamples = samples.filter((sample) => Number.isFinite(sample.uv?.[0]) && Number.isFinite(sample.uv?.[1]))
        if (usableSamples.length === 0) {
            return null
        }

        let vMin = Infinity
        let vMax = -Infinity
        for (const sample of usableSamples) {
            vMin = Math.min(vMin, sample.uv[1])
            vMax = Math.max(vMax, sample.uv[1])
        }

        for (let index = 1; index < samples.length - 1; index += 1) {
            const previous = samples[index - 1]
            const current = samples[index]
            const next = samples[index + 1]
            if (!Number.isFinite(previous.parameter) || !Number.isFinite(current.parameter) || !Number.isFinite(next.parameter)) {
                continue
            }
            if (current.uv[1] <= previous.uv[1] && current.uv[1] <= next.uv[1]) {
                vMin = Math.min(vMin, PlacedAnalyticBounds.#refineProjectedBsplineCurveVExtremum(curve, surface, previous.parameter, next.parameter, false))
            }
            if (current.uv[1] >= previous.uv[1] && current.uv[1] >= next.uv[1]) {
                vMax = Math.max(vMax, PlacedAnalyticBounds.#refineProjectedBsplineCurveVExtremum(curve, surface, previous.parameter, next.parameter, true))
            }
        }

        // Use the cubic pcurve stored at transfer. Its control hull can extend slightly beyond
        // the exact 3D projection and widen the box used for relative deflection.
        const storedPcurve = PcurveApproximation.build(curve, surface, { debugEdgeId: edge?.id })
        const storedPcurveVCoordinates = (storedPcurve?.controlPoints ?? []).map((point) => point?.[1]).filter(Number.isFinite)
        if (storedPcurveVCoordinates.length > 0) {
            vMin = Math.min(...storedPcurveVCoordinates)
            vMax = Math.max(...storedPcurveVCoordinates)
        }

        return {
            vMin,
            vMax,
            uCoverage: PlacedAnalyticBounds.#resolvePeriodicCoverage(usableSamples.map((sample) => sample.uv[0]))
        }
    }

    /**
     * Adds one generated pcurve pole to a ruled analytic face range.
     *
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number, uValues: number[]}} range Mutable UV range.
     * @param {number[]} uv Face-local pcurve pole.
     * @returns {void}
     * @private
     */
    static #accumulateRuledAnalyticUvRangeUv(range, uv) {
        if (!Array.isArray(uv) || !Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) {
            return
        }
        const u = PlacementMath.normalizePositiveAngle(uv[0])
        range.uValues.push(u)
        range.uMin = Math.min(range.uMin, u)
        range.uMax = Math.max(range.uMax, u)
        range.vMin = Math.min(range.vMin, uv[1])
        range.vMax = Math.max(range.vMax, uv[1])
    }

    /**
     * Adds one projected point to a cylindrical or conical UV range.
     *
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number}} range Mutable UV range.
     * @param {object} surface Conical surface descriptor.
     * @param {number[]|undefined|null} point 3D point to project.
     * @returns {void}
     * @private
     */
    static #accumulateRuledAnalyticUvRangePoint(range, surface, point) {
        if (!Array.isArray(point)) {
            return
        }

        const uv = AnalyticGeometry.projectToSurface(surface, point)
        if (!Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) {
            return
        }

        const u = PlacementMath.normalizePositiveAngle(uv[0])
        range.uValues.push(u)
        range.uMin = Math.min(range.uMin, u)
        range.uMax = Math.max(range.uMax, u)
        range.vMin = Math.min(range.vMin, uv[1])
        range.vMax = Math.max(range.vMax, uv[1])
    }

    /**
     * Resolves a point halfway along the basis-curve range retained by a ruled analytic face.
     *
     * Bound the 3D edge over the increasing interval of its basis curve. The same interval used for planar
     * conics keeps the midpoint stable if the circle frame opposes the surface axis or the edge is reversed.
     *
     * @param {object} edge Circular edge descriptor.
     * @param {object} circle Circle descriptor.
     * @returns {number[]} Midpoint on the retained circular arc.
     * @private
     */
    static #resolveRuledAnalyticCircularEdgeMidpoint(edge, circle) {
        const range = PlacedBounds.resolveConicEdgeParameterRange(edge, circle)
        return PlacedBounds.evaluateCircleSupportPoint(circle, (range.start + range.end) * 0.5)
    }

    /**
     * Resolves the shortest contiguous periodic interval containing a set of parameters.
     *
     * @param {number[]} values Periodic parameters in radians.
     * @returns {number[]|null} Increasing interval, possibly ending at `2 * pi`, or `null` when unresolved.
     * @private
     */
    static #resolveMinimalPeriodicParameterRange(values) {
        const parameters = [...new Set((values ?? []).filter(Number.isFinite).map(PlacementMath.normalizePositiveAngle))].sort((a, b) => a - b)
        if (parameters.length < 2) {
            return null
        }

        let largestGap = -Infinity
        let largestGapIndex = -1
        for (let index = 0; index < parameters.length; index += 1) {
            const next = index + 1 < parameters.length ? parameters[index + 1] : parameters[0] + Math.PI * 2
            const gap = next - parameters[index]
            if (gap > largestGap) {
                largestGap = gap
                largestGapIndex = index
            }
        }

        const start = parameters[(largestGapIndex + 1) % parameters.length]
        let end = parameters[largestGapIndex]
        if (end < start) {
            end += Math.PI * 2
        }
        return end - start > 1e-12 ? [start, end] : null
    }

    /**
     * Refines a local projected V extremum on a B-spline curve.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Surface descriptor.
     * @param {number} lower Lower curve parameter.
     * @param {number} upper Upper curve parameter.
     * @param {boolean} maximize Whether to maximize instead of minimize.
     * @returns {number} Refined V value.
     * @private
     */
    static #refineProjectedBsplineCurveVExtremum(curve, surface, lower, upper, maximize) {
        let left = lower
        let right = upper
        for (let iteration = 0; iteration < 36; iteration += 1) {
            const first = left + (right - left) / 3
            const second = right - (right - left) / 3
            const firstValue = AnalyticGeometry.projectToSurface(surface, CurveGeometry.evaluatePoint(curve, first))[1]
            const secondValue = AnalyticGeometry.projectToSurface(surface, CurveGeometry.evaluatePoint(curve, second))[1]
            if ((maximize && firstValue < secondValue) || (!maximize && firstValue > secondValue)) {
                left = first
            } else {
                right = second
            }
        }

        const midpoint = (left + right) / 2
        return AnalyticGeometry.projectToSurface(surface, CurveGeometry.evaluatePoint(curve, midpoint))[1]
    }

    /**
     * Resolves angular coverage of periodic samples.
     *
     * @param {number[]} values Periodic parameter samples.
     * @returns {number} Covered angular span in radians.
     * @private
     */
    static #resolvePeriodicCoverage(values) {
        const fullTurn = Math.PI * 2
        const normalized = values.map((value) => PlacementMath.normalizePositiveAngle(value)).sort((left, right) => left - right)
        if (normalized.length < 2) {
            return 0
        }

        let largestGap = 0
        for (let index = 0; index < normalized.length; index += 1) {
            const next = normalized[(index + 1) % normalized.length] + (index + 1 === normalized.length ? fullTurn : 0)
            largestGap = Math.max(largestGap, next - normalized[index])
        }

        return fullTurn - largestGap
    }
}
