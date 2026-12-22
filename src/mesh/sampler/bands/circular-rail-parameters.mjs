import { InverseTrigonometry } from '../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { AnalyticCurveTessellation } from '../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'

/** Resolves circular edge ranges, rail sampling budgets, and related arc calculations. */
export class CircularRailSampling {
    /**
     * Estimates the angular span of a trimmed circular edge.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @returns {number} Arc angle in radians.
     * @internal
     */
    static estimateArcAngle(edge, circle) {
        return Math.abs(CircularRailSampling.resolveEdgeSweep(edge, circle))
    }

    /**
     * Detects a circular edge whose endpoints are diametrically opposite on the circle.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @returns {boolean} `true` when the edge spans a half circle.
     * @internal
     */
    static isDiametricArc(edge, circle) {
        if (!edge?.start || !edge?.end || !circle) {
            return false
        }

        const startAngle = AnalyticGeometry.pointAngleOnCircle(circle, edge.start)
        const endAngle = AnalyticGeometry.pointAngleOnCircle(circle, edge.end)
        return Math.abs(Math.abs(CircularRailSampling.normalizeSweep(startAngle, endAngle)) - Math.PI) < 1e-6
    }

    /**
     * Resolves the curve-level segment count for one circular edge.
     *
     * Meshing halves the edge linear and angular deflection before discretizing pcurves. Analytic
     * circle edges then retain uniformly spaced parameters under that precise curve-level budget.
     *
     * @param {number} radius Circle radius.
     * @param {number} arcAngle Angular span in radians.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number} Curve-level segment count.
     * @internal
     */
    static resolveCurveLevelCircleSegmentCount(radius, arcAngle, settings) {
        const preciseScale = EdgeSamplingSettings.usesPreciseCurveMeshingSettings(settings) ? 1 : 0.5
        const coordinateScale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        const placementScale = settings?.triangulationWorkingLocation?.uniformScale
        const located = Number.isFinite(placementScale)
        // Placed circle extraction transforms the transferred circle. Preserve the two radius
        // multiplications and use the length budget in the same working coordinate system.
        const workingUnitsPerCoordinate = located ? 1 : coordinateScale
        const hasWorkingDeflection =
            Number.isFinite(Number(settings?.workingLinearDeflection)) &&
            Number(settings?.workingDeflectionSource) === Number(settings?.linearDeflection)
        const linearDeflection = hasWorkingDeflection
            ? Number(settings.workingLinearDeflection) / workingUnitsPerCoordinate
            : (Number(settings?.linearDeflection) || 0) * (located ? coordinateScale : 1)
        const curveLinearDeflection = Math.max(linearDeflection * preciseScale, 1e-7 / workingUnitsPerCoordinate)
        const curveAngularDeflection = Math.max((Number(settings?.angularDeflection) || 0) * preciseScale, 1e-12)
        // resolveArcAngularStep reads exactly the six fields below. A private import's settings are plain
        // data records, so their own enumerable values equal those of a complete copy of the record.
        const curveSettings = StepMeshingScope.hasUnobservedMeshingInput()
            ? {
                  lengthUnitScale: CircularRailSampling.#ownSetting(settings, 'lengthUnitScale'),
                  workingLinearDeflection: CircularRailSampling.#ownSetting(settings, 'workingLinearDeflection'),
                  workingDeflectionSource: CircularRailSampling.#ownSetting(settings, 'workingDeflectionSource'),
                  minimumCurveLength: CircularRailSampling.#ownSetting(settings, 'minimumCurveLength'),
                  linearDeflection: curveLinearDeflection,
                  angularDeflection: curveAngularDeflection
              }
            : { ...settings, linearDeflection: curveLinearDeflection, angularDeflection: curveAngularDeflection }
        if (located) {
            radius = radius * coordinateScale * Math.abs(placementScale)
            curveSettings.lengthUnitScale = 1
            // The precise edge budget above is already in working units.
            curveSettings.workingDeflectionSource = undefined
            curveSettings.minimumCurveLength =
                Number.isFinite(Number(settings.workingMinimumCurveLength)) &&
                Number(settings.workingMinimumCurveLengthSource) === Number(settings.minimumCurveLength)
                    ? Number(settings.workingMinimumCurveLength)
                    : (Number(settings.minimumCurveLength) || 0) * coordinateScale
        }
        const angularStep = Math.max(CircularRailSampling.resolveArcAngularStep(radius, curveSettings), 1e-12)
        // Circular arc sampling caps the walk before enforcing its minimum point count.
        return Math.max(Math.min(Math.ceil(Math.abs(arcAngle) / angularStep), 1e6), 3)
    }

