import { resolveBsplineSurfaceEvaluationContext } from './evaluation/surface-evaluation-context.mjs'
import { evaluateBsplineIsoLattice, BsplineProjectionResolution } from './projection/surface-projection-resolution.mjs'
import { BsplineKnotInsertion } from '../../curves/bspline-knots.mjs'
import { CachedSurfaceEvaluation } from './evaluation/surface-evaluation-cache.mjs'
import { BsplineIsoProjection } from './projection/surface-iso-curve-projection.mjs'
import { GeometryMath } from '../analytic/vector-utils.mjs'
import { evaluateBsplineSurfaceDirectPoint } from './evaluation/surface-grid-evaluation.mjs'

const boundaryIsosByContext = new WeakMap()

/**
 * Retains boundary iso geometry and a conservative bounding box in a surface operation.
 * Surface bounding box calculation uses 3D curve bounding box expansion with linear tolerance.
 * Intersect the sampled bounds with the control point hull before adding the tolerance.
 * The expanded full hull therefore proves a subset of the box rejection decisions,
 * without approximating the curve or excluding any curve the implementation projects.
 * @param {object} surface B-spline support.
 * @param {0|1} fixedAxis Fixed parameter axis.
 * @param {0|1} side Lower or upper natural boundary.
 * @returns {{isoCurve: object|null, min: number[], max: number[]}|null} Internal read-only boundary geometry.
 */
export function resolveBsplineBoundaryIso(surface, fixedAxis, side) {
    const context = resolveBsplineSurfaceEvaluationContext(surface)?.resolveSurface(surface)
    let entries = context ? boundaryIsosByContext.get(context) : null
    if (entries?.[fixedAxis * 2 + side]) {
        return entries[fixedAxis * 2 + side]
    }
    const domain = fixedAxis === 0 ? surface.uDomain : surface.vDomain
    const isoCurve = evaluateBsplineIsoLattice(surface, fixedAxis, domain[side])
    if (!isoCurve || isoCurve.weights?.some((weight) => !Number.isFinite(weight) || weight <= 0)) {
        return null
    }
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (const pole of isoCurve.poles) {
        for (let axis = 0; axis < 3; axis += 1) {
            if (!Number.isFinite(pole[axis])) {
                return null
            }
            min[axis] = Math.min(min[axis], pole[axis])
            max[axis] = Math.max(max[axis], pole[axis])
        }
    }
    // Expanded bounding box limits expands its coordinates by the stored linear tolerance gap.
    for (let axis = 0; axis < 3; axis += 1) {
        min[axis] -= 1e-7
        max[axis] += 1e-7
    }
    const entry = { isoCurve, min, max }
    if (context) {
        if (!entries) {
            entries = new Array(4)
            boundaryIsosByContext.set(context, entries)
        }
        entries[fixedAxis * 2 + side] = entry
    }
    return entry
}

/**
 * Returns bounding box distance to a point for a finite, closed box.
 * @param {{ isoCurve: object|null, min: number[], max: number[] }} box Input box supplying `min`, `max`.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @returns {number} Value.
 */
export function boundaryIsoBoxDistance(box, point) {
    let squareDistance = 0
    for (let axis = 0; axis < 3; axis += 1) {
        const delta =
            point[axis] < box.min[axis] ? box.min[axis] - point[axis] : point[axis] > box.max[axis] ? point[axis] - box.max[axis] : 0
        squareDistance += delta * delta
    }
    return Math.sqrt(squareDistance)
}

/**
 * Tests an untrimmed B-spline surface for closure along U or V.
 *
 * Measure closure from geometry independently of STEP's descriptive flags. Precision,
 * poles and coincidenceTolerance must use the same length unit; working geometry uses millimetres.
 * The returned gap remains the measured boundary gap even when the midpoint test rejects closure.
 *
 * @param {object} surface B-spline evaluator descriptor with natural parameter domains.
 * @param {0|1} axis Direction to test, U or V.
 * @param {number} [precision=1e-7] Requested geometric closure tolerance.
 * @param {number} [coincidenceTolerance=1e-7] Geometric coincidenceTolerance expressed in the descriptor's length unit.
 * @returns {{closed: boolean, geometricallyClosed: boolean, gap: number}} Closure decision and diagnostic gap.
 */
