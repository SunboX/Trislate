import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineRevolution, evaluateBsplineExtrusionAdaptorPoint } from '../../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { evaluateBsplineRegularNormal } from '../../../../brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { regularNormalFromSurfaceTangents } from '../../../../brep/surfaces/analytic/evaluation/surface-sample.mjs'
import { PackedMap } from '../polygons/packed-tables.mjs'
import { ElementDomain } from '../polygons/element-domain.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/** Evaluates B-spline control points and normals for tessellation refinement. */
export class ControlSurfaceEvaluation {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Local coordinates of a point on a placed B-spline face, consumed immediately by the placement transform.
     * @type {Float64Array}
     */
    static #placementScratch = new Float64Array(3)

    /**
     * Evaluates the surface position needed by deflection probes.
     * Triangle centers, link midpoints and minimum-distance probes do not
     * need a normal. Keep the same cached polynomial arithmetic and
     * placement order as the full evaluator.
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} uv Surface parameter.
     * @param {object|undefined} evaluationOptions Surface-evaluation options.
     * @param {number[][]|null} supportTransform Optional face location.
     * @returns {number[]} Independently owned surface position.
     */
    static evaluateControlPoint(surface, uv, evaluationOptions, supportTransform = null) {
        if (supportTransform && surface?.type === 'bspline_surface') {
            // The placed point is a new array computed from three coordinates, so the untransformed
            // point need not be materialized: writeCachedPoint runs the statements of evaluateCachedPoint and stores
            // its X, Y and Z in the scratch, which AffineTransform.point reads before anything else evaluates.
            const scratch = ControlSurfaceEvaluation.#placementScratch
            const length = CachedSurfaceEvaluation.writeCachedPoint(
                surface,
                uv,
                0,
                ControlSurfaceEvaluation.#UNCLAMPED_SURFACE_VALUE,
                scratch,
                0
            )
            if (length === 3) {
                return AffineTransform.point(scratch, supportTransform)
            }
            // No cached point, or a point of another length: the general path below evaluates it again, a pure
            // repetition that leaves the adaptor on the span it already selected.
        }
        let position
        if (surface?.type === 'bspline_surface') {
            position = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, ControlSurfaceEvaluation.#UNCLAMPED_SURFACE_VALUE)
        } else if (surface?.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve') {
            position = evaluateBsplineExtrusionAdaptorPoint(surface, uv)
        } else if (surface?.type === 'surface_of_revolution' && surface.basisCurve?.type === 'bspline_curve') {
            position = BsplineRevolution.evaluateParametricPosition(surface, uv)
        }
        if (position == null && StepMeshingScope.surfacePolynomialState(surface) && surface.type === 'linear_extrusion') {
            // Surface point evaluation on an extrusion needs only the basis point
            // translated along V. splitLinks requests the tangent separately at its endpoints.
            const basisPoint = CurveGeometry.evaluatePoint(surface.basisCurve, uv[0])
            position = Vector3.add(basisPoint, Vector3.scale(surface.extrusionVector, uv[1]))
        }
        position ??= AnalyticGeometry.evaluateSurface(surface, uv, evaluationOptions).position
        return supportTransform ? AffineTransform.point(position, supportTransform) : position
    }

    /**
     * Resolves only the normal consumed by angular link checks.
     * Meshing compares normals when surface normal estimation reports a regular point on
     * the raw support. Swept B-spline supports obtain first derivative from their basis curve.
     * @param {object} surface Analytic support.
     * @param {number[]} uv Stored surface parameter.
     * @param {object|undefined} evaluationOptions Surface-evaluation options.
     * @returns {number[]|null} Regular normal, or null when the solver skips the check.
     */
    static evaluateControlNormal(surface, uv, evaluationOptions) {
        if (surface?.type === 'bspline_surface') {
            return evaluateBsplineRegularNormal(surface, uv, evaluationOptions?.workingUnitScale)
        }
        if (surface?.type === 'surface_of_revolution' && surface.basisCurve?.type === 'bspline_curve') {
            return BsplineRevolution.evaluateRegularNormal(surface, uv)
        }
        if (surface?.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve') {
            // First-order extrusion evaluation asks the raw basis curve for its tangent.
            const [, tangent] = BsplineCurve.evaluateFirstDerivative(surface.basisCurve, uv[0])
            return regularNormalFromSurfaceTangents(tangent, surface.extrusionVector)
        }
        return AnalyticGeometry.evaluateSurface(surface, uv, evaluationOptions).normal
    }
}

