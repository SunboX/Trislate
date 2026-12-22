import { BsplineSurfacePolynomial } from './surface-evaluation-polynomials.mjs'

/**
 * Records the cached surface derivatives at one selected UV for TRACE_CACHE diagnostics.
 * Only {@link CachedSurfaceEvaluation.evaluateCachedDerivativeStateInto} calls it, for the single UV that the
 * trace flags name; the untraced evaluator keeps its packed scratch arithmetic.
 */
export class SurfaceCacheDerivativeTrace {
    /**
     * Evaluates the cached derivative state with the TRACE_CACHE diagnostics of one selected UV.
     * Diagnostics keep fresh polynomial rows, including the full rational rectangle, so the trace
     * shows every intermediate. The returned values equal the untraced evaluation.
     * @param {object} surface B-spline surface descriptor.
     * @param {number} u Normalized U parameter.
     * @param {number} v Normalized V parameter.
     * @param {number} uSpan Located flat U knot interval.
     * @param {number} vSpan Located flat V knot interval.
     * @param {object} spanEntry Prepared span polynomial.
     * @param {number} localU Local U coordinate in the span polynomial.
     * @param {number} localV Local V coordinate in the span polynomial.
     * @param {number} maxDerivativeOrder Highest derivative order, from zero through two.
     * @returns {{point: number[], tangentU: number[], tangentV: number[], secondU: number[], crossDerivative: number[], secondV: number[]}} Cached derivative state.
     */
    static evaluate(surface, u, v, uSpan, vSpan, spanEntry, localU, localV, maxDerivativeOrder) {
        const {
            cache,
            dimension,
            uDegree,
            vDegree,
            centerU,
            centerV,
            halfSpanU,
            halfSpanV,
            inverseHalfSpanU,
            inverseHalfSpanV,
            maxDegreeAxis
        } = spanEntry
        const traceCacheEvaluation = true
        const spanStartU = surface.uKnotVector[uSpan]
        const spanStartV = surface.vKnotVector[vSpan]
        const spanLengthU = surface.uKnotVector[uSpan + 1] - spanStartU
        const spanLengthV = surface.vKnotVector[vSpan + 1] - spanStartV
        console.log(
            'TRACE_CACHE',
            JSON.stringify({
                u,
                v,
                uSpan,
                vSpan,
                spanStartU,
                spanLengthU,
                spanStartV,
                spanLengthV,
                centerU,
                centerV,
                halfSpanU,
                halfSpanV,
                inverseHalfSpanU,
                inverseHalfSpanV,
                localU,
                localV,
                dimension,
                uDegree,
                vDegree,
                maxDegreeAxis,
                uKnotVector: surface.uKnotVector,
                firstColumnPoles: surface.controlPoints.map((row) => row[0]),
                cache
            })
        )

        const evaluatesUFirst = maxDegreeAxis === 'u'
        const maxParameter = evaluatesUFirst ? localU : localV
        const minParameter = evaluatesUFirst ? localV : localU
        const maxDegree = evaluatesUFirst ? uDegree : vDegree
        const minDegree = evaluatesUFirst ? vDegree : uDegree
        const maxDerivatives = BsplineSurfacePolynomial.evaluateCachePolynomialDerivatives(
            maxParameter,
            maxDegree,
            dimension * (minDegree + 1),
            cache,
            maxDerivativeOrder
        )
        const evaluatedByMaxOrder = new Array(maxDerivativeOrder + 1)
        for (let maxOrder = 0; maxOrder <= maxDerivativeOrder; maxOrder += 1) {
            // A returned partial of total order n only depends on homogeneous partials of
            // total order <= n. The full rectangle is useful for the diagnostic trace.
            const minDerivativeOrder = traceCacheEvaluation && dimension === 4 ? maxDerivativeOrder : maxDerivativeOrder - maxOrder
            evaluatedByMaxOrder[maxOrder] =
                dimension === 3
                    ? BsplineSurfacePolynomial.evaluateThreeComponentCachePolynomialDerivatives(
                          minParameter,
                          minDegree,
                          maxDerivatives[maxOrder],
                          minDerivativeOrder
                      )
                    : BsplineSurfacePolynomial.evaluateCachePolynomialDerivatives(
                          minParameter,
                          minDegree,
                          dimension,
                          maxDerivatives[maxOrder],
                          minDerivativeOrder
                      )
        }
        // Surface polynomial evaluation passes the physical polynomial rows
        // directly to rational differentiation. Transposing before the quotient recurrence
        // interchanges two subtractions in the mixed partial when U is the outer axis.
        const cartesian =
            traceCacheEvaluation && dimension === 4
                ? evaluatedByMaxOrder.map((row) => row.map((tuple) => tuple.slice()))
                : evaluatedByMaxOrder
        if (dimension === 4 && maxDerivativeOrder > 0) {
            SurfaceCacheDerivativeTrace.#convertHomogeneousBsplineCacheDerivatives(cartesian)
        }

        const ordered = evaluatesUFirst
            ? Array.from({ length: maxDerivativeOrder + 1 }, (_, vOrder) =>
                  cartesian.map((row) => row[vOrder] ?? new Array(dimension).fill(0))
              )
            : cartesian
        const evaluatedByOrder =
            dimension === 4 && maxDerivativeOrder > 0 ? ordered.map((row) => row.map((tuple) => tuple.slice(0, 3))) : ordered
        console.log(
            'TRACE_CACHE_EVALUATION',
            JSON.stringify({ maxParameter, minParameter, maxDegree, minDegree, maxDerivatives, evaluatedByMaxOrder, evaluatedByOrder })
        )

        const value = cartesian[0][0]
        const point =
            dimension === 4 && maxDerivativeOrder === 0
                ? [value[0] / value[3], value[1] / value[3], value[2] / value[3]]
                : [value[0], value[1], value[2]]
        const firstU = evaluatesUFirst ? cartesian[1]?.[0] : cartesian[0][1]
        const firstV = evaluatesUFirst ? cartesian[0][1] : cartesian[1]?.[0]
        const secondU = evaluatesUFirst ? cartesian[2]?.[0] : cartesian[0][2]
        const secondV = evaluatesUFirst ? cartesian[0][2] : cartesian[2]?.[0]
        return {
            point,
            tangentU: SurfaceCacheDerivativeTrace.#scaledPartial(firstU, inverseHalfSpanU),
            tangentV: SurfaceCacheDerivativeTrace.#scaledPartial(firstV, inverseHalfSpanV),
            secondU: SurfaceCacheDerivativeTrace.#scaledPartial(secondU, inverseHalfSpanU * inverseHalfSpanU),
            crossDerivative: SurfaceCacheDerivativeTrace.#scaledPartial(
                maxDerivativeOrder === 2 ? cartesian[1][1] : null,
                inverseHalfSpanU * inverseHalfSpanV
            ),
            secondV: SurfaceCacheDerivativeTrace.#scaledPartial(secondV, inverseHalfSpanV * inverseHalfSpanV)
        }
    }

    /**
     * Returns an independently owned XYZ partial, including zero placeholders for unrequested orders.
     * @param {unknown[]} partial Partial used by the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {number[]} Value.
     */
    static #scaledPartial(partial, scale) {
        return partial ? [partial[0] * scale, partial[1] * scale, partial[2] * scale] : [0, 0, 0]
    }

    /**
     * Applies rational surface differentiation to private polynomial rows in their storage order.
     * Each four-component tuple owns separate storage, so XYZ may be replaced with its quotient
     * in place while W stays available for all later partials. Only the lower rectangle up to
     * the requested pair participates in its recurrence, including for a triangular result.
     * @param {number[][][]} rows Fresh homogeneous derivative tuples in outer/inner axis order.
     * @private
     * @returns {void}
     */
    static #convertHomogeneousBsplineCacheDerivatives(rows) {
        const inverse = 1 / rows[0][0][3]
        for (let outer = 0; outer < rows.length; outer += 1) {
            const row = rows[outer]
            for (let inner = 0; inner < row.length; inner += 1) {
                const derivative = row[inner]
                for (let priorOuter = 0; priorOuter <= outer; priorOuter += 1) {
                    const priorRow = rows[priorOuter]
                    const weightRow = rows[outer - priorOuter]
                    // Orders zero through two have one non-unit binomial coefficient, C(2, 1).
                    const outerFactor = outer === 2 && priorOuter === 1 ? 2 : 1
                    const count = priorOuter === outer ? inner : inner + 1
                    for (let priorInner = 0; priorInner < count; priorInner += 1) {
                        const innerFactor = inner === 2 && priorInner === 1 ? 2 : 1
                        const coefficient = outerFactor * innerFactor * weightRow[inner - priorInner][3]
                        const prior = priorRow[priorInner]
                        derivative[0] -= coefficient * prior[0]
                        derivative[1] -= coefficient * prior[1]
                        derivative[2] -= coefficient * prior[2]
                    }
                }
                derivative[0] *= inverse
                derivative[1] *= inverse
                derivative[2] *= inverse
            }
        }
    }
}
