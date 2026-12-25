import { generatedWirePcurveCopies, StraightPcurve } from '../../../mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { PcurveEvaluation } from '../../../mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { BsplineRailSampling } from '../../../mesh/sampler/bspline/rails/sampling-core.mjs'
import { AnalyticPcurveProjection } from '../../../mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { buildRetainedPcurveEvaluation } from '../../../mesh/sampler/pcurves/owner-pcurves.mjs'
import { resolveStoredPcurveEndpointUvs } from '../../../mesh/sampler/bspline/rails/rail-pcurves.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { isStepLineTransferValid, StepMeshingScope } from '../../transfer/step-meshing-scope.mjs'
import { AdjacentPlanarWireHealing } from '../../planar/healing/adjacent-wire-healing.mjs'
import { WirePcurveSupport } from '../../../mesh/sampler/pcurves/wire-pcurves.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { CylinderWirePcurveContext } from '../../../mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { transferPolyloopLine } from '../../curves/line-segments.mjs'
import { measureSharedParameterPcurveTolerance } from '../../../mesh/sampler/pcurves/shared-parameters.mjs'

/**
 * Tests whether a wire only runs along a seam. Its edges lead there and straight back, as on a whole ball. The face lies on both sides of
 * such a wire, so the wire does not limit it.
 * @param {{id: number|null, sameSense: boolean}[]} edges Edge occurrences in the order of the wire.
 * @returns {boolean} Whether each edge cancels out with an occurrence in the other direction. False for a wire without edges.
 */
export function isSeamWire(edges) {
    const open = []
    for (const edge of edges) {
        const previous = open.at(-1)
        if (Number.isFinite(edge.id) && previous?.id === edge.id && previous.sameSense !== edge.sameSense) {
            open.pop()
        } else {
            open.push(edge)
        }
    }
    return edges.length > 0 && open.length === 0
}

/**
 * Applies shared vertex lookup, including shared vertex tolerances.
 * A repeated nonclosed physical edge has no common vertex with itself.
 * @param {object} first First physical edge occurrence.
 * @param {object} second Neighboring physical edge occurrence.
 * @param {object} [settings] Working scale and shared vertex tolerances.
 * @returns {boolean} Whether mesh repair may connect their pcurves.
 */
export function haveCommonEdgeVertex(first, second, settings = {}) {
    const firstIds = [first.startVertexId, first.endVertexId]
    const secondIds = [second.startVertexId, second.endVertexId]
    // Split edges may carry generated string identities for their shared
    // Topological vertex, alongside numeric identities from the STEP entities.
    if (![...firstIds, ...secondIds].every((id) => Number.isFinite(id) || (typeof id === 'string' && id.length > 0))) {
        return false
    }
    if ((first.physicalEdgeIdentity ?? first.id) === (second.physicalEdgeIdentity ?? second.id)) {
        return firstIds[0] === firstIds[1]
    }
    if (firstIds.some((id) => secondIds.includes(id))) {
        return true
    }
    const scale = Number(settings.lengthUnitScale) || 1
    /**
     * Reads each endpoint's tolerance before pcurve healing.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `startVertexId`, `endVertexId`.
     * @param {number} index Zero-based index in the current sequence.
     * @returns {number} Value.
     */
    function tolerance(edge, index) {
        return Math.max(
            1e-7 / scale,
            edge.vertexTolerances?.[index] ?? 0,
            settings.vertexToleranceById?.get([edge.startVertexId, edge.endVertexId][index]) ?? 0
        )
    }
    const secondTolerance = Math.max(tolerance(second, 0), tolerance(second, 1))
    return [first.start, first.end].some((point, index) => {
        const limit = tolerance(first, index) + secondTolerance
        return [second.start, second.end].some((other) => {
            const delta = point.map((value, axis) => value - other[axis])
            return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2] < limit * limit
        })
    })
}

/**
 * Creates retained B-spline-face pcurves before any mesh discretization.
 * Pcurve construction's endpoint cache follows the face's working wire. Only the
 * pcurve endpoints are needed by topology repair; its geometric checks evaluate the
 * retained curve itself, independently of a tessellation's node density.
 * @param {object} face Original transferred face.
 * @param {object} surface Described B-spline support.
 * @param {object} settings Working units, precision and original edge-owner map.
 * @param {{retainedPcurves?: Map<object, object>, generatedCopies?: WeakMap<object, () => object>|null}} [options={}] Existing pcurves
 * retained across shared range changes and an optional destination for the private transfer's just-generated copying plans.
 * @returns {object[]|null} Stored endpoint chains per bound, or an unsupported transfer.
 */
