import { PlacementTransform, AffineTransform, cartesianOperatorPlacement } from '../../brep/placement/transforms.mjs'
import { BsplineFaceBounds, MeshingBounds } from '../sampler/geometry/bounds/bounds.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { StepPlacements } from '../../assembly/semantic-builder/placements.mjs'
import { CurveBounds } from '../sampler/geometry/bounds/curve-geometry-bounds.mjs'
import { CurveGeometry } from '../../brep/surfaces/analytic/vector-utils.mjs'
import { PlacementFrames } from '../../assembly/semantic-builder/shared-utils.mjs'
import { isDirectRenderableRepresentationItem } from '../../brep/topology/index.mjs'
import { resolveStepLineEdgeEndpoints } from '../../brep/transfer/edge-ranges.mjs'

/** Accumulates support and bounds for geometry in an occurrence placement. */
export class PlacedBounds {
    /**
     * Unions one meshing-scope box into another.
     *
     * @param {{min: number[], max: number[]}} target Aggregate box updated in place.
     * @param {{min: number[], max: number[]}} source Source box to merge.
     * @returns {void}
     * @internal
     */
    static accumulateMeshingScopeBox(target, source) {
        if (!Number.isFinite(source?.min?.[0])) {
            return
        }

        const wasVoid = !Number.isFinite(target.min?.[0])
        const zeroGap = source.computedZeroGap === true && (wasVoid || target.computedZeroGap === true)
        PlacedBounds.accumulateBoundsPoint(target, source.min)
        PlacedBounds.accumulateBoundsPoint(target, source.max)
        if (zeroGap) {
            target.computedZeroGap = true
        } else {
            delete target.computedZeroGap
        }
    }

    /**
     * Adds one point to an aggregate axis-aligned box.
     *
     * @param {{min: number[], max: number[]}} box Aggregate box.
     * @param {number[]} point Point to accumulate.
     * @returns {void}
     * @internal
     */
    static accumulateBoundsPoint(box, point) {
        for (let axis = 0; axis < 3; axis += 1) {
            box.min[axis] = Math.min(box.min[axis], point[axis])
            box.max[axis] = Math.max(box.max[axis], point[axis])
        }
    }

