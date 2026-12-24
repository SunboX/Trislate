import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { createPlanarWireClassifier } from '../../planar/wires/wire-explorer.mjs'
import { RetracedEdges, pcurveWireArea } from '../wires/wire-vertices.mjs'
import { FaceColors } from '../colors.mjs'
import { Hyperbola, Parabola } from '../../surfaces/analytic/conics.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { adjustPeriodicParameterRange } from '../../curves/curve-transfer.mjs'
import { stepIntegerArguments } from '../../../step/parser.mjs'
import { PcurveWireOrder } from '../../../mesh/sampler/pcurves/wire-order.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'
import { BoxSequence } from '../../planar/healing/intersection-repair.mjs'

/**
 * Determines each wire’s winding relative to the faces enclosed by the other wires.
 * Classification precedes outer-wire selection and mesh repair's endpoint allocation.
 * @param {object[][]} adaptors Pcurve adaptors in each forward working wire's traversal.
 * @returns {boolean[]} Required wire reversals in source order.
 */
export function resolveFaceWireOrientations(adaptors) {
    return resolveFaceWireDisposition(adaptors).reversed
}

/**
 * Groups each outer wire with its holes and records which wires need their winding reversed.
 * @param {object[][]} adaptors Ordered edge evaluators for each wire in the face parameter plane.
 * @returns {{reversed: boolean[], groups: number[][]}} Winding corrections and wire indices grouped by outer boundary.
 */
export function resolveFaceWireDisposition(adaptors) {
    if (adaptors.length < 2) {
        return {
            reversed: adaptors.map((edges) => pcurveWireArea(edges) < 0),
            groups: adaptors.map((unused, index) => [index])
        }
    }
    const classifiers = adaptors.map((edges) => createPlanarWireClassifier(edges, { retainPolygon: true }))
    const internalWires = new Set()
    const categories = []
    const reversed = adaptors.map(() => false)
    const contained = adaptors.map(() => [])
    const wireBoxes = new BoxSequence(
        classifiers.map(({ bounds }) => bounds),
        0
    )
    const midpoints = adaptors.map(() => null)
    for (let index = 0; index < adaptors.length; index += 1) {
        const classifier = classifiers[index]
        const infinite = classifier.infiniteState
        let state = 1 // Assume the wire is outside the others until a probe shows containment.
        for (
            let other = wireBoxes.next(classifier.bounds, 0);
            other < adaptors.length;
            other = wireBoxes.next(classifier.bounds, other + 1)
        ) {
            if (other === index) {
                continue
            }
            midpoints[other] ??= new WireMidpoints(adaptors[other])
            const { firstState, mixed } = midpoints[other].compare(classifier)
            if (mixed) {
                state = 3
            }
            // Even when later midpoints disagree, compare the first decisive midpoint
            // with the unbounded region before stopping the search. If they agree,
            // the current wire is inside another boundary.
            if (firstState === infinite) {
                state = 0 // Another wire lies on the infinite side.
            } else {
                internalWires.add(other)
                contained[index].push(other)
            }
            if (mixed) {
                break
            }
        }
        if (state === 3) {
            categories[index] = 0
        } else if (state === 1) {
            categories[index] = 1
            reversed[index] = infinite === 0
        } else {
            categories[index] = infinite === 1 ? 2 : 3
        }
    }
    for (let index = 0; index < adaptors.length; index += 1) {
        if (categories[index] > 1) {
            reversed[index] = internalWires.has(index) ? categories[index] === 2 : categories[index] === 3
        }
    }
    const groups = categories.flatMap((category, index) =>
        category === 1 || (category > 1 && !internalWires.has(index)) ? [[index, ...contained[index]]] : []
    )
    return { reversed, groups }
}

/** Compares the middle of each edge of a wire with other wires. */
class WireMidpoints {
    // A shorter wire is compared point by point.
    static #MINIMUM_INDEXED_EDGES = 16
    #points
    #sequence = null