export function transferBsplineFaceWires(face, surface, settings, options = {}) {
    const wires = []
    for (const bound of face.bounds) {
        const chains = new Array(bound.edges.length)
        // Ordered wire data prepends the children of a reversed working wire.
        // Missing pcurve construction therefore visits them in reverse STEP occurrence order.
        // Keep chains in the original occurrence slots for downstream topology.
        const reverse = (face.sameSense !== false) !== (bound.sameSense !== false)
        for (let visit = 0; visit < bound.edges.length; visit += 1) {
            const index = reverse ? bound.edges.length - 1 - visit : visit
            const edge = bound.edges[index]
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            const retained = options.retainedPcurves?.get(edge)
            // Missing pcurve construction only consults pcurve construction's endpoint history when
            // it needs to generate a 2D curve. Bounds and repeated face visits read
            // the already transferred curve without replaying its predecessors.
            /**
             * Reads the current ordered projector history and passes through this wire's private copy-plan destination.
             * @returns {{endpointProjectionSeeds: (number[]|null)[], endpointProjectionCache: {point: number[], uv: number[]}[],
             * reverseProjectionWalk: boolean}} Ordered endpoint seeds, prior projections and traversal direction.
             */
            const resolveProjection = () => {
                const projection = {
                    endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
                    endpointProjectionCache: BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface),
                    reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
                }
                if (options.generatedCopies) {
                    projection[generatedWirePcurveCopies] = options.generatedCopies
                }
                return projection
            }
            let samples
            if (curve?.type === 'bspline_curve') {
                const evaluation = retained
                    ? buildRetainedPcurveEvaluation(retained)
                    : PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings, resolveProjection)
                if (!evaluation?.pcurve) {
                    return null
                }
                const transfer = transferParametricEdge(edge, settings)
                const parameters = edge.curveMatchesEdgeOrientation === false ? transfer.range.toReversed() : transfer.range
                samples = parameters.map((parameter, index) => ({
                    position: index === 0 ? edge.start : edge.end,
                    parameter,
                    pcurve: evaluation.pcurve,
                    uv: evaluation.evaluateUv(parameter)
                }))
            } else {
                samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, [edge.start, edge.end], {
                    retainedPcurve: retained,
                    resolveProjection
                })
            }
            if (samples?.length !== 2 || samples.some((sample) => !sample.pcurve || !sample.uv?.every(Number.isFinite))) {
                return null
            }
            const endpoints = resolveStoredPcurveEndpointUvs(samples[0].pcurve)
            if (endpoints && !retained) {
                BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, endpoints, surface)
            }
            chains[index] = samples
        }
        wires.push({ edges: bound.edges, chains })
    }
    return wires
}

/** Reads linked STEP curve and pcurve descriptions for topological edges. */
export class StepEdgeGeometry {
    /** Steps along a curved edge. A full turn then takes less than half a period per step. */
    static #TRACE_STEPS = 8

    /**
     * Reads a STEP topological edge for use in a face wire or an independent wireframe.
     * @param {{id: number, linkedArgs: unknown[], transferredParameterRange?: number[]}|null} edgeCurve Linked edge with vertices and geometry.
     * @param {boolean} isSameSense Whether this occurrence follows the edge's start-to-end direction.
     * @param {object|null} [surface=null] Face surface for resolving an owner pcurve when present.
     * @returns {import('./types.mjs').WireEdgeDescription|null} Edge with owned endpoint and range arrays, or null for unsupported geometry.
     */
    static describeCurve(edgeCurve, isSameSense, surface = null) {
        const sourceCurve = edgeCurve?.linkedArgs?.[3] ?? null
        const curveEntity = StepEdgeGeometry.#resolveCurveEntity(sourceCurve)
        const offset = curveEntity?.name === 'OFFSET_CURVE_3D'
        const descriptor = AnalyticGeometry.describeCurve(curveEntity)
        const curveType = offset
            ? { line: 'LINE', circle: 'CIRCLE', bspline_curve: 'B_SPLINE_CURVE_WITH_KNOTS' }[descriptor?.type]
            : StepEdgeGeometry.#resolveCurveTypeName(curveEntity)
        if (!edgeCurve || !curveEntity || !curveType || !descriptor) {
            return null
        }

        const startVertex = isSameSense ? edgeCurve.linkedArgs?.[1] : edgeCurve.linkedArgs?.[2]
        const endVertex = isSameSense ? edgeCurve.linkedArgs?.[2] : edgeCurve.linkedArgs?.[1]
        if (!StepEdgeGeometry.hasFiniteCartesianPoint(startVertex?.linkedArgs?.[1]) || !StepEdgeGeometry.hasFiniteCartesianPoint(endVertex?.linkedArgs?.[1])) {
            return null
        }

        const curveSameSense = StepEdgeGeometry.tokenToBoolean(edgeCurve.linkedArgs?.[4])
        const edge = {
            id: edgeCurve.id,
            curveType,
            curve: curveEntity,
            sourceCurveType: sourceCurve?.name ?? curveEntity.name,
            sameSense: isSameSense,
            curveSameSense,
            curveMatchesEdgeOrientation: isSameSense === curveSameSense,
            startVertexId: startVertex?.id ?? null,
            endVertexId: endVertex?.id ?? null,
            start: StepEdgeGeometry.vertexPointToCoordinates(startVertex),
            end: StepEdgeGeometry.vertexPointToCoordinates(endVertex)
        }
        // Some exchange formats store the exact curve limits independently of vertex positions.
        if (edgeCurve.transferredParameterRange) {
            edge.transferredParameterRange = edgeCurve.transferredParameterRange.slice()
        }
        edge.pcurve = StepEdgeGeometry.#extractOwnerPcurve(sourceCurve, surface)
        return edge
    }