export function resolveBsplineSurfaceClosure(surface, axis, precision = 1e-7, coincidenceTolerance = 1e-7) {
    const domain = axis === 0 ? surface.uDomain : surface.vDomain
    const periodic = axis === 0 ? surface.uPeriodic : surface.vPeriodic
    const effectiveSupportSurface =
        BsplineProjectionResolution.isSurfaceAxisRational(surface, 0) || BsplineProjectionResolution.isSurfaceAxisRational(surface, 1) ? surface : { ...surface, weights: null }
    if (periodic || areBoundaryIsoCurvesEqual(effectiveSupportSurface, axis, domain, coincidenceTolerance)) {
        return { closed: true, geometricallyClosed: true, gap: 0 }
    }

    const axisPoleCount = axis === 0 ? surface.controlPoints.length : surface.controlPoints[0].length
    if (axisPoleCount < 3) {
        return { closed: false, geometricallyClosed: false, gap: Math.sqrt(Number.MAX_VALUE) }
    }
    const degree = axis === 0 ? surface.uDegree : surface.vDegree
    const multiplicities = axis === 0 ? surface.uMultiplicities : surface.vMultiplicities
    const knots = axis === 0 ? surface.uKnotVector : surface.vKnotVector
    const firstMultiplicity = multiplicities?.[0] ?? knots.filter((value) => value === knots[0]).length
    const lastMultiplicity = multiplicities?.at(-1) ?? knots.filter((value) => value === knots.at(-1)).length
    const usesValues = BsplineProjectionResolution.isSurfaceAxisRational(surface, axis) || firstMultiplicity !== degree + 1 || lastMultiplicity !== degree + 1
    let maximumSquared = -1
    let middleSquared = -1
    if (usesValues) {
        const orthogonalKnots = (axis === 0 ? surface.vKnots : surface.uKnots) ?? [
            ...new Set(axis === 0 ? surface.vKnotVector : surface.uKnotVector)
        ]
        const parameters = [orthogonalKnots[0]]
        for (let index = 1; index < orthogonalKnots.length; index += 1) {
            parameters.push(0.5 * (orthogonalKnots[index - 1] + orthogonalKnots[index]))
        }
        for (let index = 0; index < parameters.length; index += 1) {
            const orthogonal = parameters[index]
            // Closure test along U uses the cached adaptor for the first probe and direct surface point evaluation
            // for subsequent probes; V closure test retains the adaptor throughout.
            const evaluate = axis === 0 && index > 0 ? evaluateBsplineSurfaceDirectPoint : CachedSurfaceEvaluation.evaluateCachedPoint
            const first = evaluate(effectiveSupportSurface, axis === 0 ? [domain[0], orthogonal] : [orthogonal, domain[0]], { clampUv: false })
            const last = evaluate(effectiveSupportSurface, axis === 0 ? [domain[1], orthogonal] : [orthogonal, domain[1]], { clampUv: false })
            const distance = GeometryMath.pointDistanceSquared(first, last)
            if (distance > maximumSquared) {
                maximumSquared = distance
                const midpoint = (domain[0] + domain[1]) / 2
                const middle = evaluate(effectiveSupportSurface, axis === 0 ? [midpoint, orthogonal] : [orthogonal, midpoint], { clampUv: false })
                middleSquared = GeometryMath.pointDistanceSquared(first, middle)
            }
        }
    } else {
        const count = axis === 0 ? surface.controlPoints[0].length : surface.controlPoints.length
        const middleIndex = Math.floor(axisPoleCount / 2)
        for (let index = 0; index < count; index += 1) {
            const first = axis === 0 ? surface.controlPoints[0][index] : surface.controlPoints[index][0]
            const last = axis === 0 ? surface.controlPoints.at(-1)[index] : surface.controlPoints[index].at(-1)
            const distance = GeometryMath.pointDistanceSquared(first, last)
            if (distance > maximumSquared) {
                maximumSquared = distance
                const middle = axis === 0 ? surface.controlPoints[middleIndex][index] : surface.controlPoints[index][middleIndex]
                middleSquared = GeometryMath.pointDistanceSquared(first, middle)
            }
        }
    }
    const gap = Math.sqrt(maximumSquared)
    const rejectedByMiddle = middleSquared > 0 && gap > Math.sqrt(middleSquared)
    return { closed: !rejectedByMiddle && gap <= Math.max(precision, coincidenceTolerance), geometricallyClosed: false, gap }
}

