import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { createPlanarWireClassifier } from '../../planar/wires/wire-classifier.mjs'
import { pcurveWireArea } from '../wires/wire-area.mjs'

/**
 * Determines each wire’s winding relative to the faces enclosed by the other wires.
 * Classification precedes outer-wire selection and mesh repair's endpoint allocation.
 * @param {object[][]} adaptors Pcurve adaptors in each forward working wire's traversal.
 * @returns {boolean[]} Required wire reversals in source order.
 */
export function resolveFaceWireOrientations(adaptors) {
    return resolveFaceWireDisposition(adaptors).reversed
}

/**
 * Groups each outer wire with its holes and records which wires need their winding reversed.
 * @param {object[][]} adaptors Ordered edge evaluators for each wire in the face parameter plane.
 * @returns {{reversed: boolean[], groups: number[][]}} Winding corrections and wire indices grouped by outer boundary.
 */
export function resolveFaceWireDisposition(adaptors) {
    if (adaptors.length < 2) {
        return {
            reversed: adaptors.map((edges) => pcurveWireArea(edges) < 0),
            groups: adaptors.map((unused, index) => [index])
        }
    }
    const classifiers = adaptors.map((edges) => createPlanarWireClassifier(edges, { retainPolygon: true }))
    const internalWires = new Set()
    const categories = []
    const reversed = adaptors.map(() => false)
    const contained = adaptors.map(() => [])
    for (let index = 0; index < adaptors.length; index += 1) {
        const classifier = classifiers[index]
        const infinite = classifier.infiniteState
        let state = 1 // Assume the wire is outside the others until a probe shows containment.
        for (let other = 0; other < adaptors.length; other += 1) {
            if (other === index || boxesDisjoint(classifier.bounds, classifiers[other].bounds)) {
                continue
            }
            let relativeState = 3 // No midpoint has classified as inside or outside yet.
            let finishOtherWires = false
            for (const edge of adaptors[other]) {
                const parameter = (edge.range[0] + edge.range[1]) / 2
                const curve = edge.pcurve ?? edge.curve
                const point = curve?.type === 'bspline_curve'
                    ? BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }).slice(0, 2)
                    : edge.value2d(parameter)
                const edgeState = classifier.classify(point)
                if (edgeState !== 0 && edgeState !== 1) {
                    continue
                }
                if (relativeState === 3) {
                    relativeState = edgeState
                } else if (relativeState !== edgeState) {
                    state = 3
                    finishOtherWires = true
                    break
                }
            }
            // Even when later midpoints disagree, compare the first decisive midpoint
            // with the unbounded region before stopping the search. If they agree,
            // the current wire is inside another boundary.
            if (relativeState === infinite) {
                state = 0 // Another wire lies on the infinite side.
            } else {
                internalWires.add(other)
                contained[index].push(other)
            }
            if (finishOtherWires) {
                break
            }
        }
        if (state === 3) {
            categories[index] = 0
        } else if (state === 1) {
            categories[index] = 1
            reversed[index] = infinite === 0
        } else {
            categories[index] = infinite === 1 ? 2 : 3
        }
    }
    for (let index = 0; index < adaptors.length; index += 1) {
        if (categories[index] > 1) {
            reversed[index] = internalWires.has(index) ? categories[index] === 2 : categories[index] === 3
        }
    }
    const groups = categories.flatMap((category, index) =>
        category === 1 || (category > 1 && !internalWires.has(index)) ? [[index, ...contained[index]]] : []
    )
    return { reversed, groups }
}

/**
 * Applies the bounding-box rejection before classifying another wire.
 * @param {object} first First operand with `min`, `max`.
 * @param {object} second Second operand with `max`, `min`.
 * @returns {boolean} True if the parameter intervals are disjoint on either axis.
 */
function boxesDisjoint(first, second) {
    return first.min.some((value, axis) => value > second.max[axis] || first.max[axis] < second.min[axis])
}
