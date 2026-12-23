import { BsplineKnotInsertion } from '../../../curves/bspline-knots.mjs'
import { BsplineSurfaceBasisCache } from './surface-evaluation-basis-cache.mjs'
import { BsplineSurfacePolynomial, BsplineEvaluationTrace } from './surface-evaluation-polynomials.mjs'
import { BsplineAdaptorBoundary } from '../adaptors/adaptor-boundary-state.mjs'
import { LineRevolutionGeometry } from '../../analytic/adaptors/revolution-parameters.mjs'
import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { CachedSurfaceEvaluation } from './surface-evaluation-cache.mjs'
import { BsplineProjectionResolution } from '../projection/surface-projection-resolution.mjs'
import { resolveBsplineSurfaceEvaluationContext, normalizeCacheAxisParameter } from './surface-evaluation-context.mjs'
import { SurfacePointAdaptorContext, resolveOrderedWorkingBsplineSurface } from '../adaptors/surface-adaptor.mjs'
import { regularNormalFromSurfaceTangents } from '../../analytic/evaluation/surface-sample.mjs'

/**
 * Evaluates a homogeneous surface point using scalar reductions.
 * @param {object} surface Transferred B-spline support.
 * @param {number[]} uv Surface parameters, including analytic continuation.
 * @returns {number[]} Direct Cartesian point.
 */
export function evaluateBsplineSurfaceDirectPoint(surface, uv) {
    const [u, v] = BsplineSurfaceBasisCache.resolveEvaluationUv(surface, uv, false)
    const uSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, u)
    const vSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, v)
    return evaluateBsplineSurfaceDirectPointAtSpans(surface, u, v, uSpan, vSpan)
}

/**
 * Uses the adjusted parameters and explicit flat-knot indices passed to B-spline surface point evaluation by surface grid evaluation.
 * @param {object} surface Support surface descriptor for this operation with `uDegree`, `vDegree`, `controlPoints`.
 * @param {number} u U coordinate in the surface parameter space.
 * @param {number} v V coordinate in the surface parameter space.
 * @param {number} uSpan U span used by the operation.
 * @param {number} vSpan V span used by the operation.
 * @returns {number[]} B-spline surface direct point at spans.
 */
function evaluateBsplineSurfaceDirectPointAtSpans(surface, u, v, uSpan, vSpan) {
    const uFirst = surface.uDegree <= surface.vDegree
    const firstDegree = uFirst ? surface.uDegree : surface.vDegree
    const secondDegree = uFirst ? surface.vDegree : surface.uDegree
    const firstKnots = BsplineSurfacePolynomial.buildCacheKnots(uFirst ? surface.uKnotVector : surface.vKnotVector, uFirst ? uSpan : vSpan, firstDegree)
    const secondKnots = BsplineSurfacePolynomial.buildCacheKnots(uFirst ? surface.vKnotVector : surface.uKnotVector, uFirst ? vSpan : uSpan, secondDegree)
    const points = []
    const weights = []
    for (let first = 0; first <= firstDegree; first += 1) {
        for (let second = 0; second <= secondDegree; second += 1) {
            const ui = BsplineSurfaceBasisCache.resolveControlIndex(
                uSpan - surface.uDegree + (uFirst ? first : second),
                surface.controlPoints.length,
                surface.uPeriodic
            )
            const vi = BsplineSurfaceBasisCache.resolveControlIndex(
                vSpan - surface.vDegree + (uFirst ? second : first),
                surface.controlPoints[0].length,
                surface.vPeriodic
            )
            points.push(surface.controlPoints[ui][vi])
            weights.push(surface.weights?.[ui]?.[vi] ?? 1)
        }
    }
    const rational = weights.some((value) => Math.abs(value - weights[0]) > BsplineKnotInsertion.knotComparisonEpsilon(weights[0]))
    const dimension = rational ? 4 : 3
    // Flatten the poles in the same order and with the same products as the former flatMap,
    // without per-pole temporary arrays: homogeneous (x*w, y*w, z*w, w) when rational.
    const poles = []
    for (let index = 0; index < points.length; index += 1) {
        const point = points[index]
        if (rational) {
            const poleWeight = weights[index]
            for (let axis = 0; axis < point.length; axis += 1) {
                poles.push(point[axis] * poleWeight)
            }
            poles.push(poleWeight)
        } else {
            for (let axis = 0; axis < point.length; axis += 1) {
                poles.push(point[axis])
            }
        }
    }
    BsplineSurfacePolynomial.applyEvaluationAtOffset(uFirst ? u : v, firstDegree, firstKnots, dimension * (secondDegree + 1), poles, 0)
    BsplineSurfacePolynomial.applyEvaluationAtOffset(uFirst ? v : u, secondDegree, secondKnots, dimension, poles, 0)
    const weight = rational ? poles[3] : 1
    // Fresh result array: callers may retain the returned point.
    return [poles[0] / weight, poles[1] / weight, poles[2] / weight]
}

