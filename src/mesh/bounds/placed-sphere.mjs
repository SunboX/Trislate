import { SphericalFaceBounds } from '../sampler/geometry/bounds/spherical-face-bounds.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { PlacedAnalyticBounds } from './placed-analytic.mjs'
import { CurveGeometry } from '../../brep/surfaces/analytic/vector-utils.mjs'
import { PlacedBounds, PlacementMath } from '../placement/placement-utils.mjs'

/** Accumulates placed spherical bounds and evaluates retained surface extrema. */
export class PlacedSphereBounds {
    /**
     * Adds placed extrema for a single-circle spherical cap.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} face Face descriptor.
     * @param {{origin: number[], radius: number}} surface Spherical surface descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @param {number} [restrictionTolerance=0] Shape tolerance used to decide near-pole range wrapping.
     * @param {object} [options={}] Complete transferred incidence for a placed physical trim.
     * @returns {void}
     * @internal
     */
    static accumulatePlacedSphereFaceSupportPoints(box, face, surface, matrix, restrictionTolerance = 0, options = {}) {
        if (PlacedSphereBounds.isFullSphericalVertexLoopFace(face, surface)) {
            PlacedSphereBounds.#accumulatePlacedFullSphereBounds(box, surface, matrix)
            return
        }

        const storedRange = SphericalFaceBounds.resolveFacePcurveRange(face, surface, options)
        if (storedRange) {
            const support = SphericalFaceBounds.resolveSphericalRangeBoundingBox(surface, storedRange, matrix)
            PlacedBounds.accumulateBoundsPoint(box, support.min)
            PlacedBounds.accumulateBoundsPoint(box, support.max)
            return
        }

        const range = PlacedSphereBounds.resolveClosedBsplineSphereFaceUvRange(face, surface)
        if (range) {
            PlacedSphereBounds.#accumulatePlacedSphericalRangeBounds(box, surface, range, matrix)
            return
        }

        const edge = PlacedSphereBounds.resolveSingleFullCircleSphereCapEdge(face, surface)
        if (!edge) {
            const genericRange = PlacedSphereBounds.resolveSphereFaceUvRange(face, surface)
            if (genericRange) {
                PlacedSphereBounds.#accumulatePlacedSphericalRangeBounds(box, surface, genericRange, matrix)
                return
            }

            PlacedBounds.accumulateFaceBoxCorners(box, face, matrix)
            return
        }

        const circle = AnalyticGeometry.describeCurve(edge.curve)
        const capDirection = PlacedSphereBounds.#resolveSphericalCapDirection(face, edge, circle)
        const capAngle = PlacedSphereBounds.#resolveSphericalCapAngle(surface, circle, capDirection)
        const capCos = Math.cos(capAngle)
        const placedCenter = AffineTransform.point(surface.origin, matrix)

        PlacedBounds.accumulateCircleSupportPoints(box, circle, matrix)
        PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(PlacedSphereBounds.#resolveSpherePoint(surface, capDirection), matrix))

        for (let axis = 0; axis < 3; axis += 1) {
            const row = [matrix[axis]?.[0] ?? 0, matrix[axis]?.[1] ?? 0, matrix[axis]?.[2] ?? 0]
            const rowLength = PlacementMath.vectorLength(row)
            if (rowLength <= 1e-12) {
                continue
            }

            const maximumDirection = row.map((value) => value / rowLength)
            const minimumDirection = maximumDirection.map((value) => -value)
            if (PlacementMath.dotVectors(maximumDirection, capDirection) >= capCos - 1e-12) {
                const maximumPoint = placedCenter.slice()
                maximumPoint[axis] += surface.radius * rowLength
                PlacedBounds.accumulateBoundsPoint(box, maximumPoint)
            }
            if (PlacementMath.dotVectors(minimumDirection, capDirection) >= capCos - 1e-12) {
                const minimumPoint = placedCenter.slice()
                minimumPoint[axis] -= surface.radius * rowLength
                PlacedBounds.accumulateBoundsPoint(box, minimumPoint)
            }
        }

        if (PlacedSphereBounds.#shouldAccumulateSphericalCapProjectedRange(surface, capDirection, capCos, restrictionTolerance)) {
            const projectedRange = PlacedSphereBounds.resolveSphereFaceUvRange(face, surface)
            if (projectedRange) {
                PlacedSphereBounds.#accumulatePlacedSphericalRangeBounds(box, surface, projectedRange, matrix)
            }
        }
    }

    /**
     * Resolves a full-U spherical range from a closed B-spline trim that winds around the sphere.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}|null} UV range or `null`.
     * @internal
     */
    static resolveClosedBsplineSphereFaceUvRange(face, surface) {
        if (surface?.type !== 'sphere' || (face?.bounds?.length ?? 0) !== 1) {
            return null
        }

        const edges = face.bounds[0]?.edges ?? []
        if (edges.length !== 1 || edges[0]?.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' || !PlacementMath.pointsAlmostEqual(edges[0].start, edges[0].end)) {
            return null
        }

        const curve = AnalyticGeometry.describeCurve(edges[0].curve)
        if (curve?.type !== 'bspline_curve') {
            return null
        }

        const projectedRange = PlacedAnalyticBounds.resolveProjectedBsplineCurveUvRange(edges[0], curve, surface)
        if (!projectedRange || projectedRange.uCoverage < Math.PI * 2 - 0.25) {
            return null
        }

        return {
            uMin: -Math.PI,
            uMax: Math.PI,
            vMin: projectedRange.vMin,
            vMax: projectedRange.vMax
        }
    }

    /**
     * Resolves a finite spherical UV range from projected trim geometry.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}|null} UV range or `null`.
     * @internal
     */
    static resolveSphereFaceUvRange(face, surface) {
        if (surface?.type !== 'sphere') {
            return null
        }
        const storedRange = SphericalFaceBounds.resolveFacePcurveRange(face, surface)
        if (storedRange) {
            return storedRange
        }

        const range = {
            uMin: Infinity,
            uMax: -Infinity,
            vMin: Infinity,
            vMax: -Infinity
        }
        let fullPeriod = false

        for (const bound of face?.bounds ?? []) {
            if (bound?.loopType === 'vertex' && Array.isArray(bound.vertex)) {
                PlacedSphereBounds.#accumulateSphereUvRangePoint(range, surface, bound.vertex)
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

                if (curve?.type === 'circle' || curve?.type === 'ellipse') {
                    const curveRange = PlacedBounds.resolveConicEdgeParameterRange(edge, curve)
                    const candidates = [curveRange.start, curveRange.end]
                    PlacementMath.addPeriodicCandidatesInRange(candidates, 0, curveRange.start, curveRange.end)
                    PlacementMath.addPeriodicCandidatesInRange(candidates, Math.PI / 2, curveRange.start, curveRange.end)
                    PlacementMath.addPeriodicCandidatesInRange(candidates, Math.PI, curveRange.start, curveRange.end)
                    PlacementMath.addPeriodicCandidatesInRange(candidates, (Math.PI * 3) / 2, curveRange.start, curveRange.end)
                    for (const parameter of candidates) {
                        PlacedSphereBounds.#accumulateSphereUvRangePoint(range, surface, CurveGeometry.evaluatePoint(curve, parameter))
                    }
                    continue
                }

                for (const point of [edge?.start, edge?.end, ...(curve?.controlPoints ?? [])]) {
                    PlacedSphereBounds.#accumulateSphereUvRangePoint(range, surface, point)
                }
            }
        }

        if (!Number.isFinite(range.vMin) || !Number.isFinite(range.vMax)) {
            return null
        }

        const missingSeamPoleV = PlacedSphereBounds.#resolveSphericalMissingSeamPoleV(face, surface)
        if (Number.isFinite(missingSeamPoleV)) {
            return {
                uMin: 0,
                uMax: Math.PI * 2,
                vMin: Math.min(range.vMin, missingSeamPoleV),
                vMax: Math.max(range.vMax, missingSeamPoleV)
            }
        }

        if (fullPeriod) {
            return {
                uMin: -Math.PI,
                uMax: Math.PI,
                vMin: range.vMin,
                vMax: range.vMax
            }
        }

        return Number.isFinite(range.uMin) && Number.isFinite(range.uMax) && range.uMax > range.uMin ? range : null
    }

    /**
     * Reports whether one sphere face is an untrimmed vertex-loop shell.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @returns {boolean} Whether the face covers the complete spherical domain.
     * @internal
     */
    static isFullSphericalVertexLoopFace(face, surface) {
        const bounds = face?.bounds ?? []
        return (
            surface?.type === 'sphere' &&
            (face?.computedNaturalBoundary === true ||
                (bounds.length > 0 && bounds.every((bound) => bound?.loopType === 'vertex' && (bound?.edges?.length ?? 0) === 0)))
        )
    }

    /**
     * Resolves the single full circular edge of a spherical cap.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @returns {object|null} Circular cap edge.
     * @internal
     */
    static resolveSingleFullCircleSphereCapEdge(face, surface) {
        if (surface?.type !== 'sphere' || (face?.bounds?.length ?? 0) !== 1) {
            return null
        }

        const edges = face.bounds[0]?.edges ?? []
        if (edges.length !== 1 || edges[0]?.curveType !== 'CIRCLE' || !PlacementMath.pointsAlmostEqual(edges[0].start, edges[0].end)) {
            return null
        }

        const circle = AnalyticGeometry.describeCurve(edges[0].curve)
        if (circle?.type !== 'circle' || circle.radius <= 0 || circle.radius >= surface.radius * (1 - 1e-7)) {
            return null
        }

        return edges[0]
    }

    /**
     * Reports whether sphere range restriction wraps around a parameter pole for this cap.
     *
     * The restricted sphere adaptor can add full-U rectangular range extrema when a cap contains a
     * surface pole. Near-tangent pole hits stay governed by the tight cap and shape tolerance, so require
     * the pole to be inside by more than the same tolerance that enlarges the support box.
     *
     * @param {{zAxis: number[], radius: number}} surface Spherical surface descriptor.
     * @param {number[]} capDirection Unit direction from the sphere center toward the cap pole.
     * @param {number} capCos Cosine of the cap angular radius.
     * @param {number} restrictionTolerance Shape tolerance for this support scope.
     * @returns {boolean} Whether projected full-U range extrema should be accumulated.
     * @private
     */
    static #shouldAccumulateSphericalCapProjectedRange(surface, capDirection, capCos, restrictionTolerance) {
        const radius = Math.max(Number(surface?.radius) || 0, 1e-12)
        const tolerance = Math.max(Number(restrictionTolerance) || 0, 0)
        for (const poleDirection of [surface.zAxis, surface.zAxis.map((value) => -value)]) {
            const poleMargin = (PlacementMath.dotVectors(poleDirection, capDirection) - capCos) * radius
            if (poleMargin > tolerance + 1e-12) {
                return true
            }
        }

        return false
    }

