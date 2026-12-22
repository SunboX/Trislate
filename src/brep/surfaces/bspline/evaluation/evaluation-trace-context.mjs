import { BsplineSurfacePolynomial } from './surface-evaluation-polynomials.mjs'

/** Scopes B-spline evaluation flags and curve-cache diagnostics. */
export class BsplineEvaluationTrace {
    static #activeFlags = null
    // Whether an operation scope is active and neither curve cache diagnostic is enabled.
    static #quiet = false

    /**
     * Captures evaluator diagnostics once for a synchronous meshing operation.
     * Trace sessions likewise establish their settings before entering the numerical loops.
     * Standalone evaluator calls continue to observe the current environment on each call.
     * @template T
     * @param {function(): T} operation Synchronous import preparation or mesh job.
     * @returns {T} Operation result.
     */
    static withTraceContext(operation) {
        if (BsplineEvaluationTrace.#activeFlags) {
            return operation()
        }
        const flags = BsplineEvaluationTrace.#readEvaluationTraceFlags()
        BsplineEvaluationTrace.#activeFlags = flags
        BsplineEvaluationTrace.#quiet = !flags.curveCache && !flags.isoCache
        try {
            return operation()
        } finally {
            BsplineEvaluationTrace.#activeFlags = null
            BsplineEvaluationTrace.#quiet = false
        }
    }

    /**
     * Reports whether curve cache evaluations need no diagnostics for the rest of the active operation.
     * Outside an operation scope the switches may change before every call, so the answer is false there.
     * @returns {boolean} Whether an operation scope is active without curve or iso cache tracing.
     */
    static get isQuiet() {
        return BsplineEvaluationTrace.#quiet
    }

    /**
     * Reports whether this operation can skip materializing tracing intermediates for surface cache evaluations.
     * @returns {boolean} True only inside an active trace scope without surface cache diagnostics.
     */
    static get isSurfaceQuiet() {
        return BsplineEvaluationTrace.#activeFlags !== null && !BsplineEvaluationTrace.#activeFlags.bsplineCache
    }

    /**
     * Returns active diagnostics, or current settings outside an operation scope.
     * @returns {unknown} Value produced by the current evaluation trace flags.
     */
    static resolveTraceFlags() {
        return BsplineEvaluationTrace.#activeFlags ?? BsplineEvaluationTrace.#readEvaluationTraceFlags()
    }

    /**
     * Evaluates one B-spline curve cache point while curve-cache or iso-cache tracing is active,
     * emitting the raw point before rational conversion and, for iso tracing, both representations.
     * @param {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry.
     * @param {number} localParameter Normalized parameter inside the span.
     * @param {number} traceParameter Curve or grid parameter reported by the diagnostic.
     * @param {number} span Located flat-knot span.
     * @param {{curveCache?: boolean, isoCache?: boolean}} traceFlags Active trace flags.
     * @returns {number[]} Newly owned Cartesian point.
     */
    static evaluateTracedCurveCachePoint(entry, localParameter, traceParameter, span, traceFlags) {
        const point = BsplineSurfacePolynomial.evaluateCachePolynomial(localParameter, entry.degree, entry.dimension, entry.coefficients)
        if (traceFlags.curveCache) {
            BsplineEvaluationTrace.traceCurveCachePoint(traceParameter, span, entry, localParameter, point)
        }
        if (entry.dimension === 4) {
            const homogeneous = traceFlags.isoCache ? point.slice() : null
            const weight = point[3]
            point[0] /= weight
            point[1] /= weight
            point[2] /= weight
            point.length = 3
            if (traceFlags.isoCache) {
                console.log(
                    'ISO_CACHE',
                    JSON.stringify({
                        localParameter,
                        spanLength: entry.spanLength,
                        coefficients: entry.coefficients,
                        homogeneous: [homogeneous],
                        cartesian: [point]
                    })
                )
            }
        }
        return point
    }

    /**
     * Emits the existing raw cache-point diagnostic before rational conversion.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} span Span used by the operation.
     * @param {{ spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[] }} entry Entry selected from the current index or cache.
     * @param {number} localParameter Local parameter used by the operation.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    static traceCurveCachePoint(parameter, span, entry, localParameter, point) {
        console.log(
            'CURVE_CACHE',
            JSON.stringify({
                parameter,
                span,
                spanStart: entry.spanStart,
                spanLength: entry.spanLength,
                localParameter,
                degree: entry.degree,
                dimension: entry.dimension,
                coefficients: entry.coefficients,
                point
            })
        )
    }

    /**
     * Reads diagnostic switches without accessing absent coordinate filters in ordinary imports.
     * @returns {{ bsplineCache: boolean, bsplineCacheU: number, bsplineCacheV: number, curveCache: boolean, isoCache: boolean, replayPoint: unknown }} Evaluation trace flags.
     */
    static #readEvaluationTraceFlags() {
        const environment = typeof process === 'undefined' ? null : process.env
        const bsplineCache = environment?.DEBUG_BSPLINE_CACHE === '1'
        return {
            bsplineCache,
            bsplineCacheU: bsplineCache ? Number(environment.DEBUG_BSPLINE_CACHE_U) : NaN,
            bsplineCacheV: bsplineCache ? Number(environment.DEBUG_BSPLINE_CACHE_V) : NaN,
            curveCache: environment?.DEBUG_CURVE_CACHE_COEFFICIENTS === '1',
            isoCache: environment?.DEBUG_ISO_CACHE === '1',
            replayPoint: environment?.DEBUG_REPLAY_POINT ?? ''
        }
    }
}