    /**
     * Reads one field as an object spread of the settings would copy it: an own enumerable value, else undefined.
     * @param {object|null|undefined} settings Meshing settings record.
     * @param {string} key Field name.
     * @returns {unknown} Copied value, or undefined for an absent, inherited or non-enumerable field.
     */
    static #ownSetting(settings, key) {
        return settings !== null && settings !== undefined && Object.prototype.propertyIsEnumerable.call(settings, key)
            ? settings[key]
            : undefined
    }

    /**
     * Resolves the signed sweep of a trimmed circular edge.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {object|null} [surface=null] Hosting surface descriptor when available.
     * @returns {number} Signed sweep in radians.
     * @internal
     */
    static resolveEdgeSweep(edge, circle, surface = null) {
        const startAngle = AnalyticGeometry.pointAngleOnCircle(circle, edge.start)
        const endAngle = AnalyticGeometry.pointAngleOnCircle(circle, edge.end)
        let sweep = CircularRailSampling.normalizeSweep(startAngle, endAngle)
        if (surface?.type === 'bspline_surface' && CircularRailSampling.isDiametricArc(edge, circle)) {
            return CircularRailSampling.#resolveSurfaceFittedDiametricSweep(edge, circle, surface, sweep)
        }
        if (surface?.zAxis && circle?.zAxis && Vector3.dot(circle.zAxis, surface.zAxis) < 0) {
            sweep = -sweep
        }
        return sweep
    }

    /**
     * Resolves the stored periodic start parameter and signed sweep for a circular edge.
     *
     * STEP vertex coordinates may lie slightly off their analytic curve. The projector maps them through
     * analytic point-to-curve distance extrema, whose fixed linear tolerance is converted to an angular tolerance by
     * dividing by the circle radius before the periodic parameter is adjusted.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {{lengthUnitScale?: number}|null} [settings=null] Working-unit settings.
     * @returns {{startParameter: number, endParameter: number, sweep: number}} Oriented periodic parameter range.
     */
    static resolveTransferredEdgeRange(edge, circle, settings = null) {
        const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        if (retainedRange) {
            return { startParameter: retainedRange[0], endParameter: retainedRange[1], sweep: retainedRange[1] - retainedRange[0] }
        }
        // Use the same endpoint projection and period
        // adjustment with retained pcurve construction. Reprojecting with extrema
        // alone loses seam angles when curve projection must take its analytic fallback.
        const range = resolvePeriodicAnalyticEdgeDomain(
            edge,
            circle.type === 'circle' ? circle : { ...circle, type: 'circle' },
            settings
        )
        if (!range) {
            return { startParameter: 0, endParameter: 0, sweep: 0 }
        }
        const [startParameter, endParameter] = edge?.curveMatchesEdgeOrientation === false ? range.toReversed() : range
        return { startParameter, endParameter, sweep: endParameter - startParameter }
    }

    /**
     * Chooses the diametric half-circle sweep that best fits the hosting B-spline surface.
     *
     * Mirrored B-spline patches can share a circular edge whose endpoints lie on a diameter. The
     * shortest-angle rule alone cannot distinguish the positive and negative half-circles, so select the
     * candidate whose intermediate points stay closest to the owning surface.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {number} primarySweep Default signed half-circle sweep.
     * @returns {number} Signed sweep in radians.
     * @private
     */
    static #resolveSurfaceFittedDiametricSweep(edge, circle, surface, primarySweep) {
        const candidateSweeps = [primarySweep, -primarySweep]
        let bestSweep = candidateSweeps[0]
        let bestScore = Infinity

        for (const candidateSweep of candidateSweeps) {
            const samples = AnalyticCurveTessellation.sampleCircleWithCount(circle, edge.start, 8, false, edge.end, candidateSweep)
            let score = 0
            for (let sampleIndex = 1; sampleIndex + 1 < samples.length; sampleIndex += 1) {
                const point = samples[sampleIndex]
                const uv = AnalyticGeometry.projectToSurface(surface, point)
                score += CircularRailSampling.pointDistance(point, AnalyticGeometry.evaluateSurface(surface, uv).position)
            }

            if (score + 1e-9 < bestScore) {
                bestScore = score
                bestSweep = candidateSweep
            }
        }

        return bestSweep
    }

    /**
     * Normalizes an angular sweep into the shortest signed interval.
     *
     * @param {number} startAngle Start angle in radians.
     * @param {number} endAngle End angle in radians.
     * @returns {number} Signed angular sweep.
     * @internal
     */
    static normalizeSweep(startAngle, endAngle) {
        let sweep = endAngle - startAngle
        if (Math.abs(Math.abs(sweep) - Math.PI) <= 1e-9) {
            return Math.PI
        }
        while (sweep <= -Math.PI) {
            sweep += Math.PI * 2
        }
        while (sweep > Math.PI) {
            sweep -= Math.PI * 2
        }
        return sweep
    }

    /**
     * Computes the Euclidean distance between two 3D points.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Point distance.
     * @internal
     */
    static pointDistance(first, second) {
        return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2])
    }

    /**
     * Computes the Euclidean length of one 3D vector.
     *
     * @param {number[]} vector 3D vector.
     * @returns {number} Vector length.
     * @internal
     */
    static vectorLength(vector) {
        return Math.hypot(vector[0], vector[1], vector[2])
    }

    /**
     * Normalizes one 3D vector.
     *
     * @param {number[]} vector 3D vector.
     * @returns {number[]} Unit-length vector or zero vector.
     * @internal
     */
    static normalizeVector(vector) {
        const length = CircularRailSampling.vectorLength(vector)
        if (length < 1e-9) {
            return [0, 0, 0]
        }

        return [vector[0] / length, vector[1] / length, vector[2] / length]
    }

    /**
     * Resolves the segment count required for a circular span under the requested deflection limits.
     *
     * @param {number} radius Circle radius.
     * @param {number} arcAngle Angular span in radians.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number} Segment count.
     * @internal
     */
    static resolveCircleSegmentCount(radius, arcAngle, settings) {
        return CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, arcAngle, settings)
    }

    /**
     * Implements the arc-angle step estimate for curved parametric ranges.
     *
     * @param {number} radius Circle radius.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number} Angular step in radians.
     * @internal
     */
    static resolveArcAngularStep(radius, settings) {
        const safeRadius = Math.max(radius, 0)
        const coincidenceTolerance = 1e-7 / Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        // Shape triangulation derives this budget from the transferred shape's 3D bounding box.
        // The source-coordinate box can have another extent; preserve the working
        // scalar while its source marker still identifies the active request.
        const linearDeflection =
            Number.isFinite(Number(settings?.workingLinearDeflection)) &&
            Number(settings?.workingDeflectionSource) === Number(settings?.linearDeflection)
                ? Number(settings.workingLinearDeflection) / Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
                : settings.linearDeflection
        let step = 0
        if (safeRadius > coincidenceTolerance) {
            step = Math.max(1 - linearDeflection / safeRadius, 0)
        }
        // Tangential deflection sampling uses the libm acos implementation.
        // A browser-dependent ulp here can change downstream Delaunay connectivity.
        step = 2 * InverseTrigonometry.acos(step)
        const minLength = Math.max(Number(settings?.minimumCurveLength) || 0, 0)
        const minSizeAngle = safeRadius > coincidenceTolerance && minLength > coincidenceTolerance ? Math.min(minLength / safeRadius, Math.PI * 0.5) : 0
        return Math.max(Math.min(step, settings.angularDeflection), minSizeAngle, 0)
    }
}