/**
 * Orders the deflection-control candidate walk: which stored triangle comes next, which node of a
 * triangle starts its link walk, and the constrained-link keys both decisions test.
 *
 * Mesh refinement visits the active triangles and reads each element's
 * nodes and links in their stored order. These helpers reproduce that order for flat triangle views.
 */
export class CandidateTriangleWalk {
    /**
     * Resolves an explicitly requested triangle traversal for a control or diagnostic mesh.
     * Refinement visits the active triangles in packed-map order. The normal face
     * path already exports triangles in this order. A separate flat view can use its stored
     * element IDs to recover the order of the same live graph without altering either input.
     * @param {object} triangulation Stored indices and optional live replay graph.
     * @param {number} boundaryCount Number of boundary vertices.
     * @param {'boundary_first'|'ordered_replay'|null} mode Explicit traversal mode.
     * @returns {number[]} Offsets into the supplied triangle array.
     * @internal
     */
    static offsets(triangulation, boundaryCount, mode) {
        const indices = triangulation?.indices ?? []
        const offsets = CandidateTriangleWalk.#sequentialOffsets(indices.length)
        if (offsets.length < 2) {
            return offsets
        }

        const orders = triangulation?.triangleOrders
        if (mode === 'ordered_replay') {
            const domain = triangulation?.replayState?.triangles
            if (
                !(domain instanceof PackedMap || domain instanceof ElementDomain) ||
                !Array.isArray(orders) ||
                orders.length !== offsets.length
            ) {
                return offsets
            }
            const offsetsById = new Map()
            for (const offset of offsets) {
                const id = orders[offset / 3]
                if (!domain.has(id) || offsetsById.has(id)) {
                    return offsets
                }
                offsetsById.set(id, offset)
            }
            const ordered = []
            /**
             * Appends the stored offset of one element visited in traversal order.
             * @param {number} id Live element ID.
             * @returns {void}
             */
            const appendOffset = (id) => {
                const offset = offsetsById.get(id)
                if (offset !== undefined) {
                    ordered.push(offset)
                }
            }
            if (domain instanceof ElementDomain) {
                // The same traversal order, without handing out element records.
                domain.forEachId(appendOffset)
            } else {
                domain.forEachInBucketOrder((triangle, id) => appendOffset(id))
            }
            return ordered
        }

        if (mode !== 'boundary_first' || boundaryCount <= 0) {
            return offsets
        }
        const triangleKeys = offsets.map((offset) => {
            const inserted = indices.slice(offset, offset + 3).filter((node) => node >= boundaryCount)
            return { count: inserted.length, newest: inserted.length ? LongLists.maximum(inserted) : -1 }
        })
        const storedOrders = Array.isArray(orders) && orders.length === offsets.length ? orders : null
        return offsets.sort((left, right) => {
            const a = left / 3
            const b = right / 3
            return (
                triangleKeys[a].count - triangleKeys[b].count ||
                triangleKeys[a].newest - triangleKeys[b].newest ||
                (storedOrders?.[a] ?? Number.POSITIVE_INFINITY) - (storedOrders?.[b] ?? Number.POSITIVE_INFINITY) ||
                left - right
            )
        })
    }

