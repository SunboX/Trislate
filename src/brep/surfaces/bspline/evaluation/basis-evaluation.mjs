/** Evaluates B-spline basis functions and derivatives on their active support. */
export class BsplineBasis {
    /**
     * Evaluates the non-zero basis functions for one B-spline span.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} degree B-spline degree.
     * @returns {number[]} Basis function values.
     */
    static evaluateBasisFunctions(knotVector, span, parameter, degree) {
        if (degree === 1) {
            return BsplineBasis.#evaluateLinearBsplineBasisFunctions(knotVector, span, parameter)
        }
        if (degree === 2) {
            return BsplineBasis.#evaluateQuadraticBsplineBasisFunctions(knotVector, span, parameter)
        }
        if (degree === 3) {
            return BsplineBasis.#evaluateCubicBsplineBasisFunctions(knotVector, span, parameter)
        }

        const basis = new Array(degree + 1).fill(0)
        const left = new Array(degree + 1).fill(0)
        const right = new Array(degree + 1).fill(0)
        basis[0] = 1

        for (let level = 1; level <= degree; level += 1) {
            left[level] = parameter - knotVector[span + 1 - level]
            right[level] = knotVector[span + level] - parameter
            let saved = 0
            for (let basisIndex = 0; basisIndex < level; basisIndex += 1) {
                const denominator = right[basisIndex + 1] + left[level - basisIndex]
                const value = denominator === 0 ? 0 : basis[basisIndex] / denominator
                basis[basisIndex] = saved + right[basisIndex + 1] * value
                saved = left[level - basisIndex] * value
            }
            basis[level] = saved
        }

        return basis
    }

    /**
     * Evaluates basis values while optionally reusing degree-fixed scratch arrays.
     *
     * The returned basis array remains caller-owned because exact-parameter caches retain it. Only the
     * temporary knot-distance arrays are reused.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} degree B-spline degree.
     * @param {object|null} [workspace=null] Optional degree-matched scratch workspace.
     * @returns {number[]} Basis function values.
     */
    static evaluateBasisFunctionsWithWorkspace(knotVector, span, parameter, degree, workspace = null) {
        if (degree === 1) {
            return BsplineBasis.#evaluateLinearBsplineBasisFunctions(knotVector, span, parameter)
        }
        if (degree === 2) {
            return BsplineBasis.#evaluateQuadraticBsplineBasisFunctions(knotVector, span, parameter)
        }
        if (degree === 3) {
            return BsplineBasis.#evaluateCubicBsplineBasisFunctions(knotVector, span, parameter)
        }

        const basis = new Array(degree + 1).fill(0)
        const matchingWorkspace = workspace?.degree === degree ? workspace : null
        const left = matchingWorkspace?.basisLeft ?? new Array(degree + 1).fill(0)
        const right = matchingWorkspace?.basisRight ?? new Array(degree + 1).fill(0)
        basis[0] = 1

        for (let level = 1; level <= degree; level += 1) {
            left[level] = parameter - knotVector[span + 1 - level]
            right[level] = knotVector[span + level] - parameter
            let saved = 0
            for (let basisIndex = 0; basisIndex < level; basisIndex += 1) {
                const denominator = right[basisIndex + 1] + left[level - basisIndex]
                const value = denominator === 0 ? 0 : basis[basisIndex] / denominator
                basis[basisIndex] = saved + right[basisIndex + 1] * value
                saved = left[level - basisIndex] * value
            }
            basis[level] = saved
        }

        return basis
    }