    /**
     * Adds B-spline support poles after applying the free-shape placement.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} face Face descriptor.
     * @param {object} surface Resolved surface descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @param {{computedPointProjectionCache?: Map<string, number[]>}} [options={}] Caller-owned exact point-projection cache.
     * @returns {void}
     * @internal
     */
    static accumulateFaceSupportPoints(box, face, surface, matrix, options = {}) {
        for (const point of BsplineFaceBounds.resolveFaceBoundingBoxSupportPoints(face, surface, options)) {
            PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(point, matrix))
        }
    }

    /**
     * Adds the curve extrema that bound a planar face.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} face Face descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @param {{workingLengthScale?: number}} [options={}] STEP transfer length factor.
     * @returns {void}
     * @internal
     */
    static accumulatePlanarFaceCurveSupportPoints(box, face, matrix, options = {}) {
        for (const bound of face?.bounds ?? []) {
            for (const edge of bound?.edges ?? []) {
                PlacedBounds.#accumulateCurveSupportPoints(box, edge, matrix, options)
            }
        }
    }

    /**
     * Resolves the curve-box parameter interval for a conic edge.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} conic Circle or ellipse descriptor.
     * @returns {{start: number, end: number}} Increasing parameter interval.
     * @internal
     */
    static resolveConicEdgeParameterRange(edge, conic) {
        const domain = CurveGeometry.domain(conic)
        if (!Array.isArray(edge?.start) || !Array.isArray(edge?.end)) {
            return { start: domain[0], end: domain[1] }
        }

        const closed = PlacementMath.pointsAlmostEqual(edge.start, edge.end)
        if (closed) {
            const start = PlacedBounds.#resolvePointConicParameter(conic, edge.start)
            return { start, end: start + Math.PI * 2 }
        }

        // Use the increasing basis-curve range regardless of the face's edge orientation.
        // Reverse the occurrence endpoints when the topological edge
        // runs against that basis curve; otherwise a short retained arc is mistaken for its long
        // periodic complement and inflates the placed free-shape box.
        const followsBasisCurve = edge?.curveMatchesEdgeOrientation !== false
        const basisStartPoint = followsBasisCurve ? edge.start : edge.end
        const basisEndPoint = followsBasisCurve ? edge.end : edge.start
        const start = PlacedBounds.#resolvePointConicParameter(conic, basisStartPoint)
        const explicitSweep = Number(edge?.trimmedSweep)
        const sweep = Number.isFinite(explicitSweep)
            ? followsBasisCurve
                ? explicitSweep
                : -explicitSweep
            : PlacementMath.normalizePositiveAngle(PlacedBounds.#resolvePointConicParameter(conic, basisEndPoint) - start)
        return sweep >= 0 ? { start, end: start + sweep } : { start: start + sweep, end: start }
    }

    /**
     * Adds the transformed extrema of a full circular support curve.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {{origin: number[], xAxis: number[], yAxis: number[], radius: number}} circle Circle descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @internal
     */
    static accumulateCircleSupportPoints(box, circle, matrix) {
        if (!Array.isArray(circle?.origin) || !Array.isArray(circle?.xAxis) || !Array.isArray(circle?.yAxis) || !(circle.radius > 0)) {
            return
        }

        for (let axis = 0; axis < 3; axis += 1) {
            const row = [matrix[axis]?.[0] ?? 0, matrix[axis]?.[1] ?? 0, matrix[axis]?.[2] ?? 0]
            const phase = Math.atan2(PlacementMath.dotVectors(row, circle.yAxis), PlacementMath.dotVectors(row, circle.xAxis))
            for (const parameter of [phase, phase + Math.PI]) {
                PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(PlacedBounds.evaluateCircleSupportPoint(circle, parameter), matrix))
            }
        }
    }

    /**
     * Adds a transformed fallback face box when no exact support helper is available.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} face Face descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @internal
     */
    static accumulateFaceBoxCorners(box, face, matrix) {
        const sourceBox = MeshingBounds.resolveFaceBox(face)
        if (!Number.isFinite(sourceBox?.min?.[0])) {
            return
        }

        for (const x of [sourceBox.min[0], sourceBox.max[0]]) {
            for (const y of [sourceBox.min[1], sourceBox.max[1]]) {
                for (const z of [sourceBox.min[2], sourceBox.max[2]]) {
                    PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point([x, y, z], matrix))
                }
            }
        }
    }

    /**
     * Evaluates one point on a circle.
     *
     * @param {{origin: number[], xAxis: number[], yAxis: number[], radius: number}} circle Circle descriptor.
     * @param {number} parameter Circle parameter.
     * @returns {number[]} Point on the circle.
     * @internal
     */
    static evaluateCircleSupportPoint(circle, parameter) {
        return circle.origin.map(
            (value, axis) => value + circle.radius * (Math.cos(parameter) * circle.xAxis[axis] + Math.sin(parameter) * circle.yAxis[axis])
        )
    }

    /**
     * Adds exact placed extrema for a supported curve.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} edge Topological edge descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @param {{workingLengthScale?: number}} [options={}] STEP transfer length factor.
     * @returns {void}
     * @private
     */
    static #accumulateCurveSupportPoints(box, edge, matrix, options = {}) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        const lineEndpoints = resolveStepLineEdgeEndpoints(edge, curve, options, matrix)
        if (lineEndpoints) {
            for (const point of lineEndpoints) {
                PlacedBounds.accumulateBoundsPoint(box, point)
            }
            return
        }
        if (curve?.type === 'circle' || curve?.type === 'ellipse') {
            PlacedBounds.#accumulatePlacedConicEdgeSupportPoints(box, edge, curve, matrix)
            return
        }
        if (curve?.type === 'bspline_curve') {
            PlacedBounds.#accumulatePlacedBsplineCurveSupportPoints(box, edge, curve, matrix)
            return
        }

        PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(edge?.start ?? [0, 0, 0], matrix))
        PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(edge?.end ?? edge?.start ?? [0, 0, 0], matrix))
    }

    /**
     * Resolves one point's parameter on a circular or elliptical frame.
     *
     * @param {object} conic Circle or ellipse descriptor.
     * @param {number[]} point Point on the conic.
     * @returns {number} Natural conic parameter.
     * @private
     */
    static #resolvePointConicParameter(conic, point) {
        const delta = PlacementMath.subtractVectors(point, conic.origin)
        const xRadius = conic.type === 'circle' ? conic.radius : conic.majorRadius
        const yRadius = conic.type === 'circle' ? conic.radius : conic.minorRadius
        return Math.atan2(
            PlacementMath.dotVectors(delta, conic.yAxis) / Math.max(Math.abs(yRadius), 1e-12),
            PlacementMath.dotVectors(delta, conic.xAxis) / Math.max(Math.abs(xRadius), 1e-12)
        )
    }

    /**
     * Adds placed extrema for a full or trimmed conic edge.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} edge Topological edge descriptor.
     * @param {object} conic Circle or ellipse descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @private
     */
    static #accumulatePlacedConicEdgeSupportPoints(box, edge, conic, matrix) {
        if (!Array.isArray(conic?.origin) || !Array.isArray(conic?.xAxis) || !Array.isArray(conic?.yAxis)) {
            return
        }

        const range = PlacedBounds.resolveConicEdgeParameterRange(edge, conic)
        const candidates = [range.start, range.end]
        const xRadius = conic.type === 'circle' ? conic.radius : conic.majorRadius
        const yRadius = conic.type === 'circle' ? conic.radius : conic.minorRadius
        if (!(xRadius > 0) || !(yRadius > 0)) {
            return
        }

        for (let axis = 0; axis < 3; axis += 1) {
            const row = [matrix[axis]?.[0] ?? 0, matrix[axis]?.[1] ?? 0, matrix[axis]?.[2] ?? 0]
            const phase = Math.atan2(yRadius * PlacementMath.dotVectors(row, conic.yAxis), xRadius * PlacementMath.dotVectors(row, conic.xAxis))
            PlacementMath.addPeriodicCandidatesInRange(candidates, phase, range.start, range.end)
            PlacementMath.addPeriodicCandidatesInRange(candidates, phase + Math.PI, range.start, range.end)
        }

        for (const parameter of candidates) {
            PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(CurveGeometry.evaluatePoint(conic, parameter), matrix))
        }
    }

    /**
     * Adds placed support points from a B-spline curve edge.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed support box.
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @private
     */
    static #accumulatePlacedBsplineCurveSupportPoints(box, edge, curve, matrix) {
        // Transform the B-spline before sampling and clipping. A transformed local box
        // can contain corners outside the placed control hull.
        const placedCurve = {
            ...curve,
            controlPoints: (curve.controlPoints ?? []).map((point) => AffineTransform.point(point, matrix))
        }
        const placedEdge = {
            ...edge,
            start: Array.isArray(edge?.start) ? AffineTransform.point(edge.start, matrix) : edge?.start,
            end: Array.isArray(edge?.end) ? AffineTransform.point(edge.end, matrix) : edge?.end
        }
        const curveBox = CurveBounds.resolveBsplineEdgeBounds(placedEdge, placedCurve)
        if (curveBox) {
            PlacedBounds.accumulateMeshingScopeBox(box, curveBox)
            return
        }

        for (const point of placedCurve.controlPoints) {
            PlacedBounds.accumulateBoundsPoint(box, point)
        }
        if (Array.isArray(placedEdge.start)) {
            PlacedBounds.accumulateBoundsPoint(box, placedEdge.start)
        }
        if (Array.isArray(placedEdge.end)) {
            PlacedBounds.accumulateBoundsPoint(box, placedEdge.end)
        }
    }
}