    /**
     * Builds one sequential triangle-offset list for a flat triangle index buffer.
     *
     * @param {number} indexCount Flat triangle index count.
     * @returns {number[]} Sequential triangle offsets.
     * @private
     */
    static #sequentialOffsets(indexCount) {
        const triangleOffsets = []
        for (let index = 0; index < indexCount; index += 3) {
            triangleOffsets.push(index)
        }
        return triangleOffsets
    }

    /**
     * Builds the set of boundary edge keys for one polygon with stable boundary-first indexing.
     *
     * @param {number} boundaryVertexCount Number of boundary vertices.
     * @param {number[][]|null} [constraintEdges=null] Explicit boundary links.
     * @returns {Set<string>} Boundary edge keys.
     * @internal
     */
    static boundaryEdgeKeys(boundaryVertexCount, constraintEdges = null) {
        const edgeKeys = new Set()
        if (Array.isArray(constraintEdges) && constraintEdges.length > 0) {
            for (const edge of constraintEdges) {
                if (!Array.isArray(edge) || edge.length < 2) {
                    continue
                }
                const firstIndex = Number(edge[0])
                const secondIndex = Number(edge[1])
                if (
                    !Number.isInteger(firstIndex) ||
                    !Number.isInteger(secondIndex) ||
                    firstIndex < 0 ||
                    secondIndex < 0 ||
                    firstIndex >= boundaryVertexCount ||
                    secondIndex >= boundaryVertexCount ||
                    firstIndex === secondIndex
                ) {
                    continue
                }

                edgeKeys.add(CandidateTriangleWalk.edgeKey(firstIndex, secondIndex))
            }
            if (edgeKeys.size > 0) {
                return edgeKeys
            }
        }

        for (let index = 0; index < boundaryVertexCount; index += 1) {
            edgeKeys.add(CandidateTriangleWalk.edgeKey(index, (index + 1) % boundaryVertexCount))
        }
        return edgeKeys
    }

    /**
     * Builds one stable undirected edge key.
     *
     * @param {number} firstIndex First vertex index.
     * @param {number} secondIndex Second vertex index.
     * @returns {string} Stable edge key.
     * @internal
     */
    static edgeKey(firstIndex, secondIndex) {
        return firstIndex < secondIndex ? `${firstIndex}:${secondIndex}` : `${secondIndex}:${firstIndex}`
    }

    /**
     * Rotates one triangle into the live-element node walk used for control candidates.
     *
     * The solver creates new Delaunay elements around the free vertex that triggered the split, so the
     * deflection-control pass sees that inserted node before the two existing edge nodes. Replaying
     * that cyclic order keeps link-midpoint candidates aligned without changing the triangle geometry.
     *
     * @param {number[]} triangle Triangle vertex indices.
     * @param {number} boundaryVertexCount Number of non-free frontier vertices at the start of the pool.
     * @param {'inserted_first'|undefined} mode Candidate triangle vertex ordering mode.
     * @param {Set<string>} boundaryEdgeKeys Constrained boundary-link keys.
     * @param {number[][]} positions Triangulation UV positions.
     * @returns {number[]} Triangle indices in control-candidate visit order.
     * @internal
     */
    static rotate(triangle, boundaryVertexCount, mode, boundaryEdgeKeys = new Set(), positions = []) {
        if (mode !== 'inserted_first') {
            return triangle
        }

        let insertedOffset = -1
        for (let offset = 0; offset < triangle.length; offset += 1) {
            if (triangle[offset] < boundaryVertexCount) {
                continue
            }
            if (insertedOffset === -1 || triangle[offset] > triangle[insertedOffset]) {
                insertedOffset = offset
            }
        }
        if (insertedOffset <= 0) {
            return CandidateTriangleWalk.#rotateSingleBoundaryLink(triangle, boundaryEdgeKeys, positions)
        }

        const insertedFirstTriangle = [...triangle.slice(insertedOffset), ...triangle.slice(0, insertedOffset)]
        return (
            CandidateTriangleWalk.#rotateRectangularSingleBoundaryLink(insertedFirstTriangle, boundaryEdgeKeys, positions) ??
            insertedFirstTriangle
        )
    }

    /**
     * Rotates rectangular boundary fan triangles without applying the distance fallback.
     *
     * Triangles that already arrive with their newest free vertex first still need the side-local
     * boundary orientation for the two constrained-side vertices. The generic distance fallback is only
     * used when the raw live-mesh order did not already expose the inserted vertex first.
     *
     * @param {number[]} triangle Triangle vertex indices.
     * @param {Set<string>} boundaryEdgeKeys Constrained boundary-link keys.
     * @param {number[][]} positions Triangulation UV positions.
     * @returns {number[]|null} Rotated triangle indices, or `null` when no rectangular side rule applies.
     * @private
     */
    static #rotateRectangularSingleBoundaryLink(triangle, boundaryEdgeKeys, positions) {
        const constrainedEdgeOffsets = []
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            if (boundaryEdgeKeys.has(CandidateTriangleWalk.edgeKey(triangle[edgeIndex], triangle[(edgeIndex + 1) % 3]))) {
                constrainedEdgeOffsets.push(edgeIndex)
            }
        }

        if (constrainedEdgeOffsets.length !== 1) {
            return null
        }

        const constrainedOffset = constrainedEdgeOffsets[0]
        return CandidateTriangleWalk.#rotateRectangularBoundarySide(
            triangle[(constrainedOffset + 2) % 3],
            triangle[constrainedOffset],
            triangle[(constrainedOffset + 1) % 3],
            positions
        )
    }

    /**
     * Rotates frontier triangles so the solver visits the lone constrained link as the middle edge.
     *
     * The deflection-control walk uses the triangle edge order retained by the live mesh. For
     * one-frontier-link triangles, that order reaches the two free links before and after the frontier
     * link, which affects the ordered candidate budget when both free links are valid candidates.
     *
     * @param {number[]} triangle Triangle vertex indices.
     * @param {Set<string>} boundaryEdgeKeys Constrained boundary-link keys.
     * @param {number[][]} positions Triangulation UV positions.
     * @returns {number[]} Rotated triangle indices.
     * @private
     */
    static #rotateSingleBoundaryLink(triangle, boundaryEdgeKeys, positions) {
        const constrainedEdgeOffsets = []
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            if (boundaryEdgeKeys.has(CandidateTriangleWalk.edgeKey(triangle[edgeIndex], triangle[(edgeIndex + 1) % 3]))) {
                constrainedEdgeOffsets.push(edgeIndex)
            }
        }

        if (constrainedEdgeOffsets.length !== 1) {
            return triangle
        }

        const constrainedOffset = constrainedEdgeOffsets[0]
        const firstConstrainedIndex = triangle[constrainedOffset]
        const secondConstrainedIndex = triangle[(constrainedOffset + 1) % 3]
        const freeIndex = triangle[(constrainedOffset + 2) % 3]
        const sideOrientedTriangle = CandidateTriangleWalk.#rotateRectangularBoundarySide(
            freeIndex,
            firstConstrainedIndex,
            secondConstrainedIndex,
            positions
        )
        if (sideOrientedTriangle) {
            return sideOrientedTriangle
        }

        const firstDistance = CandidateTriangleWalk.#squaredUvDistance(positions?.[freeIndex], positions?.[firstConstrainedIndex])
        const secondDistance = CandidateTriangleWalk.#squaredUvDistance(positions?.[freeIndex], positions?.[secondConstrainedIndex])
        if (!Number.isFinite(firstDistance) || !Number.isFinite(secondDistance)) {
            return triangle
        }

        return firstDistance > secondDistance
            ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
            : [firstConstrainedIndex, secondConstrainedIndex, freeIndex]
    }

    /**
     * Rotates a triangle with one frontier link according to the rectangular side orientation.
     *
     * Rectangular frontiers seed bottom links in increasing U, top links in decreasing U, left
     * links in decreasing V, and right links in increasing V. Preserving that side-local orientation
     * keeps deflection-control link midpoint candidates in the same order on high-aspect B-spline
     * boundary fans.
     *
     * @param {number} freeIndex Free vertex index.
     * @param {number} firstConstrainedIndex First constrained edge vertex.
     * @param {number} secondConstrainedIndex Second constrained edge vertex.
     * @param {number[][]} positions Triangulation UV positions.
     * @returns {number[]|null} Rotated triangle or `null` when the constrained edge is not a bbox side.
     * @private
     */
    static #rotateRectangularBoundarySide(freeIndex, firstConstrainedIndex, secondConstrainedIndex, positions) {
        const first = positions?.[firstConstrainedIndex]
        const second = positions?.[secondConstrainedIndex]
        if (!Array.isArray(first) || !Array.isArray(second) || !Array.isArray(positions) || positions.length < 3) {
            return null
        }

        const uValues = positions.map((uv) => uv?.[0]).filter(Number.isFinite)
        const vValues = positions.map((uv) => uv?.[1]).filter(Number.isFinite)
        if (uValues.length < 3 || vValues.length < 3) {
            return null
        }

        const uMin = LongLists.minimum(uValues)
        const uMax = LongLists.maximum(uValues)
        const vMin = LongLists.minimum(vValues)
        const vMax = LongLists.maximum(vValues)
        const tolerance = Math.max(1e-7, (Math.abs(uMax - uMin) + Math.abs(vMax - vMin)) * 1e-8)
        if (Math.abs(first[1] - vMin) <= tolerance && Math.abs(second[1] - vMin) <= tolerance) {
            return first[0] <= second[0]
                ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
                : [freeIndex, secondConstrainedIndex, firstConstrainedIndex]
        }
        if (Math.abs(first[1] - vMax) <= tolerance && Math.abs(second[1] - vMax) <= tolerance) {
            return first[0] >= second[0]
                ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
                : [freeIndex, secondConstrainedIndex, firstConstrainedIndex]
        }
        if (Math.abs(first[0] - uMin) <= tolerance && Math.abs(second[0] - uMin) <= tolerance) {
            return first[1] >= second[1]
                ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
                : [freeIndex, secondConstrainedIndex, firstConstrainedIndex]
        }
        if (Math.abs(first[0] - uMax) <= tolerance && Math.abs(second[0] - uMax) <= tolerance) {
            return first[1] <= second[1]
                ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
                : [freeIndex, secondConstrainedIndex, firstConstrainedIndex]
        }

        return null
    }

    /**
     * Computes one squared UV distance.
     *
     * @param {number[]|null|undefined} first First UV.
     * @param {number[]|null|undefined} second Second UV.
     * @returns {number} Squared UV distance.
     * @private
     */
    static #squaredUvDistance(first, second) {
        if (!Array.isArray(first) || !Array.isArray(second)) {
            return Number.NaN
        }

        return (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2
    }
}

