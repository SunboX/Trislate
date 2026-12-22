import { LiftedRuledPcurve } from '../../../brep/pcurves/lifted-ruled-pcurve-projection.mjs'
import { StoredPcurveGeometry } from '../pcurves/stored/geometry.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CylinderEndpointPcurve } from './generated-endpoint-pcurve.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/retained-pcurve-evaluation.mjs'
import { lineDirection2d } from '../pcurves/stored/line-pcurve.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { trimMatchingDomainPcurve } from '../pcurves/matching-domains.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'

/** Builds and exposes stored and composed cylinder pcurves. */
export class CylinderStoredPcurve {
    static #retainedPcurvesByEdge = new WeakMap()

    /**
     * Retains supplied cylindrical pcurves on analytic 3D edges through range healing.
     * Edge projection projects evaluated 3D endpoints onto the lifted supplied curve;
     * Pcurve validation tests their increasing correspondence before curve range alignment segments it.
     * Angular coordinates follow the declared angle unit, including multiple turns.
     * @param {object} edge Topological edge with a supplied owner pcurve.
     * @param {object} surface Source cylindrical frame.
     * @param {object} settings Length, angle and transfer precision.
     * @param {number[]} domain Increasing source 3D curve interval.
     * @returns {object|null} Working line or B-spline pcurve, or unsupported/discarded representation.
     */
    static buildStoredCylinderPcurve(edge, surface, settings, domain) {
        const composed = CylinderStoredPcurve.readComposedPcurve(edge, surface, settings, domain)
        if (composed) {
            return composed
        }
        if (!edge || surface?.type !== 'cylinder' || !edge.pcurve) {
            return null
        }
        let cached = CylinderStoredPcurve.#retainedPcurvesByEdge.get(edge)
        if (!cached) {
            cached = new Map()
            CylinderStoredPcurve.#retainedPcurvesByEdge.set(edge, cached)
        }
        const key = JSON.stringify([
            surface.origin,
            surface.xAxis,
            surface.yAxis,
            surface.zAxis,
            surface.radius,
            settings.lengthUnitScale ?? settings.workingLengthScale,
            settings.computedPlaneAngleUnitScale,
            settings.modelPrecision,
            domain,
            settings.workingCurveDomain
        ])
        if (!cached.has(key)) {
            cached.set(key, CylinderStoredPcurve.#computeStoredCylinderPcurve(edge, surface, settings, domain))
        }
        return cached.get(key)
    }

    /**
     * Reads the stored post-shell assembly curve on this precise physical child, placement and working unit.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `composedCylinderPcurve`, `curve`.
     * @param {unknown[]} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `workingLengthScale`, `lengthUnitScale`.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @returns {unknown} Value produced by the current composed cylinder pcurve.
     */
    static readComposedPcurve(edge, surface, settings, domain) {
        const composed = edge?.composedCylinderPcurve
        if (composed && surface?.type === 'cylinder' && composed.sourceCurve === edge.curve) {
            const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
            // A post-composition 2D curve belongs to this located physical occurrence. A
            // structured clone retains the source-curve alias, while another support,
            // edge interval or unit must use its own transfer.
            if (
                composed.scale === scale &&
                composed.surface.radius === surface.radius &&
                ['origin', 'xAxis', 'yAxis', 'zAxis'].every((key) =>
                    composed.surface[key].every((value, axis) => Object.is(value, surface[key][axis]))
                ) &&
                domain.every((value, index) => Math.abs(value - composed.domain[index]) < 1e-9)
            ) {
                return composed.pcurve
            }
        }
        return null
    }

    /**
     * Resolves both the bounded adaptor and raw 2D curve of an already published physical occurrence.
     * Meshing reads that same attached pcurve for its face polygon and its edge-owned segment refinement pass.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `composedCylinderPcurve`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {{ linearDeflection?: number, angularDeflection?: number }} settings Meshing settings for the current face or occurrence.
     * @param {number[]|null} domain Admissible parameter range for the operation.
     * @returns {unknown} Value produced by the current composed cylinder pcurve evaluation.
     */
    static resolveComposedPcurveEvaluation(edge, surface, settings, domain) {
        if (!domain) {
            return null
        }
        const working = CylinderStoredPcurve.readComposedPcurve(edge, surface, settings, domain)
        if (!working) {
            return null
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const pcurve = CylinderStoredPcurve.exposePcurve(working, scale, domain, edge.composedCylinderPcurve)
        return buildRetainedPcurveEvaluation(pcurve)
    }

    /**
     * Exposes a placed working pcurve in document coordinates while keeping its exact working coefficients for evaluation.
     * @param {object} retained Input retained supplying `origin`, `direction`, `controlPoints`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number[]|null} workingDomain Working domain used by the operation.
     * @param {object} placedOccurrence Input placed occurrence supplying pcurve.
     * @returns {object} Cylinder pcurve.
     */
    static exposePcurve(retained, scale, workingDomain, placedOccurrence) {
        return {
            ...retained,
            // Retain the placement identity only when the curve passed the physical
            // edge, located support, unit and interval checks above.
            ...(placedOccurrence?.pcurve === retained ? { composedCylinderPlacement: placedOccurrence } : {}),
            ...(retained.type === 'line'
                ? {
                      origin: [retained.origin[0], retained.origin[1] / scale, 0],
                      direction: [retained.direction[0], retained.direction[1] / scale, 0]
                  }
                : { controlPoints: retained.controlPoints.map(([u, v]) => [u, v / scale, 0]) }),
            workingUnitPcurve: { ...retained, domain: workingDomain },
            parameterScaleFactor: [1, scale]
        }
    }

    /**
     * Computes the immutable transfer result cached per edge and numeric projection context.
     * @param {object} edge Source edge.
     * @param {object} surface Cylinder support.
     * @param {object} settings Transfer precision and units.
     * @param {number[]} domain Increasing 3D curve interval.
     * @returns {object|null} Retained working pcurve or rejection.
     * @private
     */
    static #computeStoredCylinderPcurve(edge, surface, settings, domain) {
        const raw = StoredPcurveGeometry.describePcurve2d(edge?.pcurve?.curve)
        const source = AnalyticGeometry.describeCurve(edge?.curve)
        if (
            surface?.type !== 'cylinder' ||
            !raw ||
            !['line', 'bspline_curve'].includes(raw.type) ||
            !['line', 'circle'].includes(source?.type)
        ) {
            return null
        }
        const scale = Number(settings.lengthUnitScale ?? settings.workingLengthScale) || 1
        const angleScale = Number(settings.computedPlaneAngleUnitScale ?? edge.pcurve.curve.planeAngleUnitScale) || 1
        /**
         * Computes transform for stored pcurve.
         * @param {[number, number]} uv Working-space pcurve point before conversion to the exposed support parameters.
         * @returns {[number, number, number]} Scaled U and V with a zero third coordinate for the 2D curve evaluator.
         */
        const transform = ([u, v]) => [u * angleScale, v * scale, 0]
        const rawDomain = raw.domain.slice().sort((first, last) => first - last)
        const lineMagnitude = raw.type === 'line' ? Math.sqrt(raw.direction[0] * raw.direction[0] + raw.direction[1] * raw.direction[1]) : 1
        const basisDomain = rawDomain.map((parameter) => parameter * lineMagnitude)
        const curve =
            raw.type === 'bspline_curve'
                ? { ...raw, controlPoints: raw.controlPoints.map(transform) }
                : {
                      type: 'bspline_curve',
                      degree: 1,
                      weights: null,
                      domain: basisDomain,
                      controlPoints: rawDomain.map((parameter) =>
                          transform([raw.origin[0] + parameter * raw.direction[0], raw.origin[1] + parameter * raw.direction[1]])
                      ),
                      knotVector: basisDomain.flatMap((parameter) => [parameter, parameter])
                  }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const workingSource = {
            ...source,
            origin: source.origin.map((value) => value * scale),
            ...(source.type === 'line'
                ? { direction: resolveTransferredLineDirection(source, scale) }
                : { radius: source.radius * scale })
        }
        const workingDomain =
            source.type === 'line' && settings.workingCurveDomain
                ? settings.workingCurveDomain
                : domain.map((parameter) => (source.type === 'line' ? parameter * scale : parameter))
        const targets = workingDomain.map((parameter) => CurveGeometry.evaluatePoint(workingSource, parameter))
        const precision = (Number(settings.modelPrecision) || 1e-7 / scale) * scale
        // 2D trimmed curve construction converts a bounded STEP line to a
        // B-spline before geometry unit conversion runs. Only an untrimmed LINE remains a
        // 2D line, even when both representations evaluate to the same points.
        // A supplied 2D line already parameterized like 3D curve stays a line.
        // Closed-circle endpoints must retain their increasing full-period range
        // instead of projecting both onto the first minimum of the lifted curve.
        if (raw.type === 'line' && edge.pcurve.curve?.name === 'LINE') {
            const direction = lineDirection2d(edge.pcurve.curve)
            if (!direction) {
                return null
            }
            const transformed = [direction[0] * angleScale, direction[1] * scale]
            const magnitude = Math.sqrt(transformed[0] ** 2 + transformed[1] ** 2)
            const line = {
                type: 'line', origin: transform(raw.origin), direction: [...transformed.map((value) => value / magnitude), 0],
                domain: workingDomain
            }
            const tolerance = measureSharedParameterPcurveTolerance(workingSource, workingSurface, line, { domain: workingDomain })
            if (tolerance !== null && tolerance <= Math.min(1, 2 * precision)) {
                return line
            }
        }
        const projections = PcurveCache.resolveRuledPcurveProjections(source, curve, workingSurface, targets, precision, () =>
            LiftedRuledPcurve.projectEndpoints(curve, workingSurface, targets, precision, source)
        )
        if (projections.some((projection) => !projection || projection.distance > precision * precision)) {
            return null
        }
        const limits = projections.map((projection) => projection.parameter).sort((first, last) => first - last)
        if (limits[1] - limits[0] < 1e-9) {
            return null
        }
        const ends = limits.map((parameter) => BsplineCurve.evaluatePoint(curve, parameter))
        // Pcurve validation's unrestricted periodic surface-span gate.
        if (Math.abs(ends[1][0] - ends[0][0]) / 8 > (Math.PI * 2) / 6) {
            return null
        }
        if (
            limits.some((parameter, index) => {
                const point = LiftedRuledPcurve.evaluateSurfaceCurve(curve, workingSurface, parameter, 0).point
                const delta = point.map((value, axis) => value - targets[index][axis])
                return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > precision
            })
        ) {
            return null
        }
        const sourceResolution =
            source.type === 'line' ? 1e-7 : workingSource.radius > 0.5e-7 ? 2 * Math.asin(1e-7 / (2 * workingSource.radius)) : Math.PI * 2
        const matchingDomainTolerance = Math.max(sourceResolution, 1e-9)
        const retained = trimMatchingDomainPcurve(curve, limits, workingDomain, matchingDomainTolerance)
        // Pcurve validation tests the temporary edge's shared parameterization deviation after edge range alignment.
        // Endpoints alone can accept an extra periodic turn; the projector then regenerates the
        // pcurve and keeps the representation with the smaller measured deviation.
        const tolerance = measureSharedParameterPcurveTolerance(workingSource, workingSurface, retained, { domain: workingDomain })
        if (tolerance > Math.min(1, 2 * precision)) {
            const generated = CylinderEndpointPcurve.buildOrderedPcurve(workingSource, workingSurface, workingDomain, {
                lengthUnitScale: 1,
                modelPrecision: precision,
                workingCurveDomain: workingDomain
            })
            const generatedTolerance =
                generated &&
                measureSharedParameterPcurveTolerance(workingSource, workingSurface, generated, {
                    domain: workingDomain
                })
            if (generatedTolerance !== null && generatedTolerance < tolerance) {
                return null
            }
        }
        return retained
    }
}