    /**
     * Evaluates the middle of every edge.
     * @param {object[]} edges Pcurve adaptors in the traversal order of the wire.
     */
    constructor(edges) {
        this.#points = edges.map((edge) => {
            const parameter = (edge.range[0] + edge.range[1]) / 2
            const curve = edge.pcurve ?? edge.curve
            return curve?.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }).slice(0, 2)
                : edge.value2d(parameter)
        })
        if (this.#points.length >= WireMidpoints.#MINIMUM_INDEXED_EDGES) {
            this.#sequence = new BoxSequence(
                this.#points.map((point) => ({ min: point, max: point })),
                0
            )
        }
    }

    /**
     * Classifies the points in wire order until two of them disagree. All points beyond the reach of the other wire have the
     * same state, so that a run of them counts as one point.
     * @param {ReturnType<typeof createPlanarWireClassifier>} classifier Classifier of the other wire.
     * @returns {{firstState: number, mixed: boolean}} State of the first point that is inside (0) or outside (1), or 3 without
     *     such a point, and whether a later point has the other state.
     */
    compare(classifier) {
        const reach = this.#sequence && classifier.resolveReach()
        const count = this.#points.length
        let firstState = 3
        let index = 0
        while (index < count) {
            const reached = reach ? this.#sequence.next(reach, index) : index
            const state = reached > index ? reach.outside : classifier.classify(this.#points[index])
            index = Math.max(reached, index + 1)
            if (state !== 0 && state !== 1) {
                continue
            }
            if (firstState === 3) {
                firstState = state
            } else if (firstState !== state) {
                return { firstState, mixed: true }
            }
        }
        return { firstState, mixed: false }
    }
}

/** Extracts analytic and spline faces from curve-bounded STEP surfaces. */
export class BoundedSurfaceTopology {
    /**
     * Extracts meshable surfaces grouped under one geometric set.
     *
     * @param {object} geometricSet `GEOMETRIC_SET` representation item.
     * @param {{faceColorsById: Map<number, {color: object}>}} faceColors Face colors by id.
     * @param {Set<number>} consumedFaceIds Face ids that are already grouped.
     * @param {object} options Topology transfer options.
     * @returns {object[]} Supported face descriptors.
     */
    static extractFacesFromGeometricSet(geometricSet, faceColors, consumedFaceIds, options) {
        return BoundedSurfaceTopology.#extractSurfaceMembers(geometricSet?.linkedArgs?.[1] ?? [], faceColors, consumedFaceIds, options)
    }