/** Resolves occurrence transforms and converts their translations into working units. */
export class MeshPlacement {
    /**
     * Rebuilds one semantic placement on the transferred-coordinate lattice.
     *
     * For a reversed item-defined transformation, build the source-to-target transform first.
     * Inverting a rigid transform twice can change the low bits of the translation. Preserve
     * that arithmetic on the scaled matrix while leaving the document-unit placement unchanged.
     *
     * @param {object|null|undefined} transform Semantic placement transform.
     * @param {number} workingUnitScale Source-to-coordinate scale.
     * @returns {number[][]} Working 4x4 placement matrix.
     */
    static buildWorkingMatrix(transform, workingUnitScale) {
        if (transform?.cartesianOperator) {
            const location = cartesianOperatorPlacement(transform.cartesianOperator, workingUnitScale)
            if (location.uniformScale !== undefined) {
                location.matrix.uniformScale = location.uniformScale
                location.matrix.homogeneousRotation = location.homogeneousRotation
            }
            return location.matrix
        }
        if (transform?.sourcePlacement?.rotation && transform?.targetPlacement?.rotation) {
            // Rebuild the direct transform from the original frames before inverting it for a reversed
            // shape relationship. The final placement matrix has already lost signed zeros from the transpose.
            const source = transform.sourcePlacement
            const target = transform.targetPlacement
            const sourceRows = PlacementFrames.transpose3(source.rotation)
            const sourceOrigin = PlacementFrames.multiplyMatrixVector3(
                sourceRows,
                source.origin.map((value) => value * workingUnitScale)
            )
            const targetOrigin = PlacementFrames.multiplyMatrixVector3(
                sourceRows,
                target.origin.map((value) => value * workingUnitScale)
            )
            const rotation = PlacementFrames.multiply3x3(sourceRows, target.rotation)
            const matrix = rotation.map((row, axis) => [...row, -sourceOrigin[axis] + targetOrigin[axis]])
            matrix.push([0, 0, 0, 1])
            return transform.compositionDirection === 'target_to_source' ? MeshPlacement.invertRigidTransform(matrix) : matrix
        }
        const matrix = Array.isArray(transform?.matrix) ? transform.matrix : AffineTransform.identity()
        const scaledMatrix = MeshPlacement.scaleAffineTranslation(matrix, workingUnitScale)
        if (transform?.compositionDirection !== 'target_to_source') {
            return scaledMatrix
        }

        return MeshPlacement.invertRigidTransform(MeshPlacement.invertRigidTransform(scaledMatrix))
    }

