import { BsplineKnotInsertion } from '../../../curves/bspline-knot-insertion.mjs'
import { BsplineAdaptorBoundary } from '../adaptors/adaptor-boundary-state.mjs'
import { BsplineSurfacePolynomial } from '../evaluation/surface-evaluation-polynomials.mjs'

/**
 * Evaluates one lattice dimension using B-spline evaluation's operation order.
 *
 * @param {number} parameter Evaluation parameter.
 * @param {number} degree Degree of the evaluated direction.
 * @param {number[]} knots Local knot window.
 * @param {number} dimension Number of scalar values per lattice entry.
 * @param {number[]} poles Mutable local homogeneous or Cartesian pole data.
 * @returns {void}
 * @private
 */
function evaluateLattice(parameter, degree, knots, dimension, poles) {
    let count = degree + 1
    for (let step = -1; step < degree - 1; step += 1) {
        count -= 1
        let high = degree - 1
        let low = step
        for (let index = 0; index < count; index += 1) {
            high += 1
            low += 1
            const x = (knots[high] - parameter) / (knots[high] - knots[low])
            const y = 1 - x
            const offset = index * dimension
            const next = offset + dimension
            if (dimension === 3 || dimension === 4) {
                poles[offset] *= x
                poles[offset] += y * poles[next]
                poles[offset + 1] *= x
                poles[offset + 1] += y * poles[next + 1]
                poles[offset + 2] *= x
                poles[offset + 2] += y * poles[next + 2]
                if (dimension === 4) {
                    poles[offset + 3] *= x
                    poles[offset + 3] += y * poles[next + 3]
                }
            } else {
                for (let coordinate = 0; coordinate < dimension; coordinate += 1) {
                    poles[offset + coordinate] *= x
                    poles[offset + coordinate] += y * poles[next + coordinate]
                }
            }
        }
    }
}

/**
 * Resolves one periodic or ordinary pole index.
 *
 * @param {number} index Unwrapped pole index.
 * @param {number} count Number of available poles.
 * @param {boolean} periodic Whether the support wraps in this direction.
 * @returns {number} Resolved pole index.
 * @private
 */
function resolveOrderedControlIndex(index, count, periodic) {
    return periodic ? ((index % count) + count) % count : index
}

// Synchronous work storage for the local lattice and both knot windows. Each call fills and
// consumes it before returning; only the Cartesian result escapes.
const latticeScratch = []
const uKnotScratch = []
const vKnotScratch = []

/**
 * Resolves one surface patch evaluation setup axis parameter without restricting valid periodic degrees.
 *
 * @param {number[]} knotVector Expanded axis knots.
 * @param {number} degree Axis degree.
 * @param {boolean|undefined} periodic Whether the axis is periodic; only `true` normalizes.
 * @param {number} parameter Unclamped surface parameter.
 * @returns {number} Parameter passed to knot span lookup and the Eval reduction.
 * @private
 */
function resolveSurfaceAxisParameter(knotVector, degree, periodic, parameter) {
    return periodic === true ? BsplineAdaptorBoundary.normalizePeriodicLocalParameter(knotVector, degree, parameter) : parameter
}

/**
 * Evaluates a surface point by reducing the control lattice along each axis in turn.
 *
 * @param {object} surface Direct B-spline support descriptor.
 * @param {number[]} uv Unclamped surface parameters.
 * @returns {number[]|null} Cartesian position, or null when the required poles are unavailable.
 */