/**
 * Computes triangle degeneracy gates and its unit normal using scalar scratch.
 * Triangle geometry calculation keeps three
 * 3D vector values on the stack. Preserve the same subtractions, products, summation
 * order, working-unit thresholds and final divisions without temporary JS arrays.
 * @param {object} first First registered point and stored UV.
 * @param {object} second Second registered point and stored UV.
 * @param {object} third Third registered point and stored UV.
 * @param {number} workingScale Length units per document unit.
 * @param {boolean} workingPositions Whether the nodes already contain working coordinates.
 * @param {Float64Array|number[]|null} [out=null] Destination for the three normal components. A caller that reads the
 * normal before its next call passes reusable storage; without it a new array is returned.
 * @returns {Float64Array|number[]|null} Unit normal (`out` when supplied) or null for a degenerate triangle, which leaves `out` unchanged.
 */
export function computeControlTriangleNormal(first, second, third, workingScale, workingPositions = false, out = null) {
    const a = workingPositions ? first.workingPosition : first.position
    const b = workingPositions ? second.workingPosition : second.position
    const c = workingPositions ? third.workingPosition : third.position
    const ax = b[0] - a[0]
    const ay = b[1] - a[1]
    const az = b[2] - a[2]
    const bx = c[0] - b[0]
    const by = c[1] - b[1]
    const bz = c[2] - b[2]
    const cx = a[0] - c[0]
    const cy = a[1] - c[1]
    const cz = a[2] - c[2]
    if (
        (ax * ax + ay * ay + az * az) * workingScale * workingScale < 1e-12 ||
        (bx * bx + by * by + bz * bz) * workingScale * workingScale < 1e-12 ||
        (cx * cx + cy * cy + cz * cz) * workingScale * workingScale < 1e-12
    ) {
        return null
    }
    const au = second.uv[0] - first.uv[0]
    const av = second.uv[1] - first.uv[1]
    const bu = third.uv[0] - second.uv[0]
    const bv = third.uv[1] - second.uv[1]
    if (Math.abs(au * bv - av * bu) <= 1e-9) {
        return null
    }
    const nx = ay * bz - az * by
    const ny = az * bx - ax * bz
    const nz = ax * by - ay * bx
    const square = nx * nx + ny * ny + nz * nz
    if (square <= 2.2250738585072014e-308) {
        return null
    }
    const length = Math.sqrt(square)
    if (out) {
        // Float64Array and array slots hold the same binary64 quotients.
        out[0] = nx / length
        out[1] = ny / length
        out[2] = nz / length
        return out
    }
    return [nx / length, ny / length, nz / length]
}