    /**
     * Retains the transform's construction form alongside its working matrix.
     * @param {object|null|undefined} transform Semantic placement descriptor.
     * @param {number} scale Working units per source unit.
     * @returns {{matrix: number[][], form: 0|2|7}} Placement and construction form.
     */
    static buildWorkingTransform(transform, scale) {
        if (transform?.cartesianOperator) {
            return cartesianOperatorPlacement(transform.cartesianOperator, scale)
        }
        const matrix = MeshPlacement.buildWorkingMatrix(transform, scale)
        // A serialized general placement retains its form even when its matrix
        // happens to evaluate to the identity or a translation.
        return { matrix, form: transform?.form === 7 || transform?.sourcePlacement ? 7 : PlacementTransform.inferPlacementForm(matrix) }
    }

    /**
     * Scales only the translation of an affine matrix into working coordinates.
     *
     * @param {number[][]} matrix Source-coordinate affine matrix.
     * @param {number} workingUnitScale Source-to-coordinate scale.
     * @returns {number[][]} Cloned matrix with a scaled translation.
     * @internal
     */
    static scaleAffineTranslation(matrix, workingUnitScale) {
        const scaledMatrix = matrix.map((row) => row.slice())
        scaledMatrix[0][3] *= workingUnitScale
        scaledMatrix[1][3] *= workingUnitScale
        scaledMatrix[2][3] *= workingUnitScale
        return scaledMatrix
    }

