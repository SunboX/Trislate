import { BsplineRevolution } from '../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { NumberRows } from '../../../runtime/data-utils.mjs'
import { StepMeshingScope, resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { InverseTrigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { ConeRange } from '../bands/conical/cone-range.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineProjectionResolution } from '../../../brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { BsplineCurveProjection } from '../../../brep/surfaces/bspline/projection/curve-projection.mjs'

/**
 * Selects wire gap repair's solution with the default disabled topology-modification mode.
 *
 * Bending is tested first against the edge tolerances and transfer precision. A short parameter
 * segment that collapses within the shared vertex tolerance instead needs a degenerate edge.
 * Merely joining its two UV endpoints loses a piece of the classifier boundary.
 *
 * @param {object} surface Owning analytic or B-spline surface.
 * @param {object} state Incident samples, tolerances and candidate-bending deviations.
 * @param {object} [settings={}] Working-unit context.
 * @returns {{operation: 'bend'|'increase'|'degenerated'|'none', increaseTolerance?: number, vertexTolerance?: number}} Repair and tolerance.
 */
export function selectLackingPcurveFix(surface, state, settings = {}) {
    const { previous, current, tolerance, increaseTolerance, precision, maximumTolerance, bendTolerances, edgeTolerances } = state
    // Closed seam edges cannot be bent by pcurve endpoint adjustment.
    const canBend = Array.isArray(bendTolerances) && Array.isArray(edgeTolerances)
    /**
     * Tests both available bend candidates against a common limit.
     * @param {number} limit Limit used by the operation.
     * @returns {boolean} Whether the input meets the bend within condition.
     */
    const canBendWithin = (limit) => canBend && bendTolerances.every((value) => value < limit)
    if (
        canBend &&
        (bendTolerances.every((value, index) => value < edgeTolerances[index]) ||
            (increaseTolerance < precision && canBendWithin(increaseTolerance)))
    ) {
        return { operation: 'bend' }
    }
    if (increaseTolerance < precision) {
        return { operation: 'increase', increaseTolerance }
    }
    // Degeneracy test checks both 3D collapse and the ratio of
    // parameter-space distance to the surface's global derivative bound.
    const isDegenerated = WirePcurveSupport.isPcurveSegmentDegenerated(surface, previous.uv, current.uv, 2 * tolerance, settings)
    if (increaseTolerance < maximumTolerance && !isDegenerated) {
        return canBendWithin(increaseTolerance) ? { operation: 'bend' } : { operation: 'increase', increaseTolerance }
    }
    const uv = previous.uv.map((value, axis) => (value + current.uv[axis]) * 0.5)
    const first = state.previousVertex ?? previous.position
    const last = state.currentVertex ?? current.position
    const workingSurface = settings.workingRevolutionSurface
    // Surface point evaluation uses surface point evaluation, including extrapolation just beyond a meridian end.
    // Wire gap repair compares that working point against vertex position, independently of either 3D curve endpoint.
    const computedRevolution = workingSurface?.basisCurve?.type === 'bspline_curve'
    const scale = computedRevolution ? Number(settings.lengthUnitScale) || 1 : 1
    const middle = computedRevolution
        ? BsplineRevolution.evaluateParametricPosition(workingSurface, uv)
        : WirePcurveSupport.evaluatePcurvePoint(surface, uv, settings)
    const firstPoint = computedRevolution ? WorkingPoint.read(first, scale) ?? first.map((value) => value * scale) : first
    const lastPoint = computedRevolution ? WorkingPoint.read(last, scale) ?? last.map((value) => value * scale) : last
    const vertexMiddle = firstPoint.map((value, axis) => (value + lastPoint[axis]) * 0.5)
    const midpointDeviation = distance(vertexMiddle, middle)
    if (midpointDeviation <= tolerance * scale) {
        return { operation: 'degenerated' }
    }
    if (midpointDeviation <= maximumTolerance * scale) {
        return { operation: 'degenerated', increaseTolerance: midpointDeviation / scale, vertexTolerance: (1.001 * midpointDeviation) / scale }
    }
    return { operation: 'none' }
}

/**
 * Measures a point distance using 3D distance's squared-sum order.
 * @param {number[]} first First point.
 * @param {number[]} last Last point.
 * @returns {number} Distance between points.
 * @private
 */
function distance(first, last) {
    return Math.sqrt(first.reduce((sum, value, axis) => sum + (value - last[axis]) ** 2, 0))
}

/**
 * Constructs wire repair's 2D line for a missing singularity edge.
 * Its normalized direction and retained length must be evaluated again at both
 * endpoints; copying the last UV probe bypasses line arithmetic.
 * @param {object} first Previous retained pcurve endpoint.
 * @param {object} last Next retained pcurve endpoint.
 * @returns {object[]} Two endpoint samples carrying the generated line.
 */
export function buildDegeneratedPcurveSamples(first, last) {
    const du = last.uv[0] - first.uv[0]
    const dv = last.uv[1] - first.uv[1]
    const length = Math.sqrt(du * du + dv * dv)
    const pcurve = {
        type: 'line',
        origin: [...first.uv, 0],
        direction: [du / length, dv / length, 0],
        domain: [0, length]
    }
    return [first, last].map((sample, index) => ({
        position: sample.position.slice(),
        uv: [0, 1].map((axis) => pcurve.origin[axis] + index * length * pcurve.direction[axis]),
        parameter: index * length,
        pcurve
    }))
}

const ownedSamplers = new WeakSet()

/**
 * Registers an internal sampler that constructs privately owned pcurve chains.
 *
 * @param {Function} sampler Internal chain sampler.
 * @returns {void}
 */
export function registerOwnedPcurveSampler(sampler) {
    ownedSamplers.add(sampler)
}

/**
 * Reports whether a chain sampler cannot expose mutable pcurves to external callbacks.
 *
 * @param {Function} sampler Chain sampler.
 * @returns {boolean} Whether the sampler has private ownership.
 */
export function isOwnedPcurveSampler(sampler) {
    return ownedSamplers.has(sampler)
}

/** Layout token of a number stored in the numeric stream. */
const NUMBER = -1
/** Layout token of an array with any other slot than numbers, followed by its length and its slots. */
const ARRAY = -2
/** Layout token of a dense row of numbers, followed by its length. */
const NUMBERS = -3
/** Layout token of a record, followed by its property count. */
const RECORD = -4
/** Layout token of an array hole. */
const HOLE = -5
/** Layout token of a string, followed by the string. */
const TEXT = -6
/** Deepest supported nesting. A pcurve needs four levels; the limit also rejects cycles. */
const DEPTH_LIMIT = 32

/**
 * Keeps the complete stored pcurves, intervals and endpoint identities of one wire as flat numbers.
 *
 * Wire gap repair runs on the wire's curve on a surface handles. A later replay may only borrow
 * the tolerances of that moment when it presents the same coefficients, so the snapshot copies every value
 * and compares it bit by bit. Coordinates go into one number array and the structure around them into a
 * second one, which avoids a text encoding of every pole. Values agree as under `Object.is`: signed zeros
 * differ and all NaN payloads are one value. Records are compared with all own properties in stored order,
 * arrays with their length and every slot.
 *
 * A snapshot is an immutable plain record. Topology records that carry it are copied property by property
 * and can be sent to a mesh worker, which an instance with private state would not survive.
 */
export class WirePcurveSnapshot {
    /**
     * Copies the inputs of one wire.
     * @param {object[]} edges Oriented edge occurrences with `id`, vertex identities and endpoint coordinates.
     * @param {object[][]} chains Samples of each edge; the first one carries the stored pcurve.
     * @returns {import('./types.mjs').WirePcurveValues|null} Independent snapshot, or null when a value is not plain data.
     */
    static capture(edges, chains) {
        const values = { numbers: [], layout: [] }
        return new SnapshotVisitor(values, true).visitWire(edges, chains) ? values : null
    }

    /**
     * Compares a wire with a snapshot without copying the wire.
     * @param {import('./types.mjs').WirePcurveValues|null|undefined} values Snapshot, or nothing when none could be taken.
     * @param {object[]} edges Oriented edge occurrences of the replayed wire.
     * @param {object[][]} chains Samples of each replayed edge.
     * @returns {boolean} Whether every captured value is unchanged. Missing snapshots and data that cannot be captured never match.
     */
    static matches(values, edges, chains) {
        return Boolean(values) && new SnapshotVisitor(values, false).visitWire(edges, chains)
    }
}

/** Walks the inputs of one wire and either stores them or compares them with stored ones. */
class SnapshotVisitor {
    #numbers
    #layout
    #recording
    #numberIndex = 0
    #layoutIndex = 0

    /**
     * Starts at the first value of a snapshot.
     * @param {import('./types.mjs').WirePcurveValues} values Empty record to fill, or a complete snapshot that is only read.
     * @param {boolean} recording Whether to store the visited values instead of comparing them.
     */
    constructor(values, recording) {
        this.#numbers = values.numbers
        this.#layout = values.layout
        this.#recording = recording
    }

    /**
     * Visits all inputs of the wire in one fixed order.
     * @param {object[]} edges Edge occurrences.
     * @param {object[][]} chains Samples per edge.
     * @returns {boolean} Whether all values were stored or equal the stored ones.
     */
    visitWire(edges, chains) {
        if (!this.#token(edges.length)) {
            return false
        }
        for (let index = 0; index < edges.length; index += 1) {
            const edge = edges[index]
            const chain = chains[index]
            const first = chain?.[0]
            if (
                !this.#visit(edge.id, 0) ||
                !this.#visit(edge.startVertexId, 0) ||
                !this.#visit(edge.endVertexId, 0) ||
                !this.#visit(edge.start, 0) ||
                !this.#visit(edge.end, 0) ||
                !this.#visit(first?.parameter, 0) ||
                !this.#visit(chain?.at(-1)?.parameter, 0) ||
                !this.#visit(first?.pcurve, 0)
            ) {
                return false
            }
        }
        return this.#recording || this.#layoutIndex === this.#layout.length
    }

    /**
     * Stores or compares one value with everything below it.
     * @param {unknown} value Scalar, array or record.
     * @param {number} depth Number of containers around the value.
     * @returns {boolean} Whether the value is plain data and, in a comparison, unchanged.
     */
    #visit(value, depth) {
        if (typeof value === 'number') {
            return this.#token(NUMBER) && this.#number(value)
        }
        if (value === null || value === undefined || typeof value === 'boolean') {
            return this.#token(value)
        }
        if (typeof value === 'string') {
            return this.#token(TEXT) && this.#token(value)
        }
        if (typeof value !== 'object' || depth >= DEPTH_LIMIT) {
            return false
        }
        return Array.isArray(value) ? this.#visitArray(value, depth) : this.#visitRecord(value, depth)
    }

    /**
     * Stores or compares the slots of an array.
     *
     * Rows of numbers and lists of other values are read by separate loops, because one indexed read of both
     * would convert the rows of the retained pcurves, see `NumberRows`.
     * @param {unknown[]} values Pole row, knot sequence, or a list of those.
     * @param {number} depth Number of containers around the array.
     * @returns {boolean} Whether every slot is plain data and unchanged.
     */
    #visitArray(values, depth) {
        const length = values.length
        // The row test skips holes, which are compared by the general loop.
        if (length > 0 && NumberRows.isRow(values) && !hasHole(values)) {
            return this.#token(NUMBERS) && this.#token(length) && this.#visitNumbers(values)
        }
        if (!this.#token(ARRAY) || !this.#token(length)) {
            return false
        }
        for (let index = 0; index < length; index += 1) {
            const value = values[index]
            if (!(value === undefined && !(index in values) ? this.#token(HOLE) : this.#visit(value, depth + 1))) {
                return false
            }
        }
        return true
    }

    /**
     * Stores or compares a row without any structure besides its length.
     * @param {number[]} values Dense row of numbers.
     * @returns {boolean} Whether every number is unchanged.
     */
    #visitNumbers(values) {
        for (let index = 0; index < values.length; index += 1) {
            if (!this.#number(values[index])) {
                return false
            }
        }
        return true
    }

    /**
     * Stores or compares the own properties of a record without calling accessors.
     * @param {object} record Pcurve descriptor or its projection state.
     * @param {number} depth Number of containers around the record.
     * @returns {boolean} Whether the record has only string-named data properties and all of them are unchanged.
     */
    #visitRecord(record, depth) {
        const prototype = Object.getPrototypeOf(record)
        if (prototype !== Object.prototype && prototype !== null) {
            return false
        }
        const keys = Reflect.ownKeys(record)
        if (!this.#token(RECORD) || !this.#token(keys.length)) {
            return false
        }
        for (const key of keys) {
            if (typeof key !== 'string' || !this.#token(key)) {
                return false
            }
            const property = Object.getOwnPropertyDescriptor(record, key)
            if (!('value' in property) || !this.#visit(property.value, depth + 1)) {
                return false
            }
        }
        return true
    }

    /**
     * Stores or compares one coordinate, knot, weight or parameter.
     * @param {number} value Current number.
     * @returns {boolean} True while recording; otherwise whether the stored number is the same value.
     */
    #number(value) {
        if (this.#recording) {
            this.#numbers.push(value)
            return true
        }
        const index = this.#numberIndex
        if (index >= this.#numbers.length) {
            return false
        }
        this.#numberIndex = index + 1
        const stored = this.#numbers[index]
        return value === stored ? value !== 0 || 1 / value === 1 / stored : value !== value && stored !== stored
    }

    /**
     * Stores or compares one element of the structure: a token, a length, a slot index, a property name or a scalar.
     * @param {number|string|boolean|null|undefined} value Current element.
     * @returns {boolean} True while recording; otherwise whether the stored element is the same.
     */
    #token(value) {
        if (this.#recording) {
            this.#layout.push(value)
            return true
        }
        const index = this.#layoutIndex
        this.#layoutIndex = index + 1
        return index < this.#layout.length && this.#layout[index] === value
    }
}

