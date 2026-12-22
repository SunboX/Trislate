import { createPolygonClassifier } from '../../../brep/topology/faces/polygon-classifier.mjs'

/**
 * Registers oriented mesh wires with trim classifier / 2D polygon classifier semantics.
 * The normalized polygon's tolerance rectangle is part of classification: a point
 * whose four corners straddle a frontier is OUT even when its center is inside.
 * @param {number[][][]} wires Oriented, unmerged pcurve samples for each wire.
 * @param {number[]} tolerance U/V tolerances.
 * @param {number[]} rangeU Adjusted U range.
 * @param {number[]} rangeV Adjusted V range.
 * @returns {(point: number[]) => number} inside (0) or outside (1).
 */
export function createMeshClassifier(wires, tolerance, rangeU, rangeV) {
    const classifiers = wires
        .filter((wire) => wire.length >= 2)
        .map((wire) => ({
            positive: wireAngle(wire) >= 0,
            classify: createPolygonClassifier(wire, tolerance, rangeU, rangeV)
        }))
    return (point) => {
        for (const classifier of classifiers) {
            const state = classifier.classify(point)
            if (state === 0 || (classifier.positive ? state === -1 : state === 1)) {
                return 1
            }
        }
        return 0
    }
}

/**
 * Accumulates signed turns using signed angle between 2D vectors and its skipped opposite-vector rule.
 * @param {number[][]} wire Wire with edge occurrences in traversal order.
 * @returns {number} Value.
 */
function wireAngle(wire) {
    let first = wire[0]
    let second = wire[1]
    let angle = 0
    for (let index = 0; index < wire.length; index += 1) {
        const third = wire[(index + 2) % wire.length]
        const a = [second[0] - first[0], second[1] - first[1]]
        const b = [third[0] - second[0], third[1] - second[1]]
        const squareA = a[0] * a[0] + a[1] * a[1]
        const squareB = b[0] * b[0] + b[1] * b[1]
        if (squareA > 1e-18 && squareB > 1e-18) {
            const denominator = Math.sqrt(squareA) * Math.sqrt(squareB)
            const cosine = (a[0] * b[0] + a[1] * b[1]) / denominator
            const sine = (a[0] * b[1] - a[1] * b[0]) / denominator
            const turn =
                cosine > -Math.SQRT1_2 && cosine < Math.SQRT1_2
                    ? sine > 0
                        ? Math.acos(cosine)
                        : -Math.acos(cosine)
                    : cosine > 0
                      ? Math.asin(sine)
                      : sine > 0
                        ? Math.PI - Math.asin(sine)
                        : -Math.PI - Math.asin(sine)
            if (Math.abs(turn) > 1e-12 && Math.PI - Math.abs(turn) > 1e-12) {
                angle += turn
                first = second
            }
        }
        second = third
    }
    return Math.abs(angle) < 1e-12 ? 0 : angle
}