    /**
     * Collects points along an edge.
     * @param {object} edge Edge occurrence.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working units and precision of the document.
     * @returns {number[][]} Points after the start in the direction of the wire in document units, ending with the end of the edge.
     */
    static trace(edge, settings) {
        if (edge.curveType === 'LINE') {
            return [edge.end]
        }
        const { curve, range, value3d } = transferParametricEdge(edge, settings)
        const steps = Math.max(StepEdgeGeometry.#TRACE_STEPS, curve?.controlPoints?.length ?? 0)
        const scale = Number(settings.lengthUnitScale) || 1
        const [first, last] = edge.curveMatchesEdgeOrientation ? range : range.toReversed()
        const points = Array.from({ length: steps - 1 }, (unused, index) =>
            value3d(first + ((last - first) * (index + 1)) / steps).map((value) => value / scale)
        )
        return [...points, edge.end]
    }

    /**
     * Tells a loop that STEP edge loop transfer reports as not done from one whose transfer ends in another way.
     *
     * STEP edge construction is not done for a missing edge geometry or when STEP curve conversion returns no
     * curve. STEP face transfer then continues without the wire. An edge with an usable curve but no vertex point instead
     * raises a null object error in vertex position, and inconsistent spline data raises a geometry construction error in
     * B-spline curve. Both leave STEP face transfer, so STEP entity transfer discards the whole item.
     * A PCURVE as edge geometry is kept as an edge without 3D curve, hence its wire is not lost either.
     *
     * @param {object|null} loop Loop of a face bound which gave no readable wire.
     * @returns {boolean} Whether the face transfer continues with this wire missing.
     */
    static isRegularLoopFailure(loop) {
        // STEP face transfer reports any other loop type as not done. It also drops the point wire of a VERTEX_LOOP on a plane.
        const occurrences = loop?.name === 'EDGE_LOOP' ? loop.linkedArgs?.[1] : null
        if (!Array.isArray(occurrences)) {
            return true
        }
        let hasTransferredEdge = false
        for (const occurrence of occurrences) {
            const element = occurrence?.linkedArgs?.[3]
            const edge = element?.name === 'ORIENTED_EDGE' ? element.linkedArgs?.[3] : element
            if (edge?.name !== 'EDGE_CURVE') {
                continue
            }
            const curve = StepEdgeGeometry.#resolveCurveEntity(edge.linkedArgs?.[3])
            if (StepEdgeGeometry.#isRegularCurveFailure(curve)) {
                // STEP edge loop transfer leaves at the first failed edge between different vertices and skips a closed one.
                if (edge.linkedArgs?.[1] !== edge.linkedArgs?.[2]) {
                    return true
                }
                continue
            }
            if (
                !AnalyticGeometry.describeCurve(curve) ||
                StepEdgeGeometry.#hasExcessiveInteriorMultiplicity(curve) ||
                !StepEdgeGeometry.hasFiniteCartesianPoint(edge.linkedArgs?.[1]?.linkedArgs?.[1]) ||
                !StepEdgeGeometry.hasFiniteCartesianPoint(edge.linkedArgs?.[2]?.linkedArgs?.[1])
            ) {
                return false
            }
            hasTransferredEdge = true
        }
        // A transferred edge stays in its wire, even if the reader dropped it as collapsed.
        return !hasTransferredEdge
    }

    /**
     * Checks the interior knots of a spline as control point count does. It then returns zero poles, which makes the
     * B-spline curve constructor raise a geometry construction error.
     *
     * @param {object} curve Resolved 3D curve entity of an edge.
     * @returns {boolean} Whether an interior knot has a higher multiplicity than the degree.
     * @private
     */
    static #hasExcessiveInteriorMultiplicity(curve) {
        const multiplicities = curve.name === 'B_SPLINE_CURVE_WITH_KNOTS' ? curve.linkedArgs?.[6] : null
        return Array.isArray(multiplicities) && multiplicities.slice(1, -1).some((multiplicity) => multiplicity > curve.linkedArgs[1])
    }

