import { wireArea } from '../../planar/loops/wire-area.mjs'
import { resolveNaturalBoundIntervals } from '../../geometry/bounds/natural-bound-intervals.mjs'
import { TorusFacePcurveContext } from './pcurves/face-pcurve-context.mjs'

/**
 * Decides whether wire orientation correction reverses the only wire of a toroidal face.
 * The wire has to bound the face from outside, so a wire with a negative area in the forward face is reversed.
 * A trim without its own seam that encloses a hole keeps its orientation. Face repair adds the natural
 * rectangle of the torus around that hole instead.
 * @param {object} face Transferred topology.
 * @param {object} surface Toroidal support in document coordinates.
 * @param {object} settings Face-local repair precision, scale and physical edge incidence.
 * @returns {boolean} Whether the forward face stores the wire in the opposite direction.
 */
export function isToroidalWireReversed(face, surface, settings) {
    // The transfer of a torus with a negative major radius already reverses its face.
    if (face.bounds.length !== 1 || !face.bounds[0].edges?.length || !(surface.majorRadius > 0)) {
        return false
    }
    const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, settings)
    const area = context && signedWireArea(face, context, face.bounds[0])
    return area < 0 && !resolveToroidalNaturalBoundary(face, context)
}

/**
 * Resolves face repair's natural rectangle when all closed torus trims are holes.
 * The natural-boundary test excludes existing seam and degenerate edges and checks
 * Outer boundary test before free interval subdivision places each new periodic cut.
 * @param {object} face Transferred topology.
 * @param {object} context Retained owner pcurves before natural-bound translations.
 * @returns {object|null} Natural support intervals and per-wire coefficient shifts.
 */
export function resolveToroidalNaturalBoundary(face, context) {
    if (!context?.wires?.length || context.missingSeam) {
        return null
    }
    const wireBounds = []
    for (const wire of context.wires) {
        const { bound, chains } = wire
        // A wire that runs around the torus bounds a band. It is no hole in the natural rectangle.
        if (!isClosedInParameterPlane(wire)) {
            return null
        }
        const edges = bound.edges ?? []
        const ids = edges.map((edge) => edge.id)
        if (!edges.length || edges.some((edge, index) => edge.degenerated || (ids[index] && ids.indexOf(ids[index]) !== index))) {
            return null
        }
        const area = signedWireArea(face, context, bound)
        if (area === null || area >= 0) {
            return null
        }
        const hull = chains.flatMap((chain) => chain.pcurve.controlPoints ?? chain.map((sample) => sample.uv))
        wireBounds.push(
            [0, 1].map((axis) => [Math.min(...hull.map((point) => point[axis])), Math.max(...hull.map((point) => point[axis]))])
        )
    }
    return resolveNaturalBoundIntervals(
        [
            [0, Math.PI * 2],
            [0, Math.PI * 2]
        ],
        wireBounds,
        [true, true]
    )
}

/**
 * Tests whether a wire returns to its start without a turn around either axis of the torus.
 * @param {{chains: object[]}} wire Ordered pcurve chains of one wire.
 * @returns {boolean} Whether the sum of its edge displacements is closer to zero than to a period.
 */
export function isClosedInParameterPlane(wire) {
    return [0, 1].every((axis) => {
        let displacement = 0
        for (const chain of wire.chains) {
            displacement += chain.at(-1).uv[axis] - chain[0].uv[axis]
        }
        return Math.abs(displacement) < Math.PI
    })
}

/**
 * Computes the signed area that one wire encloses in the parameter plane of the forward face.
 * @param {object} face Transferred topology.
 * @param {object} context Retained owner pcurves of all wires.
 * @param {object} bound Wire of the face.
 * @returns {number|null} Signed area, or null when an edge has no projected pcurve.
 */
function signedWireArea(face, context, bound) {
    const entries = bound.edges.map((edge) => context.entries.find((entry) => entry.edge === edge))
    if (entries.some((entry) => !entry)) {
        return null
    }
    const analyticEdges = entries.map((entry) => ({
        pcurve: { ...entry.pcurve, evaluateUv: entry.evaluateUv },
        first: entry.domain[0],
        last: entry.domain[1],
        reversed: entry.edge.curveMatchesEdgeOrientation === false
    }))
    return wireArea({ face: { ...face, bounds: [bound] }, analyticEdges })
}