/**
 * Looks for missing slots without reading any slot.
 * @param {unknown[]} values Array whose present slots are numbers.
 * @returns {boolean} Whether a slot is missing.
 */
function hasHole(values) {
    for (let index = 0; index < values.length; index += 1) {
        if (!(index in values)) {
            return true
        }
    }
    return false
}

/**
 * Retains the tolerance state read by wire gap repair for one wire.
 * Its checks visit only the incident edges and endpoint vertices. Whole-shape
 * maps retain unrelated owners and allocate quadratically across many wires.
 * @param {object[]} edges Oriented topological occurrences in the wire.
 * @param {object} state Edge and vertex tolerances just before this wire is repaired.
 * @param {object[][]|null} [chains=null] Exact stored-pcurve inputs at this stage.
 * @returns {import('./types.mjs').WireGapTolerances} Independent wire-local state with the exact inputs of given chains.
 */
export function snapshotLackingPcurveTolerances(edges, state, chains = null) {
    const edgeToleranceById = new Map()
    const vertexToleranceById = new Map()
    for (const edge of edges) {
        if (state.edgeToleranceById.has(edge.id)) {
            edgeToleranceById.set(edge.id, state.edgeToleranceById.get(edge.id))
        }
        for (const id of [edge.startVertexId, edge.endVertexId]) {
            if (state.vertexToleranceById.has(id)) {
                vertexToleranceById.set(id, state.vertexToleranceById.get(id))
            }
        }
    }
    return { edgeToleranceById, vertexToleranceById, pcurves: chains ? WirePcurveSnapshot.capture(edges, chains) : null }
}