    /**
     * Checks for edge geometry from which STEP curve conversion returns a null curve without an exception.
     *
     * @param {object|null} curve Resolved 3D curve entity of an edge.
     * @returns {boolean} Whether the solver reports the edge as not done.
     * @private
     */
    static #isRegularCurveFailure(curve) {
        if (!curve) {
            return true
        }
        if (curve.name === 'LINE') {
            // Read the STEP line vector and its orientation before testing the direction.
            const vector = curve.linkedArgs?.[2]
            return (
                curve.linkedArgs?.[1]?.name === 'CARTESIAN_POINT' &&
                vector?.name === 'VECTOR' &&
                vector.linkedArgs?.[1]?.name === 'DIRECTION' &&
                !isStepLineTransferValid(AnalyticGeometry.describeCurve(curve))
            )
        }
        if (['CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA'].includes(curve.name)) {
            return curve.linkedArgs?.[1]?.name !== 'AXIS2_PLACEMENT_3D'
        }
        // The reader leaves edge geometry null for an entity which is not a curve.
        return !/(?:CURVE|POLYLINE)/.test(curve.name ?? '') && curve.type !== 'complex_entity'
    }

    /**
     * Validates a Cartesian point before transferring it as a 3D edge vertex.
     *
     * Cartesian point conversion requires three finite coordinates after schema reading.
     *
     * @param {import('../../../step/types.mjs').StepEntity|null|undefined} point Linked vertex geometry.
     * @returns {boolean} Whether the first three components of a CARTESIAN_POINT are finite.
     */
    static hasFiniteCartesianPoint(point) {
        const coordinates = point?.linkedArgs?.[1]
        return (
            point?.name === 'CARTESIAN_POINT' &&
            Array.isArray(coordinates) &&
            coordinates.length >= 3 &&
            Number.isFinite(Vector3.coordinate(coordinates[0])) &&
            Number.isFinite(Vector3.coordinate(coordinates[1])) &&
            Number.isFinite(Vector3.coordinate(coordinates[2]))
        )
    }

    /**
     * Reads a STEP vertex position into a numeric coordinate triplet.
     *
     * @param {object|null} vertexPoint Vertex point entity.
     * @returns {number[]} XYZ coordinates.
     * @internal
     */
    static vertexPointToCoordinates(vertexPoint) {
        return StepEdgeGeometry.cartesianPointToCoordinates(vertexPoint?.linkedArgs?.[1])
    }

    /**
     * Reads a STEP cartesian point into a numeric coordinate triplet.
     *
     * @param {object|null} cartesianPoint Cartesian point entity.
     * @returns {number[]} XYZ coordinates.
     * @internal
     */
    static cartesianPointToCoordinates(cartesianPoint) {
        return Vector3.readStep(cartesianPoint?.linkedArgs?.[1] ?? [0, 0, 0])
    }

    /**
     * Converts STEP boolean tokens into JavaScript booleans.
     *
     * @param {string|boolean|null} token STEP boolean token.
     * @returns {boolean} Parsed boolean value.
     * @internal
     */
    static tokenToBoolean(token) {
        return token === '.T.' || token === true
    }

    /**
     * Extracts the stored face-local `PCURVE` that belongs to one edge owner surface.
     *
     * @param {object|null} curve STEP edge geometry, commonly an `INTERSECTION_CURVE`.
     * @param {object|null} surface Face surface entity.
     * @returns {{surfaceId: number|null, curve: object, sourceEntity: object}|null} Stored pcurve descriptor.
     * @private
     */
    static #extractOwnerPcurve(curve, surface) {
        if (!surface || !StepEdgeGeometry.#isSurfaceCurve(curve) || !Array.isArray(curve.linkedArgs?.[2])) {
            return null
        }

        for (const candidate of curve.linkedArgs[2]) {
            if (candidate?.name !== 'PCURVE' || candidate.linkedArgs?.[1] !== surface) {
                continue
            }

            const pcurveCurve = StepEdgeGeometry.#extractPcurveRepresentationCurve(candidate)
            if (!pcurveCurve || !StepEdgeGeometry.#resolveCurveTypeName(pcurveCurve)) {
                continue
            }

            return {
                surfaceId: surface.id ?? null,
                curve: pcurveCurve,
                sourceEntity: candidate
            }
        }

        return null
    }

    /**
     * Checks for a STEP surface curve carrying a 3D curve and optional associated pcurves.
     *
     * @param {{name: string|null}|null|undefined} curve Linked curve geometry of an edge.
     * @returns {boolean} Whether the curve is a SURFACE_CURVE or a subtype.
     */
    static #isSurfaceCurve(curve) {
        const name = curve?.name
        return name === 'INTERSECTION_CURVE' || name === 'SURFACE_CURVE' || name === 'SEAM_CURVE'
    }

    /**
     * Resolves the single representation item that defines a STEP `PCURVE`.
     *
     * @param {object} pcurve STEP `PCURVE` entity.
     * @returns {object|null} Face-local 2D curve entity.
     * @private
     */
    static #extractPcurveRepresentationCurve(pcurve) {
        const representation = pcurve?.linkedArgs?.[2] ?? null
        const items = StepEdgeGeometry.#extractRepresentationItems(representation)
        if (!Array.isArray(items) || items.length === 0) {
            return null
        }

        return items.find((item) => StepEdgeGeometry.#resolveCurveTypeName(item)) ?? null
    }

    /**
     * Reads the representation item list from plain or complex STEP representation entities.
     *
     * @param {object|null} representation STEP representation entity.
     * @returns {object[]|null} Representation item entities.
     * @private
     */
    static #extractRepresentationItems(representation) {
        // PCURVE.reference_to_curve identifies a DEFINITIONAL_REPRESENTATION. STEP stores
        // its inherited items in the same slot as REPRESENTATION (edge pcurve construction).
        if (representation?.name === 'REPRESENTATION' || representation?.name === 'DEFINITIONAL_REPRESENTATION') {
            return representation.linkedArgs?.[1] ?? null
        }

        if (representation?.type === 'complex_entity') {
            for (const part of representation.linkedArgs ?? []) {
                if (part?.name === 'REPRESENTATION') {
                    return part.linkedArgs?.[1] ?? null
                }
            }
        }

        return null
    }

    /**
     * Resolves a SURFACE_CURVE or its intersection and seam subtypes to 3D geometry.
     *
     * @param {object|null} curve Curve entity or wrapper.
     * @returns {object|null} Underlying curve entity.
     * @private
     */
    static #resolveCurveEntity(curve) {
        // Direct edge geometry has no wrappers to visit. Only wrapped curves can form a reference cycle here.
        let visited
        while (StepEdgeGeometry.#isSurfaceCurve(curve)) {
            visited ??= new Set()
            if (visited.has(curve)) {
                return null
            }
            visited.add(curve)
            curve = curve.linkedArgs?.[1] ?? null
        }
        if (curve?.name === 'TRIMMED_CURVE') {
            return curve
        }
        if (curve?.type === 'complex_entity') {
            if (StepEdgeGeometry.#resolveCurveTypeName(curve)) {
                // Keep the full complex wrapper so downstream curve descriptions can access all spline parts.
                return curve
            }
            return null
        }
        return curve
    }

    /**
     * Resolves the canonical curve kind from a plain STEP curve entity or complex wrapper.
     *
     * @param {object|null} curve Curve entity or wrapper.
     * @returns {string|null} Supported curve type name.
     * @private
     */
    static #resolveCurveTypeName(curve) {
        if (curve?.name === 'TRIMMED_CURVE') {
            return StepEdgeGeometry.#resolveCurveTypeName(curve.linkedArgs?.[1] ?? null)
        }

        if (['LINE', 'CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA'].includes(curve?.name)) {
            return curve.name
        }
        if (StepEdgeGeometry.#isBsplineCurveEntity(curve)) {
            return 'B_SPLINE_CURVE_WITH_KNOTS'
        }

        if (curve?.type === 'complex_entity') {
            for (const part of curve.linkedArgs ?? []) {
                if (['LINE', 'CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA'].includes(part?.name)) {
                    return part.name
                }
                if (StepEdgeGeometry.#isBsplineCurveEntity(part)) {
                    return 'B_SPLINE_CURVE_WITH_KNOTS'
                }
            }
        }

        return null
    }

    /**
     * Reports whether one entity carries B-spline curve geometry that can be described generically.
     *
     * @param {object|null} curve Candidate STEP curve entity or complex part.
     * @returns {boolean} `true` when the curve should use the B-spline sampler path.
     * @private
     */
    static #isBsplineCurveEntity(curve) {
        return curve?.name === 'B_SPLINE_CURVE_WITH_KNOTS' || curve?.name === 'QUASI_UNIFORM_CURVE' || curve?.name === 'POLYLINE'
    }
}

