import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { WorkingUv } from '../geometry/working-point.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-parameters.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { SharedBsplineWireHealing } from '../bspline/shared-wire-healing.mjs'
import { PcurveCopyFactory } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { PeriodicReplacementRange } from '../periodic/seam-edge-sampling.mjs'
import { evaluateTrimmedPeriodicPcurveUv } from '../pcurves/analytic-pcurves.mjs'

/** Tracks healing tolerance state across wire and shape transfer. */
export class WireHealingTolerances {
    // A tolerance map retained by a diagnostic must not retain its source boundary representation model.
    static #privateMapsByOwner = new WeakMap()
    static #publicationByOwners = new WeakMap()
    static #fields = ['edgeToleranceById', 'vertexToleranceById', 'faceShapeToleranceById']

    /**
     * Creates numeric topology maps for one model. Private serial shapes can also
     * supply a stable snapshot generation to mesh repair. A caller-owned topology uses
     * ordinary Maps, including when a custom runner reenters a separate STEP import.
     * @param {Map} owners The model's edge/face incidence records.
     * @param {boolean} [meshingIncidences=false] Whether the importer owns the completed face-edge incidence list.
     * @returns {object} Tolerance maps to populate during boundary representation transfer.
     */
    static createShapeToleranceStorage(owners, meshingIncidences = false) {
        const face = owners instanceof Map ? owners.values().next().value?.[0] : null
        let privateMaps = null
        if (StepMeshingScope.capturePrivateStepGeometryInput(face?.surface)) {
            privateMaps = WireHealingTolerances.#privateMapsByOwner.get(owners)
            if (!privateMaps) {
                WireHealingTolerances.#privateMapsByOwner.set(owners, (privateMaps = new WeakSet()))
            }
        }
        const result = {}
        for (const field of WireHealingTolerances.#fields) {
            result[field] = privateMaps ? new ShapeToleranceMap() : new Map()
            privateMaps?.add(result[field])
        }
        if (privateMaps && meshingIncidences) {
            const group = WireHealingTolerances.#createTolerancePublication(result, StepMeshingScope.capturePrivateStepGeometryInput(face.surface))
            WireHealingTolerances.#publicationByOwners.set(owners, group)
        }
        return result
    }

    /**
     * Identifies the unmodified shape inputs of a maximum face tolerance pass.
     * The serial importer owns the incidence list during this synchronous lifetime. A checker
     * owns a separate list and independent maps. Standalone calls retain their ordinary reads.
     * @param {Map} owners Original or private checker incidence table.
     * @param {object} settings Current output tolerances.
     * @returns {object|null} Stable marker until one of the three Maps is mutated.
     */
    static observeFaceTolerancePublication(owners, settings) {
        const group = WireHealingTolerances.#publicationByOwners.get(owners)
        if (
            !group ||
            !StepMeshingScope.isPrivateStepGeometryInputActive(group.lifetime) ||
            Object.getPrototypeOf(owners) !== Map.prototype ||
            Object.hasOwn(owners, 'values') ||
            Map.prototype.values !== ownerValues ||
            !WireHealingTolerances.#usesPublicationMaps(group, settings)
        ) {
            return null
        }
        return (group.generation ??= {})
    }

    /**
     * Admits the internal checker's completed incidence list, independently of the original model's list.
     * @param {unknown} owners Owners used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `faceShapeToleranceById`.
     * @returns {void} Updates the supplied settings.
     */
    static recognizePrivateCheckerToleranceOwners(owners, settings) {
        const group = publicationByMap.get(settings.faceShapeToleranceById)
        if (group?.checker && StepMeshingScope.isPrivateStepGeometryInputActive(group.lifetime) && WireHealingTolerances.#usesPublicationMaps(group, settings)) {
            WireHealingTolerances.#publicationByOwners.set(owners, group)
        }
    }