    /**
     * Converts one `CURVE_BOUNDED_SURFACE` into the same face descriptor shape as B-Rep faces.
     *
     * @param {object} boundedSurface `CURVE_BOUNDED_SURFACE` entity.
     * @param {{faceColorsById: Map<number, {color: object}>}} faceColors Face colors by id.
     * @param {object} options Topology transfer options.
     * @returns {object|null} Supported face descriptor or `null` when a boundary cannot be sampled.
     */
    static extractFace(boundedSurface, faceColors, options) {
        const surface = boundedSurface?.linkedArgs?.[1] ?? null
        const boundaryCurves = boundedSurface?.linkedArgs?.[2] ?? []
        if (!surface || !Array.isArray(boundaryCurves) || boundaryCurves.length === 0) {
            return null
        }

        const bounds = boundaryCurves.map((boundaryCurve) => BoundedSurfaceTopology.#extractCurveBoundaryFaceBound(boundaryCurve))
        if (bounds.length === 0 || bounds.some((bound) => bound === null)) {
            return null
        }

        return {
            id: boundedSurface.id,
            sameSense: true,
            surface: {
                type: surface.name,
                entity: AnalyticGeometry.markSurfaceForFaceTransfer(surface, options?.lengthUnitScale ?? 1)
            },
            sourceKind: 'curve_bounded_surface',
            bounds,
            color: FaceColors.resolveColor(boundedSurface.id, faceColors)
        }
    }

    /**
     * Visits geometric-set members and bounded composite patches in row-major order.
     * @param {unknown} items Items used by the operation.
     * @param {{ faceColorsById: Map<number, { color: object }> }} faceColors Face colors used by the operation.
     * @param {Set<number>} consumedFaceIds Consumed face IDs used by the operation.
     * @param {object} options Optional overrides for this operation.
     * @returns {unknown} Value produced by the current surface members.
     */
    static #extractSurfaceMembers(items, faceColors, consumedFaceIds, options) {
        const faces = []

        for (const item of items) {
            if (['GEOMETRIC_SET', 'GEOMETRIC_CURVE_SET'].includes(item?.name)) {
                LongLists.append(faces, BoundedSurfaceTopology.extractFacesFromGeometricSet(item, faceColors, consumedFaceIds, options))
                continue
            }

            if (item?.name === 'RECTANGULAR_COMPOSITE_SURFACE') {
                const parents = (item.linkedArgs?.[1] ?? []).flatMap((row) =>
                    Array.isArray(row) ? row.map((patch) => patch?.linkedArgs?.[0]).filter(Boolean) : []
                )
                LongLists.append(faces, BoundedSurfaceTopology.#extractSurfaceMembers(parents, faceColors, consumedFaceIds, options))
                continue
            }

            if (!item || (item.id !== undefined && item.id !== null && consumedFaceIds?.has(item.id))) {
                continue
            }

            if (item?.name === 'CURVE_BOUNDED_SURFACE') {
                const face = BoundedSurfaceTopology.extractFace(item, faceColors, options)
                if (!face) {
                    continue
                }

                faces.push(face)
                if (item.id !== undefined && item.id !== null) {
                    consumedFaceIds?.add(item.id)
                }
                continue
            }

            const face = BoundedSurfaceTopology.#extractStandaloneGeometricSetSurfaceFace(item, faceColors, options)
            if (!face) {
                continue
            }

            faces.push(face)
            if (item.id !== undefined && item.id !== null) {
                consumedFaceIds?.add(item.id)
            }
        }

        return faces
    }

    /**
     * Converts a finite standalone surface item from a `GEOMETRIC_SET` into a synthetic face.
     *
     * STEP geometrically bounded surface representations may store directly renderable surfaces without
     * B-Rep face bounds. The importer still transfers these finite NURBS or trimmed surfaces into shapes,
     * so expose them to the mesher as full-domain synthetic faces.
     *
     * @param {object|null} surfaceItem STEP surface item from a geometric set.
     * @param {{faceColorsById: Map<number, {color: object}>}} faceColors Face colors by id.
     * @param {object} options Topology transfer options.
     * @returns {object|null} Supported synthetic face descriptor or `null`.
     * @private
     */
    static #extractStandaloneGeometricSetSurfaceFace(surfaceItem, faceColors, options = {}) {
        // A geometric set can use both length and angular units distinct from the main representation.
        if (surfaceItem.name === 'RECTANGULAR_TRIMMED_SURFACE' && surfaceItem.linkedArgs?.[1]?.name === 'SURFACE_OF_LINEAR_EXTRUSION') {
            surfaceItem = {
                ...surfaceItem,
                planeAngleUnitScale: options.planeAngleUnitScale,
                extrusionLengthRatio: options.extrusionLengthRatio,
                extrusionWorkingTransfer: options.extrusionWorkingTransfer
            }
        }
        const surface = AnalyticGeometry.describeSurface(surfaceItem)
        if (!BoundedSurfaceTopology.#isFiniteStandaloneSurface(surface)) {
            return null
        }

        return {
            id: surfaceItem.id,
            sameSense: true,
            surface: {
                type: surfaceItem.name,
                entity: surfaceItem
            },
            sourceKind: 'geometric_set_surface',
            bounds: [],
            color: FaceColors.resolveColor(surfaceItem.id, faceColors)
        }
    }

    /**
     * Reports whether one described surface has a finite parameter domain that can be sampled without trims.
     *
     * @param {object|null} surface Surface descriptor.
     * @returns {boolean} `true` when the surface can be represented by its full parameter rectangle.
     * @private
     */
    static #isFiniteStandaloneSurface(surface) {
        if (!surface || !BoundedSurfaceTopology.#hasFiniteDomain(surface.uDomain) || !BoundedSurfaceTopology.#hasFiniteDomain(surface.vDomain)) {
            return false
        }