/**
 * Retains the UV results of the latest parameters evaluated on one pcurve adaptor.
 *
 * 2D curve evaluator point evaluation is a pure function of the adaptor and its parameter, so a retained
 * result equals a fresh evaluation and the retention policy affects only the evaluation count.
 * Polyline intersection revisits a parameter mostly within a few queries: its root stage
 * repeats the bracket ends it has just evaluated. A small first-in first-out ring of the latest
 * misses serves those repeats without a growing hash table, which allocated typed storage for
 * every polygon sample that was never read again.
 *
 * Keys are finite binary64 values other than negative zero; for these, `===` is equality of the
 * bit pattern. NaN marks an empty slot because it can never be a key.
 */
export class RecentParameterUvs {
    // Slot count of the ring. Each slot stores the key and both coordinates.
    static #CAPACITY = 8
    // Empty ring storage. Built by push so that slice() copies a packed array of unboxed doubles.
    static #EMPTY = RecentParameterUvs.#createEmptySlots(RecentParameterUvs.#CAPACITY)

    /** @type {number[]} Key, u and v of each slot at `3 * slot`, `3 * slot + 1` and `3 * slot + 2`. */
    #slots = RecentParameterUvs.#EMPTY.slice()
    /** @type {number} Offset of the slot that the next insertion overwrites. */
    #next = 0