    /**
     * Identifies the current checker's independent incidence graph and its original private maps.
     * @param {Map} owners Potentially private topology incidences.
     * @param {object} settings Checker sampling settings with the three shape tolerance maps.
     * @returns {object|null} Serial operation owning the three independent checker maps, or null.
     */
    static independentCheckerInput(owners, settings) {
        const group = WireHealingTolerances.#publicationByOwners.get(owners)
        if (group?.checker !== true || !StepMeshingScope.isPrivateStepGeometryInputActive(group.lifetime, true)) {
            return null
        }
        return WireHealingTolerances.observeFaceTolerancePublication(owners, settings) !== null ? group.lifetime : null
    }

    /**
     * Recognizes the shape's own numeric Map for a reader that consumes individual vertex tolerances.
     * Unlike checker copies, these maps retain the ordinary Map.prototype.get operation throughout transfer.
     * @param {Map|undefined} owners The physical incidence table of this operation.
     * @param {Map} map Possible shape-owned numeric map.
     * @returns {boolean} Whether this shape supplies Map's intrinsic lookup, without per-instance or inherited accessors.
     */
    static hasShapeToleranceReader(owners, map) {
        return (
            WireHealingTolerances.#privateMapsByOwner.get(owners)?.has(map) === true &&
            Object.getPrototypeOf(map) === ShapeToleranceMap.prototype &&
            !Object.hasOwn(map, 'get') &&
            !Object.hasOwn(ShapeToleranceMap.prototype, 'get') &&
            Object.getPrototypeOf(ShapeToleranceMap.prototype) === Map.prototype
        )
    }

    /**
     * Initializes copies for a private, synchronous mesh repair check. Its source maps
     * belong to the serial shape and are inaccessible outside that operation. All
     * aliases inside the checker obtain the same private identity before any wire runs.
     * @param {object} settings Mesh settings holding the current tolerance maps.
     * @param {Map} owners Edge incidences owned by the same physical model.
     * @returns {Map<object, object>} Initial entries in the component's graph-copy table, which lives only for one copy pass.
     */
    static createHealerToleranceCopies(settings, owners) {
        const copies = new Map()
        const privateMaps = WireHealingTolerances.#privateMapsByOwner.get(owners)
        if (!privateMaps) {
            return copies
        }
        for (const field of WireHealingTolerances.#fields) {
            const map = settings[field]
            if (privateMaps.has(map) && !copies.has(map)) {
                const fork = map.fork()
                if (fork) {
                    copies.set(map, fork)
                }
            }
        }
        const group = WireHealingTolerances.#publicationByOwners.get(owners)
        if (group && StepMeshingScope.isPrivateStepGeometryInputActive(group.lifetime) && WireHealingTolerances.#usesPublicationMaps(group, settings)) {
            const edgeToleranceById = copies.get(settings.edgeToleranceById)
            const vertexToleranceById = copies.get(settings.vertexToleranceById)
            const faceShapeToleranceById = copies.get(settings.faceShapeToleranceById)
            if (edgeToleranceById && vertexToleranceById && faceShapeToleranceById) {
                WireHealingTolerances.#createTolerancePublication({ edgeToleranceById, vertexToleranceById, faceShapeToleranceById }, group.lifetime, true)
            }
        }
        return copies
    }

