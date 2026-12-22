import { ProjectionCurveSamples } from '../projection-curve-samples.mjs'
import { SurfaceDerivatives } from '../derivative-state.mjs'
import { checkBsplineEndpointLineSamples } from './bspline-endpoint-line-check.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../../../brep/surfaces/bspline/adaptors/working-surface.mjs'
import { checkAnalyticEndpointLineSamples } from './analytic-endpoint-line-check.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'

/**
 * Tests whether the straight UV chord between two endpoints represents the source curve.
 *
 * C1 surfaces use distance to the surface normal line. C0 surfaces, or surfaces with a singular
 * normal encountered during that check, instead require a constant squared separation from the
 * source curve. Both checks use projection precision, independently of meshing deflection.
 *
 * @param {object} curve Source B-spline curve.
 * @param {object} surface Hosting surface.
 * @param {number[]} startUv First projected endpoint.
 * @param {number[]} endUv Last projected endpoint.
 * @param {number} firstParameter First source parameter.
 * @param {number} lastParameter Last source parameter.
 * @param {{modelPrecision?: number, lengthUnitScale?: number}} [settings={}] Projection settings.
 * @param {{parameter: number, point: number[]}[]|null} [workingSamples=null] On a B-spline support with increasing
 * parameters, the 3D curve lattice that {@link ProjectionCurveSamples.sampleBoundary} produces for `curve` after its poles
 * are scaled into working units. Supplying this read-only lattice avoids a second evaluation
 * of the same source points.
 * @returns {{accepted: boolean, isRegular: boolean, maximumNormalLineDistance: number, maximumPointDeviation: number}} Chord check.
 */
export function checkProjectedEndpointLine(
    curve,
    surface,
    startUv,
    endUv,
    firstParameter,
    lastParameter,
    settings = {},
    workingSamples = null
) {
    const rejected = { accepted: false, isRegular: false, maximumNormalLineDistance: Infinity, maximumPointDeviation: Infinity }
    if (firstParameter > lastParameter) {
        return checkProjectedEndpointLine(curve, surface, endUv, startUv, lastParameter, firstParameter, settings)
    }
    const parameterSpan = lastParameter - firstParameter
    if (!Number.isFinite(parameterSpan) || Math.abs(parameterSpan) < 1e-9) {
        return rejected
    }
    let unitConversionFactor = null
    if (surface.type === 'bspline_surface') {
        // STEP transfer scales poles before evaluating its 3D curve lattice.
        // Read only the settings consumed here; foreign option hooks are not copied.
        unitConversionFactor = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        if (unitConversionFactor !== 1) {
            // Supplied samples already hold the scaled curve's lattice; the curve itself is then not read again.
            const workingCurve = workingSamples
                ? curve
                : { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * unitConversionFactor)) }
            return checkProjectedEndpointLine(
                workingCurve,
                resolveOrderedWorkingBsplineSurface(surface, unitConversionFactor),
                startUv,
                endUv,
                firstParameter,
                lastParameter,
                { lengthUnitScale: 1, modelPrecision: (Number(settings?.modelPrecision) || 1e-7) * unitConversionFactor },
                workingSamples
            )
        }
    }
    const samples =
        unitConversionFactor !== null && workingSamples ? workingSamples : ProjectionCurveSamples.sampleBoundary(curve, firstParameter, lastParameter)
    if (unitConversionFactor !== null) {
        return checkBsplineEndpointLineSamples(surface, startUv, endUv, samples, {
            lengthUnitScale: unitConversionFactor,
            modelPrecision: settings?.modelPrecision
        })
    }
    return checkProjectedEndpointLineSamples(surface, startUv, endUv, samples, settings)
}

/**
 * Checks the endpoint chord against an already evaluated source-curve lattice.
 *
 * Pcurve construction uses the same geometric test for analytic and B-spline source curves. A C0
 * support, or a singular normal on a C1 support, selects its squared-distance fallback; it does
 * not automatically require a curved pcurve. Samples and the surface use the same length unit.
 *
 * @param {object} surface Hosting surface.
 * @param {number[]} startUv First projected endpoint.
 * @param {number[]} endUv Last projected endpoint.
 * @param {{parameter: number, point: number[]}[]} samples Source-curve lattice in increasing parameter order.
 * @param {{modelPrecision?: number, lengthUnitScale?: number}} [settings={}] Projection settings.
 * @returns {{accepted: boolean, isRegular: boolean, maximumNormalLineDistance: number, maximumPointDeviation: number}} Chord check.
 */
