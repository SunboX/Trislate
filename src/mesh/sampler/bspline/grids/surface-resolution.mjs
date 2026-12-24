import { BsplineKnotInsertion } from '../../../../brep/curves/bspline-knots.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../polygons/sample.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/** Derives surface-axis resolutions from the solver tolerances and rational weights. */
export class BsplineSurfaceResolution {
    /**
     * Computes parameter tolerances on a transferred B-spline support.
     * @param {object} surface Surface poles in working units.
     * @param {number[][]} ranges Adjusted U and V parameter ranges.
     * @param {number} faceTolerance Stored face tolerance in working units.
     * @returns {number[]} Parametric tolerances for scaling and node allocation.
     */
    static resolveRangeTolerances(surface, ranges, faceTolerance) {
        const resolutions = BsplineSurfaceResolution.resolveSurfaceResolutions(surface, faceTolerance)
        return ranges.map(([first, last], axis) => Math.max(Math.min(1e-5, 1.1 * resolutions[axis]), 1e-7 * (last - first)))
    }

    /**
     * Converts a 3D tolerance into U and V parameter resolutions.
     *
     * The solver estimates a conservative maximum derivative directly from the full knot vectors, poles,
     * rational weights, degrees, and periodic flags. The NURBS range splitter uses these two values for
     * both its face-deflection candidate window and its smaller minimum mesh size grain. Keeping this calculation
     * pole-based avoids losing continuity parameters on anisotropic surfaces.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number} tolerance3d World-space tolerance.
     * @returns {number[]} U and V parametric resolutions.
     */
    static resolveSurfaceResolutions(surface, tolerance3d) {
        const poles = surface?.controlPoints
        const uPoleCount = poles?.length ?? 0
        const vPoleCount = poles?.[0]?.length ?? 0
        const uDegree = Number(surface?.uDegree) || 0
        const vDegree = Number(surface?.vDegree) || 0
        const uKnots = surface?.uKnotVector ?? []
        const vKnots = surface?.vKnotVector ?? []
        if (
            uPoleCount < 2 ||
            vPoleCount < 2 ||
            uDegree < 1 ||
            vDegree < 1 ||
            uKnots.length < uPoleCount + uDegree + 1 ||
            vKnots.length < vPoleCount + vDegree + 1
        ) {
            return [0, 0]
        }

        const weights = BsplineSurfaceResolution.#resolveSurfaceWeights(surface, uPoleCount, vPoleCount)
        const uRational = BsplineSurfaceResolution.#hasRationalWeightVariationU(weights)
        const vRational = BsplineSurfaceResolution.#hasRationalWeightVariationV(weights)
        const minimumWeight = uRational || vRational ? LongLists.minimum(weights.flat()) : 1
        const uMaximumDerivative = uRational
            ? BsplineSurfaceResolution.#resolveRationalUMaximumDerivative(surface, weights, minimumWeight)
            : BsplineSurfaceResolution.#resolvePolynomialUMaximumDerivative(surface)
        const vMaximumDerivative = vRational
            ? BsplineSurfaceResolution.#resolveRationalVMaximumDerivative(surface, weights, minimumWeight)
            : BsplineSurfaceResolution.#resolvePolynomialVMaximumDerivative(surface)

        if (!(uMaximumDerivative > 0) || !(vMaximumDerivative > 0)) {
            return [0, 0]
        }

        const tolerance = Math.max(Number(tolerance3d) || 0, 0)
        return [tolerance * (1 / uMaximumDerivative), tolerance * (1 / vMaximumDerivative)]
    }

    /**
     * Resolves a complete positive weight grid, substituting unit weights for polynomial surfaces.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number} uPoleCount U pole count.
     * @param {number} vPoleCount V pole count.
     * @returns {number[][]} Rectangular positive weight grid.
     * @private
     */
    static #resolveSurfaceWeights(surface, uPoleCount, vPoleCount) {
        if (
            Array.isArray(surface?.weights) &&
            surface.weights.length === uPoleCount &&
            surface.weights.every((row) => Array.isArray(row) && row.length === vPoleCount && row.every((weight) => weight > 0))
        ) {
            return surface.weights
        }

