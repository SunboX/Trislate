import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { resolvePcurveParameterBasis } from '../pcurves/parameters.mjs'
import { NumericOrder } from '../../../runtime/numeric-order.mjs'

/**
 * Resolves a transferred 3D line and its retained physical parameter interval.
 * @param {object} edge Topological line occurrence.
 * @param {object} settings Transfer units and precision.
 * @returns {object|null} Source/working line geometry and increasing source interval.
 */
export function describeProjectionLine(edge, settings) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (curve?.type !== 'line') {
        return null
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const transferred = transferParametricEdge(edge, { ...settings, lengthUnitScale: scale }, curve)
    const domain = transferred.range.map((parameter) => parameter / scale).sort((a, b) => a - b)
    return {
        ...transferred,
        sourceCurve: {
            ...curve,
            direction: resolveTransferredLineDirection(curve, scale),
            domain,
            workingParameterRange: transferred.range
        },
        domain,
        scale
    }
}

/**
 * Refines a physical line polygon against its stored curved-surface pcurve.
 * Curve sampling performs a linear two-endpoint walk; segment subdivision
 * subsequently tests the surface chord, independently of the straight 3D curve.
 * @param {object} edge Line occurrence, including transferred endpoint vertices.
 * @param {object} surface Hosting analytic support.
 * @param {object} settings Edge budget and working units.
 * @param {object} pcurve Retained line or interpolated UV curve.
 * @param {{domain?: number[], evaluator?: Function}} [options={}] Copied physical range or retained evaluator.
 * @returns {object[]} Samples in topological edge order.
 */
export function sampleProjectedLineEdge(edge, surface, settings, pcurve, options = {}) {
    const line = describeProjectionLine(edge, settings)
    if (!line || !pcurve) {
        return []
    }
    const domain = options.domain ?? line.domain
    if (!domain.every(Number.isFinite) || domain[1] <= domain[0]) {
        return []
    }
    const evaluateUv = options.evaluator ?? ((parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter))
    const workingParameters = Boolean(pcurve.parameterUnitScale)
    const basis = workingParameters ? resolvePcurveParameterBasis(pcurve) : pcurve
    const evaluateStoredUv = workingParameters ? (parameter) => ProjectedPcurveEvaluation.evaluateUv(basis, parameter) : evaluateUv
    const workingDeflection =
        settings.workingDeflectionSource === settings.linearDeflection
            ? settings.workingLinearDeflection
            : settings.linearDeflection * line.scale
    const splitSettings = workingParameters
        ? TangentialDeflection.workingSplitSettings(settings, line.scale, workingDeflection)
        : settings
    const splitSurface = workingParameters
        ? {
              ...surface,
              origin: surface.origin.map((value) => value * line.scale),
              ...(surface.type === 'torus'
                  ? {
                        majorRadius: surface.majorRadius * line.scale,
                        minorRadius: surface.minorRadius * line.scale
                    }
                  : { radius: surface.radius * line.scale })
          }
        : surface
    const splitDomain = workingParameters
        ? options.domain
            ? domain.map((value) => value * line.scale)
            : NumericOrder.ascending(line.range)
        : domain
    const parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
        splitDomain,
        workingParameters ? line.curve : line.sourceCurve,
        splitSurface,
        splitSettings,
        {
            evaluation: { pcurve: basis, evaluateUv: evaluateStoredUv }
        }
    )
    const reversed = edge.curveMatchesEdgeOrientation === false
    const samples = parameters.map((storedParameter, index) => {
        const parameter = workingParameters ? storedParameter / line.scale : storedParameter
        const endpoint = index === 0 || index === parameters.length - 1
        const sourceEndpoint = endpoint ? [edge.start, edge.end][(index === 0) !== reversed ? 0 : 1] : null
        const working = sourceEndpoint
            ? (WorkingPoint.read(sourceEndpoint, line.scale) ?? sourceEndpoint.map((value) => value * line.scale))
            : line.value3d(workingParameters ? storedParameter : parameter * line.scale)
        const position = sourceEndpoint?.slice() ?? working.map((value) => value / line.scale)
        WorkingPoint.retain(position, working, line.scale)
        return { parameter, position, uv: evaluateStoredUv(storedParameter), pcurve, projectedUvEvaluator: options.evaluator }
    })
    return reversed ? samples.reverse() : samples
}