    /**
     * Reads the retained point of a parameter as a new caller-owned array.
     * @param {number} parameter Finite parameter other than negative zero.
     * @returns {number[]|null} Fresh `[u, v]` with the stored values, or null when the parameter is not retained.
     */
    get(parameter) {
        const slots = this.#slots
        for (let offset = 0; offset < slots.length; offset += 3) {
            if (slots[offset] === parameter) {
                return [slots[offset + 1], slots[offset + 2]]
            }
        }
        return null
    }

    /**
     * Retains the point of a parameter that is not currently retained, replacing the oldest insertion
     * once the ring is full. The coordinates are copied.
     * @param {number} parameter Finite parameter other than negative zero, absent from the ring.
     * @param {number} u First UV coordinate.
     * @param {number} v Second UV coordinate.
     * @returns {void}
     */
    insert(parameter, u, v) {
        const slots = this.#slots
        const offset = this.#next
        slots[offset] = parameter
        slots[offset + 1] = u
        slots[offset + 2] = v
        this.#next = offset + 3 === slots.length ? 0 : offset + 3
    }

    /**
     * Builds the storage of an empty ring: a NaN key and zero coordinates per slot.
     * @param {number} capacity Number of slots.
     * @returns {number[]} Packed array of `3 * capacity` doubles.
     */
    static #createEmptySlots(capacity) {
        const slots = []
        for (let slot = 0; slot < capacity; slot += 1) {
            slots.push(NaN, 0, 0)
        }
        return slots
    }
}

/**
 * Applies adjacent intersection repair on retained general surface pcurves.
 * Wire repair uses the same 2D curve intersector and 3D curve deviation checks on every
 * support. Shared vertex copies also rebuild incident edges through topology replacement.
 * @param {object} wire Retained source edges and pcurve endpoint chains.
 * @param {object} surface Source-coordinate support of the retained pcurves.
 * @param {object} settings Transfer precision and working units.
 * @param {object} state Mutable source-unit tolerance maps and copied identities.
 * @param {boolean} reverse Forward-face wire composition.
 * @param {object|null} [privateState=null] Unobserved surface state supplied by the producer of these wire pcurves.
 * @returns {void}
 */
export function healCurvedAdjacentWireTolerances(wire, surface, settings, state, reverse, privateState = null) {
    const vertices = new Map()
    const entries = wire.edges.map((edge, index) => {
        const chain = wire.chains[index]
        const pcurve = chain[0]?.pcurve
        const range = [chain[0].parameter, chain.at(-1).parameter].sort((a, b) => a - b)
        const transfer = transferParametricEdge(edge, settings)
        const vertexPair = [edge.startVertexId, edge.endVertexId].map((id, endpoint) => {
            if (!vertices.has(id)) {
                vertices.set(id, {
                    id,
                    point: (endpoint === 0 ? edge.start : edge.end).map((value) => value * state.scale),
                    tolerance: (state.vertexToleranceById.get(id) ?? 1e-7 / state.scale) * state.scale
                })
            }
            return vertices.get(id)
        })
        const adaptor = createCurvedWirePcurveAdaptor(pcurve, range, surface, privateState)
        return {
            id: edge.id,
            pcurve,
            range,
            reversed: edge.curveMatchesEdgeOrientation === false,
            vertices: vertexPair,
            value2d: adaptor.value,
            /**
             * Evaluates the transferred 3D curve adaptor used by local deviation.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ coordinates at the requested curve parameter.
             */
            value3d(parameter) {
                return transfer.curve?.type === 'bspline_curve'
                    ? BsplineCurve.evaluateAdaptorPoint(transfer.curve, parameter, transfer.range)
                    : transfer.value3d(parameter)
            },
            curve: pcurve.type === 'bspline_curve' ? { ...pcurve, ...adaptor } : null
        }
    })
    const working = reverse
        ? entries.toReversed().map((entry) => ({
              ...entry,
              reversed: !entry.reversed,
              vertices: entry.vertices.toReversed()
          }))
        : entries
    AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances(
        [working],
        settings,
        state,
        (tolerance) =>
            2 *
            Math.max(
                WirePcurveSupport.resolvePcurveResolution(surface, 0, tolerance / state.scale, settings),
                WirePcurveSupport.resolvePcurveResolution(surface, 1, tolerance / state.scale, settings)
            )
    )
}

/**
 * Builds an independent 2D curve evaluator for one transferred edge and trim. The polygon
 * and root stages of polyline intersection revisit parameters on this same adaptor.
 * Keep point evaluation separate from second derivative because their endpoint arithmetic differs.
 * @param {object} pcurve Retained, source-coordinate pcurve.
 * @param {number[]} range Increasing parameter interval for this edge occurrence.
 * @param {object} surface Source-coordinate support that owns the transferred pcurve.
 * @param {object|null} [privateState=null] State captured when the owning transfer prepared this wire, or null for ordinary callers.
 * @returns {{value: function(number): number[], derivatives: function(number): {point: number[], d1: number[], d2: number[]}}} UV point and derivative evaluators.
 */