/**
 * Computes squared point-to-line distance with the original scalar operation order.
 * @param {number[]} point Probe point.
 * @param {number[]} first Chord start.
 * @param {number[]} last Chord end.
 * @returns {number} Squared distance to the supporting line, or to its degenerate endpoint.
 */
export function squareControlChordDeflection(point, first, last) {
    let dx = last[0] - first[0]
    let dy = last[1] - first[1]
    let dz = last[2] - first[2]
    const square = dx * dx + dy * dy + dz * dz
    const px = point[0] - first[0]
    const py = point[1] - first[1]
    const pz = point[2] - first[2]
    if (square <= 1e-7 * 1e-7) {
        return px * px + py * py + pz * pz
    }
    const length = Math.sqrt(square)
    dx /= length
    dy /= length
    dz /= length
    const x = py * dz - pz * dy
    const y = pz * dx - px * dz
    const z = px * dy - py * dx
    return x * x + y * y + z * z
}

/**
 * Computes `normal. (point - origin)`, the signed plane offset of the triangle-center test.
 * The three subtractions, the three products and the left-to-right sum equal
 * Vector3.dot(normal, Vector3.subtract(point, origin)); only the temporary difference vector is gone.
 * @param {number[]} normal Unit triangle normal.
 * @param {number[]} point Probe position.
 * @param {number[]} origin Position of the first triangle node, in the same frame as the probe.
 * @returns {number} Signed offset of the probe from the triangle plane.
 */