    /**
     * Inverts a rigid transform by transposing the rotation before transforming the translation.
     *
     * @param {number[][]} matrix Rigid 4x4 affine matrix.
     * @returns {number[][]} Inverted rigid matrix.
     */
    static invertRigidTransform(matrix) {
        const rotation = [
            [matrix[0][0], matrix[1][0], matrix[2][0]],
            [matrix[0][1], matrix[1][1], matrix[2][1]],
            [matrix[0][2], matrix[1][2], matrix[2][2]]
        ]
        const translation = [matrix[0][3], matrix[1][3], matrix[2][3]]
        const invertedTranslation = [
            -(rotation[0][0] * translation[0] + rotation[0][1] * translation[1] + rotation[0][2] * translation[2]),
            -(rotation[1][0] * translation[0] + rotation[1][1] * translation[1] + rotation[1][2] * translation[2]),
            -(rotation[2][0] * translation[0] + rotation[2][1] * translation[1] + rotation[2][2] * translation[2])
        ]
        return [
            [...rotation[0], invertedTranslation[0]],
            [...rotation[1], invertedTranslation[1]],
            [...rotation[2], invertedTranslation[2]],
            [0, 0, 0, 1]
        ]
    }

    /**
     * Reports whether a placement matrix leaves geometry coordinates unchanged.
     *
     * @param {number[][]} matrix Placement matrix.
     * @returns {boolean} Whether the matrix is effectively identity.
     * @internal
     */
    static isIdentity(matrix) {
        const identity = AffineTransform.identity()
        for (let row = 0; row < 4; row += 1) {
            for (let column = 0; column < 4; column += 1) {
                if (Math.abs((matrix?.[row]?.[column] ?? identity[row][column]) - identity[row][column]) > 1e-12) {
                    return false
                }
            }
        }

        return true
    }

    /**
     * Resolves the representation-local placement used for the shape geometry.
     *
     * STEP shape representations can carry an `AXIS2_PLACEMENT_3D` item alongside the renderable B-Rep.
     * That frame places representation-local geometry in the product coordinate system before any
     * assembly occurrence transform is applied.
     *
     * @param {object|null} representation Shape representation entity.
     * @returns {number[][]} 4x4 placement matrix.
     * @internal
     */
    static resolveRepresentationMatrix(representation) {
        if (representation?.directShapeTransfer) {
            return AffineTransform.identity()
        }
        const items = representation?.linkedArgs?.[1] ?? []
        if (!items.some(isDirectRenderableRepresentationItem)) {
            return AffineTransform.identity()
        }

        const placement = items.find((item) => item?.name === 'AXIS2_PLACEMENT_3D')
        return placement ? StepPlacements.resolveAxisPlacement(placement, new Map()).matrix : AffineTransform.identity()
    }
}

/** Provides scalar and vector calculations for placed analytic support. */
export class PlacementMath {
    /**
     * Subtracts one vector from another.
     *
     * @param {number[]} left First vector.
     * @param {number[]} right Second vector.
     * @returns {number[]} Difference vector.
     * @internal
     */
    static subtractVectors(left, right) {
        return left.map((value, index) => value - right[index])
    }

    /**
     * Computes a 3D dot product.
     *
     * @param {number[]} left First vector.
     * @param {number[]} right Second vector.
     * @returns {number} Dot product.
     * @internal
     */
    static dotVectors(left, right) {
        return left.reduce((sum, value, index) => sum + value * (right[index] ?? 0), 0)
    }

    /**
     * Computes vector length.
     *
     * @param {number[]} vector Vector components.
     * @returns {number} Euclidean length.
     * @internal
     */
    static vectorLength(vector) {
        return Math.hypot(...vector)
    }