    /**
     * Adds exact placed bounds for an untrimmed sphere.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} surface Spherical surface descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @private
     */
    static #accumulatePlacedFullSphereBounds(box, surface, matrix) {
        const center = AffineTransform.point(surface.origin, matrix)
        for (let axis = 0; axis < 3; axis += 1) {
            const row = [matrix[axis]?.[0] ?? 0, matrix[axis]?.[1] ?? 0, matrix[axis]?.[2] ?? 0]
            const radius =
                surface.radius * Math.hypot(PlacementMath.dotVectors(row, surface.xAxis), PlacementMath.dotVectors(row, surface.yAxis), PlacementMath.dotVectors(row, surface.zAxis))
            box.min[axis] = Math.min(box.min[axis], center[axis] - radius)
            box.max[axis] = Math.max(box.max[axis], center[axis] + radius)
        }
    }

    /**
     * Adds exact placed bounds for a rectangular spherical parameter range.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} surface Spherical surface descriptor.
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number}} range Spherical UV range.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @private
     */
    static #accumulatePlacedSphericalRangeBounds(box, surface, range, matrix) {
        const uCandidates = [range.uMin, range.uMax]

        for (let axis = 0; axis < 3; axis += 1) {
            const row = [matrix[axis]?.[0] ?? 0, matrix[axis]?.[1] ?? 0, matrix[axis]?.[2] ?? 0]
            const xCoefficient = PlacementMath.dotVectors(row, surface.xAxis)
            const yCoefficient = PlacementMath.dotVectors(row, surface.yAxis)
            const uPhase = Math.atan2(yCoefficient, xCoefficient)
            PlacementMath.addPeriodicCandidatesInRange(uCandidates, uPhase, range.uMin, range.uMax)
            PlacementMath.addPeriodicCandidatesInRange(uCandidates, uPhase + Math.PI, range.uMin, range.uMax)
        }

        for (let axis = 0; axis < 3; axis += 1) {
            const row = [matrix[axis]?.[0] ?? 0, matrix[axis]?.[1] ?? 0, matrix[axis]?.[2] ?? 0]
            const xCoefficient = PlacementMath.dotVectors(row, surface.xAxis)
            const yCoefficient = PlacementMath.dotVectors(row, surface.yAxis)
            const zCoefficient = PlacementMath.dotVectors(row, surface.zAxis)
            for (const u of uCandidates) {
                const vCandidates = [range.vMin, range.vMax]
                const radialCoefficient = xCoefficient * Math.cos(u) + yCoefficient * Math.sin(u)
                const vPhase = Math.atan2(zCoefficient, radialCoefficient)
                PlacementMath.addCandidateInRange(vCandidates, vPhase, range.vMin, range.vMax)
                PlacementMath.addCandidateInRange(vCandidates, vPhase + Math.PI, range.vMin, range.vMax)
                for (const v of vCandidates) {
                    PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(AnalyticGeometry.evaluateSurface(surface, [u, v]).position, matrix))
                }
            }
        }
    }

    /**
     * Resolves the spherical pole inserted by missing seam repair for an open periodic wire.
     *
     * Sum the U displacements of the projected edges in traversal order. A total of one period
     * leaves the wire open in parameter space even when it closes in 3D. The sign selects the pole
     * at which to insert a degenerate edge and join both sides of the repaired seam.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @returns {number} Inserted pole V coordinate, or `NaN` when no missing seam is detected.
     * @private
     */
    static #resolveSphericalMissingSeamPoleV(face, surface) {
        if (
            surface?.type !== 'sphere' ||
            PlacedSphereBounds.resolveSingleFullCircleSphereCapEdge(face, surface) ||
            PlacedSphereBounds.resolveClosedBsplineSphereFaceUvRange(face, surface)
        ) {
            return Number.NaN
        }

        const period = Math.PI * 2
        for (const bound of face?.bounds ?? []) {
            const edges = bound?.edges ?? []
            if (edges.length === 0) {
                continue
            }

            let displacement = 0
            let complete = true
            for (const edge of edges) {
                const edgeDisplacement = PlacedSphereBounds.#resolveSphericalEdgePcurveUDisplacement(edge, surface)
                if (!Number.isFinite(edgeDisplacement)) {
                    complete = false
                    break
                }
                displacement += edgeDisplacement
            }

            if (complete && Math.abs(Math.abs(displacement) - period) < period * 0.1) {
                return Math.sign(displacement) * (Math.PI / 2)
            }
        }

        return Number.NaN
    }

    /**
     * Applies one oriented edge's continuous U displacement on a spherical support surface.
     *
     * Sample the basis curve in traversal order, then unwrap adjacent U coordinates
     * to recover the winding of the 3D curve on the sphere.
     *
     * @param {object} edge Oriented face edge descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @returns {number} Continuous pcurve U displacement, or `NaN` for an unsupported curve.
     * @private
     */
    static #resolveSphericalEdgePcurveUDisplacement(edge, surface) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (!curve) {
            return Number.NaN
        }

        const parameterRange = PlacedSphereBounds.#resolveSphericalEdgeTraversalParameterRange(edge, curve)
        if (!parameterRange) {
            return Number.NaN
        }

        const sampleCount = 33
        let firstU = Number.NaN
        let previousU = Number.NaN
        let unwrappedU = Number.NaN
        for (let index = 0; index < sampleCount; index += 1) {
            const ratio = index / (sampleCount - 1)
            const parameter = parameterRange[0] + (parameterRange[1] - parameterRange[0]) * ratio
            const point = CurveGeometry.evaluatePoint(curve, parameter)
            const projectedU = AnalyticGeometry.projectToSurface(surface, point)?.[0]
            if (!Number.isFinite(projectedU)) {
                return Number.NaN
            }

            if (index === 0) {
                firstU = projectedU
                previousU = projectedU
                unwrappedU = projectedU
                continue
            }

            let delta = projectedU - previousU
            while (delta > Math.PI) {
                delta -= Math.PI * 2
            }
            while (delta < -Math.PI) {
                delta += Math.PI * 2
            }
            unwrappedU += delta
            previousU = projectedU
        }

        return unwrappedU - firstU
    }

    /**
     * Resolves a curve parameter interval in the order that its edge occurrence traverses it.
     *
     * @param {object} edge Oriented edge descriptor.
     * @param {object} curve Analytic curve descriptor.
     * @returns {number[]|null} Start and end parameters in traversal order.
     * @private
     */
    static #resolveSphericalEdgeTraversalParameterRange(edge, curve) {
        if (curve?.type === 'circle' || curve?.type === 'ellipse') {
            const range = PlacedBounds.resolveConicEdgeParameterRange(edge, curve)
            return edge?.curveMatchesEdgeOrientation === false ? [range.end, range.start] : [range.start, range.end]
        }

        const domain = CurveGeometry.domain(curve)
        if (!Array.isArray(domain) || !Number.isFinite(domain[0]) || !Number.isFinite(domain[1]) || domain[0] === domain[1]) {
            return null
        }
        return edge?.curveMatchesEdgeOrientation === false ? [domain[1], domain[0]] : domain
    }

    /**
     * Adds one projected point to a sphere UV range.
     *
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number}} range Mutable UV range.
     * @param {object} surface Spherical surface descriptor.
     * @param {number[]|undefined|null} point 3D point to project.
     * @returns {void}
     * @private
     */
    static #accumulateSphereUvRangePoint(range, surface, point) {
        if (!Array.isArray(point)) {
            return
        }

        const uv = AnalyticGeometry.projectToSurface(surface, point)
        if (!Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) {
            return
        }

        range.uMin = Math.min(range.uMin, uv[0])
        range.uMax = Math.max(range.uMax, uv[0])
        range.vMin = Math.min(range.vMin, uv[1])
        range.vMax = Math.max(range.vMax, uv[1])
    }

    /**
     * Selects the cap pole side from face and edge senses.
     *
     * @param {object} face Spherical cap face.
     * @param {object} edge Circular cap edge.
     * @param {{zAxis: number[]}} circle Circle descriptor.
     * @returns {number[]} Unit vector from sphere center toward the cap pole.
     * @private
     */
    static #resolveSphericalCapDirection(face, edge, circle) {
        const sameFaceSense = face?.sameSense !== false
        const sameEdgeSense = edge?.sameSense !== false
        return sameFaceSense === sameEdgeSense ? circle.zAxis.slice() : circle.zAxis.map((value) => -value)
    }

    /**
     * Resolves the angular radius of a spherical cap.
     *
     * @param {{origin: number[], radius: number}} surface Spherical surface descriptor.
     * @param {{origin: number[]}} circle Boundary circle descriptor.
     * @param {number[]} capDirection Cap pole direction.
     * @returns {number} Cap angle in radians.
     * @private
     */
    static #resolveSphericalCapAngle(surface, circle, capDirection) {
        const centerDelta = PlacementMath.subtractVectors(circle.origin, surface.origin)
        const planeOffset = PlacementMath.dotVectors(centerDelta, capDirection)
        return Math.acos(PlacementMath.clamp(planeOffset / Math.max(surface.radius, 1e-9), -1, 1))
    }

    /**
     * Evaluates a point on the sphere from a unit direction.
     *
     * @param {{origin: number[], radius: number}} surface Spherical surface descriptor.
     * @param {number[]} direction Unit direction.
     * @returns {number[]} Point on the sphere.
     * @private
     */
    static #resolveSpherePoint(surface, direction) {
        return surface.origin.map((value, axis) => value + surface.radius * direction[axis])
    }
}
