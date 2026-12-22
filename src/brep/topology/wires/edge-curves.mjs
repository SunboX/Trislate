import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { isStepLineTransferValid } from '../../transfer/line-direction.mjs'

/** Reads linked STEP curve and pcurve descriptions for topological edges. */
export class StepEdgeGeometry {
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
