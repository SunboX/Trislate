import { SphericalPoleSeam } from './pole-seam-anchor.mjs'
import { SphericalCircleTransfer } from './circle-transfer.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { SphericalCircleProjection } from './projected-circle-pcurves.mjs'
import { resolveFaceRepairSettings } from '../../../wires/face-topology-repair-precision.mjs'
import { resolveSphericalCircleIntervals } from '../periodic-circular-frontier.mjs'

/** Resolves a spherical circle owner's transfer, cuts, and resulting pieces. */
export class SphericalCircleOwnerCuts {
    /**
     * Returns a shell assembly sphere owner's interior cut parameters and the created working vertices.
     * @param {object} owner Owner used by the operation.
     * @param {unknown} edgeId Edge ID used by the operation.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current spherical circle owner cuts.
     */
    static resolveOwnerCuts(owner, edgeId, domain, settings) {
        const cuts = SphericalCircleOwnerCuts.#collectOwnerTransfer(owner, settings, false, edgeId)?.edges.get(edgeId)?.cuts ?? []
        return cuts.filter(
            (cut) => cut.parameter > domain[0] + 1e-9 && cut.parameter < domain[1] - 1e-9
        )
    }

    /**
     * Returns the independently projected and placed pcurve owned by each physical circular child.
     * @param {object} owner Owner used by the operation.
     * @param {unknown} edgeId Edge ID used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current spherical circle owner pieces.
     */
    static resolveOwnerPieces(owner, edgeId, settings) {
        const pieces = SphericalCircleOwnerCuts.#collectOwnerTransfer(owner, settings, true, edgeId)?.edges.get(edgeId)?.pieces ?? []
        return pieces.map((piece) => ({ ...piece, evaluator: SphericalCircleProjection.createSphericalPcurveEvaluator(piece.pcurve) }))
    }

    /**
     * Reconstructs the sphere's complete transferred pcurve list for face-wide consumers such as UV bounds.
     * @param {object} owner Located sphere owner and its source wire.
     * @param {object} settings Transfer precision, working units and ordered face incidence.
     * @param {boolean} [includeLater=true] Apply final shared topology replacements after projecting the sphere.
     * @returns {{edges: Map<number, object>, seamRange: number[], pole: number}|null} Physical trim curves and the constructed pole wire.
     */
    static resolveOwnerTransfer(owner, settings, includeLater = true) {
        return SphericalCircleOwnerCuts.#collectOwnerTransfer(owner, settings, includeLater)
    }

    /**
     * Projects all wire occurrences with one face-local cache before selecting the requested sphere edges.
     * @param {object} owner Input owner supplying `faceBoundEdges`, surface, `faceId`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {boolean} includeLater Whether to include later.
     * @param {null} [selectedEdgeId=null] Selected edge ID used by the operation.
     * @returns {{ edges: Map<unknown, unknown>, seamRange: number[], pole: number }|null} Owner transfer, or null when unavailable.
     */
    static #collectOwnerTransfer(owner, settings, includeLater, selectedEdgeId = null) {
        const edges = owner.faceBoundEdges?.[0]
        if (owner.surface?.type !== 'sphere' || owner.faceBoundEdges?.length !== 1 || !edges?.length) {
            return null
        }
        if (edges.some((edge) => edge.curveType !== 'CIRCLE')) {
            return null
        }
        const surface = owner.surface
        const face = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            representationPrecision: owner.representationPrecision,
            bounds: [{ edges, sameSense: owner.faceBoundSameSenses?.[0] !== false }]
        }
        const transfer = resolveFaceRepairSettings(face, settings)
        const wire = SphericalCircleTransfer.buildProjectedSphericalCircleWire(face, surface, transfer)
        if (!wire) {
            return null
        }
        const winding = wire.working.reduce((sum, chain) => sum + chain.at(-1).uv[0] - chain[0].uv[0], 0)
        if (Math.abs(Math.abs(winding) - PERIOD) >= 0.1 * PERIOD) {
            return null
        }
        const endpoints = wire.working.map((chain) => chain[0].projectedUvEvaluator.evaluateRaw(chain.at(-1).parameter)[0])
        const seamRange = SphericalPoleSeam.resolveWirePoleSeamRange(endpoints)
        const result = new Map()
        for (const [index, chain] of wire.chains.entries()) {
            const edge = wire.face.bounds[0].edges[index]
            if (selectedEdgeId !== null && edge.id !== selectedEdgeId) {
                continue
            }
            const later = includeLater ? SphericalCircleTransfer.resolveLaterSphericalCircleReplacements(edge, AnalyticGeometry.describeCurve(edge.curve), face.id, settings) : null
            const physical = resolveSphericalCircleIntervals(chain, seamRange[0], surface, transfer, later)
            let record = result.get(edge.id)
            if (!record) {
                record = { pieces: [], cuts: [] }
                result.set(edge.id, record)
            }
            record.pieces.push(...physical.pieces)
            for (const { parameter } of physical.intersections) {
                record.cuts.push({ parameter, position: physical.positions.get(parameter) })
            }
        }
        return { edges: result, seamRange, pole: Math.sign(winding) * Math.PI / 2 }
    }
}

const PERIOD = 2 * Math.PI