/** Evaluates parameter grids on curves, swept surfaces, and revolutions. */
export class BsplineCurveGrid {
    /**
     * Groups consecutive curve parameters by the active knot span.
     * Cache the local polynomial once the span has at least two samples.
     * A singleton uses direct evaluation from the expanded knot sequence.
     * Normalize periodic parameters before selecting either path.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `knotVector`, `degree`.
     * @param {number[]} parameters Parameters used by the operation.
     * @returns {unknown} Value produced by the current B-spline curve grid points.
     */
    static evaluateBsplineCurveGridPoints(curve, parameters) {
        if (curve?.type !== 'bspline_curve' || !Array.isArray(parameters) || !parameters.length) {
            return []
        }
        const adjusted = parameters.map((parameter) => BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter(curve, parameter))
        const spans = adjusted.map((parameter, index) => BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, curve.degree, parameter, parameters[index]))
        if (spans.some((span) => span === null)) {
            return []
        }
        const result = new Array(parameters.length)
        let first = 0
        while (first < parameters.length) {
            let last = first + 1
            while (last < parameters.length && spans[last] === spans[first]) {
                last++
            }
            const useCache = last - first >= 2
            const spanStart = curve.knotVector[spans[first]]
            const spanLength = curve.knotVector[spans[first] + 1] - spanStart
            // Grid span selection retains the original parameter for epsilon. Cache
            // construction independently locates the first adjusted parameter. Keep
            // the cache block and its separately computed local coordinates.
            for (let i = first; i < last; i++) {
                result[i] = useCache
                    ? BsplineCurve.evaluateCachedGridPoint(
                          curve,
                          adjusted[first],
                          spanLength > 0 ? (adjusted[i] - spanStart) / spanLength : 0,
                          adjusted[i]
                      )
                    : BsplineCurve.evaluateParametricPosition(curve, adjusted[i], { clampParameter: false }, spans[i])
            }
            first = last
        }
        return result
    }

    /**
     * Applies extrusion grid evaluator's one curve batch followed by V translations.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`, `extrusionVector`.
     * @param {number[]} uParameters U parameters used by the operation.
     * @param {number[]} vParameters V parameters used by the operation.
     * @returns {unknown} Value produced by the current B-spline extrusion grid.
     */
    static evaluateBsplineExtrusionGrid(surface, uParameters, vParameters) {
        const basis = BsplineCurveGrid.evaluateBsplineCurveGridPoints(surface.basisCurve, uParameters)
        const direction = surface.extrusionVector
        return basis.map((point) =>
            vParameters.map((v) => [point[0] + v * direction[0], point[1] + v * direction[1], point[2] + v * direction[2]])
        )
    }

    /**
     * Applies revolution grid evaluator's one meridian batch followed by rotations.
     * @param {object} surface Revolution with a B-spline meridian.
     * @param {number[]} uParameters Rotation angles.
     * @param {number[]} vParameters Meridian grid parameters.
     * @returns {number[][][]} Independent grid points.
     */
    static evaluateBsplineRevolutionGrid(surface, uParameters, vParameters) {
        const meridian = BsplineCurveGrid.evaluateBsplineCurveGridPoints(surface.basisCurve, vParameters)
        return uParameters.map((u) => LineRevolutionGeometry.rotateRevolutionMeridian(surface, meridian, u))
    }
}