/**
 * Applies surface closure tests along U and V for natural face construction.
 * For face construction, accept a periodic axis directly. Otherwise compare
 * only the B-spline curves on the opposite boundaries.
 * @param {object} surface B-spline descriptor in the same length unit as coincidenceTolerance.
 * @param {0|1} axis U or V direction.
 * @param {number} [coincidenceTolerance=1e-7] linear tolerance in descriptor units.
 * @returns {boolean} Whether face construction shares the opposite boundary edges.
 */
export function isBsplineSurfaceAxisClosed(surface, axis, coincidenceTolerance = 1e-7) {
    const periodic = axis === 0 ? surface.uPeriodic : surface.vPeriodic
    const domain = axis === 0 ? surface.uDomain : surface.vDomain
    const effectiveSupportSurface =
        BsplineProjectionResolution.isSurfaceAxisRational(surface, 0) || BsplineProjectionResolution.isSurfaceAxisRational(surface, 1) ? surface : { ...surface, weights: null }
    return Boolean(periodic) || areBoundaryIsoCurvesEqual(effectiveSupportSurface, axis, domain, coincidenceTolerance)
}

/**
 * Compares boundary iso poles and weights as B-spline equality test does.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {number} axis Axis used by the operation.
 * @param {number[]} domain Admissible parameter range for the operation.
 * @param {number} coincidenceTolerance linear tolerance used by the operation.
 * @returns {boolean} Whether the operation succeeds.
 */
function areBoundaryIsoCurvesEqual(surface, axis, domain, coincidenceTolerance) {
    const first = BsplineIsoProjection.resolveIsoCurvePoles(surface, axis, domain[0])
    const last = BsplineIsoProjection.resolveIsoCurvePoles(surface, axis, domain[1])
    if (!first || !last || first.poles.length !== last.poles.length) {
        return false
    }
    const firstRational = hasVaryingWeights(first.weights)
    if (firstRational !== hasVaryingWeights(last.weights)) {
        return false
    }
    for (let index = 0; index < first.poles.length; index += 1) {
        for (let component = 0; component < 3; component += 1) {
            if (Math.abs(first.poles[index][component] - last.poles[index][component]) > coincidenceTolerance) {
                return false
            }
        }
        if (firstRational && Math.abs(first.weights[index] - last.weights[index]) > BsplineKnotInsertion.knotComparisonEpsilon(first.weights[index])) {
            return false
        }
    }
    return true
}

/**
 * Resolves the rational flag retained by the iso curve constructor.
 * @param {number[]|null} weights Weights used by the operation.
 * @returns {boolean} Whether the input meets the varying weights condition.
 */
function hasVaryingWeights(weights) {
    if (!weights) {
        return false
    }
    for (let index = 1; index < weights.length; index += 1) {
        if (Math.abs(weights[index] - weights[index - 1]) > BsplineKnotInsertion.knotComparisonEpsilon(weights[index - 1])) {
            return true
        }
    }
    return false
}