export function controlPlaneOffset(normal, point, origin) {
    return normal[0] * (point[0] - origin[0]) + normal[1] * (point[1] - origin[1]) + normal[2] * (point[2] - origin[2])
}

/**
 * Validates a coordinate copy retained with a cached control-node evaluation against the node's current coordinates.
 * Equals `stored.every((value, axis) => Object.is(value, current[axis]))` without a callback: only indices the
 * copy owns are compared, NaN matches NaN and -0 differs from +0. Neither array is modified or retained.
 * @param {number[]} stored Coordinates retained with a cached node evaluation.
 * @param {number[]} current Coordinates of the node in this pass.
 * @returns {boolean} Whether every stored component is identical to the current one.
 */
export function sameStoredComponents(stored, current) {
    for (let axis = 0; axis < stored.length; axis += 1) {
        if (axis in stored && !Object.is(stored[axis], current[axis])) {
            return false
        }
    }
    return true
}

/**
 * Classifies control candidates and range-splitter nodes against the classifier loops of one face.
 *
 * Each loop answers `PlanarGeometry.classifyPointAgainstPolygon2DCode` exactly: zero outside, one strictly
 * inside, two on an edge. The default refinement domain combines those codes as `pointInsidePolygon` and
 * `pointOnPolygonBoundary2D` did for the outer loop and every inner loop. Both predicates scan the same
 * directed edges (previous node to current node, closing edge included) with the same `pointOnSegment2D`
 * test, so "on the boundary" is exactly the code two.
 */
export class DomainLoopClassifier {
    /** @type {PolygonLoopIndex} Index of the outer classifier loop. */
    #outer
    /** @type {PolygonLoopIndex[]} Indices of the inner classifier loops, in the given order. */
    #inner

    /**
     * Indexes the outer loop and the inner loops. The loops are read once here and must not change afterwards.
     * @param {number[][]} outerUvs Ordered outer classifier loop.
     * @param {number[][][]} innerLoops Ordered inner classifier loops.
     */
    constructor(outerUvs, innerLoops) {
        this.#outer = new PolygonLoopIndex(outerUvs)
        this.#inner = innerLoops.map((loop) => new PolygonLoopIndex(loop))
    }

    /**
     * Equals `pointInsidePolygon(uv, outer) && !inner.some((loop) => pointInsidePolygon(uv, loop) || pointOnPolygonBoundary2D(uv, loop))`.
     * @param {number[]} uv Candidate UV.
     * @returns {boolean} Whether the candidate lies inside or on the outer loop and outside every inner loop and its edges.
     */
    containsUv(uv) {
        if (this.#outer.code(uv) === 0) {
            return false
        }
        for (const loop of this.#inner) {
            if (loop.code(uv) !== 0) {
                return false
            }
        }
        return true
    }

    /**
     * Equals `pointInsidePolygon(uv, outer) && !pointOnPolygonBoundary2D(uv, outer)` combined with the same inner-loop
     * condition as `containsUv`: a node on an edge of the outer loop belongs to the frontier, not to the interior.
     * @param {number[]} uv Candidate UV.
     * @returns {boolean} Whether the candidate lies strictly inside the outer loop and outside every inner loop and its edges.
     */
    strictlyContainsUv(uv) {
        if (this.#outer.code(uv) !== 1) {
            return false
        }
        for (const loop of this.#inner) {
            if (loop.code(uv) !== 0) {
                return false
            }
        }
        return true
    }

    /**
     * Equals `pointOnPolygonBoundary2D(uv, outer) || inner.some((loop) => pointOnPolygonBoundary2D(uv, loop))`.
     * @param {number[]} uv Candidate UV.
     * @returns {boolean} Whether the candidate lies on an edge of any loop.
     */
    boundaryContainsUv(uv) {
        if (this.#outer.code(uv) === 2) {
            return true
        }
        for (const loop of this.#inner) {
            if (loop.code(uv) === 2) {
                return true
            }
        }
        return false
    }
}

