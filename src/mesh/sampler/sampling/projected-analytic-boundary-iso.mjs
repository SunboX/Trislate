import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { BsplineSurface } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineIsoProjection } from '../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'

/**
 * Unclamped surface point evaluation options shared by every evaluation in this module. The surface
 * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
 * @type {Readonly<{clampUv: false}>}
 */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

const UV_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Resolves endpoint parameters already lying on a non-degenerate surface boundary iso.
 *
 * isoparametric curve test checks the four bounded-surface
 * isocurves before its projection walk. Exact boundary endpoints are consumed in lower/upper
 * variable-parameter order, so a closed boundary can retain the two distinct seam parameters even
 * when both ends occupy the same 3D point. A collapsed boundary is not an iso-curve candidate.
 *
 * @param {object} surface Hosting B-spline surface descriptor.
 * @param {number[][]} endpointPoints Source-first and source-last 3D endpoint positions.
 * @param {number} [precision=1e-7] Geometric coincidenceTolerance tolerance.
 * @returns {(number[]|null)[]} Exact boundary UV for each endpoint, or `null` when it is not on a boundary iso.
 */
export function resolveProjectedAnalyticBoundaryIsoEndpoints(surface, endpointPoints, precision = 1e-7) {
    const result = [null, null]
    let pair = null
    let pairSquaredDistance = 4 * precision * precision
    const bestSquaredDistances = [4 * precision * precision, 4 * precision * precision]
    if (!Array.isArray(endpointPoints) || endpointPoints.length < 2) {
        return result
    }

    const squaredPrecision = precision * precision
    const boundarySpecs = [
        { fixedAxis: 0, fixedValue: surface?.uDomain?.[0] },
        { fixedAxis: 0, fixedValue: surface?.uDomain?.[1] },
        { fixedAxis: 1, fixedValue: surface?.vDomain?.[0] },
        { fixedAxis: 1, fixedValue: surface?.vDomain?.[1] }
    ]

    for (const boundary of boundarySpecs) {
        const variableDomain = boundary.fixedAxis === 0 ? surface?.vDomain : surface?.uDomain
        if (!Number.isFinite(boundary.fixedValue) || !Array.isArray(variableDomain) || !variableDomain.every(Number.isFinite)) {
            continue
        }

        const firstUv = boundary.fixedAxis === 0 ? [boundary.fixedValue, variableDomain[0]] : [variableDomain[0], boundary.fixedValue]
        const lastUv = boundary.fixedAxis === 0 ? [boundary.fixedValue, variableDomain[1]] : [variableDomain[1], boundary.fixedValue]
        const middleUv =
            boundary.fixedAxis === 0
                ? [boundary.fixedValue, 0.5 * (variableDomain[0] + variableDomain[1])]
                : [0.5 * (variableDomain[0] + variableDomain[1]), boundary.fixedValue]
        const firstPoint = BsplineSurface.evaluatePoint(surface, firstUv, UNCLAMPED_SURFACE_VALUE)
        const lastPoint = BsplineSurface.evaluatePoint(surface, lastUv, UNCLAMPED_SURFACE_VALUE)
        const middlePoint = BsplineSurface.evaluatePoint(surface, middleUv, UNCLAMPED_SURFACE_VALUE)
        if (
            Vector3.squareDistance(firstPoint, lastPoint) <= squaredPrecision &&
            Vector3.squareDistance(firstPoint, middlePoint) <= squaredPrecision
        ) {
            continue
        }

        const matches = [null, null]
        let firstExtremityConsumed = false
        let lastExtremityConsumed = false
        for (let endpointIndex = 0; endpointIndex < 2; endpointIndex += 1) {
            const endpoint = endpointPoints[endpointIndex]
            let squaredDistance = Vector3.squareDistance(endpoint, firstPoint)
            if (squaredDistance <= squaredPrecision && !firstExtremityConsumed) {
                matches[endpointIndex] = { parameter: variableDomain[0], squaredDistance }
                firstExtremityConsumed = true
                continue
            }

            squaredDistance = Vector3.squareDistance(endpoint, lastPoint)
            if (squaredDistance <= squaredPrecision && !lastExtremityConsumed) {
                matches[endpointIndex] = { parameter: variableDomain[1], squaredDistance }
                lastExtremityConsumed = true
                continue
            }

            const projected = BsplineIsoProjection.projectPointToIsoLine(surface, endpoint, boundary.fixedAxis, boundary.fixedValue, {
                precision,
                // Point-to-curve projection extends the adaptor by curve
                // resolution before solving, even for the bounded iso supplied
                // by the isoparametric test. Test the result against its natural
                // domain afterwards; changing the solve interval changes roots.
                extendBounds: true
            })
            const parameter = projected?.uv?.[1 - boundary.fixedAxis]
            if (
                projected?.distance <= squaredPrecision &&
                Number.isFinite(parameter) &&
                parameter >= variableDomain[0] &&
                parameter <= variableDomain[1]
            ) {
                matches[endpointIndex] = { parameter, squaredDistance: projected.distance }
            }
        }

        if (matches[0] && matches[1] && Math.abs(matches[0].parameter - matches[1].parameter) < UV_COINCIDENCE_TOLERANCE) {
            continue
        }

        if (matches.every(Boolean)) {
            const distance = matches[0].squaredDistance + matches[1].squaredDistance
            if (distance < pairSquaredDistance) {
                pairSquaredDistance = distance
                pair = matches.map((match) => boundary.fixedAxis === 0
                    ? [boundary.fixedValue, match.parameter]
                    : [match.parameter, boundary.fixedValue])
            }
        }

        for (let endpointIndex = 0; endpointIndex < 2; endpointIndex += 1) {
            const match = matches[endpointIndex]
            if (!match || !(match.squaredDistance < bestSquaredDistances[endpointIndex])) {
                continue
            }
            bestSquaredDistances[endpointIndex] = match.squaredDistance
            result[endpointIndex] =
                boundary.fixedAxis === 0 ? [boundary.fixedValue, match.parameter] : [match.parameter, boundary.fixedValue]
        }
    }

    return pair ?? result
}
/**
 * Applies the whole-boundary isoparametric projection before cubic pcurve interpolation.
 *
 * Isoparametric curve test first tests whether source and iso
 * parameters coincide. Otherwise seeded curve projection walks the one-dimensional
 * iso from the previous root; both paths retain the exact fixed boundary coordinate.
 *
 * @param {object} surface B-spline surface in working units.
 * @param {{parameter: number, point: number[]}[]} samples Source-parameter interpolation lattice.
 * @param {(number[]|null)[]|null} [boundaryEndpoints=null] Previously projected source endpoints from the same surface and sample lattice, if available.
 * @returns {{parameter: number, uv: number[]}[]|null} Accepted iso lattice.
 */
