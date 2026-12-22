import assert from 'node:assert/strict'
import test from 'node:test'

import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { MeshPlacement } from '../../../src/mesh/placement/placement-utils.mjs'
import { StoredTriangulationLocation } from '../../../src/mesh/placement/triangulation-location.mjs'
import { PlacementFrames } from '../../../src/assembly/semantic-builder/shared-utils.mjs'

/**
 * Reference conversion written with the generic matrix helpers: place each node with the face
 * location, or take its placed registration, then apply the inverse location.
 * @param {number[][]} points Local nodes in working units.
 * @param {number[][]&{homogeneousRotation?: number[][], uniformScale?: number}} location Face location.
 * @param {(number[]|null|undefined)[]|undefined} registeredPoints Placed registrations indexed like `points`.
 * @returns {number[][]} Stored nodes.
 */
function referenceStoredPoints(points, location, registeredPoints) {
    if (location.homogeneousRotation) {
        const rotation = location.homogeneousRotation
        const scale = location.uniformScale
        const delta = [location[0][3], location[1][3], location[2][3]]
        const inverse = PlacementFrames.transpose3(rotation)
        const inverseScale = 1 / scale
        const inverseDelta = PlacementFrames.multiplyMatrixVector3(inverse, delta).map((value) => value * -inverseScale)
        return points.map((point, index) => {
            const placed =
                registeredPoints?.[index] ??
                PlacementFrames.multiplyMatrixVector3(rotation, point).map((value, axis) => value * scale + delta[axis])
            return PlacementFrames.multiplyMatrixVector3(inverse, placed).map((value, axis) => value * inverseScale + inverseDelta[axis])
        })
    }
    const isIdentity = location.every((row, axis) => row.every((value, column) => value === Number(axis === column)))
    if (isIdentity) {
        return registeredPoints ? points.map((point, index) => registeredPoints[index] ?? point) : points
    }
    const inverse = MeshPlacement.invertRigidTransform(location)
    return points.map((point, index) => AffineTransform.point(registeredPoints?.[index] ?? AffineTransform.point(point, location), inverse))
}

/**
 * Builds a proper rotation from successive turns about Z, then X.
 * @param {number} first Turn about Z in radians.
 * @param {number} second Turn about X in radians.
 * @returns {number[][]} Row-major 3x3 rotation.
 */
function rotation(first, second) {
    const c1 = Math.cos(first)
    const s1 = Math.sin(first)
    const c2 = Math.cos(second)
    const s2 = Math.sin(second)
    return [
        [c1, -s1 * c2, s1 * s2],
        [s1, c1 * c2, -c1 * s2],
        [0, s2, c2]
    ]
}

/**
 * Builds a rigid 4x4 face location, optionally tagged with a homogeneous rotation and uniform scale.
 * @param {number[][]} rows 3x3 rotation.
 * @param {number[]} translation Translation in working units.
 * @param {number|null} scale Uniform scale for the homogeneous form, or null for a plain rigid matrix.
 * @returns {number[][]&{homogeneousRotation?: number[][], uniformScale?: number}} Face location.
 */
function location(rows, translation, scale) {
    const factor = scale ?? 1
    const matrix = [0, 1, 2].map((axis) => [...rows[axis].map((value) => value * factor), translation[axis]])
    matrix.push([0, 0, 0, 1])
    if (scale !== null) {
        matrix.homogeneousRotation = rows
        matrix.uniformScale = scale
    }
    return matrix
}

const POINTS = [
    [0.13, 0.27, 0],
    [-0, 1e-16, -0.17],
    [17.31, -23.7, 11.9],
    [1 / 3, 2 / 7, -5 / 11],
    [1e-300, -4.9e-324, 3.1]
]
// The third node is missing, as in a sparse node array.
const SPARSE = [POINTS[0], POINTS[1], , POINTS[3]]
const LOCATIONS = [
    ['identity', AffineTransform.identity()],
    [
        'signed-zero identity',
        [
            [1, -0, 0, -0],
            [0, 1, -0, 0],
            [-0, 0, 1, 0],
            [0, 0, 0, 1]
        ]
    ],
    ['rigid', location(rotation(0.37, 1.17), [0.0037, -0.17, 2.99], null)],
    ['translation', location(rotation(0, 0), [17.31, -23.7, 11.9], null)],
    ['homogeneous', location(rotation(1.17, -0.4), [0.5, -0.25, 3.75], 1 / 25.4)],
    ['homogeneous unit scale', location(rotation(-2.2, 0.9), [-7, 13, 0.125], 1)],
    ['homogeneous large scale', location(rotation(0.3, 0.3), [1e3, -2e3, 3e3], 304.8)]
]

test('stored triangulation locations match the generic placement and inverse arithmetic', () => {
    for (const [name, matrix] of LOCATIONS) {
        const stored = new StoredTriangulationLocation(matrix)
        const registrations = POINTS.map((point, index) =>
            index % 2 === 1 ? AffineTransform.point(point, matrix) : index === 2 ? null : undefined
        )
        for (const [points, registered] of [
            [POINTS, undefined],
            [POINTS, registrations],
            [SPARSE, undefined],
            [SPARSE, registrations]
        ]) {
            const expected = referenceStoredPoints(points, matrix, registered)
            const actual = stored.points(points, registered)
            assert.deepStrictEqual(actual, expected, name)
            assert.equal(2 in actual, 2 in expected, `${name} keeps missing nodes missing`)
        }
    }
})

test('per-node stored location operations match the batch conversion', () => {
    for (const [name, matrix] of LOCATIONS) {
        const stored = new StoredTriangulationLocation(matrix)
        const isIdentity = matrix.every((row, axis) => row.every((value, column) => value === Number(axis === column)))
        assert.equal(stored.isIdentity, !matrix.homogeneousRotation && isIdentity, name)
        if (stored.isIdentity) {
            assert.strictEqual(stored.points(POINTS), POINTS)
            continue
        }
        for (const point of POINTS) {
            const [expectedPlaced] = referenceStoredPoints([point], matrix, undefined)
            assert.deepStrictEqual(stored.place(point), expectedPlaced, name)
            for (const scale of [1, 1 / 25.4, 0.001]) {
                assert.deepStrictEqual(
                    stored.placeScaled(point, scale),
                    stored.place(point.map((value) => value * scale)),
                    `${name} scale ${scale}`
                )
            }
            const registration = AffineTransform.point(point, matrix)
            const [expectedStored] = referenceStoredPoints([point], matrix, [registration])
            assert.deepStrictEqual(stored.store(registration), expectedStored, name)
        }
    }
})