/**
 * Applies a retained wire with the tolerances present before its original bend.
 * Later owners and shared parameterization may enlarge shared tolerances; using those
 * final values can suppress the earlier accepted bend. Each replay owns its
 * mutable maps, including updates performed by wire gap repair itself. A private
 * Topology repair traversal can update its current state directly when the incident
 * tolerances already equal the original wire's values.
 * @param {object} settings Current projection and meshing settings.
 * @param {object|null|undefined} snapshot Original wire-stage tolerances.
 * @param {object[]|null} [edges=null] Replayed edge occurrences.
 * @param {object[][]|null} [chains=null] Replayed stored-pcurve inputs.
 * @param {object|null} [privateInput=null] Private topology repair traversal owning the current tolerance maps.
 * @returns {object} Settings with the tolerance maps for this wire.
 */
export function withLackingPcurveTolerances(settings, snapshot, edges = null, chains = null, privateInput = null) {
    if (!snapshot) {
        return settings
    }
    // Wire gap detection reads just the two incident edges and their common vertex.
    // Wire gap repair writes its accepted tolerances to these same edges and vertices.
    // When both states agree there, the pcurve identity cannot affect which
    // tolerance values are read or finally published.
    if (
        edges &&
        StepMeshingScope.isPrivateStepGeometryInputActive(privateInput) &&
        edges.every(
            (edge) =>
                Object.is(settings.edgeToleranceById.get(edge.id), snapshot.edgeToleranceById.get(edge.id)) &&
                Object.is(settings.vertexToleranceById.get(edge.startVertexId), snapshot.vertexToleranceById.get(edge.startVertexId)) &&
                Object.is(settings.vertexToleranceById.get(edge.endVertexId), snapshot.vertexToleranceById.get(edge.endVertexId))
        )
    ) {
        return settings
    }
    // Shared topology replacements can change ranges and the subsequently built
    // pcurve. That is a different operation and must use its own tolerance state.
    if (chains && !WirePcurveSnapshot.matches(snapshot.pcurves, edges, chains)) {
        return settings
    }
    return {
        ...settings,
        edgeToleranceById: new Map(snapshot.edgeToleranceById),
        vertexToleranceById: new Map(snapshot.vertexToleranceById)
    }
}

