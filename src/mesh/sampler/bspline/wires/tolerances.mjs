import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineSurface } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { createValidationSurfaceContext } from '../../../validation-adaptor-scope.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../../brep/surfaces/bspline/adaptors/working-surface.mjs'
import { resolveTransferredCurveVertexTolerance } from '../../wires/transferred-vertex-tolerance.mjs'
import { measureSharedParameterPcurveTolerance } from '../../pcurves/shared-parameter-validation.mjs'
import { ParameterMeasurements } from '../../pcurves/shared-parameter-measurements.mjs'
import { PlainCoordinates } from '../../../../brep/placement/plain-coordinates.mjs'
import { resolvePcurvePieces } from './pcurve-pieces.mjs'

/** 3D curve types whose retained adaptors edge validation measures during wire replay. */
const VALIDATED_CURVE_TYPES = new Set(['bspline_curve', 'line', 'circle', 'ellipse'])
/** Retained pcurve types measured against those 3D adaptors. */
const VALIDATED_PCURVE_TYPES = new Set(['line', 'bspline_curve'])
/** Surface point evaluation options for vertex tolerance check; the evaluator only reads `clampUv`. */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

/** Accumulates B-spline wire and vertex tolerance changes during replay. */
export class BsplineWireTolerances {
    /** @type {WeakMap<object, {first: number, last: number, scale: number, points: Float64Array|null}>} */
    static #referenceStations = new WeakMap()

    /**
     * Initializes the mutable tolerances visible during wire healing.
     * Bounding-box projection estimates describe a later meshing stage. Topology repair
     * instead starts from transferred vertex gaps and updates tolerances as each
     * retained owner pcurve is validated in transfer order.
     * @param {object[]} owners Connected B-spline owners in transfer order.
     * @param {object} settings Transfer units and precision.
     * @param {object|null} [existing=null] Earlier owners' shared topological tolerances.
     * @returns {object} Source-unit edge and vertex tolerance maps for healing.
     */
    static createWireToleranceState(owners, settings, existing = null) {
        const scale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
        const state = existing ?? { edgeToleranceById: new Map(), vertexToleranceById: new Map(), scale }
        const base = 1e-7 / scale
        for (const owner of owners) {
            for (const edges of owner.faceBoundEdges) {
                for (const edge of edges) {
                    BsplineWireTolerances.#updateMaximum(state.edgeToleranceById, edge.id, base)
                    BsplineWireTolerances.#transferVertex(state, edge, edge.startVertexId, 0, base, settings)
                    BsplineWireTolerances.#transferVertex(state, edge, edge.endVertexId, 1, base, settings)
                }
            }
        }
        return state
    }