/**
 * Evaluates a surface grid in consecutive blocks sharing one pair of knot spans.
 * Use a cached polynomial if the product of U and V sample counts is
 * at least two. Singleton blocks use direct tensor-product evaluation.
 *
 * @param {object} surface Transferred B-spline support.
 * @param {number[]} uParameters Ordered U grid parameters.
 * @param {number[]} vParameters Ordered V grid parameters.
 * @returns {number[][][]} Grid in U-major order.
 */
export function evaluateBsplineSurfaceGrid(surface, uParameters, vParameters) {
    const grid = prepareGridEvaluation(surface, uParameters, vParameters)
    const { uStates, vStates, options, retainColumnPolynomial } = grid
    return uStates.map((u) =>
        vStates.map((v) =>
            u.runSize * v.runSize >= 2
                ? CachedSurfaceEvaluation.evaluateCachedPointAtSpans(
                      grid.surface, u.parameter, v.parameter, u.cacheSpan, v.cacheSpan, options, u.local, v.local, retainColumnPolynomial ? v : null
                  )
                : evaluateBsplineSurfaceDirectPointAtSpans(grid.surface, u.parameter, v.parameter, u.span, v.span)
        )
    )
}

/**
 * Writes {@link evaluateBsplineSurfaceGrid}'s points straight into packed storage.
 * Nodes are evaluated in the same U-major order through the same cached or direct path,
 * so retained span rows and adaptor caches evolve identically; no point array is built
 * for a cached block.
 *
 * @param {object} surface Transferred B-spline support.
 * @param {number[]} uParameters Ordered U grid parameters.
 * @param {number[]} vParameters Ordered V grid parameters.
 * @param {Float64Array} out Packed destination; node `(i, j)` writes XYZ from `(i * vParameters.length + j) * stride + offset`.
 * @param {number} stride Scalars per node slot in `out`.
 * @param {number} offset Index of X inside one node slot.
 * @returns {number[]|null} Ascending node indices left unwritten where the nested grid holds null, or null when every node was written.
 */
export function fillBsplineSurfaceGrid(surface, uParameters, vParameters, out, stride, offset) {
    const grid = prepareGridEvaluation(surface, uParameters, vParameters)
    const { uStates, vStates, options, retainColumnPolynomial } = grid
    const vCount = vStates.length
    let missing = null
    // The support and the grid-lifetime options are fixed, and a context keeps one entry per support,
    // so every cached node resolves the same adaptor state. Resolve it at the first node that needs it,
    // exactly where the per-node lookup first ran; a grid without such a node never touches the context.
    let surfaceContext = null
    let contextResolved = false
    for (let uIndex = 0; uIndex < uStates.length; uIndex += 1) {
        const u = uStates[uIndex]
        const row = uIndex * vCount
        for (let vIndex = 0; vIndex < vCount; ) {
            const v = vStates[vIndex]
            const slot = (row + vIndex) * stride + offset
            if (u.runSize * v.runSize >= 2) {
                const next = vIndex + v.runSize
                let written = false
                if (u.cacheSpan !== null && v.cacheSpan !== null) {
                    if (!contextResolved) {
                        surfaceContext = resolveBsplineSurfaceEvaluationContext(grid.surface, options)?.resolveSurface(grid.surface) ?? null
                        contextResolved = true
                    }
                    // The axis states carry the parameters; passing them whole keeps the numbers unboxed.
                    written = fillCachedGridRun(
                        grid.surface, surfaceContext, u, vStates, vIndex, next, retainColumnPolynomial, out, slot, stride
                    )
                }
                for (; vIndex < next; vIndex += 1) {
                    if (!written) {
                        missing ??= []
                        missing.push(row + vIndex)
                    }
                }
            } else {
                const point = evaluateBsplineSurfaceDirectPointAtSpans(grid.surface, u.parameter, v.parameter, u.span, v.span)
                out[slot] = point[0]
                out[slot + 1] = point[1]
                out[slot + 2] = point[2]
                vIndex += 1
            }
        }
    }
    return missing
}