export function createCurvedWirePcurveAdaptor(pcurve, range, surface, privateState = null) {
    const retain = privateState !== null && pcurve.type === 'bspline_curve'
    // A small ring keeps the point evaluation results the intersector revisits, without a boxed key or a retained array per parameter.
    const points = retain ? new RecentParameterUvs() : null
    const derivatives = retain ? new Map() : null
    /**
     * Map treats both signed zeros equally. Reevaluate negative zero so each query
     * keeps its original parameter bits, including after the private surface is exposed.
     * @param {number} parameter Parameter on this edge.
     * @returns {boolean} Whether this exact parameter can use a retained result.
     */
    function canRetain(parameter) {
        return (
            retain &&
            Number.isFinite(parameter) &&
            !Object.is(parameter, -0) &&
            StepMeshingScope.getUnobservedGeometryState(surface) === privateState
        )
    }
    return {
        /**
         * Evaluates the trimmed 2D curve, returning a fresh UV point.
         * @param {number} parameter Parameter on this edge.
         * @returns {number[]} UV coordinates owned by the caller.
         */
        value(parameter) {
            const cache = canRetain(parameter) ? points : null
            const previous = cache !== null ? cache.get(parameter) : null
            if (previous !== null) {
                return previous
            }
            if (pcurve.type !== 'bspline_curve') {
                return CurveGeometry.evaluatePoint(pcurve, parameter).slice(0, 2)
            }
            const uv = [0, 0]
            BsplineCurve.writeAdaptorUv(pcurve, parameter, range, null, uv, 0)
            if (cache !== null) {
                cache.insert(parameter, uv[0], uv[1])
            }
            return uv
        },
        /**
         * Evaluates the first two pcurve derivatives in the same trim as the intersector.
         * @param {number} parameter Parameter on this edge.
         * @returns {{point: number[], d1: number[], d2: number[]}} Independent UV point, tangent, and second derivative.
         */
        derivatives(parameter) {
            const cache = canRetain(parameter) && derivatives
            let terms = cache && cache.get(parameter)
            if (!terms) {
                terms = BsplineCurve.evaluateDerivatives(pcurve, parameter, 2, { adaptorBounds: range, clampParameter: false })
                if (cache) {
                    cache.set(parameter, terms)
                }
            }
            const [point, d1, d2] = terms
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}

/**
 * Applies analytic vertex tolerance correction before later owners project shared edges.
 * Vertex tolerance check measures 3D curve and the retained 2D curve on
 * the support. Edge repair copies both vertices when either tolerance grows.
 * Topology replacement then restores incident edge ranges through edge range copy.
 * @param {object} face Transferred face in shell traversal order.
 * @param {object} surface Source-coordinate cylindrical or spherical support.
 * @param {object} settings Transfer units and repair precision.
 * @param {object} state Shared source-unit tolerances and copied vertex identities.
 * @returns {object|null} Reused working-pcurve context, or null when unavailable.
 */
export function replayAnalyticVertexToleranceCopies(face, surface, settings, state) {
    const context = CylinderWirePcurveContext.buildContext(face, surface, { ...settings, samplePolygons: false })
    if (!context) {
        return null
    }
    const scale = state.scale
    for (const entry of context.entries) {
        const edge = entry.edge
        if (!entry.workingCurve || entry.samples.length < 2) {
            continue
        }
        const ids = [edge.startVertexId, edge.endVertexId]
        if (!ids.every(Number.isFinite)) {
            continue
        }
        const samples = [entry.samples[0], entry.samples.at(-1)]
        const tolerances = samples.map((sample, endpoint) => {
            const point = (endpoint === 0 ? edge.start : edge.end).map((value) => value * scale)
            const curvePoint =
                entry.workingCurve.type === 'bspline_curve'
                    ? BsplineCurve.evaluateParametricPosition(entry.workingCurve, sample.parameter)
                    : CurveGeometry.evaluatePoint(entry.workingCurve, sample.parameter)
            const uv =
                entry.pcurve.type === 'line'
                    ? StraightPcurve.evaluateSurfaceCurve(entry.pcurve, sample.parameter)
                    : BsplineCurve.evaluateParametricPosition(entry.pcurve, sample.parameter).slice(0, 2)
            const supportPoint = AnalyticGeometry.evaluateSurface(context.workingSurface, uv).position
            return Math.max(
                state.edgeToleranceById.get(edge.id) ?? 1e-7 / scale,
                (1.0000001 * Math.sqrt(Math.max(squaredDistance(point, curvePoint), squaredDistance(point, supportPoint)))) / scale
            )
        })
        if (!tolerances.some((tolerance, endpoint) => tolerance > (state.vertexToleranceById.get(ids[endpoint]) ?? 0))) {
            continue
        }
        for (const [endpoint, id] of ids.entries()) {
            state.vertexToleranceById.set(id, Math.max(state.vertexToleranceById.get(id) ?? 0, tolerances[endpoint]))
            state.replacedVertexIds.add(id)
        }
    }
    return context
}

/**
 * Computes squared 3D distance in component order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {number[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squaredDistance(first, second) {
    const delta = first.map((value, axis) => value - second[axis])
    return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
}

/**
 * Retains polygon loop transfer's first-owner line and later bound-edge orientation.
 * STEP's point-pair binder shares generated edges by point identity. Later owners
 * reuse the first 3D line and compose the stored edge orientation with their face.
 * Run before shell grouping so subsequent face reordering cannot change ownership.
 * @param {object[]} faces Faces in source transfer order.
 * @param {{edges: Map, conflictingRanges: Set<number>}} [transfer] Point pairs owned by one STEP builder invocation.
 * @returns {Set<number>} Shared edges whose geometric and owner-pcurve endpoints run in opposite directions.
 */
export function bindPolyloopCurves(faces, transfer = { edges: new Map(), conflictingRanges: new Set() }) {
    const { edges: bindings, conflictingRanges } = transfer
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                if (edge.sourceCurveType !== 'POLY_LOOP' || edge.startVertexId == null || edge.endVertexId == null) {
                    continue
                }
                const key = [Math.min(edge.startVertexId, edge.endVertexId), Math.max(edge.startVertexId, edge.endVertexId)].join(':')
                const binding = bindings.get(key)
                if (binding) {
                    edge.polylineCurveForward = binding.faceForward !== (face.sameSense !== false)
                    edge.id = binding.id
                    const forward = edge.polylineCurveForward
                    const start = forward ? binding.from : binding.to
                    if (edge.startVertexId !== start) {
                        conflictingRanges.add(binding.id)
                    }
                    edge.startVertexId = start
                    edge.endVertexId = forward ? binding.to : binding.from
                    edge.start = forward ? binding.origin : binding.end
                    edge.end = forward ? binding.end : binding.origin
                    edge.polylineCurveOrigin = binding.origin
                    edge.polylineCurveEnd = binding.end
                } else {
                    bindings.set(key, {
                        id: edge.id,
                        from: edge.startVertexId,
                        to: edge.endVertexId,
                        origin: edge.start,
                        end: edge.end,
                        faceForward: face.sameSense !== false
                    })
                    edge.polylineCurveForward = true
                    edge.polylineCurveOrigin = edge.start
                    edge.polylineCurveEnd = edge.end
                }
            }
        }
    }
    return conflictingRanges
}