/**
 * Point-in-polygon classification of one loop with a horizontal slab index over its edges.
 *
 * Edge k runs from node k - 1 (cyclically) to node k, as in `classifyPointAgainstPolygon2DCode`. A query can
 * only touch edge k when `lo <= y <= hi`, where `lo = min(y) - 1e-9` and `hi = max(y) + 1e-9` are the y bounds of
 * `pointOnSegment2D`, computed with the same binary64 operations: the on-edge test checks those bounds, and the
 * crossing test needs one end above `y` and the other at or below it, which implies them. Each edge is listed in
 * every slab from `slab(lo)` to `slab(hi)`. The slab function is monotone (a subtraction, a multiplication by a
 * positive constant, floor and clamping), so `lo <= y <= hi` places the query's slab inside that range. The query
 * then evaluates exactly the original per-edge tests on its slab's edges: the result is two when any edge holds
 * the point, otherwise the parity of the crossings, neither of which depends on the edge order. A loop with a
 * non-finite bound keeps the complete scan.
 */
class PolygonLoopIndex {
    /** @type {number[][]} The loop itself, classified directly when its coordinates cannot be copied exactly. */
    #loop
    /** @type {Float64Array} Per edge: previous U, previous V, current U, current V, lo, hi. */
    #edges
    /** @type {number} Number of edges, equal to the number of loop nodes. */
    #edgeCount
    /** @type {boolean} Whether a coordinate is not a number, so the copy could change comparisons; the loop is then scanned as is. */
    #direct = false
    /** @type {Int32Array|null} Slab start offsets into #slabEdges, null for the complete scan. */
    #slabStarts = null
    /** @type {Int32Array} Edge indices of every slab, slab by slab in ascending edge order. */
    #slabEdges = new Int32Array(0)
    /** @type {number} Number of slabs; one slab lists every edge. */
    #slabCount = 1
    /** @type {number} Smallest edge lower bound, where slab zero starts. */
    #low = 0
    /** @type {number} Largest edge upper bound, where the last slab ends. */
    #high = 0
    /** @type {number} Slabs per unit of V, positive when there is more than one slab. */
    #scale = 0