    /**
     * Registers a private model's separate edge, vertex and face tolerance Maps as a single read generation.
     * @param {{ edgeToleranceById: unknown, vertexToleranceById: unknown, faceShapeToleranceById: unknown }} settings Meshing settings for the current face or occurrence.
     * @param {unknown} lifetime Lifetime used by the operation.
     * @param {boolean} [checker=false] Whether to checker.
     * @returns {unknown} Value produced by the current tolerance publication.
     */
    static #createTolerancePublication(settings, lifetime, checker = false) {
        const group = { ...settings, lifetime, checker, generation: null }
        for (const field of WireHealingTolerances.#fields) {
            publicationByMap.set(group[field], group)
        }
        return group
    }

    /**
     * Confirms that all three ordinary data fields still refer to the same unchanged reader implementations.
     * @param {unknown[]} group Input group supplying `checker`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #usesPublicationMaps(group, settings) {
        if (Map.prototype.get !== mapReader || Map.prototype.set !== mapWriter) {
            return false
        }
        const prototype = group.checker ? CheckerToleranceMap.prototype : ShapeToleranceMap.prototype
        const get = group.checker ? checkerReader : mapReader
        for (const field of WireHealingTolerances.#fields) {
            const map = Object.getOwnPropertyDescriptor(settings, field)?.value
            if (group.checker && map === group[field] && !originalBorrowedReader.call(map)) {
                return false
            }
            if (map !== group[field] || Object.getPrototypeOf(map) !== prototype || Object.hasOwn(map, 'get') || Object.hasOwn(map, 'set')) {
                return false
            }
        }
        const reader =
            Object.getOwnPropertyDescriptor(prototype, 'get') ??
            (Object.getPrototypeOf(prototype) === Map.prototype && Object.getOwnPropertyDescriptor(Map.prototype, 'get'))
        return (
            reader?.value === get && Object.getOwnPropertyDescriptor(prototype, 'set')?.value === (group.checker ? checkerWriter : shapeWriter)
        )
    }
}

const publicationByMap = new WeakMap()
/**
 * A later physical tolerance edit invalidates this completed face maximum, including a deletion or a clear.
 * @param {this} map Map used by the operation.
 * @returns {void} Updates the supplied map.
 */
function invalidateTolerancePublication(map) {
    const group = publicationByMap.get(map)
    if (group) {
        group.generation = null
    }
}

/**
 * Provides a stable generation of one private model's numeric shape tolerances.
 * A later shape update saves the old entries once for all outstanding readers. The
 * shape keeps its original Map contents so already-open iterators stay live.
 */
class ShapeToleranceMap extends Map {
    #generation = null
    #scalar = true

    /**
     * Forks this shape's current values into one independently mutable checker.
     * @returns {CheckerToleranceMap|null} Value, or null when unavailable.
     */
    fork() {
        if (!this.#scalar) {
            return null
        }
        this.#generation ??= { map: this }
        return new CheckerToleranceMap(this.#generation)
    }

    /**
     * Pins the old values before a later topology repair update can reach them.
     * @returns {void}
     */
    #retainGeneration() {
        if (!this.#generation) {
            return
        }
        this.#generation.map = new Map(super.entries())
        this.#generation = null
    }

    /**
     * Preserves an existing snapshot if this topological tolerance changes.
     * @param {unknown} id Identity used to look up or register this item.
     * @param {unknown} value Input value to evaluate or validate.
     * @returns {this} Value.
     */
    set(id, value) {
        invalidateTolerancePublication(this)
        if (typeof id !== 'number' || typeof value !== 'number') {
            this.#scalar = false
        }
        if (this.#generation && (!super.has(id) || !Object.is(super.get(id), value))) {
            this.#retainGeneration()
        }
        return super.set(id, value)
    }

    /**
     * Drops a live value while retaining its preceding generation.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {boolean} Whether the operation succeeds.
     */
    delete(id) {
        invalidateTolerancePublication(this)
        if (this.#generation && super.has(id)) {
            this.#retainGeneration()
        }
        return super.delete(id)
    }

    /**
     * Disconnects all preceding snapshots before clearing the original shape.
     * @returns {void}
     */
    clear() {
        invalidateTolerancePublication(this)
        if (super.size) {
            this.#retainGeneration()
        }
        super.clear()
    }
}

/**
 * Mesh repair consults tolerances on the transferred topological shape handles. It
 * changes mesh polygons, while the JS lazy topology repair pass can also enlarge tolerances.
 * Get and has use the current private operation's scalar inputs directly. A write
 * or live iterator materializes a complete, independently mutable Map in traversal order.
 */
class CheckerToleranceMap extends Map {
    #source

    /**
     * Retains the read-only shape inputs until this checker first needs its own complete state.
     * @param {unknown} source Source used by the operation.
     */
    constructor(source) {
        super()
        this.#source = source
    }