    /**
     * Clamps a number to a closed range.
     *
     * @param {number} value Value to clamp.
     * @param {number} lower Lower bound.
     * @param {number} upper Upper bound.
     * @returns {number} Clamped value.
     * @internal
     */
    static clamp(value, lower, upper) {
        return Math.min(Math.max(value, lower), upper)
    }

    /**
     * Adds a non-periodic parameter candidate when it lies inside a range.
     *
     * @param {number[]} candidates Candidate list updated in place.
     * @param {number} value Candidate parameter.
     * @param {number} start Range start.
     * @param {number} end Range end.
     * @returns {void}
     * @internal
     */
    static addCandidateInRange(candidates, value, start, end) {
        const tolerance = 1e-10
        if (!Number.isFinite(value) || value < start - tolerance || value > end + tolerance) {
            return
        }

        candidates.push(PlacementMath.clamp(value, start, end))
    }

    /**
     * Adds all periodic equivalents of a parameter inside a range.
     *
     * @param {number[]} candidates Candidate list updated in place.
     * @param {number} value Candidate parameter.
     * @param {number} start Range start.
     * @param {number} end Range end.
     * @returns {void}
     * @internal
     */
    static addPeriodicCandidatesInRange(candidates, value, start, end) {
        if (!Number.isFinite(value) || !Number.isFinite(start) || !Number.isFinite(end) || end < start) {
            return
        }

        const fullTurn = Math.PI * 2
        const tolerance = 1e-10
        let candidate = value + Math.ceil((start - value - tolerance) / fullTurn) * fullTurn
        while (candidate <= end + tolerance) {
            PlacementMath.addCandidateInRange(candidates, candidate, start, end)
            candidate += fullTurn
        }
    }

    /**
     * Normalizes one angular value into `[0, 2 * PI)`.
     *
     * @param {number} angle Angular value.
     * @returns {number} Normalized angle.
     * @internal
     */
    static normalizePositiveAngle(angle) {
        const fullTurn = Math.PI * 2
        let normalized = angle % fullTurn
        if (normalized < 0) {
            normalized += fullTurn
        }
        return normalized
    }

    /**
     * Reports whether two points coincide within topology tolerance.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {boolean} Whether both points are equal.
     * @internal
     */
    static pointsAlmostEqual(first, second) {
        return (
            Array.isArray(first) &&
            Array.isArray(second) &&
            first.length === second.length &&
            first.every((value, index) => Math.abs(value - second[index]) <= 1e-9)
        )
    }
}

/**
 * Converts registered face nodes into local triangulation coordinates.
 *
 * Registration stores points in occurrence space. Apply the inverse face transform before
 * computing normals. This round trip can change the low bits of a coordinate and must
 * precede single-precision area-vector accumulation.
 *
 * The location form and its inverse are derived once, so every face of a mesh group
 * that shares the location reuses them. Each node is placed and stored in local
 * variables with the operation order of the matrix helpers it replaces, and only the
 * stored node is allocated.
 */
export class StoredTriangulationLocation {
    // 0: homogeneous rotation with uniform scale, 1: exact identity, 2: rigid 4x4 matrix.
    #form
    // Forward transform: rotation rows (or matrix rows) and translation.
    #f00
    #f01
    #f02
    #f03
    #f10
    #f11
    #f12
    #f13
    #f20
    #f21
    #f22
    #f23
    // Inverse transform: transposed rotation rows and inverse translation.
    #i00
    #i01
    #i02
    #i03
    #i10
    #i11
    #i12
    #i13
    #i20
    #i21
    #i22
    #i23
    // Homogeneous form only: the uniform scale factor and its reciprocal.
    #scale = 1
    #inverseScale = 1

