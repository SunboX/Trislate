import { PcurveWireHealing } from '../pcurves/wire-healing.mjs'
import { buildRevolutionWirePcurveContext } from '../bands/revolution-wire-pcurve-context.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../wires/degenerated-surface-wire-edges.mjs'
import { snapshotLackingPcurveTolerances } from '../pcurves/lacking-pcurve-tolerances.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'

/** Resolves and publishes tolerance for revolution owner wires. */
export class RevolutionWireTolerance {
    static #contexts = new WeakMap()

    /**
     * Validates each revolution owner's retained pcurve before shared tolerance propagation.
     * Edge validation compares 3D curve and 2D curve on identical parameters, even when
     * a near-singular projected pcurve deviates much more than closest-point projection.
     * @param {object} edge Source edge occurrence.
     * @param {object} surface Revolution support in source units.
     * @param {object} options Transfer units, precision and owning face.
     * @returns {number|null} Same-parameter tolerance in source units, or unsupported ownership.
     */
    static resolveRevolutionOwnerTolerance(edge, surface, options) {
        const face = options.owningFace
        if (!face || face.bounds.length !== 1 || surface?.basisCurve?.type !== 'bspline_curve') {
            return null
        }
        const scale = Number(options.workingLengthScale ?? options.lengthUnitScale ?? 1)
        const context = RevolutionWireTolerance.#revolutionContext(face, surface, options, scale)
        const index = context?.edges.indexOf(edge) ?? -1
        const chain = context?.chainsBySource[index]?.samples
        if (!chain?.length) {
            return null
        }
        const transfer = transferParametricEdge(edge, { ...options, lengthUnitScale: scale })
        const tolerance = measureSharedParameterPcurveTolerance(transfer.curve, context.workingSurface, chain[0].pcurve, {
            domain: transfer.range
        })
        return tolerance === null ? null : tolerance / scale
    }

    /**
     * Runs wire repair's missing-edge and endpoint repairs on the retained, oriented pcurves.
     * @param {object} context Context retained across evaluations of this operation.
     * @param {unknown} wireSettings Wire settings used by the operation.
     * @returns {{ edges: object[], chains: { position: number[], uv: number[], parameter?: number, pcurve?: object|null }[][], fixedJunctionCount: number, insertedJunctionCount: number }} Value, or null when unavailable.
     */
    static fixWire(context, wireSettings) {
        const { source, edges, sourceIndexes, aligned, reverseWire } = context
        const alignedBySource = []
        sourceIndexes.forEach((index, allocationIndex) => {
            alignedBySource[index] = reverseWire ? aligned[allocationIndex].toReversed() : aligned[allocationIndex]
        })
        const degenerated = insertDegeneratedSurfaceWireEdges(edges, alignedBySource, source, wireSettings)
        return PcurveWireHealing.fixOrderedLackingPcurveJunctions(degenerated.chains, degenerated.edges, source, wireSettings, reverseWire)
    }

    /**
     * Publishes the wire fixer's writes to the physical edges and vertices before another face uses them.
     * The owner must later replay the repair with the tolerances from before its own write.
     * @param {object} face Receiver of this transferred wire.
     * @param {object} surface Retained revolution support.
     * @param {object} settings Shape's transfer precision, working units and physical tolerance maps.
     * @param {Map} shapeEdges Edge tolerances seen by maximum face tolerance.
     * @returns {object|null} Original wire-local inputs when this wire changed the shared shape.
     */
    static publishWireTolerances(face, surface, settings, shapeEdges) {
        if (face.bounds.length !== 1 || !face.bounds[0].edges.length) {
            return null
        }
        const options = resolveFaceRepairSettings(face, settings)
        const scale = Number(options.workingLengthScale ?? options.lengthUnitScale ?? 1)
        const context = RevolutionWireTolerance.#revolutionContext(face, surface, options, scale)
        if (!context) {
            return null
        }
        const original = snapshotLackingPcurveTolerances(context.edges, settings)
        const wire = {
            ...context.wireSettings,
            edgeToleranceById: new Map(original.edgeToleranceById),
            vertexToleranceById: new Map(original.vertexToleranceById)
        }
        RevolutionWireTolerance.fixWire(context, wire)
        let changed = false
        for (const [id, tolerance] of wire.edgeToleranceById) {
            if (tolerance > (settings.edgeToleranceById.get(id) ?? 0)) {
                settings.edgeToleranceById.set(id, tolerance)
                shapeEdges.set(id, Math.max(shapeEdges.get(id) ?? 0, tolerance))
                changed = true
            }
        }
        for (const [id, tolerance] of wire.vertexToleranceById) {
            if (tolerance > (settings.vertexToleranceById.get(id) ?? 0)) {
                settings.vertexToleranceById.set(id, tolerance)
                changed = true
            }
        }
        return changed ? original : null
    }

    /**
     * Returns the projected and shifted endpoint pcurves of this transferred revolution face.
     * @param {object} face Transferred face or face occurrence being processed.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} options Optional overrides for this operation with `repairPrecision`, `modelPrecision`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current operation.
     */
    static #revolutionContext(face, surface, options, scale) {
        const key = `${scale}|${options.repairPrecision ?? options.modelPrecision}`
        let cache = RevolutionWireTolerance.#contexts.get(face)
        if (!cache) {
            RevolutionWireTolerance.#contexts.set(face, (cache = new Map()))
        }
        if (!cache.has(key)) {
            cache.set(key, buildRevolutionWirePcurveContext(face, surface, { ...options, lengthUnitScale: scale }))
        }
        return cache.get(key)
    }
}
