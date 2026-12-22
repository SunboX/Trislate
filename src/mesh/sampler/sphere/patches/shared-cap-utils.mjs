import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'

/** Builds spherical cap sample rows and connects them in generated mesh order. */
export class SphericalCapGeometry {
    /**
     * Emits temporary opt-in diagnostics while the classifier path is being verified.
     *
     * @param {object} face Face descriptor.
     * @param {string} stage Classifier stage.
     * @param {object} payload Diagnostic payload.
     * @returns {void}
     * @internal
     */
    static debugSingleCircleSphericalClassifier(face, stage, payload) {
        if (typeof process === 'undefined' || process?.env?.DEBUG_SINGLE_CIRCLE_SPHERE !== '1') {
            return
        }
        const targetFaceId = process?.env?.DEBUG_SINGLE_CIRCLE_SPHERE_FACE_ID
        if (targetFaceId && String(face?.id ?? '') !== targetFaceId) {
            return
        }
        console.error(
            'DEBUG_SINGLE_CIRCLE_SPHERE',
            JSON.stringify({
                faceId: face?.id ?? null,
                stage,
                ...payload
            })
        )
    }

    /**
     * Resolves the single full circular edge of a spherical cap.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @returns {object|null} Circular cap edge.
     * @internal
     */
    static resolveSingleFullCircleEdge(face, surface) {
        if (surface?.type !== 'sphere' || (face?.bounds?.length ?? 0) !== 1) {
            return null
        }

        const edges = face.bounds[0]?.edges ?? []
        if (edges.length !== 1 || edges[0]?.curveType !== 'CIRCLE' || !PlanarGeometry.pointsEqual(edges[0].start, edges[0].end)) {
            return null
        }

        const circle = AnalyticGeometry.describeCurve(edges[0].curve)
        if (circle?.type !== 'circle' || circle.radius <= 0 || circle.radius >= surface.radius * (1 - 1e-7)) {
            return null
        }

        return edges[0]
    }

    /**
     * Selects the cap side from the face and edge senses.
     *
     * @param {object} face Face descriptor.
     * @param {object} edge Circular cap edge.
     * @param {object} circle Circle descriptor.
     * @returns {number[]} Unit vector from sphere center toward the cap pole.
     * @internal
     */
    static resolveDirection(face, edge, circle) {
        const sameFaceSense = face?.sameSense !== false
        const sameEdgeSense = edge?.sameSense !== false
        return sameFaceSense === sameEdgeSense ? circle.zAxis.slice() : circle.zAxis.map((value) => -value)
    }
}
