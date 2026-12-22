import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { isStepLineTransferValid, resolveTransferredLineDirection } from '../transfer/line-direction.mjs'
import { BsplineCurveConstruction } from './bspline-curve-construction.mjs'

/** Checks how missing or invalid STEP geometry affects construction of a shape item. */
export class CircleConstruction {
    /**
     * Checks the 3D basis of a wrapped STEP curve for construction failures.
     * The associated geometry of a SURFACE_CURVE supplies parameter-space curves.
     * Those curves are built separately and can fail independently of the 3D basis.
     * @param {object|null} curve Linked STEP curve or a wrapper around its basis.
     * @param {number} scale Factor from STEP length units to working units.
     * @returns {'failure'|'null'|null} Failure of the whole item, missing geometry, or null when neither condition applies.
     */
    static curveConstructionError(curve, scale) {
        let seen
        while (curve && curve.name !== 'CIRCLE') {
            switch (curve.name) {
                case 'TRIMMED_CURVE':
                case 'OFFSET_CURVE_3D':
                case 'SURFACE_CURVE':
                case 'INTERSECTION_CURVE':
                case 'SEAM_CURVE':
                    break
                case 'CURVE_REPLICA': {
                    const transformation = curve.linkedArgs?.[2]
                    if (transformation?.name !== 'CARTESIAN_TRANSFORMATION_OPERATOR_3D' &&
                        !transformation?.parts?.some((part) => part.name === 'CARTESIAN_TRANSFORMATION_OPERATOR_3D')) {
                        return 'null'
                    }
                    break
                }
                default:
                    return BsplineCurveConstruction.constructionError(curve)
            }
            seen ??= new Set()
            if (seen.has(curve)) {
                return null
            }
            seen.add(curve)
            curve = curve.linkedArgs?.[1]
        }
        if (!curve) {
            return null
        }
        if (!CircleConstruction.#has3dPlacement(curve.linkedArgs?.[1])) {
            return 'null'
        }
        const radius = curve.linkedArgs?.[2]
        return typeof radius === 'number' && radius * scale < 0 ? 'failure' : null
    }

    /**
     * Checks the supporting surface before the edge loops. A missing placement, invalid directrix,
     * unusable extrusion axis or invalid rational weight can prevent the face from transferring.
     * @param {object|null} surface Linked STEP surface or its wrapper.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {Set<object>} [seen] Previously visited surface wrappers, extended in place to detect cycles.
     * @returns {boolean} Whether a construction failure requires omitting the face.
     */
    static hasUnconstructibleFaceSupport(surface, scale, seen) {
        if (!surface) {
            return false
        }
        switch (surface.name) {
            case 'PLANE':
            case 'CYLINDRICAL_SURFACE':
            case 'CONICAL_SURFACE':
            case 'SPHERICAL_SURFACE':
            case 'TOROIDAL_SURFACE':
                return !CircleConstruction.#has3dPlacement(surface.linkedArgs?.[1])
            case 'SURFACE_OF_LINEAR_EXTRUSION':
                return (
                    CircleConstruction.curveConstructionError(surface.linkedArgs?.[1], scale) !== null ||
                    CircleConstruction.#hasUnusableExtrusionAxis(surface, scale)
                )
            case 'SURFACE_OF_REVOLUTION':
                return CircleConstruction.curveConstructionError(surface.linkedArgs?.[1], scale) !== null
            case 'RECTANGULAR_TRIMMED_SURFACE':
            case 'SURFACE_REPLICA':
            case 'OFFSET_SURFACE':
                seen ??= new Set()
                if (seen.has(surface)) {
                    return false
                }
                seen.add(surface)
                return CircleConstruction.hasUnconstructibleFaceSupport(surface.linkedArgs?.[1], scale, seen)
            default:
                return surface.type === 'complex_entity' && CircleConstruction.#hasUnusableWeight(surface)
        }
    }

