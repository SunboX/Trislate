import { MeshPlacement } from './placement-utils.mjs'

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