export function checkProjectedEndpointLineSamples(surface, startUv, endUv, samples, settings = {}) {
    const rejected = { accepted: false, isRegular: false, maximumNormalLineDistance: Infinity, maximumPointDeviation: Infinity }
    const firstParameter = samples[0]?.parameter
    const parameterSpan = samples.at(-1)?.parameter - firstParameter
    if (samples.length < 2 || !Number.isFinite(parameterSpan) || parameterSpan < 1e-9) {
        return rejected
    }
    if (['plane', 'cylinder', 'cone', 'sphere', 'torus'].includes(surface.type)) {
        return checkAnalyticEndpointLineSamples(surface, startUv, endUv, samples, settings)
    }
    if (surface.type === 'bspline_surface') {
        return checkBsplineEndpointLineSamples(surface, startUv, endUv, samples, settings)
    }
    const scale = Math.max(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1), 1e-12)
    const requestedTolerance = Math.max(Number(settings?.modelPrecision) || 1e-7, 1e-12)
    const tolerance = requestedTolerance * scale > 1 ? 1e-7 / scale : requestedTolerance
    const toleranceSquared = Math.max(tolerance * tolerance, 1e-14 / (scale * scale))
    const uvDerivative = [(endUv[0] - startUv[0]) / parameterSpan, (endUv[1] - startUv[1]) / parameterSpan]
    let isRegular = isSurfaceC1(surface)
    let maximumNormalLineDistance = 0
    let maximumPointDeviation = 0
    const squaredDistances = []
    for (const { parameter, point: curvePoint } of samples) {
        const parameterOffset = parameter - firstParameter
        const uv = [startUv[0] + uvDerivative[0] * parameterOffset, startUv[1] + uvDerivative[1] * parameterOffset]
        const state = SurfaceDerivatives.evaluateSurface(surface, uv, 1)
        const point = state?.point ?? state?.position
        if (!Array.isArray(point)) {
            return rejected
        }
        // Accumulate scalar components in the original order. These temporary
        // vectors never escape the chord test.
        const offsetX = curvePoint[0] - point[0]
        const offsetY = curvePoint[1] - point[1]
        const offsetZ = curvePoint[2] - point[2]
        const distanceSquared = 0 + offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ
        squaredDistances.push(distanceSquared)
        maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(distanceSquared))
        if (isRegular) {
            const firstU = state.tangentU && state.tangentV ? state.tangentU : state.firstU
            const firstV = state.tangentU && state.tangentV ? state.tangentV : state.firstV
            const normalX = firstU[1] * firstV[2] - firstU[2] * firstV[1]
            const normalY = firstU[2] * firstV[0] - firstU[0] * firstV[2]
            const normalZ = firstU[0] * firstV[1] - firstU[1] * firstV[0]
            const normalLength = Math.hypot(normalX, normalY, normalZ)
            const computedNormalSquared = normalLength * normalLength * scale ** (surface.type === 'bspline_surface' ? 4 : 2)
            if (!Number.isFinite(normalLength) || computedNormalSquared < 1e-14) {
                isRegular = false
            } else {
                const distance =
                    Math.hypot(
                        offsetY * normalZ - offsetZ * normalY,
                        offsetZ * normalX - offsetX * normalZ,
                        offsetX * normalY - offsetY * normalX
                    ) / normalLength
                maximumNormalLineDistance = Math.max(maximumNormalLineDistance, distance)
                if (distance > tolerance) {
                    return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
                }
            }
        }
    }
    const firstDistance = squaredDistances[0]
    const distanceTolerance = Math.max(toleranceSquared, toleranceSquared * 2 * firstDistance * scale * scale)
    const accepted = isRegular || squaredDistances.slice(1, -1).every((distance) => Math.abs(firstDistance - distance) <= distanceTolerance)
    return { accepted, isRegular, maximumNormalLineDistance, maximumPointDeviation }
}

/**
 * Reports the global C1 continuity used by the straight-pcurve check.
 * @param {object} surface Hosting surface.
 * @returns {boolean} Whether both parametric directions are C1.
 * @private
 */
function isSurfaceC1(surface) {
    if (surface.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve') {
        return isSplineC1(surface.basisCurve.degree, surface.basisCurve.knotVector)
    }
    return true
}

/**
 * Checks internal knot multiplicity against the spline degree.
 * @param {number} degree Spline degree.
 * @param {number[]} knots Expanded knot vector.
 * @returns {boolean} Whether the spline is C1 throughout its parameter domain.
 * @private
 */
function isSplineC1(degree, knots = []) {
    const multiplicities = new Map()
    for (const knot of knots) {
        multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
    }
    return [...multiplicities.values()].slice(1, -1).every((multiplicity) => degree - multiplicity >= 1)
}