    /**
     * Updates a single endpoint during construction of an edge from a 3D curve. A wire
     * has one incident occurrence here. The other incident edge contributes its own maximum
     * when visited. Each endpoint keeps its own tolerance even if a repair separated the vertices.
     * @param {{vertexToleranceById: Map<number, number>}} state Shared source-unit tolerances, updated in transfer order.
     * @param {object} edge Transferred edge occurrence with its geometry and retained tolerances.
     * @param {number} vertex STEP vertex identity.
     * @param {0|1} endpoint Endpoint index in edge order, start then end.
     * @param {number} base Linear tolerance in source units.
     * @param {object} settings Transfer units and projection precision.
     * @returns {void}
     */
    static #transferVertex(state, edge, vertex, endpoint, base, settings) {
        const transferred = resolveTransferredCurveVertexTolerance(edge, null, vertex, base, settings)
        const retained = edge.vertexTolerances?.[endpoint] ?? edge.vertexTolerance
        BsplineWireTolerances.#updateMaximum(state.vertexToleranceById, vertex, Math.max(transferred, Number(retained) || 0))
    }

    /**
     * Measures the actual retained 3D/pcurve adaptors before later wire repair.
     * @param {object[]} edges Owner-local source occurrences.
     * @param {object[][]} chains Retained pcurve chains.
     * @param {object} surface Source-unit support.
     * @param {object} settings Transfer settings.
     * @param {object} state Mutable healing tolerances.
     * @returns {void}
     */
    static updateWireTolerances(edges, chains, surface, settings, state) {
        // The trace switch cannot change while this synchronous pass runs.
        const traceVertex = globalThis.process?.env?.TRACE_CAD_WIRE_TOLERANCE_VERTEX
        for (let i = 0; i < edges.length; i += 1) {
            const edge = edges[i]
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (!VALIDATED_CURVE_TYPES.has(curve?.type)) {
                continue
            }
            let tolerance = null
            for (const { pcurve, first, last } of resolvePcurvePieces(chains[i])) {
                if (VALIDATED_PCURVE_TYPES.has(pcurve?.type)) {
                    const parameters = BsplineWireTolerances.#ascendingPair(first, last)
                    const measured = BsplineWireTolerances.#measureTolerance(
                        edge,
                        curve,
                        pcurve,
                        parameters,
                        surface,
                        settings,
                        state.scale
                    )
                    tolerance = measured === null ? tolerance : Math.max(measured, tolerance ?? 0)
                }
            }
            if (tolerance === null) {
                continue
            }
            BsplineWireTolerances.#updateMaximum(state.edgeToleranceById, edge.id, Math.max(1e-7, tolerance) / state.scale)
            const retained = state.edgeToleranceById.get(edge.id)
            // String(id) can only equal a defined environment value; skip both conversions otherwise.
            if (traceVertex !== undefined && (String(edge.startVertexId) === traceVertex || String(edge.endVertexId) === traceVertex)) {
                console.error(
                    'TRACE_WIRE_TOLERANCE',
                    JSON.stringify({
                        edgeId: edge.id,
                        vertices: [edge.startVertexId, edge.endVertexId],
                        previous: [state.vertexToleranceById.get(edge.startVertexId), state.vertexToleranceById.get(edge.endVertexId)],
                        measured: tolerance,
                        retained
                    })
                )
            }
            BsplineWireTolerances.#updateMaximum(state.vertexToleranceById, edge.startVertexId, retained)
            BsplineWireTolerances.#updateMaximum(state.vertexToleranceById, edge.endVertexId, retained)
        }
    }

    /**
     * Measures the largest distance between an edge curve and one of its parameter curves.
     * @param {object} edge Owner-local source occurrence.
     * @param {object} curve Descriptor of its 3D curve.
     * @param {object} pcurve Retained parameter curve of the edge, or of one of its pieces.
     * @param {(number|undefined)[]} parameters Increasing interval on which the parameter curve is valid.
     * @param {object} surface Source-unit support.
     * @param {object} settings Transfer settings.
     * @param {number} documentScale Working units per document unit of the healing tolerances.
     * @returns {number|null} Distance in working units, or null when it cannot be measured.
     */
    static #measureTolerance(edge, curve, pcurve, parameters, surface, settings, documentScale) {
        const spline = curve.type === 'bspline_curve'
        // STEP transfer multiplies both control nets by the declared unit factor before edge validation
        // measures them; this is the scale BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry applies.
        const scale = spline ? Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12) : documentScale
        // An analytic curve is transferred with the unit factor as stated in the settings, without the clamp of `scale`.
        const measurements = spline || settings.lengthUnitScale === scale ? ParameterMeasurements.of(curve, surface) : null
        const known = measurements && ParameterMeasurements.find(measurements, surface, pcurve, parameters, scale)
        if (known) {
            return known.tolerance
        }
        const workingCurve = spline
            ? BsplineWireTolerances.#resolveWorkingBsplineCurve(curve, scale)
            : transferParametricEdge(edge, settings).curve
        const workingSurface = spline
            ? BsplineWireTolerances.#resolveWorkingBsplineSurface(surface, scale)
            : resolveOrderedWorkingBsplineSurface(surface, scale)
        // Use the same 3D curve to check the approximation error on every incident face.
        // Only the private, unobserved validation path owns a stable curve and a fresh adaptor.
        const reference = spline && measurements ? BsplineWireTolerances.#referenceForInterval(measurements, parameters, scale) : null
        const tolerance = measureSharedParameterPcurveTolerance(
            workingCurve,
            workingSurface,
            pcurve,
            { domain: parameters },
            createValidationSurfaceContext(workingSurface),
            reference
        )
        if (measurements) {
            ParameterMeasurements.retain(measurements, surface, pcurve, parameters, scale, tolerance)
        }
        return tolerance
    }

    /**
     * Keeps the most recent validation interval of one immutable STEP curve. The measurement list belongs
     * to that curve in this import. A shared cut or unit change requires a fresh set of reference stations.
     * @param {import('../../pcurves/types.mjs').ParameterMeasurement[]} measurements Per-curve private measurement list.
     * @param {number[]} parameters Ordered lower and upper limits of the bounded 3D adaptor.
     * @param {number} scale Working units per source unit, including the validation scale floor.
     * @returns {{first: number, last: number, scale: number, points: Float64Array|null}} Storage for this interval only.
     */
    static #referenceForInterval(measurements, parameters, scale) {
        const previous = BsplineWireTolerances.#referenceStations.get(measurements)
        const [first, last] = parameters
        if (previous && Object.is(previous.first, first) && Object.is(previous.last, last) && Object.is(previous.scale, scale)) {
            return previous
        }
        const reference = { first, last, scale, points: null }
        BsplineWireTolerances.#referenceStations.set(measurements, reference)
        return reference
    }

    /**
     * Transfers a B-spline curve into the working units used for edge validation.
     *
     * The copy holds exactly the poles `BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry`
     * builds: every source pole component multiplied by `scale`, all other fields shared. Its only
     * consumer, `measureSharedParameterPcurveTolerance`, spreads the curve into a fresh adaptor
     * record per measurement and reads its fields; no cache is keyed by the copy or its pole arrays
     * (curve span polynomials are keyed by that fresh adaptor). An operation-owned descriptor is
     * read-only for its scope, so `StepGeometryScope.resolveDerivedGeometry` may share one copy for
     * every owner, wire and healing replay of the edge. A foreign descriptor is copied on every call.
     *
     * @param {object} curve Source-unit B-spline curve descriptor; not mutated.
     * @param {number} scale Working units per source unit, already clamped to at least 1e-12.
     * @returns {object} `curve` itself at unit scale, otherwise its working-unit copy.
     */
    static #resolveWorkingBsplineCurve(curve, scale) {
        if (scale === 1) {
            return curve
        }
        return StepGeometryScope.resolveDerivedGeometry(curve, 'bspline-validation-working-curve:' + scale, () => ({
            ...curve,
            controlPoints: curve.controlPoints.map((point) => point.map((component) => component * scale))
        }))
    }

    /**
     * Resolves the working-unit B-spline support of `BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry`.
     * Both use the same derived-geometry variant, so they share one converted support per scope.
     * @param {object} surface Source-unit B-spline support; not mutated.
     * @param {number} scale Working units per source unit, already clamped to at least 1e-12.
     * @returns {object} surface itself at unit scale, otherwise its working-unit support.
     */
    static #resolveWorkingBsplineSurface(surface, scale) {
        if (scale === 1) {
            return surface
        }
        return StepGeometryScope.resolveDerivedGeometry(surface, 'bspline-projection-working:' + scale, () => ({
            ...surface,
            controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((component) => component * scale)))
        }))
    }

    /**
     * Transfers a support into the working units used for vertex tolerance checks.
     *
     * The copy is a function of the support's poles and `scale` alone. A caller may reuse one
     * copy for several vertex-tolerance passes over the same read-only support when nothing else
     * sees it: no evaluation context is ever registered for the private object, and its basis
     * cache is keyed by span and parameter. A parameter cached as +0 and read as -0 changes at
     * most the sign of a zero coordinate, which the squared vertex distance does not observe.
     *
     * @param {object} surface Source-unit B-spline support; not mutated.
     * @param {number} scale Working units per source unit.
     * @returns {object} surface itself at unit scale, otherwise a new descriptor with scaled poles.
     */
    static resolveVertexToleranceSurface(surface, scale) {
        return scale === 1
            ? surface
            : {
                  ...surface,
                  controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
              }
    }

    /**
     * Applies vertex tolerance correction without performing shared parameterization.
     * Wire repair calls this after periodic wire shift correction and after wire gap repair: each vertex
     * must cover the retained pcurve's endpoint on this face, even while the edge
     * tolerance still has its original value. The tolerance multiplier
     * is 1.0000001, distinct from STEP's curve-projection tolerance multiplier.
     * @param {object[]} edges Source-oriented edges.
     * @param {object[][]} chains Retained pcurve samples in the same orientation.
     * @param {object} surface Source-unit support.
     * @param {object} settings Working units.
     * @param {object} state Mutable source-unit topological tolerances.
     * @param {object|null} [vertexToleranceSurface=null] Result of `resolveVertexToleranceSurface(surface, state.scale)`
     * that the caller keeps private to these checks; null builds it here.
     * @returns {void}
     */
    static updateWireVertexTolerances(edges, chains, surface, settings, state, vertexToleranceSurface = null) {
        const workingSurface = vertexToleranceSurface ?? BsplineWireTolerances.resolveVertexToleranceSurface(surface, state.scale)
        // The trace switch cannot change while this synchronous pass runs.
        const traceVertex = globalThis.process?.env?.TRACE_CAD_WIRE_TOLERANCE_VERTEX
        // Indexed traversal of the array iterators used originally: the edge count is read on every
        // step, and each edge's samples and vertex ids are read once before its endpoints are checked.
        for (let index = 0; index < edges.length; index += 1) {
            const edge = edges[index]
            if (!chains[index]?.length) {
                continue
            }
            const firstSample = chains[index][0]
            const lastSample = chains[index].at(-1)
            const startVertexId = edge.startVertexId
            const endVertexId = edge.endVertexId
            let replaced = false
            for (let endpoint = 0; endpoint < 2; endpoint += 1) {
                const vertexId = endpoint === 0 ? startVertexId : endVertexId
                const source = endpoint === 0 ? edge.start : edge.end
                const plainSource = PlainCoordinates.isTriple(source)
                const point = plainSource ? null : source.map((value) => value * state.scale)
                // Vertex tolerance check uses the stored surface point evaluation, including
                // extrapolation when the retained pcurve endpoint lies outside its domain.
                const sample = endpoint === 0 ? firstSample : lastSample
                const projected = BsplineSurface.evaluatePoint(workingSurface, sample.uv, UNCLAMPED_SURFACE_VALUE)
                const squared = plainSource
                    ? BsplineWireTolerances.#squaredScaledDistance(source, state.scale, projected)
                    : point.reduce((sum, value, axis) => sum + (value - projected[axis]) ** 2, 0)
                const tolerance = Math.max(
                    state.edgeToleranceById.get(edge.id) ?? 1e-7 / state.scale,
                    (1.0000001 * Math.sqrt(squared)) / state.scale
                )
                if (
                    traceVertex !== undefined &&
                    String(vertexId) === traceVertex &&
                    tolerance > (state.vertexToleranceById.get(vertexId) ?? 0)
                ) {
                    console.error(
                        'TRACE_WIRE_VERTEX_TOLERANCE',
                        JSON.stringify({
                            edgeId: edge.id,
                            vertexId,
                            uv: sample.uv,
                            point: point ?? source.map((value) => value * state.scale),
                            projected,
                            oldTolerance: state.vertexToleranceById.get(vertexId),
                            tolerance,
                            range: edge.transferredParameterRange
                        })
                    )
                }
                if (Number.isFinite(vertexId) && tolerance > (state.vertexToleranceById.get(vertexId) ?? 0)) {
                    replaced = true
                }
                BsplineWireTolerances.#updateMaximum(state.vertexToleranceById, vertexId, tolerance)
            }
            // Vertex tolerance correction copies both endpoint vertices when
            // either one needs repair. Topology replacement then restores every incident range.
            if (replaced && state.replacedVertexIds) {
                state.replacedVertexIds.add(edge.startVertexId)
                state.replacedVertexIds.add(edge.endVertexId)
            }
        }
    }

    /**
     * Orders two retained pcurve parameters exactly as `[first, last].sort((a, b) => a - b)`:
     * Array.prototype.sort moves an undefined entry last without comparing it, and otherwise
     * swaps the pair only when the comparator reports `last - first < 0`.
     * @param {number|undefined} first Parameter of the first retained chain sample.
     * @param {number|undefined} last Parameter of the last retained chain sample.
     * @returns {(number|undefined)[]} New increasing adaptor domain.
     */
    static #ascendingPair(first, last) {
        if (first === undefined || last === undefined) {
            return first === undefined ? [last, first] : [first, last]
        }
        return last - first < 0 ? [last, first] : [first, last]
    }

    /**
     * Measures the squared distance between a source-unit vertex scaled to working units and a
     * working-unit surface point, exactly as the scaled `map` followed by the summing `reduce`.
     * @param {number[]} source Plain three-component vertex in source units.
     * @param {number} scale Working units per source unit.
     * @param {number[]} projected Working-unit surface point.
     * @returns {number} Squared working-unit distance.
     */
    static #squaredScaledDistance(source, scale, projected) {
        const deltaX = source[0] * scale - projected[0]
        const deltaY = source[1] * scale - projected[1]
        const deltaZ = source[2] * scale - projected[2]
        return 0 + deltaX ** 2 + deltaY ** 2 + deltaZ ** 2
    }

    /**
     * Stores monotone tolerance growth on a transferred identity.
     * @param {Map<unknown, unknown>} map Map used by the operation.
     * @param {unknown} id Identity used to look up or register this item.
     * @param {number} value Input value to evaluate or validate.
     * @returns {void} Updates the supplied map.
     */
    static #updateMaximum(map, id, value) {
        if (Number.isFinite(id) && Number.isFinite(value) && value > (map.get(id) ?? 0)) {
            map.set(id, value)
        }
    }
}
