import { resolveBsplineSurfaceClosure } from './surface-closure.mjs'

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