        return ['bspline_surface', 'linear_extrusion', 'plane', 'cone'].includes(surface.type)
    }

    /**
     * Reports whether one parameter interval is finite and non-empty.
     *
     * @param {number[]|undefined} domain Surface parameter domain.
     * @returns {boolean} Whether the domain is usable.
     * @private
     */
    static #hasFiniteDomain(domain) {
        return (
            Array.isArray(domain) &&
            domain.length >= 2 &&
            Number.isFinite(domain[0]) &&
            Number.isFinite(domain[1]) &&
            Math.abs(domain[1] - domain[0]) > 1e-12
        )
    }

    /**
     * Extracts one curve-bounded-surface boundary loop from composite curve segments.
     *
     * @param {object|null} boundaryCurve `OUTER_BOUNDARY_CURVE` or `BOUNDARY_CURVE` entity.
     * @returns {object|null} Bound descriptor or `null` when any segment is unsupported.
     * @private
     */
    static #extractCurveBoundaryFaceBound(boundaryCurve) {
        const segments = boundaryCurve?.linkedArgs?.[1] ?? []
        if (!Array.isArray(segments) || segments.length === 0) {
            return null
        }

        const edges = []
        for (const segment of segments) {
            const edge = BoundedSurfaceTopology.#extractCompositeCurveSegmentEdge(segment)
            if (!edge) {
                return null
            }
            edges.push(edge)
        }

        return {
            type: boundaryCurve?.name === 'OUTER_BOUNDARY_CURVE' ? 'outer' : 'inner',
            // Composite curve transfer returns wire reconstruction, whose
            // Topology builder wire is forward. Segment senses belong to the edges;
            // an omitted bound sense must not reverse this translated wire.
            sameSense: true,
            compositeClosed: segments.at(-1)?.linkedArgs?.[0] !== '.DISCONTINUOUS.',
            edges
        }
    }

    /**
     * Converts a composite curve segment into a synthetic edge descriptor.
     *
     * @param {object|null} segment `COMPOSITE_CURVE_SEGMENT` entity.
     * @returns {object|null} Synthetic edge descriptor or `null` when the parent curve is unsupported.
     * @private
     */
    static #extractCompositeCurveSegmentEdge(segment) {
        if (segment?.name !== 'COMPOSITE_CURVE_SEGMENT') {
            return null
        }

        const endpointData = BoundedSurfaceTopology.#resolveCurveEndpointData(segment.linkedArgs?.[2] ?? null)
        if (!endpointData) {
            return null
        }

        const sameSense = BoundedSurfaceTopology.#tokenToBoolean(segment.linkedArgs?.[1])
        const orientedEndpointData = sameSense ? endpointData : BoundedSurfaceTopology.#reverseEndpointData(endpointData)
        const id = segment.id !== undefined && segment.id !== null ? -Math.abs(segment.id) : null

        return {
            id,
            curveType: orientedEndpointData.curveType,
            curve: orientedEndpointData.curve,
            sourceKind: 'curve_bounded_surface',
            sourceCurveType: endpointData.sourceCurveType,
            sameSense,
            curveSameSense: endpointData.curveSameSense,
            curveMatchesEdgeOrientation: sameSense === endpointData.curveSameSense,
            startVertexId: null,
            endVertexId: null,
            start: orientedEndpointData.start,
            end: orientedEndpointData.end,
            trimmedSweep: orientedEndpointData.trimmedSweep,
            ...(orientedEndpointData.transferredParameterRange
                ? { transferredParameterRange: orientedEndpointData.transferredParameterRange.slice() }
                : {})
        }
    }

    /**
     * Resolves endpoint geometry for a bounded surface curve segment.
     *
     * @param {object|null} curveEntity Segment parent curve.
     * @returns {{curveType: string, curve: object, sourceCurveType: string, curveSameSense: boolean, start: number[], end: number[], trimmedSweep: number|null}|null} Curve endpoint data.
     * @private
     */
    static #resolveCurveEndpointData(curveEntity) {
        if (!curveEntity) {
            return null
        }

        if (curveEntity.name === 'TRIMMED_CURVE') {
            return BoundedSurfaceTopology.#resolveTrimmedCurveEndpointData(curveEntity)
        }

        const resolvedCurve = BoundedSurfaceTopology.#resolveCurveEntity(curveEntity)
        const curveType = BoundedSurfaceTopology.#resolveCurveTypeName(resolvedCurve)
        if (!resolvedCurve || !curveType || !BoundedSurfaceTopology.#isSupportedCurve(resolvedCurve)) {
            return null
        }

        const endpoints = BoundedSurfaceTopology.#resolveUntrimmedCurveEndpoints(resolvedCurve, curveType)
        if (!endpoints) {
            return null
        }

        return {
            curveType,
            curve: resolvedCurve,
            sourceCurveType: curveEntity.name ?? curveType,
            curveSameSense: true,
            trimmedSweep: null,
            ...(curveType === 'B_SPLINE_CURVE_WITH_KNOTS' ? { transferredParameterRange: AnalyticGeometry.describeCurve(resolvedCurve).domain.slice() } : {}),
            ...endpoints
        }
    }

    /**
     * Resolves endpoint geometry for a STEP trimmed curve.
     *
     * @param {object} trimmedCurve `TRIMMED_CURVE` entity.
     * @returns {{curveType: string, curve: object, sourceCurveType: string, curveSameSense: boolean, start: number[], end: number[], trimmedSweep: number|null}|null} Curve endpoint data.
     * @private
     */
    static #resolveTrimmedCurveEndpointData(trimmedCurve) {
        const baseCurve = BoundedSurfaceTopology.#resolveCurveEntity(trimmedCurve.linkedArgs?.[1] ?? null)
        const curveType = BoundedSurfaceTopology.#resolveCurveTypeName(baseCurve)
        if (!baseCurve || !curveType || !BoundedSurfaceTopology.#isSupportedCurve(baseCurve)) {
            return null
        }

        const angular = curveType === 'CIRCLE' || curveType === 'ELLIPSE'
        // STEP geometry conversion converts angular PARAMETER_VALUE trims using the declared unit,
        // including its stored precision. A small numeric trim may still be in degrees.
        const parameterScale = angular ? Number(trimmedCurve.planeAngleUnitScale) || 1 : 1
        let startParameter = BoundedSurfaceTopology.#resolveTrimParameterValue(trimmedCurve.linkedArgs?.[2]) * parameterScale
        let endParameter = BoundedSurfaceTopology.#resolveTrimParameterValue(trimmedCurve.linkedArgs?.[3]) * parameterScale
        if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter)) {
            return null
        }

        if (angular) {
            // Trimmed curve construction constructs trimmed curve, whose
            // Trim range assignment normalizes both bounds before any edge or pcurve is created.
            const adjustedRange = adjustPeriodicParameterRange(
                [startParameter, endParameter],
                [0, Math.PI * 2],
                Math.min(Math.abs(endParameter - startParameter) / 2, 1e-9)
            )
            startParameter = adjustedRange[0]
            endParameter = adjustedRange[1]
        }

        const start = BoundedSurfaceTopology.#evaluateCurveAtParameter(baseCurve, curveType, startParameter)
        const end = BoundedSurfaceTopology.#evaluateCurveAtParameter(baseCurve, curveType, endParameter)
        if (!start || !end) {
            return null
        }

        const trimmedSweep = BoundedSurfaceTopology.#resolveTrimmedCurveSweep(curveType, startParameter, endParameter)
        const sameSense = BoundedSurfaceTopology.#tokenToBoolean(trimmedCurve.linkedArgs?.[4])
        const endpointData = {
            curveType,
            curve: baseCurve,
            sourceCurveType: trimmedCurve.name,
            curveSameSense: sameSense,
            start,
            end,
            trimmedSweep,
            ...(angular || curveType === 'LINE' || curveType === 'B_SPLINE_CURVE_WITH_KNOTS'
                ? {
                      transferredParameterRange: [Math.min(startParameter, endParameter), Math.max(startParameter, endParameter)].map(
                          (parameter) =>
                              curveType === 'LINE' ? parameter * (Number(AnalyticGeometry.describeCurve(baseCurve).vectorMagnitude) || 1) : parameter
                      )
                  }
                : {})
        }

        return sameSense ? endpointData : BoundedSurfaceTopology.#reverseEndpointData(endpointData)
    }

    /**
     * Reads the scalar parameter value from a STEP trim-select wrapper.
     *
     * @param {unknown} parameter Trim parameter wrapper.
     * @returns {number} Numeric trim parameter, or `NaN` when unsupported.
     * @private
     */
    static #resolveTrimParameterValue(parameter) {
        const value = Array.isArray(parameter) ? parameter[0] : parameter
        if (typeof value === 'number') {
            return value
        }
        if (typeof value === 'string' && value.trim() !== '') {
            return Number(value)
        }
        if (value?.linkedArgs?.length > 0) {
            return BoundedSurfaceTopology.#resolveTrimParameterValue(value.linkedArgs[0])
        }
        return NaN
    }

    /**
     * Evaluates one supported curve at a STEP curve parameter.
     *
     * @param {object} curveEntity STEP curve entity.
     * @param {string} curveType Canonical curve type.
     * @param {number} parameter Curve parameter.
     * @returns {number[]|null} Evaluated point.
     * @private
     */
    static #evaluateCurveAtParameter(curveEntity, curveType, parameter) {
        const curve = AnalyticGeometry.describeCurve(curveEntity)
        if (curve?.type === 'line' && curveType === 'LINE') {
            return BoundedSurfaceTopology.#addPointAndScaledVector(curve.origin, curve.direction, parameter)
        }
        if (curve?.type === 'circle' && curveType === 'CIRCLE') {
            return AnalyticGeometry.evaluateCirclePoint(curve, parameter)
        }
        if (curve?.type === 'ellipse' && curveType === 'ELLIPSE') {
            return AnalyticGeometry.evaluateEllipsePoint(curve, parameter)
        }
        if (curve?.type === 'hyperbola' && curveType === 'HYPERBOLA') {
            return Hyperbola.point(curve, parameter)
        }
        if (curve?.type === 'parabola' && curveType === 'PARABOLA') {
            return Parabola.point(curve, parameter)
        }
        if (curve?.type === 'bspline_curve' && curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
            return BsplineCurve.evaluatePoint(curve, parameter)
        }
        return null
    }

    /**
     * Resolves generic endpoints for finite untrimmed curve entities.
     *
     * @param {object} curveEntity STEP curve entity.
     * @param {string} curveType Canonical curve type.
     * @returns {{start: number[], end: number[]}|null} Endpoint pair.
     * @private
     */
    static #resolveUntrimmedCurveEndpoints(curveEntity, curveType) {
        const curve = AnalyticGeometry.describeCurve(curveEntity)
        if (curve?.type === 'bspline_curve' && curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
            const start = BsplineCurve.evaluatePoint(curve, curve.domain?.[0] ?? 0)
            const end = BsplineCurve.evaluatePoint(curve, curve.domain?.[1] ?? 1)
            return { start, end }
        }

        return null
    }

    /**
     * Computes an explicit angular sweep for trimmed conic curves.
     *
     * @param {string} curveType Canonical curve type.
     * @param {number} startParameter Raw STEP start parameter.
     * @param {number} endParameter Raw STEP end parameter.
     * @returns {number|null} Signed sweep in radians, or `null` for non-angular curves.
     * @private
     */
    static #resolveTrimmedCurveSweep(curveType, startParameter, endParameter) {
        if (curveType !== 'CIRCLE' && curveType !== 'ELLIPSE') {
            return null
        }

        return endParameter - startParameter
    }

    /**
     * Reverses the resolved endpoints and signed trim sweep of a curve segment.
     *
     * @param {{start: number[], end: number[], trimmedSweep: number|null}} endpointData Endpoint data.
     * @returns {object} Reversed endpoint data.
     * @private
     */
    static #reverseEndpointData(endpointData) {
        return {
            ...endpointData,
            start: endpointData.end,
            end: endpointData.start,
            trimmedSweep: Number.isFinite(endpointData.trimmedSweep) ? -endpointData.trimmedSweep : endpointData.trimmedSweep
        }
    }

    /**
     * Adds a scaled direction vector to a point.
     *
     * @param {number[]} point Base point.
     * @param {number[]} vector Direction vector.
     * @param {number} scale Scalar multiplier.
     * @returns {number[]} Result point.
     * @private
     */
    static #addPointAndScaledVector(point, vector, scale) {
        return [
            (Number(point?.[0]) || 0) + (Number(vector?.[0]) || 0) * scale,
            (Number(point?.[1]) || 0) + (Number(vector?.[1]) || 0) * scale,
            (Number(point?.[2]) || 0) + (Number(vector?.[2]) || 0) * scale
        ]
    }

    /**
     * Resolves the geometric curve for an edge, unwrapping `SURFACE_CURVE` indirection when present.
     *
     * @param {object|null} curve Curve entity or wrapper.
     * @returns {object|null} Underlying curve entity.
     * @private
     */
    static #resolveCurveEntity(curve) {
        const visited = new Set()
        while (['INTERSECTION_CURVE', 'SURFACE_CURVE', 'SEAM_CURVE'].includes(curve?.name)) {
            if (visited.has(curve)) {
                return null
            }
            visited.add(curve)
            curve = curve.linkedArgs?.[1] ?? null
        }
        if (curve?.type === 'complex_entity') {
            if (BoundedSurfaceTopology.#resolveCurveTypeName(curve)) {
                return curve
            }
            return null
        }
        return curve
    }

    /**
     * Checks whether the edge curve is supported by the current sampler.
     *
     * @param {object|null} curve Curve entity.
     * @returns {boolean} `true` for supported curve kinds.
     * @private
     */
    static #isSupportedCurve(curve) {
        return BoundedSurfaceTopology.#resolveCurveTypeName(curve) !== null
    }

    /**
     * Resolves the canonical curve kind from a plain STEP curve entity or complex wrapper.
     *
     * @param {object|null} curve Curve entity or wrapper.
     * @returns {string|null} Supported curve type name.
     * @private
     */
    static #resolveCurveTypeName(curve) {
        if (['LINE', 'CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA'].includes(curve?.name) || BoundedSurfaceTopology.#isBsplineCurveEntity(curve)) {
            if (BoundedSurfaceTopology.#isBsplineCurveEntity(curve)) {
                return 'B_SPLINE_CURVE_WITH_KNOTS'
            }
            return curve.name
        }

        if (curve?.type === 'complex_entity') {
            for (const part of curve.linkedArgs ?? []) {
                if (['LINE', 'CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA'].includes(part?.name)) {
                    return part.name
                }
                if (BoundedSurfaceTopology.#isBsplineCurveEntity(part)) {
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

    /**
     * Converts STEP boolean tokens into JavaScript booleans.
     *
     * @param {string|boolean|null} token STEP boolean token.
     * @returns {boolean} Parsed boolean value.
     * @private
     */
    static #tokenToBoolean(token) {
        return token === '.T.' || token === true
    }
}

// Position of the node index list. Triangles, or strips and fans, follow it. A surface set has no
// geometric link, so its lists start one argument earlier than those of a face.
const NODE_LIST_POSITIONS = new Map([
    ['TRIANGULATED_FACE', 5],
    ['COMPLEX_TRIANGULATED_FACE', 5],
    ['TRIANGULATED_SURFACE_SET', 4],
    ['COMPLEX_TRIANGULATED_SURFACE_SET', 4]
])

/**
 * Tells whether an AP242 item carries one stored triangulation of its own.
 * @param {object|null|undefined} item Linked STEP entity.
 * @returns {boolean} Whether the item is a triangulated face or surface set.
 */
export function isTriangulatedItem(item) {
    return NODE_LIST_POSITIONS.has(item?.name)
}

/**
 * Transfers reachable AP242 triangulations without importing an unbound B-Rep link.
 * Node and triangle transfers retain all declared nodes,
 * decode strips in odd/even passes, and omit repeated strip indices.
 * @param {object} item Tessellated face, surface set, shell or solid.
 * @param {Set<number>} consumed Previously transferred face identities.
 * @returns {object[]} Faces carrying stored triangulations.
 */
export function extractTessellatedFaces(item, consumed = new Set()) {
    if (['TESSELLATED_SHELL', 'TESSELLATED_SOLID'].includes(item?.name)) {
        return (item.linkedArgs?.[1] ?? []).flatMap((face) => extractTessellatedFaces(face, consumed))
    }
    if (!isTriangulatedItem(item) || consumed.has(item.id)) {
        return []
    }
    const args = item.linkedArgs
    const coordinates = args?.[1]?.linkedArgs?.[2]
    if (!Array.isArray(coordinates)) {
        return []
    }
    // The index list, or without one the coordinates, gives the nodes. The declared largest index
    // can differ from both, so it neither cuts off nodes nor rejects the triangulation.
    const listPosition = NODE_LIST_POSITIONS.get(item.name)
    const nodeIndices = Array.isArray(args[listPosition]) ? stepIntegerArguments(args[listPosition]) : []
    const positions = nodeIndices.length ? nodeIndices.map((index) => coordinates[Number(index) - 1]) : coordinates
    if (!positions.length || positions.some((point) => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) {
        return []
    }
    const count = positions.length
    const [cells, fans] = args.slice(listPosition + 1)
    let triangles = []
    if (item.name.startsWith('TRIANGULATED')) {
        triangles = Array.isArray(cells) ? cells : []
    } else {
        for (const source of cells ?? []) {
            const strip = stepIntegerArguments(source)
            if (!Array.isArray(strip)) {
                continue
            }
            for (let parity = 0; parity < 2; parity += 1) {
                for (let index = 2 + parity; index < strip.length; index += 2) {
                    if (strip[index] === strip[index - 2] || strip[index] === strip[index - 1]) {
                        continue
                    }
                    triangles.push(parity === 0 ? [strip[index - 2], strip[index], strip[index - 1]] : strip.slice(index - 2, index + 1))
                }
            }
        }
        for (const source of fans ?? []) {
            const fan = stepIntegerArguments(source)
            if (!Array.isArray(fan)) {
                continue
            }
            for (let index = 2; index < fan.length; index += 1) {
                if (fan[index] !== fan[index - 2] && fan[index - 1] !== fan[index - 2]) {
                    triangles.push([fan[0], fan[index], fan[index - 1]])
                }
            }
        }
    }
    const indices = triangles
        .filter(
            (triangle) =>
                Array.isArray(triangle) &&
                triangle.length === 3 &&
                stepIntegerArguments(triangle).every((index) => Number.isInteger(index) && index >= 1 && index <= count)
        )
        .flatMap((triangle) => stepIntegerArguments(triangle).map((index) => index - 1))
    consumed.add(item.id)
    return [
        {
            id: item.id,
            sourceKind: 'tessellated_face',
            sameSense: true,
            surface: { type: item.name, entity: item },
            bounds: [],
            storedTriangulation: { positions, indices }
        }
    ]
}

/**
 * Orders the edges of all wires and removes those that a wire walks out and straight back, before missing face pcurves are generated.
 * @param {object[]} faces Transferred faces in document coordinates. Their bounds get the resulting edges.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working units and precision of the document.
 * @returns {void}
 */
export function reorderFaceWires(faces, settings) {
    const scale = Number(settings.lengthUnitScale) || 1
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            if (!bound.edges) {
                continue
            }
            if (!isConnected(bound.edges, scale)) {
                orderWire(face, bound, scale)
                if (!isConnected(bound.edges, scale)) {
                    continue
                }
            }
            RetracedEdges.remove(face, bound, settings)
        }
    }
}

