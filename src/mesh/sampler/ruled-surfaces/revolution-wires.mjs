import { PcurveWireHealing } from '../pcurves/wire-healing.mjs'
import { buildRevolutionWirePcurveContext } from '../bands/revolution-wire-pcurve-context.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameters.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../wires/degenerated-surface-wire-edges.mjs'
import { snapshotLackingPcurveTolerances } from '../pcurves/wire-pcurves.mjs'
import { resolveFaceRepairSettings } from '../wires/shape-tolerances.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { BsplineRangeScale } from '../bspline/refinement/range-scale.mjs'
import { BsplineSurfaceExtrema } from '../../../brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-parameters.mjs'
import { haveCommonEdgeVertex } from '../../../brep/topology/wires/edge-curves.mjs'
import { wireArea } from '../planar/loops/wire-area.mjs'
import { createUvNodeRegistry } from '../triangulation/mutable-triangle-edge-index.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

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
        const repairSettings = { ...wireSettings, periodOpenWire: RevolutionWireTolerance.#circlesAxis(degenerated.chains) }
        return PcurveWireHealing.fixOrderedLackingPcurveJunctions(
            degenerated.chains,
            degenerated.edges,
            source,
            repairSettings,
            reverseWire
        )
    }

    /**
     * Tests whether a wire goes once around the axis, such as the rim of a cap. It ends one turn after its start. Only a seam can join
     * these ends. A bend would move one of them away from the edge and raise the tolerance of the vertex to the size of the face.
     * @param {{uv: number[]}[][]} chains Samples of all edges in the direction of the wire, with the degenerated edges at the tips.
     * @returns {boolean} Whether the angle changes by one turn along the wire, to within a tenth as in the search for a missing seam.
     */
    static #circlesAxis(chains) {
        const angle = chains.reduce((sum, chain) => sum + chain.at(-1).uv[0] - chain[0].uv[0], 0)
        return Math.abs(Math.abs(angle) - 2 * Math.PI) < 0.2 * Math.PI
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

/**
 * Applies single-wire topology repair orientation, shape traversal ordering and mesh generation allocation.
 * Pcurve construction precedes orientation repair; the original STEP bound flag
 * therefore cannot also prescribe the later meshing allocation order.
 * @param {object} face Source single-wire face.
 * @param {object} surface Working revolution.
 * @param {object[][]} chains Source-ordered, topologically oriented retained samples.
 * @param {object} settings Working settings.
 * @param {number} positionScale Source XYZ to working XYZ.
 * @returns {object|null} Frontier, links and healed physical edge chains.
 */
export function allocateRevolutionWire(face, surface, chains, settings, positionScale) {
    const edges = face.bounds[0].edges
    const analyticEdges = chains.map((chain, index) => {
        const pcurve = chain[0]?.pcurve
        if (!pcurve) {
            return null
        }
        const parameters = chain.map((sample) => sample.parameter)
        return {
            pcurve: { ...pcurve,
                /**
                 * Evaluates UV.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv: (parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) },
            first: LongLists.minimum(parameters),
            last: LongLists.maximum(parameters),
            reversed: edges[index].curveMatchesEdgeOrientation === false
        }
    })
    if (analyticEdges.some((edge) => !edge)) {
        return null
    }
    let reverseWire = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    // Wire orientation correction calls outer boundary test, which
    // uses signed wire area for a single wire, then reverses a negative wire in place.
    if (wireArea({ face, analyticEdges }) < 0) {
        reverseWire = !reverseWire
    }
    const workingIndexes = edges.map((unused, index) => index)
    if (reverseWire) {
        workingIndexes.reverse()
    }
    const ordered = EdgeSampleChainUtils.orderConnectedWire(
        workingIndexes.map((index) => (reverseWire ? chains[index].toReversed() : chains[index]))
    )
    if (ordered.length !== edges.length) {
        return null
    }
    const physical = ordered.map((entry) => {
        const sourceIndex = workingIndexes[entry.sourceIndex]
        const reversed = ((edges[sourceIndex].curveMatchesEdgeOrientation === false) !== reverseWire) !== entry.reversed
        const samples = edges[sourceIndex].curveMatchesEdgeOrientation === false ? chains[sourceIndex].toReversed() : chains[sourceIndex]
        return { sourceIndex, reversed, samples }
    })
    const healed = EdgeSampleChainUtils.healOrderedWire(physical.map((chain, index) => ({
        ...chain,
        topologyConnected: [physical[(index + physical.length - 1) % physical.length], physical[(index + 1) % physical.length]]
            .every((neighbor) => haveCommonEdgeVertex(edges[chain.sourceIndex], edges[neighbor.sourceIndex], settings))
    })))
    const range = BsplineRangeScale.buildSurfaceRangeScale(
        surface,
        healed.flatMap((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples).slice(0, -1).map((sample) => sample.uv)),
        settings
    )
    if (!range) {
        return null
    }
    const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const ratio = faceTolerance / (2 * surface.basisCurve.radius)
    // Curve parameter resolution uses linear tolerance directly for a unit
    // 3D line; a circle converts that tolerance to its angular parameter.
    const resolutions = [
        faceTolerance * 0.01,
        surface.basisCurve.type === 'bspline_curve'
            ? BsplineSurfaceExtrema.resolveBsplineCurveResolution(surface.basisCurve, faceTolerance)
            : surface.basisCurve.type === 'line'
              ? faceTolerance
              : ratio <= 1
                ? 2 * Math.asin(ratio)
                : Math.PI * 2
    ]
    const ranges = [range.rangeU, range.rangeV]
    const deltas = [range.gridStepU, range.gridStepV]
    // Parameter tolerance calculation and the 14-cell allocator.
    const tolerances = ranges.map(([first, last], i) => Math.max(Math.min(1e-5, resolutions[i] * 1.1), 1e-7 * (last - first)))
    const registry = createUvNodeRegistry(tolerances[0] / deltas[0], tolerances[1] / deltas[1], {
        cellSizeU: (14 * tolerances[0]) / deltas[0],
        cellSizeV: (14 * tolerances[1]) / deltas[1]
    })
    const frontier = []
    const constraintEdges = []
    const edgePolygons = []
    for (const chain of healed) {
        const nodes = chain.samples.map((sample) => {
            const node = registry.register(sample.uv.map((value, i) => (value - ranges[i][0]) / deltas[i]))
            if (node === frontier.length) {
                frontier.push({
                    ...sample,
                    position:
                        WorkingPoint.read(sample.position, positionScale) ?? sample.position.map((value) => value * positionScale)
                })
            }
            return node
        })
        edgePolygons.push(nodes)
        for (let i = 1; i < nodes.length; i += 1) {
            if (nodes[i - 1] !== nodes[i]) {
                constraintEdges.push(chain.reversed ? [nodes[i], nodes[i - 1]] : [nodes[i - 1], nodes[i]])
            }
        }
    }
    return {
        frontier,
        healed,
        constraintEdges,
        boundaryConstraintEdges: constraintEdges.map((edge) => edge.slice()),
        sourceIndexes: healed.map((chain) => chain.sourceIndex),
        edgePolygons,
        range,
        tolerances,
        // Boundary sampling uses each directed pcurve before shared-node UV ownership.
        classifierSamples: healed.flatMap((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples).slice(0, -1))
    }
}
