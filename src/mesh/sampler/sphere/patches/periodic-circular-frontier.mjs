import { PeriodicReplacementRange } from '../../periodic/replacement-range.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CylinderSplineCuts } from '../../cylinder/periodic-spline-cuts.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { SphericalCircleProjection } from './boundaries/projected-circle-pcurves.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../../sampling/edge-endpoint-deflection.mjs'
import { NumericOrder } from '../../../../runtime/numeric-order.mjs'

const PERIOD = Math.PI * 2

/**
 * Copies and tessellates shell assembly's circular edge intervals at a periodic cut.
 * The stored pcurve basis survives trimming; its coefficients move by a whole
 * period, and each replacement edge receives an independent circular polygon.
 * @param {object[]} samples Original oriented circular polygon.
 * @param {object} circle Source circle descriptor.
 * @param {object} surface Spherical support.
 * @param {number} seam shell assembly's lower U grid coordinate.
 * @param {object} settings Transfer and deflection settings.
 * @param {object|null} [later=null] Subsequent shell-owner replacements.
 * @returns {{samples: object[], reversed: boolean}[]} Stored replacement polygons in traversal order.
 */
export function splitPeriodicSphericalCircle(samples, circle, surface, seam, settings, later = null) {
    const physical = resolveSphericalCircleIntervals(samples, seam, surface, settings, later)
    const { reversed } = physical
    const scale = Number(settings.lengthUnitScale) || 1
    const workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
    return physical.pieces.map(({ sourceDomain: [sourceFirst, sourceLast], domain: [first, last], pcurve, vertices, shift, wasCut }) => {
        if (!wasCut && shift === 0) {
            // An uncut edge keeps its original polygon and adaptor history.
            return { reversed, samples: reversed ? samples.toReversed() : samples }
        }
        const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve)
        const stored = evaluator.surfacePcurve
        /**
         * Evaluates local position evaluation at actual trim boundaries and the cache inside.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Evaluated [u, v] coordinates on the owning support.
         */
        const evaluateUv = (parameter) =>
            stored.type === 'line' ? evaluator(parameter) : BsplineCurve.evaluateAdaptorPoint(stored, parameter, [first, last]).slice(0, 2)
        let parameters
        if (!wasCut) {
            parameters = NumericOrder.ascending(samples.map((sample) => sample.parameter))
        } else {
            // Wire splitting along a line creates independent topological edges, each with its own endpoint deflection.
            const [start, end] = vertices
            const childSettings = resolveEdgeEndpointDeflectionSettings({ start, end }, circle, settings, [first, last])
            const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, last - first, childSettings)
            const step = (last - first) / count
            parameters = []
            for (let index = 0, parameter = first; index < count; index += 1, parameter += step) {
                parameters.push(parameter)
            }
            parameters.push(last)
            parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, circle, surface, childSettings, {
                evaluation: { evaluateUv: evaluator.evaluateRaw }
            })
        }
        return {
            reversed,
            samples: parameters.map((parameter) => {
                const sourceParameter = parameter === first ? sourceFirst : parameter === last ? sourceLast : parameter
                const originalSample = samples.find((sample) => sample.parameter === sourceParameter)
                let position = parameter === first ? vertices[0] : parameter === last ? vertices[1] : originalSample?.position
                if (!position) {
                    position = AnalyticGeometry.evaluateCirclePoint(circle, parameter)
                    WorkingPoint.retain(position, AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter), scale)
                }
                return {
                    position,
                    uv: evaluateUv(parameter),
                    parameter,
                    projectedUvEvaluator: evaluator,
                    compositionLineParameter: physical.intersections.find((entry) => entry.parameter === sourceParameter)?.lineParameter
                }
            })
        }
    })
}

/**
 * Transfers shell assembly's intersection ranges and placed pcurve copies before edge discretization.
 * Both incident faces read these coefficients irrespective of their meshing deflection.
 * @param {object[]} samples Oriented samples or endpoints carrying the original stored curve.
 * @param {number} seam Periodic grid lower bound.
 * @param {object} surface Spherical support in source units.
 * @param {object} settings Transfer scale and precision.
 * @param {object|null} [later=null] Subsequent shell-owner replacements.
 * @returns {object} Source intersections and transferred children in traversal order.
 */
export function resolveSphericalCircleIntervals(samples, seam, surface, settings, later = null) {
    const original = samples[0].projectedUvEvaluator.surfacePcurve
    const domain = [samples[0].parameter, samples.at(-1).parameter].sort((a, b) => a - b)
    const reversed = samples[0].parameter > samples.at(-1).parameter
    const intersections = CylinderSplineCuts.resolvePeriodicPcurveIntersections(original, domain, seam)
    const cuts = [domain[0], ...intersections.map((entry) => entry.parameter), domain[1]].sort((a, b) => a - b)
    const unique = cuts.filter((value, index) => index === 0 || value - cuts[index - 1] > 1e-9)
    const intervals = unique.slice(1).map((last, index) => [unique[index], last])
    const positions = new Map([[samples[0].parameter, samples[0].position], [samples.at(-1).parameter, samples.at(-1).position]])
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    for (const hit of intersections) {
        // Shell assembly creates the cut vertex on the surface before translating the new pcurves.
        const uv = samples[0].projectedUvEvaluator.evaluateRaw(hit.parameter)
        const position = AnalyticGeometry.evaluateSurface(surface, uv).position
        WorkingPoint.retain(position, AnalyticGeometry.evaluateSurface(workingSurface, uv).position, scale)
        positions.set(hit.parameter, position)
    }
    let pieces = intervals.map(([sourceFirst, sourceLast]) => {
        // Wire splitting passes fractional parameters through edge range copy.
        // The copied range controls tessellation, while the original intersection
        // still identifies the shared vertex and its line parameter.
        const copied =
            intervals.length > 1
                ? PeriodicReplacementRange.copyPeriodicPcurveRange(original, domain, [sourceFirst, sourceLast], PERIOD)
                : { domain: [sourceFirst, sourceLast], pcurve: original }
        const [first, last] = copied.domain
        const pcurve = { ...copied.pcurve, domain: [first, last] }
        const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve)
        const middleU = evaluator.evaluateRaw(0.5 * (first + last))[0]
        const difference = middleU - (seam + PERIOD / 2)
        const shift =
            Math.abs(difference) <= PERIOD / 2 ? 0 : (difference > 0 ? -PERIOD : PERIOD) * Math.floor(Math.abs(difference) / PERIOD + 0.5)
        if (shift) {
            evaluator.translate([shift, 0])
        }
        return {
            sourceDomain: [sourceFirst, sourceLast],
            domain: [first, last],
            vertices: [positions.get(sourceFirst), positions.get(sourceLast)],
            pcurve: evaluator.surfacePcurve,
            shift,
            wasCut: intervals.length > 1
        }
    })
    pieces = PeriodicReplacementRange.applyCircleRangeReplacements(pieces, later)
    return { reversed, intersections, positions, pieces: reversed ? pieces.reverse() : pieces }
}