    /**
     * Classifies and prepares a face location.
     * The caller must not change `location` while this instance is in use.
     * @param {number[][]&{homogeneousRotation?: number[][], uniformScale?: number}} location Rigid face-location matrix in working units,
     * optionally carrying the 3D transformation homogeneous rotation and uniform scale.
     */
    constructor(location) {
        if (location.homogeneousRotation) {
            const rotation = location.homogeneousRotation
            const scale = location.uniformScale
            const delta0 = location[0][3]
            const delta1 = location[1][3]
            const delta2 = location[2][3]
            const inverseScale = 1 / scale
            this.#form = 0
            this.#setForward(rotation, delta0, delta1, delta2)
            this.#scale = scale
            this.#inverseScale = inverseScale
            // Apply the transposed rotation to the translation and multiply by the negative reciprocal scale.
            this.#setInverse(
                [
                    [rotation[0][0], rotation[1][0], rotation[2][0]],
                    [rotation[0][1], rotation[1][1], rotation[2][1]],
                    [rotation[0][2], rotation[1][2], rotation[2][2]]
                ],
                (rotation[0][0] * delta0 + rotation[1][0] * delta1 + rotation[2][0] * delta2) * -inverseScale,
                (rotation[0][1] * delta0 + rotation[1][1] * delta1 + rotation[2][1] * delta2) * -inverseScale,
                (rotation[0][2] * delta0 + rotation[1][2] * delta1 + rotation[2][2] * delta2) * -inverseScale
            )
            return
        }
        if (location.every((row, axis) => row.every((value, column) => value === Number(axis === column)))) {
            this.#form = 1
            return
        }
        this.#form = 2
        this.#setForward(location, location[0][3], location[1][3], location[2][3])
        const inverse = MeshPlacement.invertRigidTransform(location)
        this.#setInverse(inverse, inverse[0][3], inverse[1][3], inverse[2][3])
    }

    /**
     * Checks for an exact identity placement, which leaves registered coordinates unchanged.
     * @returns {boolean} Whether `points()` returns its inputs without arithmetic.
     */
    get isIdentity() {
        return this.#form === 1
    }

    /**
     * Places local working coordinates and stores them through the inverse location.
     * Valid for a non-identity location only.
     * @param {number[]} working Local node in working units.
     * @returns {number[]} New stored node.
     */
    place(working) {
        return this.#placeAndStore(working[0], working[1], working[2])
    }

    /**
     * Places source coordinates after multiplying each by `scale`, as `point.map((value) => value * scale)`
     * followed by `place()` does, without the intermediate array. Valid for a non-identity location only.
     * @param {number[]} point Local node in source units.
     * @param {number} scale Working units per source unit.
     * @returns {number[]} New stored node.
     */
    placeScaled(point, scale) {
        return this.#placeAndStore(point[0] * scale, point[1] * scale, point[2] * scale)
    }

    /**
     * Stores an already placed curve registration through the inverse location.
     * Valid for a non-identity location only.
     * @param {number[]} placed Occurrence-space node in working units.
     * @returns {number[]} New stored node.
     */
    store(placed) {
        return this.#storeCoordinates(placed[0], placed[1], placed[2])
    }

    /**
     * Converts registered nodes to the face's local coordinate system.
     * @param {number[][]} points Local nodes in transferred working units.
     * @param {(number[]|null)[]|undefined} [registeredPoints] Already placed curve registrations, indexed like `points`.
     * @returns {number[][]} Nodes stored by face mesh attachment in local working coordinates. An identity location without
     * registrations returns `points` itself; otherwise a new array of nodes is returned.
     */
    points(points, registeredPoints = undefined) {
        if (this.#form === 1) {
            return registeredPoints ? points.map((point, index) => registeredPoints[index] ?? point) : points
        }
        const stored = new Array(points.length)
        for (let index = 0; index < points.length; index += 1) {
            // Like Array.prototype.map, leave a missing input slot missing.
            if (!(index in points)) {
                continue
            }
            const registered = registeredPoints?.[index]
            stored[index] = registered != null ? this.store(registered) : this.place(points[index])
        }
        return stored
    }

    /**
     * Places local coordinates with the forward location, then stores them through the inverse location.
     * @param {number} p0 Local X.
     * @param {number} p1 Local Y.
     * @param {number} p2 Local Z.
     * @returns {number[]} Stored node.
     */
    #placeAndStore(p0, p1, p2) {
        if (this.#form === 0) {
            // PlacementFrames.multiplyMatrixVector3(rotation, point), then value * scale + delta[axis].
            const scale = this.#scale
            return this.#storeCoordinates(
                (this.#f00 * p0 + this.#f01 * p1 + this.#f02 * p2) * scale + this.#f03,
                (this.#f10 * p0 + this.#f11 * p1 + this.#f12 * p2) * scale + this.#f13,
                (this.#f20 * p0 + this.#f21 * p1 + this.#f22 * p2) * scale + this.#f23
            )
        }
        // AffineTransform.point(point, location).
        return this.#storeCoordinates(
            this.#f00 * p0 + this.#f01 * p1 + this.#f02 * p2 + this.#f03,
            this.#f10 * p0 + this.#f11 * p1 + this.#f12 * p2 + this.#f13,
            this.#f20 * p0 + this.#f21 * p1 + this.#f22 * p2 + this.#f23
        )
    }

    /**
     * Applies the inverse location to placed coordinates.
     * @param {number} q0 Placed X.
     * @param {number} q1 Placed Y.
     * @param {number} q2 Placed Z.
     * @returns {number[]} Stored node.
     */
    #storeCoordinates(q0, q1, q2) {
        if (this.#form === 0) {
            // PlacementFrames.multiplyMatrixVector3(inverse, placed), then value * inverseScale + inverseDelta[axis].
            const inverseScale = this.#inverseScale
            return [
                (this.#i00 * q0 + this.#i01 * q1 + this.#i02 * q2) * inverseScale + this.#i03,
                (this.#i10 * q0 + this.#i11 * q1 + this.#i12 * q2) * inverseScale + this.#i13,
                (this.#i20 * q0 + this.#i21 * q1 + this.#i22 * q2) * inverseScale + this.#i23
            ]
        }
        // AffineTransform.point(placed, MeshPlacement.invertRigidTransform(location)).
        return [
            this.#i00 * q0 + this.#i01 * q1 + this.#i02 * q2 + this.#i03,
            this.#i10 * q0 + this.#i11 * q1 + this.#i12 * q2 + this.#i13,
            this.#i20 * q0 + this.#i21 * q1 + this.#i22 * q2 + this.#i23
        ]
    }

    /**
     * Captures the forward linear part and translation.
     * @param {number[][]} rows Rotation or matrix rows; only the leading 3x3 block is read.
     * @param {number} t0 X translation.
     * @param {number} t1 Y translation.
     * @param {number} t2 Z translation.
     * @returns {void}
     */
    #setForward(rows, t0, t1, t2) {
        this.#f00 = rows[0][0]
        this.#f01 = rows[0][1]
        this.#f02 = rows[0][2]
        this.#f03 = t0
        this.#f10 = rows[1][0]
        this.#f11 = rows[1][1]
        this.#f12 = rows[1][2]
        this.#f13 = t1
        this.#f20 = rows[2][0]
        this.#f21 = rows[2][1]
        this.#f22 = rows[2][2]
        this.#f23 = t2
    }

    /**
     * Captures the inverse linear part and translation.
     * @param {number[][]} rows Inverse rotation or matrix rows; only the leading 3x3 block is read.
     * @param {number} t0 Inverse X translation.
     * @param {number} t1 Inverse Y translation.
     * @param {number} t2 Inverse Z translation.
     * @returns {void}
     */
    #setInverse(rows, t0, t1, t2) {
        this.#i00 = rows[0][0]
        this.#i01 = rows[0][1]
        this.#i02 = rows[0][2]
        this.#i03 = t0
        this.#i10 = rows[1][0]
        this.#i11 = rows[1][1]
        this.#i12 = rows[1][2]
        this.#i13 = t1
        this.#i20 = rows[2][0]
        this.#i21 = rows[2][1]
        this.#i22 = rows[2][2]
        this.#i23 = t2
    }
}