    /**
     * Rejects a zero extrusion vector or a straight line swept parallel to itself.
     * Neither case spans a two-dimensional surface.
     * @param {object} surface Linked SURFACE_OF_LINEAR_EXTRUSION.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {boolean} Whether the axis prevents the surface.
     */
    static #hasUnusableExtrusionAxis(surface, scale) {
        const vector = surface.linkedArgs?.[2]
        const ratios = vector?.linkedArgs?.[1]?.linkedArgs?.[1]
        const magnitude = vector?.linkedArgs?.[2]
        if (typeof magnitude !== 'number' || !Array.isArray(ratios) || ratios.length !== 3) {
            return false
        }
        const axis = resolveTransferredLineDirection({ stepDirection: ratios, vectorMagnitude: magnitude }, scale)
        if (!axis) {
            return true
        }
        // Only an untrimmed LINE enters the parallelism test. A trimmed line retains its own curve type.
        const line = CircleConstruction.#curve3d(surface.linkedArgs[1])
        const direction = line?.name === 'LINE' ? resolveTransferredLineDirection(AnalyticGeometry.describeCurve(line), scale) : null
        if (!direction) {
            return false
        }
        // For unit directions, arcsine of the cross-product magnitude measures deviation from parallel or antiparallel in radians.
        const sine = Math.hypot(
            direction[1] * axis[2] - direction[2] * axis[1],
            direction[2] * axis[0] - direction[0] * axis[2],
            direction[0] * axis[1] - direction[1] * axis[0]
        )
        return Math.asin(Math.min(sine, 1)) <= 1e-12
    }

    /**
     * Rejects rational weights at or below the smallest positive normal binary64 number.
     * @param {object} surface Linked complex surface instance.
     * @returns {boolean} Whether a rational weight prevents the surface.
     */
    static #hasUnusableWeight(surface) {
        const rows = surface.linkedArgs?.find((part) => part?.name === 'RATIONAL_B_SPLINE_SURFACE')?.linkedArgs?.[0]
        return (
            Array.isArray(rows) &&
            rows.some((row) => Array.isArray(row) && row.some((weight) => typeof weight === 'number' && weight <= 2.2250738585072014e-308))
        )
    }

    /**
     * Checks whether a geometry error prevents transfer of a complete STEP representation item.
     * The preliminary edge-loop scan tolerates failures while constructing 3D curves.
     * A failure repeated during ordered edge construction invalidates the item.
     * @param {object} item Linked STEP representation item, possibly an oriented face.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number} planeAngleUnitScale Factor from the representation's angular unit to radians.
     * @returns {boolean} Whether the item must be skipped because one of its components cannot be constructed.
     */
    static hasShapeItemConstructionFailure(item, scale, planeAngleUnitScale) {
        const args = item?.linkedArgs ?? []
        switch (item?.name) {
            case 'FACETED_BREP':
                // A faceted boundary representation needs a closed outer shell.
                return (
                    !['CLOSED_SHELL', 'ORIENTED_CLOSED_SHELL'].includes(args[1]?.name) ||
                    CircleConstruction.#hasShellConstructionFailure(args[1], scale, planeAngleUnitScale)
                )
            case 'MANIFOLD_SOLID_BREP':
                return CircleConstruction.#hasShellConstructionFailure(args[1], scale, planeAngleUnitScale)
            case 'BREP_WITH_VOIDS':
                return CircleConstruction.#hasShellConstructionFailure(args[1], scale, planeAngleUnitScale) ||
                    (args[2] ?? []).some((shell) => shell?.name === 'ORIENTED_CLOSED_SHELL' && CircleConstruction.#hasShellConstructionFailure(shell, scale, planeAngleUnitScale))
            case 'SHELL_BASED_SURFACE_MODEL':
                return (args[1] ?? []).some((shell) => CircleConstruction.#hasShellConstructionFailure(shell, scale, planeAngleUnitScale))
            case 'FACE_BASED_SURFACE_MODEL':
                return (args[1] ?? []).some((shell) => CircleConstruction.#hasShellConstructionFailure(shell, scale, planeAngleUnitScale, true))
            case 'EDGE_BASED_WIREFRAME_MODEL':
                return (args[1] ?? []).some((set) => set?.name === 'CONNECTED_EDGE_SET' &&
                    (set.linkedArgs?.[1] ?? []).some((edge) => CircleConstruction.#hasEdgeConstructionFailure(edge, scale)))
            case 'ADVANCED_FACE':
            case 'FACE_SURFACE':
                return CircleConstruction.#hasFaceConstructionFailure(item, scale, planeAngleUnitScale)
            case 'ORIENTED_FACE': {
                const oriented = item.expandedOrientedFace
                return oriented != null && CircleConstruction.#hasFaceConstructionFailure(oriented.element, scale, planeAngleUnitScale)
            }
            default:
                return false
        }
    }

    /**
     * Checks that a spatial placement supplies a Cartesian origin.
     * @param {object|null} placement Linked STEP placement.
     * @returns {boolean} Whether the origin of the 3D placement has at least three coordinates.
     */
    static #has3dPlacement(placement) {
        const center = placement?.linkedArgs?.[1]
        return placement?.name === 'AXIS2_PLACEMENT_3D' && center?.name === 'CARTESIAN_POINT' &&
            Array.isArray(center.linkedArgs?.[1]) && center.linkedArgs[1].length >= 3
    }

    /**
     * Unwraps oriented shells and checks the faces admitted by the enclosing STEP model.
     * @param {object|null} shell Linked open or closed shell, oriented shell or face set.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number} planeAngleUnitScale Conversion factor from source angles to radians.
     * @param {boolean} [acceptsFaceSet=false] Allow a CONNECTED_FACE_SET in a face-based surface model.
     * @returns {boolean} Whether a contained face causes the shell transfer to fail.
     */
    static #hasShellConstructionFailure(shell, scale, planeAngleUnitScale, acceptsFaceSet = false) {
        let seen
        while (shell?.name === 'ORIENTED_CLOSED_SHELL' || shell?.name === 'ORIENTED_OPEN_SHELL') {
            seen ??= new Set()
            if (seen.has(shell)) {
                return false
            }
            seen.add(shell)
            shell = shell.linkedArgs?.[2]
        }
        if (shell?.name !== 'OPEN_SHELL' && shell?.name !== 'CLOSED_SHELL' && !(acceptsFaceSet && shell?.name === 'CONNECTED_FACE_SET')) {
            return false
        }
        return (shell?.linkedArgs?.[1] ?? []).some((face) => {
            const element = face?.name === 'ORIENTED_FACE' ? face.expandedOrientedFace?.element : face
            return (element?.name === 'ADVANCED_FACE' || element?.name === 'FACE_SURFACE') &&
                CircleConstruction.#hasFaceConstructionFailure(element, scale, planeAngleUnitScale)
        })
    }

    /**
     * Unwraps an ORIENTED_EDGE before checking its EDGE_CURVE geometry and endpoints.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `name`, `linkedArgs`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {boolean} Whether construction fails for the curve or leaves a usable curve without both vertices.
     */
    static #hasEdgeConstructionFailure(edge, scale) {
        if (edge?.name === 'ORIENTED_EDGE') {
            edge = edge.linkedArgs?.[3]
        }
        if (edge?.name !== 'EDGE_CURVE') {
            return false
        }
        const error = CircleConstruction.curveConstructionError(edge.linkedArgs?.[3], scale)
        return (
            error === 'failure' ||
            (error === null &&
                CircleConstruction.hasUntransferredVertex(edge) &&
                CircleConstruction.#isCurveTransferred(edge.linkedArgs?.[3], scale))
        )
    }

    /**
     * Checks that both endpoints of an EDGE_CURVE have a VERTEX_POINT backed by point geometry.
     * A missing endpoint leaves no position for constructing the edge on its supporting curve.
     * @param {object} edge Linked EDGE_CURVE.
     * @returns {boolean} Whether one of the two vertices is missing.
     */
    static hasUntransferredVertex(edge) {
        return (
            !CircleConstruction.#isVertexTransferred(edge.linkedArgs?.[1]) || !CircleConstruction.#isVertexTransferred(edge.linkedArgs?.[2])
        )
    }

    /**
     * Tests for a point-valued vertex without requiring an explicit Cartesian coordinate list.
     * @param {object|null} vertex Linked edge end.
     * @returns {boolean} Whether a vertex results.
     */
    static #isVertexTransferred(vertex) {
        const point = vertex?.name === 'VERTEX_POINT' ? vertex.linkedArgs?.[1] : null
        return ['CARTESIAN_POINT', 'POINT_ON_CURVE', 'POINT_ON_SURFACE', 'POINT_REPLICA', 'DEGENERATE_PCURVE'].includes(point?.name)
    }

    /**
     * Checks whether the curve supplies usable 3D geometry, including a valid direction for a line.
     * @param {object|null} curve STEP edge geometry without a construction error.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {boolean} Whether the 3D curve exists.
     */
    static #isCurveTransferred(curve, scale) {
        const descriptor = AnalyticGeometry.describeCurve(CircleConstruction.#curve3d(curve))
        return Boolean(descriptor) && (descriptor.type !== 'line' || isStepLineTransferValid(descriptor, scale))
    }

    /**
     * Follows SURFACE_CURVE, INTERSECTION_CURVE and SEAM_CURVE links to their three-dimensional basis.
     * @param {object|null} curve Linked STEP curve.
     * @returns {object|null} First curve of another kind.
     */
    static #curve3d(curve) {
        const seen = new Set()
        while (['SURFACE_CURVE', 'INTERSECTION_CURVE', 'SEAM_CURVE'].includes(curve?.name) && !seen.has(curve)) {
            seen.add(curve)
            curve = curve.linkedArgs?.[1]
        }
        return curve ?? null
    }

    /**
     * The preliminary edge-loop scan compares both vertices as soon as the curve end is present,
     * even if the 3D support is missing. Use the curve orientation to identify the start.
     * @param {object} edge Linked EDGE_CURVE of an edge loop.
     * @returns {boolean} Whether that pass reads a missing vertex at the curve's start.
     */
    static #readsMissingCurveStart(edge) {
        const sameSense = edge.linkedArgs?.[4] === '.T.' || edge.linkedArgs?.[4] === true
        const [start, end] = sameSense ? [edge.linkedArgs?.[1], edge.linkedArgs?.[2]] : [edge.linkedArgs?.[2], edge.linkedArgs?.[1]]
        return !CircleConstruction.#isVertexTransferred(start) && CircleConstruction.#isVertexTransferred(end)
    }

    /**
     * Tests only translated EDGE_LOOP occurrences on a successfully constructed support.
     * @param {object} face Transferred face or face occurrence being processed with `linkedArgs`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number} planeAngleUnitScale Conversion factor from source angles to radians.
     * @returns {boolean} Whether an edge error on a usable support prevents face construction.
     */
    static #hasFaceConstructionFailure(face, scale, planeAngleUnitScale) {
        const surface = face.linkedArgs?.[2]
        const bounds = face.linkedArgs?.[1]
        if (!Array.isArray(bounds)) {
            return false
        }
        for (const bound of bounds) {
            if (bound?.name !== 'FACE_BOUND' && bound?.name !== 'FACE_OUTER_BOUND') {
                continue
            }
            const loop = bound.linkedArgs?.[1]
            if (loop?.name !== 'EDGE_LOOP') {
                continue
            }
            for (const occurrence of loop.linkedArgs?.[1] ?? []) {
                if (occurrence?.name !== 'ORIENTED_EDGE') {
                    continue
                }
                let element = occurrence.linkedArgs?.[3]
                if (element?.name === 'ORIENTED_EDGE') {
                    element = element.linkedArgs?.[3]
                }
                if (
                    element?.name === 'EDGE_CURVE' &&
                    (CircleConstruction.#readsMissingCurveStart(element) || CircleConstruction.#hasEdgeConstructionFailure(element, scale))
                ) {
                    return !CircleConstruction.hasUnconstructibleFaceSupport(surface, scale) && Boolean(AnalyticGeometry.describeSurface(AnalyticGeometry.markSurfaceForFaceTransfer(surface, scale, planeAngleUnitScale)))
                }
            }
        }
        return false
    }
}