    /**
     * Verifies that a still-borrowed shape lookup cannot invoke a replaced reader.
     * @returns {boolean} Whether the input meets the original borrowed reader condition.
     */
    hasOriginalBorrowedReader() {
        const source = this.#source?.map
        if (!source) {
            return true
        }
        const prototype = Object.getPrototypeOf(source)
        return (
            !Object.hasOwn(source, 'get') &&
            (prototype === Map.prototype ||
                (prototype === ShapeToleranceMap.prototype &&
                    !Object.hasOwn(prototype, 'get') &&
                    Object.getPrototypeOf(prototype) === Map.prototype))
        )
    }

    /**
     * Looks up a topological tolerance without enumerating unrelated faces.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {unknown} Value produced by the current operation.
     */
    get(id) {
        return this.#source ? this.#source.map.get(id) : super.get(id)
    }

    /**
     * Tests an identity, including an entry that explicitly stores zero.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {boolean} Whether the operation succeeds.
     */
    has(id) {
        return this.#source ? this.#source.map.has(id) : super.has(id)
    }

    /**
     * Reports the current logical size before or after materialization.
     * @returns {unknown} Value produced by the current operation.
     */
    get size() {
        return this.#source ? this.#source.map.size : super.size
    }

    /**
     * Applies the source's complete insertion order before a checker mutation or a live enumeration.
     * @returns {void}
     */
    #materialize() {
        if (!this.#source) {
            return
        }
        for (const [id, tolerance] of this.#source.map) {
            super.set(id, tolerance)
        }
        this.#source = null
    }

    /**
     * Stores a private topology repair tolerance update.
     * @param {unknown} id Identity used to look up or register this item.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {this} Value.
     */
    set(id, tolerance) {
        invalidateTolerancePublication(this)
        this.#materialize()
        return super.set(id, tolerance)
    }

    /**
     * Removes only this checker's entry.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {boolean} Whether the operation succeeds.
     */
    delete(id) {
        invalidateTolerancePublication(this)
        this.#materialize()
        return super.delete(id)
    }

    /**
     * Clears this checker without consulting the old scalar inputs.
     * @returns {void}
     */
    clear() {
        invalidateTolerancePublication(this)
        this.#source = null
        super.clear()
    }

    /**
     * Returns a live iterator over local entries.
     * @returns {MapIterator<[unknown, unknown]>} Value.
     */
    entries() {
        this.#materialize()
        return super.entries()
    }

    /**
     * Returns a live iterator over local physical IDs.
     * @returns {MapIterator<unknown>} Value.
     */
    keys() {
        this.#materialize()
        return super.keys()
    }

    /**
     * Returns a live iterator over local tolerances.
     * @returns {MapIterator<unknown>} Value.
     */
    values() {
        this.#materialize()
        return super.values()
    }

    /**
     * Map iteration uses the same ordered private entries.
     * @returns {MapIterator<[unknown, unknown]>} Value.
     */
    [Symbol.iterator]() {
        return this.entries()
    }

    /**
     * Preserves callback self identity, thisArg and live mutations during enumeration.
     * @param {unknown} callback Callback invoked by this operation.
     * @param {unknown} thisArg This arg used by the operation.
     * @returns {void}
     */
    forEach(callback, thisArg) {
        this.#materialize()
        super.forEach(callback, thisArg)
    }
}

const mapReader = Map.prototype.get
const mapWriter = Map.prototype.set
const ownerValues = Map.prototype.values
const checkerReader = CheckerToleranceMap.prototype.get
const originalBorrowedReader = CheckerToleranceMap.prototype.hasOriginalBorrowedReader
const checkerWriter = CheckerToleranceMap.prototype.set
const shapeWriter = ShapeToleranceMap.prototype.set