export function resolveAnalyticBoundaryIsoSamples(surface, samples, boundaryEndpoints = null) {
    if (samples.length < 2) {
        return null
    }
    const precision = 1e-7
    const endpoints = boundaryEndpoints ?? resolveProjectedAnalyticBoundaryIsoEndpoints(surface, [samples[0].point, samples.at(-1).point], precision)
    if (!endpoints.every(Array.isArray)) {
        return null
    }
    for (const fixedAxis of [0, 1]) {
        const fixedValue = endpoints[0][fixedAxis]
        const fixedDomain = fixedAxis === 0 ? surface.uDomain : surface.vDomain
        const variableDomain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
        const variableAxis = 1 - fixedAxis
        if (endpoints[1][fixedAxis] !== fixedValue || !fixedDomain.includes(fixedValue)) {
            continue
        }
        const followsIso = endpoints[1][variableAxis] > endpoints[0][variableAxis]
        const sourceIsoParameters = samples.map((sample) => followsIso
            ? sample.parameter
            : variableDomain[0] + variableDomain[1] - sample.parameter)
        const alignedCurveParameters = endpoints.every((uv) => variableDomain.includes(uv[variableAxis])) &&
            samples.slice(1, -1).every((sample, index) => {
                const parameter = sourceIsoParameters[index + 1]
                const uv = fixedAxis === 0 ? [fixedValue, parameter] : [parameter, fixedValue]
                return Vector3.squareDistance(sample.point, BsplineSurface.evaluatePoint(surface, uv, UNCLAMPED_SURFACE_VALUE)) <= precision * precision
            })
        const projected = [{ parameter: samples[0].parameter, uv: endpoints[0] }]
        let previousParameter = endpoints[0][variableAxis]
        for (let index = 1; index < samples.length - 1; index += 1) {
            const sample = samples[index]
            const isoParameter = sourceIsoParameters[index]
            const projection = alignedCurveParameters
                ? { uv: fixedAxis === 0 ? [fixedValue, isoParameter] : [isoParameter, fixedValue], distance: 0 }
                : BsplineIsoProjection.projectPointToIsoLine(surface, sample.point, fixedAxis, fixedValue, {
                      precision,
                      extendBounds: false,
                      seedVariable: previousParameter
                  })
            const parameter = projection.uv[variableAxis]
            if (projection.distance > precision * precision || parameter < variableDomain[0] || parameter > variableDomain[1]) {
                break
            }
            projected.push({ parameter: sample.parameter, uv: projection.uv })
            previousParameter = parameter
        }
        if (projected.length === samples.length - 1) {
            projected.push({ parameter: samples.at(-1).parameter, uv: endpoints[1] })
            return projected
        }
    }
    return null
}