/** Converts eligible closed surface axes to periodic knot domains. */
export class PeriodicBsplineTransfer {
    /**
     * Applies the closed-surface conversion performed during face transfer.
     *
     * STEP geometry conversion first creates the B-spline described by STEP. STEP face transfer then
     * calls periodic surface conversion, which detects geometrically closed axes and
     * converts eligible non-periodic supports before any face sampling begins.
     *
     * @param {object} surface STEP-created B-spline surface descriptor.
     * @param {{multiplicities: number[], knots: number[]}} uData Unique U knot data.
     * @param {{multiplicities: number[], knots: number[]}} vData Unique V knot data.
     * @param {number} [lengthUnitScale=1] STEP-to-working coordinate scale.
     * @returns {object} Face-transfer surface descriptor.
     */
    static convertClosedBsplineFaceSurfaceToPeriodic(surface, uData, vData, lengthUnitScale = 1) {
        // STEP face transfer calls periodic conversion after STEP geometry conversion has scaled the
        // control net. The linear tolerance is fixed in those working coordinates.
        const working =
            lengthUnitScale === 1
                ? surface
                : {
                      ...surface,
                      controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * lengthUnitScale)))
                  }
        const [uClosed, vClosed] = [0, 1].map((axis) => resolveBsplineSurfaceClosure(working, axis, 1e-7).closed)
        let converted = surface

        if (uClosed && !surface.uPeriodic && surface.controlPoints.length > 3) {
            converted = PeriodicBsplineTransfer.#convertBsplineTransferAxisToPeriodic(converted, 'u', uData)
        }
        if (vClosed && !surface.vPeriodic && (surface.controlPoints[0]?.length ?? 0) > 3) {
            converted = PeriodicBsplineTransfer.#convertBsplineTransferAxisToPeriodic(converted, 'v', vData)
        }

        return converted
    }

    /**
     * Builds expanded knot sequence output for a periodic B-spline axis.
     *
     * @param {number[]} knots Unique knot values.
     * @param {number[]} multiplicities Unique knot multiplicities.
     * @param {number} degree B-spline degree.
     * @returns {number[]} Expanded periodic knot sequence.
     * @internal
     */
    static buildPeriodicBsplineKnotVector(knots, multiplicities, degree) {
        const extensionCount = degree + 1 - multiplicities[0]
        const period = knots[knots.length - 1] - knots[0]
        const leadingSource = PeriodicBsplineTransfer.#collectPeriodicExtensionKnots(knots, multiplicities, extensionCount, -1)
        const trailingSource = PeriodicBsplineTransfer.#collectPeriodicExtensionKnots(knots, multiplicities, extensionCount, 1)
        const middle = []
        for (let index = 0; index < knots.length; index += 1) {
            for (let repeat = 0; repeat < multiplicities[index]; repeat += 1) {
                middle.push(knots[index])
            }
        }

        return [...leadingSource.reverse().map((knot) => knot - period), ...middle, ...trailingSource.map((knot) => knot + period)]
    }

    /**
     * Converts one eligible surface axis with periodic surface conversion semantics.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {'u'|'v'} axis Parameter axis.
     * @param {{multiplicities: number[], knots: number[]}} axisData Unique knot data.
     * @returns {object} Converted surface, or the original descriptor when the evaluator rejects conversion.
     * @private
     */
    static #convertBsplineTransferAxisToPeriodic(surface, axis, axisData) {
        const degree = axis === 'u' ? surface.uDegree : surface.vDegree
        let knots = axisData.knots.slice()
        let multiplicities = axisData.multiplicities.slice()
        const firstMultiplicity = multiplicities[0]
        const lastMultiplicity = multiplicities[multiplicities.length - 1]

        if (firstMultiplicity === degree + 1 && lastMultiplicity === degree + 1) {
            multiplicities[0] = degree
            multiplicities[multiplicities.length - 1] = degree
        } else {
            if (firstMultiplicity > degree || lastMultiplicity > degree + 1) {
                return surface
            }

            const firstKnotIndex = PeriodicBsplineTransfer.#findFirstBsplineBoundaryKnotIndex(degree, multiplicities)
            const lastKnotIndex = PeriodicBsplineTransfer.#findLastBsplineBoundaryKnotIndex(degree, multiplicities)
            knots = knots.slice(firstKnotIndex, lastKnotIndex + 1)
            multiplicities = multiplicities.slice(firstKnotIndex, lastKnotIndex + 1)
            const periodicEndMultiplicity = Math.min(degree, Math.max(multiplicities[0], multiplicities[multiplicities.length - 1]))
            multiplicities[0] = periodicEndMultiplicity
            multiplicities[multiplicities.length - 1] = periodicEndMultiplicity
        }

        // The closing knot repeats the first boundary of the periodic basis.
        // Exclude that occurrence when sizing the pole and weight arrays.
        const poleCount = multiplicities.slice(0, -1).reduce((sum, multiplicity) => sum + multiplicity, 0)
        const controlPoints =
            axis === 'u' ? surface.controlPoints.slice(0, poleCount) : surface.controlPoints.map((row) => row.slice(0, poleCount))
        const weights = surface.weights
            ? axis === 'u'
                ? surface.weights.slice(0, poleCount)
                : surface.weights.map((row) => row.slice(0, poleCount))
            : null
        const knotVector = PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree)
        const domain = [knots[0], knots[knots.length - 1]]

        return axis === 'u'
            ? {
                  ...surface,
                  controlPoints,
                  weights,
                  uClosed: true,
                  uPeriodic: true,
                  uKnots: knots,
                  uMultiplicities: multiplicities,
                  uKnotVector: knotVector,
                  uDomain: domain
              }
            : {
                  ...surface,
                  controlPoints,
                  weights,
                  vClosed: true,
                  vPeriodic: true,
                  vKnots: knots,
                  vMultiplicities: multiplicities,
                  vKnotVector: knotVector,
                  vDomain: domain
              }
    }

    /**
     * Finds the first active non-periodic unique knot.
     *
     * @param {number} degree B-spline degree.
     * @param {number[]} multiplicities Unique knot multiplicities.
     * @returns {number} Zero-based unique knot index.
     * @private
     */
    static #findFirstBsplineBoundaryKnotIndex(degree, multiplicities) {
        let index = 0
        let sum = multiplicities[index]
        while (sum <= degree && index + 1 < multiplicities.length) {
            index += 1
            sum += multiplicities[index]
        }
        return index
    }

    /**
     * Finds the last active non-periodic unique knot.
     *
     * @param {number} degree B-spline degree.
     * @param {number[]} multiplicities Unique knot multiplicities.
     * @returns {number} Zero-based unique knot index.
     * @private
     */
    static #findLastBsplineBoundaryKnotIndex(degree, multiplicities) {
        let index = multiplicities.length - 1
        let sum = multiplicities[index]
        while (sum <= degree && index > 0) {
            index -= 1
            sum += multiplicities[index]
        }
        return index
    }

    /**
     * Collects unique-knot repetitions used to extend a periodic flat-knot sequence.
     *
     * @param {number[]} knots Unique knot values.
     * @param {number[]} multiplicities Unique knot multiplicities.
     * @param {number} count Required extension value count.
     * @param {-1|1} direction Traversal direction from the neighboring period.
     * @returns {number[]} Source knot values in traversal order.
     * @private
     */
    static #collectPeriodicExtensionKnots(knots, multiplicities, count, direction) {
        const result = []
        let index = direction < 0 ? knots.length - 2 : 1
        // Expanded knot sequence also consumes the natural endpoint knot when
        // there are no interior knots (a single-span C0 periodic support).
        while (result.length < count && index >= 0 && index < knots.length) {
            for (let repeat = 0; repeat < multiplicities[index] && result.length < count; repeat += 1) {
                result.push(knots[index])
            }
            index += direction
        }
        return result
    }
}

