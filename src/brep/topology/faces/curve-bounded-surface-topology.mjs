import { FaceColors } from '../colors.mjs'
import { Hyperbola } from '../../surfaces/analytic/conics/hyperbola.mjs'
import { Parabola } from '../../surfaces/analytic/conics/parabola.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { adjustPeriodicParameterRange } from '../../curves/periodic-parameter-range.mjs'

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
                faces.push(...BoundedSurfaceTopology.extractFacesFromGeometricSet(item, faceColors, consumedFaceIds, options))
                continue
            }

            if (item?.name === 'RECTANGULAR_COMPOSITE_SURFACE') {
                const parents = (item.linkedArgs?.[1] ?? []).flatMap((row) =>
                    Array.isArray(row) ? row.map((patch) => patch?.linkedArgs?.[0]).filter(Boolean) : []
                )
                faces.push(...BoundedSurfaceTopology.#extractSurfaceMembers(parents, faceColors, consumedFaceIds, options))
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