/**
 * Writes the consecutive cached point evaluation nodes of one grid row that lie in the same span pair.
 * B-spline surface grid evaluator evaluates a span block with one B-spline surface patch cache. The polynomial, its
 * reduction axis and the trace switches are therefore resolved once for the run; each node performs the
 * arithmetic of {@link CachedSurfaceEvaluation.evaluateCachedGridPointInto} in the same order. The span
 * entry ends with the first-axis row of the last node, as after separate node evaluations.
 * @param {object} surface Valid B-spline support.
 * @param {object|null} surfaceContext Adaptor context of this exact support resolved once for the grid, or null.
 * @param {{parameter: number, cacheSpan: number, local: number}} uState U axis state of the row.
 * @param {({parameter: number, cacheSpan: number, local: number} & import('./types.mjs').GridColumnPolynomial)[]} vStates All V
 * axis states; the run shares one non-null cache span.
 * @param {number} first Index of the first node's V state.
 * @param {number} last Index after the last node's V state, greater than `first`.
 * @param {boolean} retainColumns Whether V is reduced first and its states retain their rows across the U-major grid.
 * @param {Float64Array} out Packed destination.
 * @param {number} outOffset Index receiving X of the first node.
 * @param {number} stride Scalars per node slot in `out`.
 * @returns {boolean} Whether the nodes were written; false exactly where the span pair has no polynomial.
 * @private
 */
function fillCachedGridRun(surface, surfaceContext, uState, vStates, first, last, retainColumns, out, outOffset, stride) {
    if (BsplineEvaluationTrace.resolveTraceFlags().bsplineCache) {
        let written = true
        for (let index = first; index < last; index += 1) {
            const vState = vStates[index]
            const slot = outOffset + (index - first) * stride
            written = CachedSurfaceEvaluation.evaluateCachedGridPointInto(
                surface, surfaceContext, uState, vState, retainColumns ? vState : null, out, slot
            )
        }
        return written
    }
    const spanEntry = CachedSurfaceEvaluation.resolveSpanPolynomial(surface, surfaceContext, uState.cacheSpan, vStates[first].cacheSpan)
    if (spanEntry === null) {
        return false
    }
    const { cache, dimension, uDegree, vDegree } = spanEntry
    const isRational = Boolean(surface.weights)
    // Local surface polynomial evaluation reduces the larger degree first; the grid supplies both local coordinates.
    const evaluatesUFirst = spanEntry.maxDegreeAxis === 'u'
    const maxDegree = evaluatesUFirst ? uDegree : vDegree
    const minDegree = evaluatesUFirst ? vDegree : uDegree
    const rowLength = dimension * (minDegree + 1)
    const uLocal = uState.local
    let offset = outOffset
    for (let index = first; index < last; index += 1) {
        const vState = vStates[index]
        const maxParameter = evaluatesUFirst ? uLocal : vState.local
        const minParameter = evaluatesUFirst ? vState.local : uLocal
        // The owner of the first-axis row: the column in a retained grid, otherwise the span entry. Both
        // rows are pure functions of the span cache and the parameter; Object.is keeps signed zero and NaN.
        let coefficients
        if (retainColumns) {
            coefficients = vState.coefficients
            if (vState.spanPolynomial !== spanEntry || !Object.is(vState.polynomialParameter, maxParameter)) {
                coefficients = evaluateFirstAxisRow(maxParameter, maxDegree, rowLength, cache, coefficients)
                vState.spanPolynomial = spanEntry
                vState.polynomialParameter = maxParameter
                vState.coefficients = coefficients
            }
        } else {
            coefficients = spanEntry.pointPolynomialCoefficients
            if (coefficients === null || !Object.is(spanEntry.pointPolynomialParameter, maxParameter)) {
                coefficients = evaluateFirstAxisRow(maxParameter, maxDegree, rowLength, cache, coefficients)
                spanEntry.pointPolynomialParameter = maxParameter
                spanEntry.pointPolynomialCoefficients = coefficients
            }
        }
        // The descending Horner recurrence of evaluateCachePolynomialInto for each second-axis component.
        let power = minDegree * dimension
        let x = coefficients[power]
        let y = coefficients[power + 1]
        let z = coefficients[power + 2]
        if (isRational) {
            let weight = coefficients[power + 3]
            while (power > 0) {
                power -= dimension
                x = x * minParameter + coefficients[power]
                y = y * minParameter + coefficients[power + 1]
                z = z * minParameter + coefficients[power + 2]
                weight = weight * minParameter + coefficients[power + 3]
            }
            // coordinate division in local surface polynomial evaluation uses the actual weight, not its reciprocal.
            out[offset] = x / weight
            out[offset + 1] = y / weight
            out[offset + 2] = z / weight
        } else {
            while (power > 0) {
                power -= dimension
                x = x * minParameter + coefficients[power]
                y = y * minParameter + coefficients[power + 1]
                z = z * minParameter + coefficients[power + 2]
            }
            out[offset] = x
            out[offset + 1] = y
            out[offset + 2] = z
        }
        offset += stride
    }
    if (retainColumns) {
        const column = vStates[last - 1]
        spanEntry.pointPolynomialCoefficients = copyFirstAxisRow(column.coefficients, spanEntry.pointPolynomialCoefficients)
        spanEntry.pointPolynomialParameter = column.polynomialParameter
    }
    return true
}