    /**
     * Evaluates the non-zero basis-function derivatives for one B-spline span.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} degree B-spline degree.
     * @param {number} derivativeOrder Highest derivative order to evaluate.
     * @returns {number[][]} Basis-function derivatives per order.
     */
    static evaluateBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder) {
        if (degree === 1) {
            return BsplineBasis.#evaluateLinearBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder)
        }
        if (degree === 2) {
            return BsplineBasis.#evaluateQuadraticBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder)
        }
        if (degree === 3) {
            return BsplineBasis.#evaluateCubicBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder)
        }

        const maxOrder = Math.max(0, Math.min(derivativeOrder, degree))
        const ndu = Array.from({ length: degree + 1 }, () => new Array(degree + 1).fill(0))
        const left = new Array(degree + 1).fill(0)
        const right = new Array(degree + 1).fill(0)
        const derivatives = Array.from({ length: maxOrder + 1 }, () => new Array(degree + 1).fill(0))
        const work = Array.from({ length: 2 }, () => new Array(degree + 1).fill(0))
        return BsplineBasis.#evaluateFixedWorkspaceBsplineBasisFunctionDerivatives(
            knotVector,
            span,
            parameter,
            degree,
            maxOrder,
            ndu,
            left,
            right,
            derivatives,
            work
        )
    }

    /**
     * Evaluates basis derivatives while optionally reusing degree-fixed scratch arrays.
     *
     * Derivative rows remain freshly allocated and caller-owned. The reusable workspace contains only
     * the temporary basis triangle, knot distances, and two-row derivative work buffer.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} degree B-spline degree.
     * @param {number} derivativeOrder Highest derivative order to evaluate.
     * @param {object|null} [workspace=null] Optional degree-matched scratch workspace.
     * @returns {number[][]} Basis-function derivatives per order.
     */
    static evaluateBasisFunctionDerivativesWithWorkspace(
        knotVector,
        span,
        parameter,
        degree,
        derivativeOrder,
        workspace = null
    ) {
        if (degree === 1) {
            return BsplineBasis.#evaluateLinearBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder)
        }
        if (degree === 2) {
            return BsplineBasis.#evaluateQuadraticBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder)
        }
        if (degree === 3) {
            return BsplineBasis.#evaluateCubicBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder)
        }

        const maxOrder = Math.max(0, Math.min(derivativeOrder, degree))
        const matchingWorkspace = workspace?.degree === degree ? workspace : null
        const ndu = matchingWorkspace?.derivativeNdu ?? Array.from({ length: degree + 1 }, () => new Array(degree + 1).fill(0))
        const left = matchingWorkspace?.derivativeLeft ?? new Array(degree + 1).fill(0)
        const right = matchingWorkspace?.derivativeRight ?? new Array(degree + 1).fill(0)
        const derivatives = Array.from({ length: maxOrder + 1 }, () => new Array(degree + 1).fill(0))
        const work = matchingWorkspace?.derivativeWork ?? Array.from({ length: 2 }, () => new Array(degree + 1).fill(0))
        return BsplineBasis.#evaluateFixedWorkspaceBsplineBasisFunctionDerivatives(
            knotVector,
            span,
            parameter,
            degree,
            maxOrder,
            ndu,
            left,
            right,
            derivatives,
            work
        )
    }

    /**
     * Creates reusable scratch arrays for one fixed high-degree basis evaluator.
     *
     * @param {number} degree B-spline degree owned by the workspace.
     * @returns {object} Degree-fixed basis and derivative scratch storage.
     */
    static createBasisEvaluationWorkspace(degree) {
        const resolvedDegree = Math.max(0, Math.floor(Number(degree) || 0))
        const size = resolvedDegree + 1
        return {
            degree: resolvedDegree,
            basisLeft: new Array(size).fill(0),
            basisRight: new Array(size).fill(0),
            derivativeNdu: Array.from({ length: size }, () => new Array(size).fill(0)),
            derivativeLeft: new Array(size).fill(0),
            derivativeRight: new Array(size).fill(0),
            derivativeWork: Array.from({ length: 2 }, () => new Array(size).fill(0))
        }
    }

    /**
     * Evaluates linear basis values with the generic Cox-de Boor statement order unrolled.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @returns {number[]} Two linear basis values.
     * @private
     */
    static #evaluateLinearBsplineBasisFunctions(knotVector, span, parameter) {
        const basis = [1, 0]
        const left = [0, 0]
        const right = [0, 0]

        left[1] = parameter - knotVector[span]
        right[1] = knotVector[span + 1] - parameter
        let saved = 0
        const denominator = right[1] + left[1]
        const value = denominator === 0 ? 0 : basis[0] / denominator
        basis[0] = saved + right[1] * value
        saved = left[1] * value
        basis[1] = saved

        return basis
    }

    /**
     * Evaluates quadratic basis values with the generic Cox-de Boor statement order unrolled.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @returns {number[]} Three quadratic basis values.
     * @private
     */
    static #evaluateQuadraticBsplineBasisFunctions(knotVector, span, parameter) {
        const basis = [1, 0, 0]
        const left = [0, 0, 0]
        const right = [0, 0, 0]

        left[1] = parameter - knotVector[span]
        right[1] = knotVector[span + 1] - parameter
        let saved = 0
        let denominator = right[1] + left[1]
        let value = denominator === 0 ? 0 : basis[0] / denominator
        basis[0] = saved + right[1] * value
        saved = left[1] * value
        basis[1] = saved

        left[2] = parameter - knotVector[span - 1]
        right[2] = knotVector[span + 2] - parameter
        saved = 0
        denominator = right[1] + left[2]
        value = denominator === 0 ? 0 : basis[0] / denominator
        basis[0] = saved + right[1] * value
        saved = left[2] * value
        denominator = right[2] + left[1]
        value = denominator === 0 ? 0 : basis[1] / denominator
        basis[1] = saved + right[2] * value
        saved = left[1] * value
        basis[2] = saved

        return basis
    }

    /**
     * Evaluates cubic basis values with the generic Cox-de Boor statement order unrolled.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @returns {number[]} Four cubic basis values.
     * @private
     */
    static #evaluateCubicBsplineBasisFunctions(knotVector, span, parameter) {
        // Each level starts with a +0 carry. Keep that addition to preserve the sign of zero at a knot.
        const left1 = parameter - knotVector[span]
        const right1 = knotVector[span + 1] - parameter
        let denominator = right1 + left1
        let value = denominator === 0 ? 0 : 1 / denominator
        let basis0 = 0 + right1 * value
        let basis1 = left1 * value

        const left2 = parameter - knotVector[span - 1]
        const right2 = knotVector[span + 2] - parameter
        denominator = right1 + left2
        value = denominator === 0 ? 0 : basis0 / denominator
        basis0 = 0 + right1 * value
        let carry = left2 * value
        denominator = right2 + left1
        value = denominator === 0 ? 0 : basis1 / denominator
        basis1 = carry + right2 * value
        const basis2 = left1 * value

        const left3 = parameter - knotVector[span - 2]
        const right3 = knotVector[span + 3] - parameter
        denominator = right1 + left3
        value = denominator === 0 ? 0 : basis0 / denominator
        basis0 = 0 + right1 * value
        carry = left3 * value
        denominator = right2 + left2
        value = denominator === 0 ? 0 : basis1 / denominator
        basis1 = carry + right2 * value
        carry = left2 * value
        denominator = right3 + left1
        value = denominator === 0 ? 0 : basis2 / denominator
        return [basis0, basis1, carry + right3 * value, left1 * value]
    }

    /**
     * Evaluates linear basis derivatives with fixed workspaces.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} derivativeOrder Highest derivative order to evaluate.
     * @returns {number[][]} Linear basis derivatives per order.
     * @private
     */
    static #evaluateLinearBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder) {
        const degree = 1
        const maxOrder = Math.max(0, Math.min(derivativeOrder, degree))
        const derivatives =
            maxOrder === 0
                ? [[0, 0]]
                : [
                      [0, 0],
                      [0, 0]
                  ]
        return BsplineBasis.#evaluateFixedWorkspaceBsplineBasisFunctionDerivatives(
            knotVector,
            span,
            parameter,
            degree,
            maxOrder,
            [
                [0, 0],
                [0, 0]
            ],
            [0, 0],
            [0, 0],
            derivatives,
            [
                [0, 0],
                [0, 0]
            ]
        )
    }

    /**
     * Evaluates quadratic basis derivatives with fixed workspaces.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} derivativeOrder Highest derivative order to evaluate.
     * @returns {number[][]} Quadratic basis derivatives per order.
     * @private
     */
    static #evaluateQuadraticBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder) {
        const degree = 2
        const maxOrder = Math.max(0, Math.min(derivativeOrder, degree))
        const derivatives =
            maxOrder === 0
                ? [[0, 0, 0]]
                : maxOrder === 1
                  ? [
                        [0, 0, 0],
                        [0, 0, 0]
                    ]
                  : [
                        [0, 0, 0],
                        [0, 0, 0],
                        [0, 0, 0]
                    ]
        return BsplineBasis.#evaluateFixedWorkspaceBsplineBasisFunctionDerivatives(
            knotVector,
            span,
            parameter,
            degree,
            maxOrder,
            [
                [0, 0, 0],
                [0, 0, 0],
                [0, 0, 0]
            ],
            [0, 0, 0],
            [0, 0, 0],
            derivatives,
            [
                [0, 0, 0],
                [0, 0, 0]
            ]
        )
    }

    /**
     * Evaluates cubic basis derivatives with fixed workspaces.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} derivativeOrder Highest derivative order to evaluate.
     * @returns {number[][]} Cubic basis derivatives per order.
     * @private
     */
    static #evaluateCubicBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder) {
        const degree = 3
        const maxOrder = Math.max(0, Math.min(derivativeOrder, degree))
        const derivatives = Array.from({ length: maxOrder + 1 }, () => [0, 0, 0, 0])
        return BsplineBasis.#evaluateFixedWorkspaceBsplineBasisFunctionDerivatives(
            knotVector,
            span,
            parameter,
            degree,
            maxOrder,
            [
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0]
            ],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            derivatives,
            [
                [0, 0, 0, 0],
                [0, 0, 0, 0]
            ]
        )
    }

    /**
     * Runs the generic derivative statement order against caller-provided workspaces.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} degree B-spline degree.
     * @param {number} maxOrder Clamped derivative order.
     * @param {number[][]} ndu Basis triangle workspace.
     * @param {number[]} left Left knot-distance workspace.
     * @param {number[]} right Right knot-distance workspace.
     * @param {number[][]} derivatives Derivative result rows.
     * @param {number[][]} work Two-row derivative workspace.
     * @returns {number[][]} Basis-function derivatives per order.
     * @private
     */
    static #evaluateFixedWorkspaceBsplineBasisFunctionDerivatives(
        knotVector,
        span,
        parameter,
        degree,
        maxOrder,
        ndu,
        left,
        right,
        derivatives,
        work
    ) {
        ndu[0][0] = 1

        for (let level = 1; level <= degree; level += 1) {
            left[level] = parameter - knotVector[span + 1 - level]
            right[level] = knotVector[span + level] - parameter
            let saved = 0
            for (let basisIndex = 0; basisIndex < level; basisIndex += 1) {
                ndu[level][basisIndex] = right[basisIndex + 1] + left[level - basisIndex]
                const value = ndu[level][basisIndex] === 0 ? 0 : ndu[basisIndex][level - 1] / ndu[level][basisIndex]
                ndu[basisIndex][level] = saved + right[basisIndex + 1] * value
                saved = left[level - basisIndex] * value
            }
            ndu[level][level] = saved
        }

        for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
            derivatives[0][basisIndex] = ndu[basisIndex][degree]
        }

        for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
            let currentRow = 0
            let nextRow = 1
            work[0][0] = 1
            for (let order = 1; order <= maxOrder; order += 1) {
                let derivative = 0
                const rowIndex = basisIndex - order
                const degreeIndex = degree - order
                if (basisIndex >= order) {
                    work[nextRow][0] = work[currentRow][0] / ndu[degreeIndex + 1][rowIndex]
                    derivative = work[nextRow][0] * ndu[rowIndex][degreeIndex]
                }

                const startIndex = rowIndex >= -1 ? 1 : -rowIndex
                const endIndex = basisIndex - 1 <= degreeIndex ? order - 1 : degree - basisIndex
                for (let index = startIndex; index <= endIndex; index += 1) {
                    work[nextRow][index] = (work[currentRow][index] - work[currentRow][index - 1]) / ndu[degreeIndex + 1][rowIndex + index]
                    derivative += work[nextRow][index] * ndu[rowIndex + index][degreeIndex]
                }

                if (basisIndex <= degreeIndex) {
                    work[nextRow][order] = -work[currentRow][order - 1] / ndu[degreeIndex + 1][basisIndex]
                    derivative += work[nextRow][order] * ndu[basisIndex][degreeIndex]
                }

                derivatives[order][basisIndex] = derivative
                const previousRow = currentRow
                currentRow = nextRow
                nextRow = previousRow
            }
        }

        let factor = degree
        for (let order = 1; order <= maxOrder; order += 1) {
            for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
                derivatives[order][basisIndex] *= factor
            }
            factor *= degree - order
        }

        return derivatives
    }
}
