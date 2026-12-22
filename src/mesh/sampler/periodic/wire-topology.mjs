import { PcurveWireOrder } from '../pcurves/wire-order.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { PeriodicCircleSeam } from './circular-periodic-seam-sampling.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { pcurveWireArea } from '../../../brep/topology/wires/wire-area.mjs'
import { resolveCylinderPcurveDomain } from '../cylinder/pcurve-domain.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'

/** Resolves periodic sample vertices and repairs wire orientation. */
export class PeriodicWireTopology {
    /**
     * Resolves an original physical endpoint on an independently trimmed periodic occurrence.
     * Shell assembly joins topological vertex identities before any meshing UV registry exists;
     * a retained endpoint can have different pcurve coordinates on its incident edges.
     * @param {object} chain Physical source edge and supporting curve.
     * @param {object} sample Retained sample with its original 3D curve parameter.
     * @param {object} settings Working unit and transfer precision.
     * @returns {number|null} Original source vertex identity, or an interior cut.
     */
    static resolveSampleVertexId(chain, sample, settings) {
        if (Number.isFinite(sample.computedVertexId)) {
            return sample.computedVertexId
        }
        const edge = chain.edge
        if (!edge?.start || !edge?.end) {
            return null
        }
        const info = resolveCylinderPcurveDomain(edge, chain.curve, settings)
        const domain =
            info?.workingCurveDomain ??
            info?.domain ??
            TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ??
            transferParametricEdge(edge, settings)?.range
        const endpoint = domain?.findIndex((parameter) => Math.abs(parameter - sample.parameter) <= 1e-9) ?? -1
        const vertices =
            edge.curveMatchesEdgeOrientation === false ? [edge.endVertexId, edge.startVertexId] : [edge.startVertexId, edge.endVertexId]
        return endpoint >= 0 ? (vertices[endpoint] ?? null) : null
    }

    /**
     * Applies missing seam repair orientation before shell assembly splits edges.
     * @param {object[]} wires Original projected wires with independently transferred edge occurrences.
     * @param {object} settings Working units and replacement-vertex ownership.
     * @returns {boolean} Whether both open periodic rails and their hole wires could be ordered.
     */
    static repairWireOrientations(wires, settings) {
        // Wire validation accepts a winding within ten percent of the surface period.
        const periodic = wires.filter((wire) => Math.abs(Math.abs(wire.delta) - FULL_TURN) < FULL_TURN * 0.1)
        if (periodic.length !== 2) {
            return false
        }
        /**
         * The two open rails are rebuilt from ordered wire data before boundary wire loading.
         * @param {object} wire Wire with edge occurrences in traversal order with `chains`, `delta`.
         * @returns {void}
         */
        const reverseRail = (wire) => {
            wire.chains.reverse()
            for (const chain of wire.chains) {
                chain.reversed = !chain.reversed
            }
            wire.delta = -wire.delta
        }
        if (Math.sign(periodic[0].delta) === Math.sign(periodic[1].delta)) {
            reverseRail(periodic[1])
        }
        if ((periodic[1].row - periodic[0].row) * periodic[0].delta < 0) {
            periodic.forEach(reverseRail)
        }
        for (const wire of wires) {
            if (periodic.includes(wire)) {
                continue
            }
            const ordered = PeriodicWireTopology.#orderPeriodicHole(wire.chains, settings)
            if (!ordered) {
                return false
            }
            wire.chains = ordered
        }
        return true
    }

    /**
     * Missing seam repair reverses a hole's topological wire occurrence. Boundary wire loading iterates
     * its children in storage order with their inherited orientations, then
     * Wire reordering orders their transferred 3D endpoint vertices.
     * @param {object[]} chains Stored physical edges with increasing-parameter pcurve samples.
     * @param {object} settings Working units and shared-edge replacements.
     * @returns {object[]|null} Signed, reordered edge occurrences.
     */
    static #orderPeriodicHole(chains, settings) {
        const reverseWire = PeriodicWireTopology.#isOuterWire(chains)
        const scale = Number(settings.lengthUnitScale) || 1
        const begins = []
        const ends = []
        for (const chain of chains) {
            const first = PeriodicWireTopology.#workingVertex(chain, chain.samples[0], settings, scale)
            const last = PeriodicWireTopology.#workingVertex(chain, chain.samples.at(-1), settings, scale)
            if (!first || !last) {
                return null
            }
            const reversed = chain.reversed !== reverseWire
            begins.push(reversed ? last : first)
            ends.push(reversed ? first : last)
        }
        const order = PcurveWireOrder.resolveSpatialWireOrder(begins, ends)
        if (order.length !== chains.length) {
            return null
        }
        const occurrences = order.map((index) => {
            const chain = chains[Math.abs(index) - 1]
            return reverseWire !== (index < 0) ? { ...chain, reversed: !chain.reversed } : chain
        })
        if (order.some((index) => index < 0)) {
            // For DONE3, shell assembly checks whether reversing individual edges
            // changed the outer-wire classification and, if necessary, reverses the new ordered wire data.
            const originalIsOuter = reverseWire && PeriodicWireTopology.#isOuterWire(chains, true)
            if (PeriodicWireTopology.#isOuterWire(occurrences) !== originalIsOuter) {
                return occurrences.toReversed().map((chain) => ({ ...chain, reversed: !chain.reversed }))
            }
        }
        return occurrences
    }

    /**
     * Reads vertex position, including the physical vertex supplied by an earlier seam cut.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `edge`, `curve`.
     * @param {object} sample Input sample supplying `position`, `parameter`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current operation.
     */
    static #workingVertex(chain, sample, settings, scale) {
        let point = sample.position
        if (!point) {
            const split = PeriodicCircleSeam.resolveMissingSeamCuts(chain.edge, chain.curve, settings)
            point = split?.seamVertices.get(sample.parameter)
        }
        return point && (WorkingPoint.read(point, scale) ?? point.map((coordinate) => coordinate * scale))
    }

    /**
     * Applies outer boundary test to the bounded, working-unit 2D geometry adaptors.
     * @param {object[]} chains Ordered edge sample chains for the current wire.
     * @param {boolean} [reverseWire=false] Whether to reverse wire.
     * @returns {boolean} Whether the input meets the outer wire condition.
     */
    static #isOuterWire(chains, reverseWire = false) {
        const adaptors = chains.map((chain) => {
            const first = chain.samples[0]
            const curve = first.pcurve.workingUnitPcurve ?? first.pcurve
            const range = [first.parameter, chain.samples.at(-1).parameter]
            const adaptor = {}
            return {
                curve,
                range,
                curveType: curve.type,
                reversed: chain.reversed !== reverseWire,
                /**
                 * Computes value2d for wire topology.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} UV coordinates at the requested curve parameter.
                 */
                value2d: (parameter) =>
                    curve.type === 'line'
                        ? StraightPcurve.evaluateSurfaceCurve(curve, parameter, false)
                        : BsplineCurve.evaluateAdaptorPoint(curve, parameter, range, adaptor)
            }
        })
        return pcurveWireArea(reverseWire ? adaptors.reverse() : adaptors) >= 0
    }
}

const FULL_TURN = Math.PI * 2
