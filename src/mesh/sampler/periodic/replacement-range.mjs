import { trimMatchingDomainPcurve } from '../pcurves/matching-domains.mjs'

/** Places copied periodic curve intervals into the retained edge range. */
export class PeriodicReplacementRange {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Copies one curve representation's interval through range fractions.
     * Edge range copy evaluates the endpoints even for alpha=0,beta=1;
     * the rounded upper endpoint is observable on generated seam representations.
     * @param {number} first Original representation's lower parameter.
     * @param {number} last Original representation's upper parameter.
     * @param {number} from Replacement's lower source parameter.
     * @param {number} to Replacement's upper source parameter.
     * @returns {number[]} Copied representation interval.
     */
    static copyEdgeReplacementRange(first, last, from, to) {
        const span = last - first
        return [first + ((from - first) / span) * span, first + ((to - first) / span) * span]
    }

    /**
     * Copies a periodic replacement edge's interval in transfer operation order.
     * Edge parameter transfer computes fractions in the original range;
     * Edge range copy evaluates those fractions before periodic placement.
     * @param {number} first Original edge first parameter.
     * @param {number} last Original edge last parameter.
     * @param {number} from Replacement lower parameter before range copying.
     * @param {number} to Replacement upper parameter before range copying.
     * @param {number} period Natural curve period.
     * @returns {number[]} Copied replacement interval.
     */
    static copyRange(first, last, from, to, period) {
        return PeriodicReplacementRange.placeRange(PeriodicReplacementRange.copyEdgeReplacementRange(first, last, from, to), [0, period], period)
    }

    /**
     * Places a copied curve representation's own range on its natural basis interval as in edge range copy.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @param {number[]} basisDomain Basis domain used by the operation.
     * @param {number} [period] Period in the current parameter space.
     * @returns {number[]} Value.
     */
    static placeRange(range, basisDomain, period = basisDomain[1] - basisDomain[0]) {
        const [lower, upper] = range
        const [first, last] = basisDomain
        if ((Math.abs(lower - first) > 1e-9 && lower < first) || lower >= last) {
            const difference = lower - 0.5 * (first + last)
            const distance = Math.abs(difference)
            const shift = distance <= 0.5 * period ? 0 : (difference > 0 ? -period : period) * Math.trunc(distance / period + 0.5)
            return [lower + shift, upper + shift]
        }
        return range
    }

    /**
     * Copies a periodic 3D curve interval and retains its edge range alignment spline representation.
     * Edge range copy normalizes the 3D curve range before edge range alignment
     * segments and reparameterizes the nonperiodic pcurve when the ranges differ.
     * @param {object} pcurve Complete retained pcurve, including optional working coordinates.
     * @param {number[]} originalDomain Original periodic 3D curve interval.
     * @param {number[]} interval Replacement interval before copying.
     * @param {number} period 3D curve natural period.
     * @param {boolean} [deferMatchingDomain=false] Retain the untrimmed pcurve for the later shared parameterization repair.
     * @returns {{domain: number[], pcurve: object}} Copied 3D curve range and stored pcurve.
     */
    static copyPeriodicPcurveRange(pcurve, originalDomain, interval, period, deferMatchingDomain = false) {
        const domain = PeriodicReplacementRange.copyRange(...originalDomain, ...interval, period)
        let retained = {
            ...pcurve,
            domain: interval.slice(),
            ...(pcurve.workingUnitPcurve ? { workingUnitPcurve: { ...pcurve.workingUnitPcurve, domain: interval.slice() } } : {})
        }
        // Edge range alignment uses linear tolerance for the unchanged-range check.
        if (domain.some((value, index) => Math.abs(value - interval[index]) > 1e-7)) {
            const deferred = { curve: retained.workingUnitPcurve ?? retained, interval: interval.slice(), domain: domain.slice() }
            const working = trimMatchingDomainPcurve(deferred.curve, interval, domain, 1e-7)
            retained = retained.workingUnitPcurve
                ? {
                      ...working,
                      domain,
                      workingUnitPcurve: working,
                      parameterScaleFactor: retained.parameterScaleFactor,
                      ...(working.controlPoints
                          ? {
                                controlPoints: working.controlPoints.map((point) =>
                                    point.map((value, axis) => value / (retained.parameterScaleFactor?.[axis] ?? 1))
                                )
                            }
                          : {
                                origin: working.origin.map((value, axis) => value / (retained.parameterScaleFactor?.[axis] ?? 1)),
                                direction: working.direction.map((value, axis) => value / (retained.parameterScaleFactor?.[axis] ?? 1))
                            })
                  }
                : working
            if (deferMatchingDomain && deferred.curve.type === 'bspline_curve') {
                retained.deferredMatchingDomain = deferred
            }
        }
        return { domain, pcurve: retained }
    }

    /**
     * Applies topology replacement's ordered physical cuts, retaining the working vertices created by each owner.
     * Before projection, edge range copy copies the 3D curve alone. Subsequent owners also copy
     * an already-placed pcurve. Each stage takes fractions relative to its current parent.
     * @param {object[]} pieces Increasing-parameter pieces with their underlying curve ranges and oriented end vertices.
     * @param {object|null} shared Ordered owner cuts and physical seam vertices.
     * @returns {object[]} Physical children in the same traversal order as their parents.
     */
    static applyCircleRangeReplacements(pieces, shared) {
        for (const stage of shared?.stages ?? []) {
            if (!stage.cuts.length) {
                continue
            }
            pieces = pieces.flatMap((piece) => PeriodicReplacementRange.#replaceInterval(piece, stage.cuts, shared.seamVertices))
        }
        return pieces
    }

    /**
     * Copies the current parent interval at cuts inside its periodic branch.
     * @param {object} piece Input piece supplying `domain`, `vertices`, pcurve.
     * @param {unknown} cuts Cuts used by the operation.
     * @param {Map<unknown, unknown>} vertices Vertices used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #replaceInterval(piece, cuts, vertices) {
        const [first, last] = piece.domain
        const middle = 0.5 * (first + last)
        const interior = []
        for (const source of cuts) {
            const parameter = source + PERIOD * Math.round((middle - source) / PERIOD)
            if (parameter > first + PeriodicReplacementRange.#PARAMETRIC_COINCIDENCE_TOLERANCE && parameter < last - PeriodicReplacementRange.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                interior.push({ parameter, position: vertices.get(source) })
            }
        }
        if (!interior.length) {
            return [piece]
        }
        interior.sort((a, b) => a.parameter - b.parameter)
        const bounds = [{ parameter: first, position: piece.vertices[0] }, ...interior, { parameter: last, position: piece.vertices[1] }]
        return bounds.slice(1).map((end, index) => {
            const start = bounds[index]
            const interval = [start.parameter, end.parameter]
            const copy = piece.pcurve
                ? PeriodicReplacementRange.copyPeriodicPcurveRange(piece.pcurve, piece.domain, interval, PERIOD)
                : { domain: PeriodicReplacementRange.copyRange(first, last, ...interval, PERIOD) }
            return {
                ...piece,
                domain: copy.domain,
                sourceDomain: [index === 0 ? piece.sourceDomain[0] : start.parameter, end.parameter === last ? piece.sourceDomain[1] : end.parameter],
                vertices: [start.position, end.position],
                ...(copy.pcurve ? { pcurve: { ...copy.pcurve, domain: copy.domain } } : {}),
                wasCut: true
            }
        })
    }
}


const PERIOD = 2 * Math.PI