/** Provides evaluation, resolution, and degeneration checks for wire pcurves. */
export class WirePcurveSupport {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Converts a source-coordinate tolerance to the stored wire's UV resolution.
     * Surface analysis's cone adaptor retains the unbounded natural V domain;
     * Surface parameter resolution along U consequently uses parameter tolerance conversion.
     * @param {object} surface Source support descriptor.
     * @param {0|1} axis Parameter axis.
     * @param {number} tolerance Source-coordinate three-dimensional tolerance.
     * @param {object} [settings={}] Working-unit context.
     * @returns {number} Pcurve parameter resolution.
     */
    static resolvePcurveResolution(surface, axis, tolerance, settings = {}) {
        if (surface.type === 'bspline_surface') {
            return BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, tolerance)
        }
        const scale = Number(settings.lengthUnitScale) || 1
        if (surface.type === 'cylinder') {
            if (axis === 1) {
                return tolerance * scale
            }
            const radius = surface.radius * scale
            const ratio = radius > 1e-7 ? (tolerance * scale) / (2 * radius) : 0
            return ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : 2 * Math.PI
        }
        if (surface.type === 'cone') {
            return tolerance * scale * (axis === 0 ? 0.01 : 1)
        }
        if (surface.type === 'torus') {
            const radius = (axis === 0 ? surface.majorRadius + surface.minorRadius : surface.minorRadius) * scale
            const ratio = radius > 1e-7 ? (tolerance * scale) / (2 * radius) : 0
            return ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : 2 * Math.PI
        }
        if (surface.type === 'surface_of_revolution') {
            if (axis === 0) {
                return tolerance * scale * 0.01
            }
            const curve = surface.basisCurve
            if (curve.type === 'bspline_curve') {
                return BsplineCurveProjection.resolveCurveParameterResolution(curve, tolerance)
            }
            if (curve.type === 'line') {
                return tolerance * scale
            }
            if (curve.type === 'circle') {
                const ratio = tolerance / (2 * curve.radius)
                return ratio <= 1 ? 2 * Math.asin(ratio) : 2 * Math.PI
            }
        }
        return NaN
    }

    /**
     * Evaluates retained pcurve coordinates in source Cartesian units for wire healing.
     * Cone pcurves store working slant V; the public cone descriptor stores axial V.
     * @param {object} surface Source support descriptor.
     * @param {number[]} uv Retained pcurve coordinate.
     * @param {object} [settings={}] Working-unit context.
     * @returns {number[]} Source-coordinate point.
     */
    static evaluatePcurvePoint(surface, uv, settings = {}) {
        if (surface.type === 'surface_of_revolution') {
            const scale = Number(settings.lengthUnitScale) || 1
            const curve = surface.basisCurve
            const workingCurve =
                curve.type === 'bspline_curve'
                    ? { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
                    : {
                          ...curve,
                          origin: curve.origin.map((value) => value * scale),
                          ...(curve.type === 'line'
                              ? { direction: resolveTransferredLineDirection(curve, scale) }
                              : { radius: curve.radius * scale })
                      }
            return AnalyticGeometry.evaluateSurface({ ...surface, origin: surface.origin.map((value) => value * scale), basisCurve: workingCurve }, uv, {
                clampUv: false
            }).position.map((value) => value / scale)
        }
        // Surface point evaluation calls surface point evaluation, not the first derivative evaluator.
        if (surface.type === 'bspline_surface') {
            return (
                CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, WirePcurveSupport.#UNCLAMPED_SURFACE_VALUE) ?? AnalyticGeometry.evaluateSurface(surface, uv, WirePcurveSupport.#UNCLAMPED_SURFACE_VALUE).position
            )
        }
        if (surface.type !== 'cone') {
            return AnalyticGeometry.evaluateSurfacePosition(surface, uv, WirePcurveSupport.#UNCLAMPED_SURFACE_VALUE)
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const working = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        return ConeRange.evaluatePoint(working, uv).map((value) => value / scale)
    }

    /**
     * Applies degeneracy test's three probes and adaptor-resolution ratio.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {number[]} firstUv First UV used by the operation.
     * @param {number[]} lastUv Last UV used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {object} [settings={}] Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @param {number} [ratio=10] Ratio used by the operation.
     * @returns {boolean} Whether the input meets the wire pcurve segment degenerated condition.
     */
    static isPcurveSegmentDegenerated(surface, firstUv, lastUv, tolerance, settings = {}, ratio = 10) {
        const scale = Number(settings.lengthUnitScale) || 1
        const first = WirePcurveSupport.evaluatePcurvePoint(surface, firstUv, settings)
        const last = WirePcurveSupport.evaluatePcurvePoint(surface, lastUv, settings)
        const middle = WirePcurveSupport.evaluatePcurvePoint(
            surface,
            firstUv.map((value, axis) => 0.5 * (value + lastUv[axis])),
            settings
        )
        const maxDistance = Math.max(WirePcurveSupport.#distance(first, last), WirePcurveSupport.#distance(middle, first), WirePcurveSupport.#distance(middle, last))
        if (maxDistance > tolerance) {
            return false
        }
        const ru = WirePcurveSupport.resolvePcurveResolution(surface, 0, 1 / scale, settings)
        const rv = WirePcurveSupport.resolvePcurveResolution(surface, 1, 1 / scale, settings)
        if (ru < 1e-9 || rv < 1e-9) {
            return false
        }
        const du = Math.abs(firstUv[0] - lastUv[0]) / ru
        const dv = Math.abs(firstUv[1] - lastUv[1]) / rv
        return du * du + dv * dv > (maxDistance * scale * ratio) ** 2
    }

    /**
     * Measures 3D point distance with its squared-sum evaluation order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} last Last sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, last) {
        return Math.sqrt(first.reduce((sum, value, axis) => sum + (value - last[axis]) ** 2, 0))
    }
}