    /**
     * Copies the loop coordinates and builds the slab index.
     * @param {number[][]} loop Ordered loop nodes; read once.
     */
    constructor(loop) {
        const count = loop.length
        this.#loop = loop
        this.#edgeCount = count
        this.#edges = new Float64Array(count * 6)
        let low = Infinity
        let high = -Infinity
        let finite = true
        for (let index = 0, previousIndex = count - 1; index < count; previousIndex = index, index += 1) {
            const current = loop[index]
            const previous = loop[previousIndex]
            if (!current || typeof current[0] !== 'number' || typeof current[1] !== 'number') {
                // A Float64Array would convert the value, while the original comparisons may not; a missing node
                // must throw where the original scan reaches it.
                this.#direct = true
                return
            }
            const offset = index * 6
            this.#edges[offset] = previous[0]
            this.#edges[offset + 1] = previous[1]
            this.#edges[offset + 2] = current[0]
            this.#edges[offset + 3] = current[1]
            // The y bounds of pointOnSegment2D(point, previous, current), with its operations.
            const lo = Math.min(previous[1], current[1]) - 1e-9
            const hi = Math.max(previous[1], current[1]) + 1e-9
            this.#edges[offset + 4] = lo
            this.#edges[offset + 5] = hi
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
                finite = false
            }
            low = Math.min(low, lo)
            high = Math.max(high, hi)
        }
        if (finite && count > 0) {
            this.#buildSlabs(low, high)
        }
    }

    /**
     * Lists every edge in each slab its y bounds overlap.
     * @param {number} low Smallest finite lower bound.
     * @param {number} high Largest finite upper bound.
     * @returns {void}
     */
    #buildSlabs(low, high) {
        const count = this.#edgeCount
        this.#low = low
        this.#high = high
        const span = high - low
        // Each edge occupies about (its extent / span) * slabCount + 1 slabs. Bounding the slab count by four edges
        // per unit of total relative extent keeps the index within about six entries per edge, also for loops
        // whose edges run back and forth across the whole height.
        let extent = 0
        for (let edge = 0; edge < count; edge += 1) {
            extent += (this.#edges[edge * 6 + 5] - this.#edges[edge * 6 + 4]) / span
        }
        // A zero or non-finite span (or a scale that overflows) collapses the index to one slab.
        this.#slabCount =
            span > 0 && Number.isFinite(span) && extent > 0 ? Math.max(1, Math.min(count, 4096, Math.floor((4 * count) / extent))) : 1
        this.#scale = this.#slabCount > 1 ? this.#slabCount / span : 0
        if (!Number.isFinite(this.#scale)) {
            this.#slabCount = 1
            this.#scale = 0
        }
        const starts = new Int32Array(this.#slabCount + 1)
        for (let edge = 0; edge < count; edge += 1) {
            const last = this.#slab(this.#edges[edge * 6 + 5])
            for (let slab = this.#slab(this.#edges[edge * 6 + 4]); slab <= last; slab += 1) {
                starts[slab + 1] += 1
            }
        }
        for (let slab = 0; slab < this.#slabCount; slab += 1) {
            starts[slab + 1] += starts[slab]
        }
        const fill = starts.slice(0, this.#slabCount)
        const slabEdges = new Int32Array(starts[this.#slabCount])
        for (let edge = 0; edge < count; edge += 1) {
            const last = this.#slab(this.#edges[edge * 6 + 5])
            for (let slab = this.#slab(this.#edges[edge * 6 + 4]); slab <= last; slab += 1) {
                slabEdges[fill[slab]++] = edge
            }
        }
        this.#slabStarts = starts
        this.#slabEdges = slabEdges
    }

    /**
     * Maps a y value inside [#low, #high] monotonically to a slab.
     * @param {number} y Finite y value.
     * @returns {number} Slab index in [0, #slabCount).
     */
    #slab(y) {
        if (this.#slabCount === 1) {
            return 0
        }
        const slab = Math.floor((y - this.#low) * this.#scale)
        return slab < 0 ? 0 : slab >= this.#slabCount ? this.#slabCount - 1 : slab
    }

    /**
     * Classifies a point like `PlanarGeometry.classifyPointAgainstPolygon2DCode(point, loop)`.
     * @param {number[]} point Query UV.
     * @returns {0|1|2} Zero outside, one strictly inside, two on an edge.
     */
    code(point) {
        if (this.#direct) {
            return PlanarGeometry.classifyPointAgainstPolygon2DCode(point, this.#loop)
        }
        if (this.#edgeCount === 0) {
            return 0
        }
        const starts = this.#slabStarts
        if (starts === null) {
            return this.#scan(point, null, 0, this.#edgeCount)
        }
        const y = point[1]
        // No edge can hold or cross a point outside every edge's y bounds; a NaN y fails every comparison too.
        if (!(y >= this.#low && y <= this.#high)) {
            return 0
        }
        const slab = this.#slab(y)
        return this.#scan(point, this.#slabEdges, starts[slab], starts[slab + 1])
    }

    /**
     * Evaluates the original on-edge and crossing tests for a run of edges.
     * @param {number[]} point Query UV.
     * @param {Int32Array|null} list Edge indices to visit, or null for edges `from` to `to` in loop order.
     * @param {number} from First position to visit.
     * @param {number} to Position after the last one to visit.
     * @returns {0|1|2} Two when an edge holds the point, otherwise one for an odd number of crossings and zero for an even one.
     */
    #scan(point, list, from, to) {
        const edges = this.#edges
        const x = point[0]
        const y = point[1]
        let inside = false
        for (let position = from; position < to; position += 1) {
            const offset = (list === null ? position : list[position]) * 6
            const previousU = edges[offset]
            const previousV = edges[offset + 1]
            const currentU = edges[offset + 2]
            const currentV = edges[offset + 3]
            // pointOnSegment2D(point, previous, current): signedTriangleArea2D(previous, current, point), then the bounds.
            const area = (currentU - previousU) * (y - previousV) - (currentV - previousV) * (x - previousU)
            if (
                !(Math.abs(area) > 1e-9) &&
                x >= Math.min(previousU, currentU) - 1e-9 &&
                x <= Math.max(previousU, currentU) + 1e-9 &&
                y >= edges[offset + 4] &&
                y <= edges[offset + 5]
            ) {
                return 2
            }
            if (currentV > y !== previousV > y && x <= ((previousU - currentU) * (y - currentV)) / (previousV - currentV) + currentU) {
                inside = !inside
            }
        }
        return inside ? 1 : 0
    }
}
