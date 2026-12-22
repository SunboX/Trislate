/**
 * Detects when a tangential-deflection walk no longer moves ahead in the curve parameter.
 *
 * The walk shortens each step until the chord meets the deflection and angle limits. With enormous coordinates
 * a small fixed deflection can need more points than the parameter can tell apart, or it is smaller than the
 * rounding error of the points. The walk would then accept points almost without end, all of them within one
 * parameter tolerance.
 */
export class WalkProgress {
    /**
     * Number of consecutive steps that may stay within one parameter tolerance.
     *
     * Such short steps are valid in front of a kink, because every chord across the kink fails. The trial step
     * is never below the tolerance, and the walk halves it until it ends before the kink. Each accepted step
     * therefore covers at least half of the remaining distance. A binary64 number has 53 significant bits, so
     * 53 halvings use up its precision, and a longer series of short steps does not lead to a kink.
     */
    static #APPROACH_STEPS = 53

    #tolerance
    // State at the last progress, and the number of accepted steps since then.
    #parameter
    #pointCount = 1
    #steps = 0

    /**
     * Starts at the first parameter of a walk, which the walk has already retained.
     * @param {number} firstParameter Lower end of the walked interval.
     * @param {number} tolerance Smallest difference between two distinct parameters.
     */
    constructor(firstParameter, tolerance) {
        this.#parameter = firstParameter
        this.#tolerance = tolerance
    }

    /**
     * Records the end of an accepted step.
     * @param {number} parameter Parameter reached by the walk. NaN counts as no progress.
     * @param {number} pointCount Number of parameters the walk has retained so far.
     * @returns {boolean} False once the walk is stuck and has to be finished.
     */
    advance(parameter, pointCount) {
        if (parameter - this.#parameter >= this.#tolerance) {
            this.#parameter = parameter
            this.#pointCount = pointCount
            this.#steps = 0
            return true
        }
        this.#steps += 1
        return this.#steps <= WalkProgress.#APPROACH_STEPS
    }

    /**
     * Completes the parameters of a stuck walk.
     *
     * Everything retained after the last progress lies within the parameter tolerance and is dropped.
     * Each remaining smooth part of the curve becomes one interval. The interval refinement that follows the
     * walk can divide these intervals, and its number of points is limited.
     * @param {number[]} parameters Retained parameters in ascending order, updated in place.
     * @param {number[]} intervals Ascending bounds of the continuity intervals of the curve.
     * @param {number} lastParameter Upper end of the walked interval.
     * @returns {void}
     */
    finish(parameters, intervals, lastParameter) {
        parameters.length = this.#pointCount
        for (const parameter of [this.#parameter, ...intervals]) {
            if (parameter - parameters[parameters.length - 1] >= this.#tolerance && lastParameter - parameter >= this.#tolerance) {
                parameters.push(parameter)
            }
        }
        parameters.push(lastParameter)
    }
}