/**
 * Resolves shape traversal's wire order after forward-face composition.
 *
 * Determine the traversal order of the composed working wire and
 * store the resulting permutation before mesh repair visits its endpoint arrays. Ordering the
 * original STEP cycle and then reversing its index list can select a different
 * first edge, which changes sequential ownership at small pcurve gaps.
 * @param {object[][]} chains Source-occurrence pcurve sample chains.
 * @param {boolean} reverseWorkingWire Whether forward-face composition reverses the wire.
 * @param {number[]} [coordinateScale=[1, 1]] Working units per public surface coordinate.
 * @param {number[]|null} [physicalWorkingOrder=null] Composed parent order with forward replacement children.
 * @returns {number[]|null} Source edge indices in generated mesh-wire order, or null for disconnected input.
 */
export function resolveAnalyticWorkingWireOrder(chains, reverseWorkingWire, coordinateScale = [1, 1], physicalWorkingOrder = null) {
    const occurrences = resolveAnalyticWorkingWireOccurrences(chains, reverseWorkingWire, coordinateScale, physicalWorkingOrder)
    return occurrences?.map(({ sourceIndex }) => sourceIndex) ?? null
}

/**
 * Resolves each published edge's position and traversal relative to its source pcurve samples.
 * Shape traversal passes the signed wire ordering result to wire edge lookup. A negative index
 * reverses the occurrence within its already oriented wire.
 * @param {object[][]} chains Source-occurrence pcurve sample chains.
 * @param {boolean} reverseWorkingWire Whether the published wire reverses the source orientation.
 * @param {number[]} coordinateScale Transferred units per source surface coordinate.
 * @param {number[]|null} physicalWorkingOrder Order after expanding physical replacement edges.
 * @returns {{sourceIndex:number, reversed:boolean}[]|null} Oriented occurrences, or null for disconnected input.
 */
export function resolveAnalyticWorkingWireOccurrences(chains, reverseWorkingWire, coordinateScale, physicalWorkingOrder) {
    // Wire order check reads the underlying 2D curve at its retained endpoints,
    // in transferred coordinates. Axial cone V and source-unit cylinder V
    // have a different distance metric from slant/working coordinates.
    if (chains.some((chain) => chain.length < 2)) {
        return null
    }
    const computedChains = chains.map((chain) =>
        [chain[0], chain.at(-1)].map((sample) => {
            const uv =
                ['line', 'bspline_curve'].includes(sample.pcurve?.type) && Number.isFinite(sample.parameter)
                    ? ProjectedPcurveEvaluation.evaluateParameters(sample.pcurve, sample.parameter)
                    : sample.uv
            return { uv: WorkingUv.read(uv, coordinateScale) ?? uv.map((value, axis) => value * coordinateScale[axis]) }
        })
    )
    let workingIndices = physicalWorkingOrder ?? computedChains.map((chain, index) => index)
    if (!physicalWorkingOrder && reverseWorkingWire) {
        workingIndices.reverse()
    }
    const workingChains = workingIndices.map((index) => (reverseWorkingWire ? computedChains[index].toReversed() : computedChains[index]))
    if (globalThis.process?.env?.TRACE_CAD_WORKING_WIRE_ORDER && physicalWorkingOrder) {
        console.error('TRACE_WORKING_WIRE_ORDER', JSON.stringify(workingChains.map((chain) => [chain[0].uv, chain.at(-1).uv])))
    }
    const ordered = EdgeSampleChainUtils.orderWireIndices(workingChains)
    if (ordered.length !== chains.length) {
        return null
    }
    return ordered.map(({ sourceIndex, reversed }) => ({
        sourceIndex: workingIndices[sourceIndex],
        reversed: reverseWorkingWire !== reversed
    }))
}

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