/**
 * Applies edge parameter alignment after shell repair to a shared chord and its incident vertices.
 * @param {unknown} groups Groups used by the operation.
 * @param {Set<unknown>} conflictingRanges Input conflicting ranges supplying `size`.
 * @param {{ fixPlanarIntersections?: boolean, topologyDocumentInputs?: object, lengthUnitScale: unknown, diagnostics: unknown, modelPrecision: unknown }} options Optional overrides for this operation with `lengthUnitScale`.
 * @returns {unknown} Value produced by the current operation.
 */
export function publishPolyloopTolerances(groups, conflictingRanges, options) {
    if (!conflictingRanges.size) {
        return groups
    }
    const scale = options.lengthUnitScale ?? 1
    const edges = new Map()
    const vertices = new Map()
    for (const faces of groups) {
        for (const face of faces) {
            const plane = AnalyticGeometry.describeSurface(face.surface?.entity)
            if (plane?.type !== 'plane') {
                continue
            }
            const workingPlane = { ...plane, origin: plane.origin.map((coordinate) => coordinate * scale) }
            for (const bound of face.bounds) {
                for (const edge of bound.edges) {
                    if (!conflictingRanges.has(edge.sourceEdgeId ?? edge.id)) {
                        continue
                    }
                    const line = transferPolyloopLine(edge, plane, scale)
                    if (!line) {
                        continue
                    }
                    const measured = measureSharedParameterPcurveTolerance(line.curve, workingPlane, line.pcurve, {
                        domain: line.range,
                        evaluateUv: line.pcurve.evaluateUv
                    })
                    if (measured === null) {
                        continue
                    }
                    const tolerance = Math.max(measured / scale, edge.healedEdgeTolerance ?? 0, edges.get(edge.id) ?? 0)
                    edges.set(edge.id, tolerance)
                    for (const id of [edge.startVertexId, edge.endVertexId]) {
                        vertices.set(id, Math.max(vertices.get(id) ?? 0, tolerance))
                    }
                }
            }
        }
    }
    for (const faces of groups) {
        for (const face of faces) {
            for (const bound of face.bounds) {
                for (const edge of bound.edges) {
                    if (edges.has(edge.id)) {
                        edge.healedEdgeTolerance = edges.get(edge.id)
                    }
                    const ids = [edge.startVertexId, edge.endVertexId]
                    if (ids.some((id) => vertices.has(id))) {
                        edge.vertexTolerances = ids.map((id, index) => Math.max(edge.vertexTolerances?.[index] ?? 0, vertices.get(id) ?? 0))
                    }
                }
            }
        }
    }
    return groups
}