/**
 * Reduces the first tensor axis of a span polynomial into storage of the row's owner.
 * @param {number} parameter Local coordinate on the first axis.
 * @param {number} degree Degree of the first axis.
 * @param {number} rowLength Number of scalars in the reduced row.
 * @param {number[]} cache Span polynomial coefficients.
 * @param {number[]|null} target Owner's existing row storage, overwritten when its length fits, or null.
 * @returns {number[]} Storage holding the row.
 * @private
 */
function evaluateFirstAxisRow(parameter, degree, rowLength, cache, target) {
    return target === null || target.length !== rowLength
        ? BsplineSurfacePolynomial.evaluateCachePolynomial(parameter, degree, rowLength, cache)
        : BsplineSurfacePolynomial.evaluateCachePolynomialInto(parameter, degree, rowLength, cache, target)
}

/**
 * Copies a grid column's row into the storage of its span entry, so neither owner aliases the other.
 * @param {number[]} source Column row.
 * @param {number[]|null} target Span entry's row storage, overwritten when its length fits, or null.
 * @returns {number[]} Storage holding the copied row.
 * @private
 */
function copyFirstAxisRow(source, target) {
    if (target === null || target.length !== source.length) {
        return source.slice()
    }
    for (let index = 0; index < source.length; index += 1) {
        target[index] = source[index]
    }
    return target
}

/**
 * Resolves the support, axis span states and grid-lifetime cache shared by both grid evaluators.
 * @param {object} surface Transferred B-spline support.
 * @param {number[]} uParameters Ordered U grid parameters.
 * @param {number[]} vParameters Ordered V grid parameters.
 * @returns {{surface: object, uStates: ReturnType<typeof buildGridAxisStates>, vStates: ReturnType<typeof buildGridAxisStates>, options: {evaluationContext: object}, retainColumnPolynomial: boolean}} Grid evaluation state.
 * @private
 */