/** Expands analytic wires and orders their transferred physical edge occurrences. */
export class AnalyticPhysicalWire {
    /**
     * Shares the final 3D curve polygons while copying this support's 2D curve onto each physical ellipse child.
     * Wire splitting keeps the forward source intervals even when edge range copy moves
     * one 3D curve into its natural period. Edge discretization evaluates its own edge range alignment pcurve there.
     * @param {object} edge Source ellipse occurrence.
     * @param {object[][]|null} polygons Physical increasing 3D curve polygons, with pre-copy source intervals.
     * @param {object[]} parents Original pcurve occurrences already on this support before later edge splits.
     * @param {number} workingScale Conversion from document to working lengths.
     * @returns {object[]|null} topology replacement children in occurrence order, or no recorded physical split.
     */
    static projectEllipseChildPolygons(edge, polygons, parents, workingScale) {
        if (!polygons || polygons.length < 2 || !polygons.every((polygon) => polygon.sourceDomain)) {
            return null
        }
        const reversed = edge.curveMatchesEdgeOrientation === false
        const vertices = [reversed ? edge.endVertexId : edge.startVertexId]
        for (let index = 1; index < polygons.length; index += 1) {
            vertices.push(`${edge.id}:cut:${index}`)
        }
        vertices.push(reversed ? edge.startVertexId : edge.endVertexId)

        const children = polygons.map((polygon, index) => {
            // Wire splitting compares pcurve parameters with parameter tolerance.
            const parent = parents.find(
                ({ sourceDomain }) => polygon.sourceDomain[0] >= sourceDomain[0] - 1e-9 && polygon.sourceDomain[1] <= sourceDomain[1] + 1e-9
            )
            if (!parent) {
                return null
            }
            const pcurve = parent.pcurve ?? parent.samples[0].pcurve
            const first = polygon[0].curveParameterValue ?? polygon[0].parameter
            const last = polygon.at(-1).curveParameterValue ?? polygon.at(-1).parameter
            let copied = { pcurve, domain: parent.domain }
            if (first !== parent.domain[0] || last !== parent.domain[1]) {
                const period = 2 * Math.PI
                const offset = period * Math.round((parent.domain[0] - parent.sourceDomain[0]) / period)
                const interval = polygon.sourceDomain.map((parameter, endpoint) =>
                    parameter === parent.sourceDomain[endpoint] ? parent.domain[endpoint] : parameter + offset
                )
                copied = PeriodicReplacementRange.copyPeriodicPcurveRange(pcurve, parent.domain, interval, period)
            }
            const samples = polygon.map(({ position, parameter, curveParameterValue }) => {
                const station = curveParameterValue ?? parameter
                return {
                    position,
                    parameter: station,
                    pcurve: copied.pcurve,
                    uv: evaluateTrimmedPeriodicPcurveUv(copied.pcurve, station, copied.domain)
                }
            })
            if (reversed) {
                samples.reverse()
            }
            return {
                samples,
                edge: {
                    ...edge,
                    physicalEdgeIdentity: `${edge.id}:piece:${index}`,
                    physicalSourceStart: polygon.sourceDomain[0],
                    transferredParameterRange: copied.domain.slice(),
                    workingParameterRange: copied.domain.slice(),
                    workingParameterScale: workingScale,
                    start: samples[0].position,
                    end: samples.at(-1).position,
                    startVertexId: vertices[reversed ? index + 1 : index],
                    endVertexId: vertices[reversed ? index : index + 1]
                }
            }
        })
        if (children.some((child) => !child)) {
            return null
        }
        return reversed ? children.reverse() : children
    }