export function directSurfaceValue(surface, uv) {
    if (!Array.isArray(surface.controlPoints) || !Array.isArray(surface.controlPoints[0])) {
        return null
    }
    const rowCount = surface.controlPoints.length
    const columnCount = surface.controlPoints[0].length
    if (rowCount === 0 || columnCount === 0) {
        return null
    }
    const uDegree = surface.uDegree
    const vDegree = surface.vDegree
    // Both axes are located before either result is checked, in U then V order.
    const uParameter = resolveSurfaceAxisParameter(surface.uKnotVector, uDegree, surface.uPeriodic, uv[0])
    const uSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, uDegree, uParameter, uParameter)
    const vParameter = resolveSurfaceAxisParameter(surface.vKnotVector, vDegree, surface.vPeriodic, uv[1])
    const vSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, vDegree, vParameter, vParameter)
    if (uSpan === null || vSpan === null) {
        return null
    }
    const uStart = uSpan - uDegree
    const vStart = vSpan - vDegree

    // Spline evaluation setup checks local weights with local floating-point spacing and treats
    // locally uniform rational patches as Cartesian before evaluating the lattice.
    let rational = false
    if (surface.weights) {
        const firstRow = resolveOrderedControlIndex(uStart, rowCount, surface.uPeriodic)
        const firstColumn = resolveOrderedControlIndex(vStart, columnCount, surface.vPeriodic)
        const weight = surface.weights[firstRow]?.[firstColumn]
        // Reject weights at or below the smallest positive normal double.
        // Preserve the existing general evaluator for malformed or incomplete surfaces.
        if (!Number.isFinite(weight) || weight <= 2.2250738585072014e-308) {
            return null
        }
        const epsilon = BsplineKnotInsertion.knotComparisonEpsilon(weight)
        for (let uIndex = 0; uIndex <= uDegree && !rational; uIndex += 1) {
            for (let vIndex = 0; vIndex <= vDegree; vIndex += 1) {
                const row = resolveOrderedControlIndex(uStart + uIndex, rowCount, surface.uPeriodic)
                const column = resolveOrderedControlIndex(vStart + vIndex, columnCount, surface.vPeriodic)
                const candidateWeight = surface.weights[row]?.[column]
                if (!Number.isFinite(candidateWeight) || candidateWeight <= 2.2250738585072014e-308) {
                    return null
                }
                if (Math.abs(candidateWeight - weight) > epsilon) {
                    rational = true
                    break
                }
            }
        }
    }

    // The solver evaluates the lower-degree direction first; ties select U.
    const uFirst = uDegree <= vDegree
    const firstDegree = uFirst ? uDegree : vDegree
    const secondDegree = uFirst ? vDegree : uDegree
    const uKnots = BsplineSurfacePolynomial.copyCacheKnots(
        surface.uKnotVector, uSpan, uDegree, BsplineSurfacePolynomial.ensureScratch(uKnotScratch, 2 * uDegree)
    )
    const vKnots = BsplineSurfacePolynomial.copyCacheKnots(
        surface.vKnotVector, vSpan, vDegree, BsplineSurfacePolynomial.ensureScratch(vKnotScratch, 2 * vDegree)
    )
    const dimension = rational ? 4 : 3
    const poles = BsplineSurfacePolynomial.ensureScratch(latticeScratch, (firstDegree + 1) * (secondDegree + 1) * dimension)
    let poleIndex = 0
    for (let firstIndex = 0; firstIndex <= firstDegree; firstIndex += 1) {
        for (let secondIndex = 0; secondIndex <= secondDegree; secondIndex += 1) {
            const row = resolveOrderedControlIndex(uStart + (uFirst ? firstIndex : secondIndex), rowCount, surface.uPeriodic)
            const column = resolveOrderedControlIndex(
                vStart + (uFirst ? secondIndex : firstIndex),
                columnCount,
                surface.vPeriodic
            )
            const point = surface.controlPoints[row]?.[column]
            if (!point) {
                return null
            }
            if (rational) {
                const weight = surface.weights[row][column]
                poles[poleIndex] = point[0] * weight
                poles[poleIndex + 1] = point[1] * weight
                poles[poleIndex + 2] = point[2] * weight
                poles[poleIndex + 3] = weight
                poleIndex += 4
            } else {
                poles[poleIndex] = point[0]
                poles[poleIndex + 1] = point[1]
                poles[poleIndex + 2] = point[2]
                poleIndex += 3
            }
        }
    }
    evaluateLattice(uFirst ? uParameter : vParameter, firstDegree, uFirst ? uKnots : vKnots, dimension * (secondDegree + 1), poles)
    evaluateLattice(uFirst ? vParameter : uParameter, secondDegree, uFirst ? vKnots : uKnots, dimension, poles)
    const weight = rational ? poles[3] : 1
    return [poles[0] / weight, poles[1] / weight, poles[2] / weight]
}