/**
 * Tests B-spline surface continuity against C0 continuity.
 * Knot distribution analysis considers multiplicities strictly inside the natural
 * parameter interval. Its First/last active U knot index bounds omit unclamped boundary
 * knots; periodic endpoints are omitted as well, even at a repeated seam.
 * @param {object} surface B-spline surface descriptor.
 * @returns {boolean} Whether either parameter direction is only C0 continuous.
 */
export function isBsplineSurfaceC0(surface) {
    return ['u', 'v'].some((axis) => {
        const degree = surface[`${axis}Degree`]
        const knots = surface[`${axis}KnotVector`] ?? []
        const domain = surface[`${axis}Domain`] ?? [knots[degree], knots.at(-degree - 1)]
        const multiplicities = new Map()
        for (const knot of knots) {
            multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
        }
        return [...multiplicities].some(([knot, count]) => knot > domain[0] && knot < domain[1] && count >= degree)
    })
}

/**
 * Expands one STEP quasi-uniform surface axis into compact knot data.
 *
 * Bounded surface conversion uses poleCount - degree + 1 evenly spaced knots,
 * with multiplicity one internally and degree + one at both endpoints. Rational
 * and polynomial surfaces use the same conversion before STEP B-spline surface construction.
 *
 * @param {number} degree Surface degree along this axis.
 * @param {number} poleCount Number of poles along this axis.
 * @returns {{knots: number[], multiplicities: number[]}|null} Implicit knot data.
 */
export function buildStepQuasiUniformSurfaceKnotData(degree, poleCount) {
    if (!Number.isInteger(degree) || degree <= 0 || !Number.isInteger(poleCount) || poleCount <= degree) {
        return null
    }
    const knotCount = poleCount - degree + 1
    const knots = Array.from({ length: knotCount }, (_, index) => index)
    const multiplicities = Array(knotCount).fill(1)
    multiplicities[0] = degree + 1
    multiplicities[knotCount - 1] = degree + 1
    return { knots, multiplicities }
}

/**
 * Converts a STEP Bezier axis exactly as bounded surface conversion does.
 * @param {number} degree Declared axis degree, validated by the B-spline constructor.
 * @returns {{knots: number[], multiplicities: number[]}} Clamped unit-domain knot data.
 */
export function buildStepBezierSurfaceKnotData(degree) {
    return { knots: [0, 1], multiplicities: [degree + 1, degree + 1] }
}