    /**
     * Expands retained shell assembly curve polygons before wire ordering and healing.
     * Topology replacement flattens replacement children in stored order; shape traversal then reverses
     * the composed working wire as a whole. Each child keeps its own increasing 3D curve
     * polygon and its own endpoint ownership in mesh repair.
     * @param {object[]} edges Original topological occurrences.
     * @param {object[][]} chains Projected and shifted samples in occurrence order.
     * @param {Map<number, number[][]|{edge:object,samples:object[]}[]>} splitRanges Polygon-index ranges or physical children.
     * @returns {{edges: object[], chains: object[][], sourceIndexes: number[]}} Physical occurrences and source bindings.
     */
    static expandPhysicalWire(edges, chains, splitRanges) {
        const physicalEdges = []
        const physicalChains = []
        const sourceIndexes = []
        for (const [sourceIndex, edge] of edges.entries()) {
            const samples = chains[sourceIndex]
            const ranges = splitRanges.get(sourceIndex)
            if (ranges?.[0]?.samples) {
                for (const child of ranges) {
                    physicalEdges.push(child.edge)
                    physicalChains.push(child.samples)
                    sourceIndexes.push(sourceIndex)
                }
                continue
            }
            if (!ranges || ranges.length < 2) {
                physicalEdges.push(edge)
                physicalChains.push(samples)
                sourceIndexes.push(sourceIndex)
                continue
            }
            const reversed = samples[0].parameter > samples.at(-1).parameter
            // Wire splitting along a line visits pieces along the source occurrence. Preserve that
            // child order before shape traversal composes the enclosing wire reversal.
            const pieces = [...ranges.entries()]
            if (reversed) {
                pieces.reverse()
            }
            for (const [pieceIndex, [lower, upper]] of pieces) {
                const first = reversed ? samples.length - 1 - upper : lower
                const last = reversed ? samples.length - 1 - lower : upper
                const piece = samples.slice(first, last + 1)
                physicalEdges.push({
                    ...edge,
                    physicalEdgeIdentity: `${edge.id}:piece:${pieceIndex}`,
                    start: piece[0].position,
                    end: piece.at(-1).position,
                    startVertexId: first === 0 ? edge.startVertexId : `${edge.id}:cut:${first}`,
                    endVertexId: last === samples.length - 1 ? edge.endVertexId : `${edge.id}:cut:${last}`
                })
                physicalChains.push(piece)
                sourceIndexes.push(sourceIndex)
            }
        }
        return { edges: physicalEdges, chains: physicalChains, sourceIndexes }
    }

    /**
     * Reverses the order of parent wire occurrences while retaining each stored physical child list.
     * @param {object[]} edges Published physical occurrences before shape traversal processes the enclosing wire.
     * @returns {number[]} Physical edge indices in forward-face allocation order.
     */
    static reversedParentOrder(edges) {
        const order = []
        let end = edges.length
        while (end > 0) {
            let first = end - 1
            const parent = edges[first].physicalParentOccurrence
            while (parent && first > 0 && edges[first - 1].physicalParentOccurrence === parent) {
                first--
            }
            for (let index = first; index < end; index++) {
                order.push(index)
            }
            end = first
        }
        return order
    }

    /**
     * Wire splitting stores children in the forward 3D curve direction.
     * Reversing the published wire reverses its parents while preserving each replacement's child order.
     * @param {object[]} edges Parent occurrences before replacement.
     * @param {{sourceIndexes: number[], chains: object[][]}} physical Expanded occurrences and their sampled endpoints.
     * @param {boolean} reverseWire Whether shape traversal traverses the parent wire in reverse.
     * @returns {number[]} Physical indices in composed working wire order.
     */
    static orderPhysicalChildren(edges, physical, reverseWire) {
        const childrenByParent = edges.map(() => [])
        for (const [index, parent] of physical.sourceIndexes.entries()) {
            childrenByParent[parent].push(index)
        }
        const parents = reverseWire ? AnalyticPhysicalWire.reversedParentOrder(edges) : null
        // Topology replacement stores a parent's children in original parameter order. A copied
        // 3D curve can start at zero after a full turn even though it followed the cut.
        /**
         * Reads the unwrapped lower interval from the physical occurrence.
         * @param {number} index Zero-based index in the current sequence.
         * @returns {unknown} Value produced by the current operation.
         */
        const sourceStart = (index) =>
            physical.edges?.[index]?.physicalSourceStart ??
            Math.min(physical.chains[index][0].parameter, physical.chains[index].at(-1).parameter)
        const groups = parents ? parents.map((parent) => childrenByParent[parent]) : childrenByParent
        return groups.flatMap((children) => children.sort((a, b) => sourceStart(a) - sourceStart(b)))
    }
}