function prepareGridEvaluation(surface, uParameters, vParameters) {
    // B-spline surface discards weights when neither axis is rational.
    if (surface.weights && !BsplineProjectionResolution.isSurfaceAxisRational(surface, 0) && !BsplineProjectionResolution.isSurfaceAxisRational(surface, 1)) {
        surface = { ...surface, weights: null }
    }
    const uStates = buildGridAxisStates(surface, uParameters, 0)
    const vStates = buildGridAxisStates(surface, vParameters, 1)
    // Surface grid evaluation constructs a B-spline surface patch cache for the complete grid. Bounding-box
    // sampling also needs that lifetime when no outer surface adaptor is active.
    const options = { evaluationContext: resolveBsplineSurfaceEvaluationContext(surface) ?? new SurfacePointAdaptorContext(surface) }
    // Local surface polynomial evaluation reduces the larger degree first, choosing V
    // on ties. In a U-major grid every column then shares that fixed V.
    const retainColumnPolynomial = surface.uDegree <= surface.vDegree && uStates.length > 1
    return { surface, uStates, vStates, options, retainColumnPolynomial }
}

/**
 * Retains the consecutive span-group sizes independently on each grid axis.
 * @param {object} surface B-spline support.
 * @param {number[]} parameters Ordered grid parameters.
 * @param {0|1} axis Surface axis.
 * @returns {({parameter:number,span:number,cacheSpan:number,local:number,runSize:number} & import('./types.mjs').GridColumnPolynomial)[]} Normalized span states.
 * @private
 */
function buildGridAxisStates(surface, parameters, axis) {
    const knots = axis === 0 ? surface.uKnotVector : surface.vKnotVector
    const degree = axis === 0 ? surface.uDegree : surface.vDegree
    const periodic = axis === 0 ? surface.uPeriodic : surface.vPeriodic
    const descriptor = { periodic, degree, knotVector: knots }
    const lower = knots[degree]
    const upper = knots[knots.length - degree - 1]
    const states = parameters.map((value) => {
        const parameter = periodic ? BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter(descriptor, value) : value
        const span = BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter, value)
        const halfLength = 0.5 * (knots[span + 1] - knots[span])
        const local = (parameter - (knots[span] + halfLength)) / halfLength
        let cacheSpan = span
        if (periodic && (value < lower || value > upper)) {
            // Coefficient cache construction locates the already adjusted coordinate with its own epsilon.
            const buildParameter = normalizeCacheAxisParameter(parameter, lower, upper)
            cacheSpan = BsplineSurfacePolynomial.locateCacheSpan(knots, degree, BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter(descriptor, buildParameter), buildParameter)
        }
        // V states also serve as GridColumnPolynomial owners in the U-major grid.
        return { parameter, span, cacheSpan, local, runSize: 1, spanPolynomial: null, polynomialParameter: 0, coefficients: null }
    })
    for (let first = 0; first < states.length;) {
        let last = first + 1
        while (last < states.length && states[last].span === states[first].span) {
            last += 1
        }
        for (let index = first; index < last; index += 1) {
            states[index].runSize = last - first
            // Each U row rebuilds from its current U and the first adjusted V of the run.
            if (axis === 1) {
                states[index].cacheSpan = states[first].cacheSpan
            }
        }
        first = last
    }
    return states
}

/**
 * Returns the regular normal accepted by surface normal estimation, or null for its nonzero statuses.
 *
 * Check angular deviation only where the normal is regular. Select the knot side for
 * first-order surface evaluation using machine precision. A strict span search
 * or a cached polynomial can change this result. Singular and quasi-singular
 * second-order estimates cannot trigger an angular link split.
 *
 * @param {object} surface B-spline surface descriptor in source units.
 * @param {number[]} uv Surface parameter pair.
 * @param {number} [workingScale=1] Source-to-working-unit scale.
 * @returns {number[]|null} Regular unit normal, or null when the solver skips the angular test.
 */
export function evaluateBsplineRegularNormal(surface, uv, workingScale = 1) {
    const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(resolveOrderedWorkingBsplineSurface(surface, workingScale), uv, {
        clampUv: false,
        derivativeOrder: 1
    })
    if (!state) {
        return null
    }
    return regularNormalFromSurfaceTangents(state.tangentU, state.tangentV)
}
