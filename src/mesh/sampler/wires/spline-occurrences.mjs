import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { SharedBsplineWireHealing } from '../bspline/shared-wire-healing.mjs'
import { PcurveCopyFactory } from '../bspline/projected-pcurves/pcurve-copy-factory.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { resolveAnalyticWorkingWireOccurrences } from './analytic-working-wire-order.mjs'
import { WireHealingTolerances } from './mesh-repair-tolerance-map.mjs'

/** Supplies the independently stored pcurves of one private mesh model's regular B-spline wires. */
export class MeshSplineOccurrences {
    /**
     * Prepares topology repair and shape traversal inputs before constructing the discrete 3D curve polygons.
     * After topology replacement, order the pcurves on the forward face. Edge discretization tessellates each
     * physical edge and all of its owners after this, before mesh repair consumes the polygons.
     * Every mutable topology read/write here belongs to the independent meshing graph.
     * @param {Map} faces The actual face records and oriented bounds of the isolated checker.
     * @param {Map} owners Its own face and edge incidence map.
     * @param {object} settings Its own replay settings and tolerance maps.
     * @returns {WeakMap<object[], readonly {sourceIndex:number, copyPcurve:()=>object}[]>|null} Immutable occurrence records by independently owned face bound, or null if inapplicable.
     */
    static prepare(faces, owners, settings) {
        const lifetime = WireHealingTolerances.independentCheckerInput(owners, settings)
        if (!lifetime) {
            return null
        }
        // Prepare the complete regular component in its original topology repair visitation order.
        // Mixed components and seam compositions can replace edges or reorder multiple bounds.
        for (const face of faces.values()) {
            if (
                face.surface?.type !== 'bspline_surface' ||
                face.faceBoundEdges.length !== 1 ||
                StepMeshingScope.capturePrivateStepGeometryInput(face.surface) !== lifetime ||
                face.faceBoundEdges[0].some((edge) => edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' || edge.matchingDomain === false)
            ) {
                return null
            }
        }
        const result = new WeakMap()
        for (const face of faces.values()) {
            const edges = face.faceBoundEdges[0]
            const wire = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(
                edges,
                settings,
                BsplineSurfaceWire.sampleRawPcurveChains,
                { projectionOnly: true }
            )
            const ranges = wire?.edges.map((edge) => MeshSplineOccurrences.#physicalRange(edge, settings))
            const records = MeshSplineOccurrences.capture(edges, wire, face.faceSameSense, face.faceBoundSameSenses[0], ranges)
            if (records) {
                result.set(edges, records)
            }
        }
        return result
    }

    /**
     * Reads topology access's oriented physical interval after topology replacement. An ordinary spline without
     * an explicit cut gets the same transferred edge interval later used by edge discretization.
     * @param {object} edge Independent physical edge occurrence.
     * @param {object} settings Current working units, tolerance maps and support placement.
     * @returns {number[]|null} Oriented 3D curve parameter pair, or null for an unsupported physical curve.
     */
    static #physicalRange(edge, settings) {
        const stored = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        if (stored || edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS') {
            return stored
        }
        const curve = edge.curveDescriptor ?? AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type !== 'bspline_curve') {
            return null
        }
        const physical = transferParametricEdge(edge, settings, curve).range
        return edge.curveMatchesEdgeOrientation === false ? physical.toReversed() : physical
    }

    /**
     * Copies the pcurves and order of a physical edge range alignment wire that retained its original occurrences.
     * Edge pcurve supplies the final interval in occurrence direction. Comparing both
     * stored endpoint parameters with that range rejects a prior interval, including signed zero.
     * @param {object[]} edges Physical edges in the independent owner graph.
     * @param {{edges:object[], chains:object[][], computedNaturalBoundaryRequired?:boolean, computedOrientationReversed?:boolean}|null} wire Final topology repair occurrences and pcurves.
     * @param {boolean} faceSense Surface traversal of the face.
     * @param {boolean} boundSense Local STEP bound orientation.
     * @param {Array<number[]|null>|null} [ranges=null] Post-topology replacement 3D curve intervals including explicitly transferred parametric curves.
     * @returns {readonly {sourceIndex:number, copyPcurve:()=>object}[]|null} Each record has an original edge index and independent 2D curve factory.
     */
    static capture(edges, wire, faceSense, boundSense, ranges = null) {
        if (!wire || wire.computedNaturalBoundaryRequired || wire.edges.length !== edges.length || wire.chains.length !== edges.length) {
            return null
        }
        for (let i = 0; i < edges.length; i += 1) {
            const edge = edges[i]
            const chain = wire.chains[i]
            const pcurve = chain?.[0]?.pcurve
            const range = ranges ? ranges[i] : TransferredEdgeRange.resolveEdgeParameterRange(edge)
            if (
                edge !== wire.edges[i] ||
                edge.degenerated ||
                edge.matchingDomain === false ||
                edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' ||
                !['bspline_curve', 'line'].includes(pcurve?.type) ||
                pcurve !== chain.at(-1)?.pcurve ||
                !Number.isFinite(range?.[0]) ||
                !Number.isFinite(range?.[1]) ||
                range[0] === range[1] ||
                !Object.is(range[0], chain[0].parameter) ||
                !Object.is(range[1], chain.at(-1).parameter)
            ) {
                return null
            }
        }
        const reverseWire = ((faceSense !== false) !== (boundSense !== false)) !== (wire.computedOrientationReversed === true)
        const order = resolveAnalyticWorkingWireOccurrences(wire.chains, reverseWire, [1, 1], null)
        return (
            order &&
            Object.freeze(
                order.map(({ sourceIndex }) =>
                    Object.freeze({
                        sourceIndex,
                        copyPcurve: PcurveCopyFactory.create(wire.chains[sourceIndex][0].pcurve)
                    })
                )
            )
        )
    }
}