/**
 * Tests whether each edge of a wire starts at the end of the preceding one.
 * @param {object[]} edges Edges of a closed wire in document units.
 * @param {number} scale Working units per document unit.
 * @returns {boolean} Whether no junction has a gap.
 */
function isConnected(edges, scale) {
    const begins = edges.map((edge) => edge.start.map((value) => value * scale))
    const ends = edges.map((edge) => edge.end.map((value) => value * scale))
    return edges.every((unused, index) => squareDistance(ends[index], begins[(index + 1) % edges.length]) <= 1e-14)
}

/**
 * Applies wire reordering to a bound with a disconnected STEP EDGE_LOOP.
 * It is ordered using transferred vertex positions, including closed edges and repeated seam occurrences.
 * Connected wires keep their original occurrences, preserving the identities used in owner caches.
 * @param {{sameSense?: boolean}} face Face of the bound.
 * @param {{edges: object[], sameSense?: boolean, reorderedPolyloop?: boolean}} bound Bound that gets the ordered edges.
 * @param {number} scale Working units per document unit.
 * @returns {void}
 */
function orderWire(face, bound, scale) {
    const raw = bound.edges
    const begins = raw.map((edge) => edge.start.map((value) => value * scale))
    const ends = raw.map((edge) => edge.end.map((value) => value * scale))
    // A reused polygon edge can traverse its first owner's vertices in either
    // direction. Check the order of the transferred local wire.
    const polyloop = raw.some((edge) => edge.sourceCurveType === 'POLY_LOOP')
    const reversed = polyloop && (face.sameSense === false) !== (bound.sameSense === false)
    const edges = reversed ? raw.toReversed().map(reverseOccurrence) : raw
    const order = reversed
        ? PcurveWireOrder.resolveSpatialWireOrder(ends.toReversed(), begins.toReversed())
        : PcurveWireOrder.resolveSpatialWireOrder(begins, ends)
    if (order.length !== edges.length) {
        return
    }
    const ordered = order.map((index) => (index > 0 ? edges[index - 1] : reverseOccurrence(edges[-index - 1])))
    bound.edges = reversed ? ordered.toReversed().map(reverseOccurrence) : ordered
    if (polyloop) {
        bound.reorderedPolyloop = true
    }
}

/**
 * Returns squared 3D distance without changing its arithmetic order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squareDistance(first, second) {
    const x = first[0] - second[0]
    const y = first[1] - second[1]
    const z = first[2] - second[2]
    return x * x + y * y + z * z
}

/**
 * Reverses one stored topological occurrence.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
 * @returns {object} Value.
 */
function reverseOccurrence(edge) {
    return {
        ...edge,
        sameSense: !edge.sameSense,
        curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
        start: edge.end,
        end: edge.start,
        startVertexId: edge.endVertexId,
        endVertexId: edge.startVertexId,
        ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
        ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
    }
}
