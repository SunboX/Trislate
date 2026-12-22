import { PlanarFaceWireHealing } from './face-wire-healing.mjs'
import { PlanarFaceIntersectionHealing } from './face-intersection-healing.mjs'
import { PlanarWirePublication } from '../wires/wire-publication.mjs'
import { PlanarSplineLoopRepair } from './spline-loops.mjs'
import { applySharedReplacements } from '../../placement/shared-edge-replacements.mjs'
import { healPlanarAnalyticWireIntersections } from './analytic-wire-intersection-healing.mjs'
import { healConnectedWireVertices } from '../../topology/wires/connected-wire-vertices.mjs'
import { healPlanarLineNotches } from './line-notches.mjs'

/**
 * Repairs planar faces using a shared map of edge replacements.
 * Split segments removed from one wire remain available to every other owner.
 *
 * @param {object[]} faces Source faces belonging to one transferred topology item.
 * @param {object} [options] Transfer units, precision and optional stage controls.
 * @returns {object[]} Faces containing the retained shared edge replacements.
 */
export function healPlanarShellIntersections(faces, options = {}) {
    if (options.fixPlanarIntersections === false) {
        return faces
    }
    faces = PlanarWirePublication.publishVertexToleranceWires(faces, options)
    faces = healConnectedWireVertices(faces, options)
    faces = healPlanarLineNotches(faces, options)
    faces = PlanarSplineLoopRepair.removePlanarSplineLoops(faces, options)
    // Face repair repairs branching loops before wires can intersect.
    faces = faces.map(PlanarFaceWireHealing.splitPlanarFaceLoopWires)
    const replacements = new Map()
    let identity
    /**
     * Allocates below the original shape's identities when topology repair first splits an edge.
     * @returns {number} Value.
     */
    function allocateIdentity() {
        if (identity === undefined) {
            identity = 0
            for (const face of faces) {
                for (const bound of face.bounds) {
                    for (const edge of bound.edges) {
                        for (const id of [edge.id, edge.startVertexId, edge.endVertexId]) {
                            if (Number.isFinite(id)) {
                                identity = Math.min(identity, id)
                            }
                        }
                    }
                }
            }
            identity--
        }
        return identity--
    }
    /**
     * Retains the occurrence orientation used when the original edge was replaced.
     * @param {object} original Input original supplying `id`, `curveMatchesEdgeOrientation`.
     * @param {unknown} pieces Pieces used by the operation.
     * @returns {void}
     */
    function onEdgeReplacement(original, pieces) {
        replacements.set(original.id, { forward: original.curveMatchesEdgeOrientation, pieces })
    }
    const healed = faces.map((face) =>
        healPlanarAnalyticWireIntersections(
            PlanarFaceIntersectionHealing.healPlanarFaceIntersections(applySharedReplacements(face, replacements), {
                ...options,
                // Face repair orients after all wire-to-wire intersections.
                deferMultiwireOrientation: true,
                allocateIdentity,
                onEdgeReplacement
            }),
            { ...options, allocateIdentity, onEdgeReplacement }
        )
    )
    return healed.map((face) => applySharedReplacements(face, replacements))
}