        return Array.from({ length: uPoleCount }, () => Array(vPoleCount).fill(1))
    }

    /**
     * Reports the U-rational flag.
     *
     * Intentionally names this flag after the iso-curve direction: U rationality is detected from
     * adjacent weights along the pole grid's V/column dimension.
     *
     * @param {number[][]} weights Surface weights.
     * @returns {boolean} Whether U resolution requires rational evaluation.
     * @private
     */
    static #hasRationalWeightVariationU(weights) {
        return weights.some((row) => row.some((weight, index) => index > 0 && BsplineSurfaceResolution.#weightsDiffer(weight, row[index - 1])))
    }

    /**
     * Reports the V-rational flag.
     *
     * @param {number[][]} weights Surface weights.
     * @returns {boolean} Whether V resolution requires rational evaluation.
     * @private
     */
    static #hasRationalWeightVariationV(weights) {
        for (let uIndex = 1; uIndex < weights.length; uIndex += 1) {
            for (let vIndex = 0; vIndex < weights[uIndex].length; vIndex += 1) {
                if (BsplineSurfaceResolution.#weightsDiffer(weights[uIndex][vIndex], weights[uIndex - 1][vIndex])) {
                    return true
                }
            }
        }
        return false
    }

    /**
     * Compares two weights with the machine-epsilon-scale rationality test.
     *
     * @param {number} first First weight.
     * @param {number} second Second weight.
     * @returns {boolean} Whether the weights differ materially.
     * @private
     */
    static #weightsDiffer(first, second) {
        // Compare the weight difference with the floating-point spacing at the previous weight.
        return Math.abs(first - second) > BsplineKnotInsertion.knotComparisonEpsilon(second)
    }

    /**
     * Resolves the polynomial U maximum-derivative bound.
     *
     * @param {object} surface B-spline surface descriptor.
     * @returns {number} Maximum U derivative bound.
     * @private
     */
    static #resolvePolynomialUMaximumDerivative(surface) {
        const poles = surface.controlPoints
        const knots = surface.uKnotVector
        const degree = surface.uDegree
        let maximumDerivative = 0

        for (let uIndex = 1; uIndex < knots.length - degree - 1; uIndex += 1) {
            const knotDifference = knots[uIndex + degree] - knots[uIndex]
            if (!(knotDifference > 0)) {
                continue
            }
            for (let vIndex = 0; vIndex < surface.vKnotVector.length - surface.vDegree - 1; vIndex += 1) {
                const u = uIndex % poles.length,
                    previous = (uIndex - 1) % poles.length,
                    v = vIndex % poles[0].length
                maximumDerivative = Math.max(
                    maximumDerivative,
                    BsplineSurfaceResolution.#coordinateManhattanDistance(poles[u][v], poles[previous][v]) * (1 / knotDifference)
                )
            }
        }

        return maximumDerivative * degree * Math.SQRT2
    }

    /**
     * Resolves the polynomial V maximum-derivative bound.
     *
     * @param {object} surface B-spline surface descriptor.
     * @returns {number} Maximum V derivative bound.
     * @private
     */
    static #resolvePolynomialVMaximumDerivative(surface) {
        const poles = surface.controlPoints
        const knots = surface.vKnotVector
        const degree = surface.vDegree
        let maximumDerivative = 0

        for (let vIndex = 1; vIndex < knots.length - degree - 1; vIndex += 1) {
            const knotDifference = knots[vIndex + degree] - knots[vIndex]
            if (!(knotDifference > 0)) {
                continue
            }
            for (let uIndex = 0; uIndex < surface.uKnotVector.length - surface.uDegree - 1; uIndex += 1) {
                const u = uIndex % poles.length,
                    v = vIndex % poles[0].length,
                    previous = (vIndex - 1) % poles[0].length
                maximumDerivative = Math.max(
                    maximumDerivative,
                    BsplineSurfaceResolution.#coordinateManhattanDistance(poles[u][v], poles[u][previous]) * (1 / knotDifference)
                )
            }
        }

        return maximumDerivative * degree * Math.SQRT2
    }

    /**
     * Resolves the rational U maximum-derivative bound.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[][]} weights Surface weights.
     * @param {number} minimumWeight Minimum surface weight.
     * @returns {number} Maximum U derivative bound.
     * @private
     */
    static #resolveRationalUMaximumDerivative(surface, weights, minimumWeight) {
        const poles = surface.controlPoints
        const uPoleCount = poles.length
        const vPoleCount = poles[0].length
        const uDegree = surface.uDegree
        const vDegree = surface.vDegree
        const uFlatPoleCount = surface.uKnotVector.length - uDegree - 1
        const vFlatPoleCount = surface.vKnotVector.length - vDegree - 1
        const knots = surface.uKnotVector
        let maximumDerivative = 0

        for (let uNumber = 2; uNumber <= uFlatPoleCount; uNumber += 1) {
            const uIndex = (uNumber - 1) % uPoleCount
            const previousUIndex = (uNumber - 2) % uPoleCount
            const knotDifference = knots[uNumber + uDegree - 1] - knots[uNumber - 1]
            if (!(knotDifference > 0)) {
                continue
            }
            const uLower = Math.max(uNumber - (uDegree + 1), 1)
            const uUpper = Math.min(uNumber + 2 * uDegree + 1, uFlatPoleCount)

            for (let vNumber = 1; vNumber <= vFlatPoleCount; vNumber += 1) {
                const vIndex = (vNumber - 1) % vPoleCount
                const vLower = Math.max(vNumber - (vDegree + 1), 1)
                const vUpper = Math.min(vNumber + 2 * vDegree + 1, vFlatPoleCount)
                for (let candidateUNumber = uLower; candidateUNumber <= uUpper; candidateUNumber += 1) {
                    const candidateUIndex = (candidateUNumber - 1) % uPoleCount
                    for (let candidateVNumber = vLower; candidateVNumber <= vUpper; candidateVNumber += 1) {
                        const candidateVIndex = (candidateVNumber - 1) % vPoleCount
                        maximumDerivative = Math.max(
                            maximumDerivative,
                            BsplineSurfaceResolution.#rationalDerivativeDistance(
                                poles[candidateUIndex][candidateVIndex],
                                poles[uIndex][vIndex],
                                weights[uIndex][vIndex],
                                poles[previousUIndex][vIndex],
                                weights[previousUIndex][vIndex]
                            ) *
                                (1 / knotDifference)
                        )
                    }
                }
            }
        }

        return (maximumDerivative / minimumWeight) * uDegree * Math.SQRT2
    }

    /**
     * Resolves the rational V maximum-derivative bound.
     *
     * The candidate-pole indexing below deliberately implements surface parameter resolution's transposed
     * rational-V neighborhood walk.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[][]} weights Surface weights.
     * @param {number} minimumWeight Minimum surface weight.
     * @returns {number} Maximum V derivative bound.
     * @private
     */
    static #resolveRationalVMaximumDerivative(surface, weights, minimumWeight) {
        const poles = surface.controlPoints
        const uPoleCount = poles.length
        const vPoleCount = poles[0].length
        const uDegree = surface.uDegree
        const vDegree = surface.vDegree
        const uFlatPoleCount = surface.uKnotVector.length - uDegree - 1
        const vFlatPoleCount = surface.vKnotVector.length - vDegree - 1
        const knots = surface.vKnotVector
        let maximumDerivative = 0

        for (let vNumber = 2; vNumber <= vFlatPoleCount; vNumber += 1) {
            const vIndex = (vNumber - 1) % vPoleCount
            const previousVIndex = (vNumber - 2) % vPoleCount
            const knotDifference = knots[vNumber + vDegree - 1] - knots[vNumber - 1]
            if (!(knotDifference > 0)) {
                continue
            }
            const vLower = Math.max(vNumber - (vDegree + 1), 1)
            const vUpper = Math.min(vNumber + 2 * vDegree + 1, vFlatPoleCount)

            for (let uNumber = 1; uNumber <= uFlatPoleCount; uNumber += 1) {
                const uIndex = (uNumber - 1) % uPoleCount
                const uLower = Math.max(uNumber - (uDegree + 1), 1)
                const uUpper = Math.min(uNumber + 2 * uDegree + 1, uFlatPoleCount)
                for (let candidateUNumber = uLower; candidateUNumber <= uUpper; candidateUNumber += 1) {
                    const candidateVIndex = (candidateUNumber - 1) % vPoleCount
                    for (let candidateVNumber = vLower; candidateVNumber <= vUpper; candidateVNumber += 1) {
                        const candidateUIndex = (candidateVNumber - 1) % uPoleCount
                        maximumDerivative = Math.max(
                            maximumDerivative,
                            BsplineSurfaceResolution.#rationalDerivativeDistance(
                                poles[candidateUIndex][candidateVIndex],
                                poles[uIndex][vIndex],
                                weights[uIndex][vIndex],
                                poles[uIndex][previousVIndex],
                                weights[uIndex][previousVIndex]
                            ) *
                                (1 / knotDifference)
                        )
                    }
                }
            }
        }

        return (maximumDerivative / minimumWeight) * vDegree * Math.SQRT2
    }

    /**
     * Computes the L1 coordinate bound for one rational derivative candidate.
     *
     * @param {number[]} candidate Candidate pole.
     * @param {number[]} current Current pole.
     * @param {number} currentWeight Current weight.
     * @param {number[]} previous Previous pole.
     * @param {number} previousWeight Previous weight.
     * @returns {number} Rational coordinate bound.
     * @private
     */
    static #rationalDerivativeDistance(candidate, current, currentWeight, previous, previousWeight) {
        let distance = 0
        for (let axis = 0; axis < 3; axis += 1) {
            distance += Math.abs((candidate[axis] - current[axis]) * currentWeight - (candidate[axis] - previous[axis]) * previousWeight)
        }
        return distance
    }

    /**
     * Computes the L1 pole-coordinate distance.
     *
     * @param {number[]} first First pole.
     * @param {number[]} second Second pole.
     * @returns {number} Manhattan coordinate distance.
     * @private
     */
    static #coordinateManhattanDistance(first, second) {
        return Math.abs(first[0] - second[0]) + Math.abs(first[1] - second[1]) + Math.abs(first[2] - second[2])
    }
}

