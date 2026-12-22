import { solveBracketedFunctionRoot } from '../numeric/bracketed-function-root.mjs'

/**
 * Locates a stationary point with Brent's method applied to the first derivative.
 * @param {(parameter: number) => {derivative: number}} evaluate Returns the derivative at a trial parameter.
 * @param {number} bound1 First end of the derivative bracket.
 * @param {number} bound2 Other end of the bracket.
 * @param {number} tolerance Absolute parameter tolerance.
 * @returns {{root: number, value: number}|null} Stationary parameter and derivative, or null without a bracket or convergence.
 */
function bracketDerivative(evaluate, bound1, bound2, tolerance) {
    let a = bound1,
        root = bound2,
        fa = evaluate(a).derivative,
        error = evaluate(root).derivative
    if (fa * error > 0) {
        return null
    }
    let c = 0,
        d = 0,
        e = 0,
        fc = error
    for (let i = 1; i <= 100; i += 1) {
        if (error * fc > 0) {
            c = a
            fc = fa
            d = root - a
            e = d
        }
        if (Math.abs(fc) < Math.abs(fa)) {
            a = root
            root = c
            c = a
            fa = error
            error = fc
            fc = fa
        }
        const tol = 2 * 1e-12 * Math.abs(root) + 0.5 * tolerance,
            mid = 0.5 * (c - root)
        if (Math.abs(mid) <= tol || error === 0) {
            return { root, value: error }
        }
        if (Math.abs(e) >= tol && Math.abs(fa) > Math.abs(error)) {
            const s = error / fa
            let p, q
            if (a === c) {
                p = 2 * mid * s
                q = 1 - s
            } else {
                q = fa / fc
                const r = error / fc
                p = s * (2 * mid * q * (q - r) - (root - a) * (r - 1))
                q = (q - 1) * (r - 1) * (s - 1)
            }
            if (p > 0) {
                q = -q
            }
            p = Math.abs(p)
            const min1 = 3 * mid * q - Math.abs(tol * q),
                min2 = Math.abs(e * q)
            if (2 * p < (min1 < min2 ? min1 : min2)) {
                e = d
                d = p / q
            } else {
                d = mid
                e = d
            }
        } else {
            d = mid
            e = d
        }
        a = root
        fa = error
        root += Math.abs(d) > tol ? d : mid > 0 ? Math.abs(tol) : -Math.abs(tol)
        error = evaluate(root).derivative
    }
    return null
}

/**
 * Refines a sampled extremum with a derivative bracket and a golden-section search.
 * Retain any additional roots bracketed along the way and use slope magnitude to break close ties.
 * @param {(parameter: number) => {residual: number, derivative: number}} evaluate Signed line residual and derivative.
 * @param {(parameter: number) => number} value Scalar residual used for the golden-section search.
 * @param {number} lower First allowed curve parameter.
 * @param {number} upper Last allowed curve parameter.
 * @param {number} center Parameter of the sampled extremum.
 * @param {number} step Parameter spacing between neighboring samples.
 * @param {number} before Residual at the preceding sample.
 * @param {number} after Residual at the following sample.
 * @param {number} tolerance Parameter tolerance for sign-changing brackets.
 * @param {number} minimumStep Base step for the golden-section stopping criteria.
 * @param {number} rawTolerance Absolute parameter tolerance for locating a derivative zero.
 * @param {number} epsF Maximum absolute residual for accepting a stationary point as a root.
 * @param {typeof solveBracketedFunctionRoot} [solveRoot=solveBracketedFunctionRoot] Refines additional sign changes.
 * @returns {number[]} Parameters of the bracketed roots and any accepted tangency, or an empty array.
 */
export function resolveLineSampleExtremum(
    evaluate,
    value,
    lower,
    upper,
    center,
    step,
    before,
    after,
    tolerance,
    minimumStep,
    rawTolerance,
    epsF,
    solveRoot = solveBracketedFunctionRoot
) {
    let x0 = Math.max(lower, center - step),
        x3 = Math.min(upper, center + step)
    const out = [],
        derivativeRoot = bracketDerivative(evaluate, x0, x3, rawTolerance)
    let xDerivative = 0,
        valDerivative = 0,
        derivativeAtRoot = 0,
        hasDerivative = false
    if (derivativeRoot) {
        xDerivative = derivativeRoot.root
        valDerivative = Math.abs(value(xDerivative))
        if (valDerivative < epsF) {
            hasDerivative = true
            derivativeAtRoot = derivativeRoot.value
        }
    }
    const R = 0.61803399,
        C = 1 - R,
        tolCR = minimumStep * 10,
        tolX = 0.001 * minimumStep
    let f0 = before,
        f3 = after,
        x1,
        x2
    const minimize = f0 > 0
    if (Math.abs(x3 - center) > Math.abs(x0 - center)) {
        x1 = center
        x2 = center + C * (x3 - center)
    } else {
        x2 = center
        x1 = center - C * (center - x0)
    }
    let f1 = value(x1),
        f2 = value(x2)
    while (Math.abs(x3 - x0) > tolCR * (Math.abs(x1) + Math.abs(x2)) && Math.abs(x1 - x2) > tolX) {
        if ((minimize && f2 < f1) || (!minimize && f2 > f1)) {
            x0 = x1
            x1 = x2
            x2 = R * x1 + C * x3
            f0 = f1
            f1 = f2
            f2 = value(x2)
        } else {
            x3 = x2
            x2 = x1
            x1 = R * x2 + C * x0
            f3 = f2
            f2 = f1
            f1 = value(x1)
        }
        if (f1 * f0 < 0) {
            out.push(solveRoot(evaluate, x0, f0, x1, f1, tolerance))
        }
        if (f2 * f3 < 0) {
            out.push(solveRoot(evaluate, x2, f2, x3, f3, tolerance))
        }
    }
    let xGolden,
        valGolden,
        hasGolden = false
    if ((minimize && f1 < f2) || (!minimize && f1 > f2)) {
        if (Math.abs(f1) < epsF) {
            hasGolden = true
            xGolden = x1
            valGolden = Math.abs(f1)
        }
    } else if (Math.abs(f2) < epsF) {
        hasGolden = true
        xGolden = x2
        valGolden = Math.abs(f2)
    }
    if (hasDerivative && hasGolden) {
        if (valGolden - valDerivative > epsF) {
            out.push(xDerivative)
        } else if (valDerivative - valGolden > epsF) {
            out.push(xGolden)
        } else if (Math.abs(derivativeAtRoot) < Math.abs(evaluate(xGolden).derivative)) {
            out.push(xDerivative)
        } else {
            out.push(xGolden)
        }
    } else if (hasDerivative) {
        out.push(xDerivative)
    } else if (hasGolden) {
        out.push(xGolden)
    }
    return out
}