/**
 * Evaluates one normalized tangent along a surface iso curve using finite differences.
 *
 * @param {object} surface Hosting surface descriptor.
 * @param {0|1} fixedAxis Axis kept constant.
 * @param {number} fixedParam Fixed-axis parameter value.
 * @param {number} controlParam Varying-axis parameter value.
 * @param {number} lowerBound Lower varying-axis bound.
 * @param {number} upperBound Upper varying-axis bound.
 * @returns {number[]} Unit tangent vector.
 * @private
 */
export function evaluateSurfaceIsoTangent(surface, fixedAxis, fixedParam, controlParam, lowerBound, upperBound) {
    const step = Math.max((upperBound - lowerBound) * 1e-4, 1e-5)
    const lowerControl = Math.max(lowerBound, controlParam - step)
    const upperControl = Math.min(upperBound, controlParam + step)
    const lowerPoint = AnalyticGeometry.evaluateSurface(surface, fixedAxis === 0 ? [fixedParam, lowerControl] : [lowerControl, fixedParam]).position
    const upperPoint = AnalyticGeometry.evaluateSurface(surface, fixedAxis === 0 ? [fixedParam, upperControl] : [upperControl, fixedParam]).position
    return CircularRailSampling.normalizeVector(Vector3.subtract(upperPoint, lowerPoint))
}

/**
 * Collects the interior UV nodes produced by one filtered face-wide parameter product.
 *
 * @param {number[][]} boundaryUvs Ordered trim-boundary UV coordinates.
 * @param {number[]} uParams Retained U parameters.
 * @param {number[]} vParams Retained V parameters.
 * @returns {number[][]} Interior UV nodes.
 * @private
 */
export function collectSurfaceParamGridInteriorUvs(boundaryUvs, uParams, vParams) {
    const interiorUvs = []
    // NURBS surface node generation preserves the full U-major product.
    // Register every point classified as inside the domain, including
    // repeated IDs. Delaunay vertex insertion retries those IDs and updates element/link lineage.
    for (const uValue of uParams) {
        for (const vValue of vParams) {
            const uv = [uValue, vValue]
            if (PlanarGeometry.pointInsidePolygon(uv, boundaryUvs) && !StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, boundaryUvs)) {
                interiorUvs.push(uv)
            }
        }
    }
    return interiorUvs
}
