import { PlacedTopologyBounds } from '../../../src/mesh/bounds/placed-topology.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


const SQRT_HALF = Math.SQRT1_2

/**
 * Creates a minimal STEP axis placement aligned with the global coordinate frame.
 *
 * @param {number[]} origin Placement origin.
 * @param {number[]} [xAxis=[1, 0, 0]] Placement X axis.
 * @param {number[]} [zAxis=[0, 0, 1]] Placement Z axis.
 * @returns {object} STEP-like axis placement entity.
 */
function createAxisPlacement(origin, xAxis = [1, 0, 0], zAxis = [0, 0, 1]) {
    return {
        name: 'AXIS2_PLACEMENT_3D',
        linkedArgs: [
            '',
            { name: 'CARTESIAN_POINT', linkedArgs: ['', origin] },
            { name: 'DIRECTION', linkedArgs: ['', zAxis] },
            { name: 'DIRECTION', linkedArgs: ['', xAxis] }
        ]
    }
}

/**
 * Creates one of two complementary half-cylinder faces.
 *
 * @param {number} radius Cylinder radius.
 * @param {number} height Cylinder height.
 * @param {boolean} complementary Whether to use the opposite local circle frame.
 * @returns {object} Minimal face descriptor.
 */
function createHalfCylinderFace(radius, height, complementary) {
    const xAxis = complementary ? [-1, 0, 0] : [1, 0, 0]
    const start = complementary ? [radius, 0, 0] : [-radius, 0, 0]
    const end = complementary ? [-radius, 0, 0] : [radius, 0, 0]
    const circleEdge = (id, z, reverse) => ({
        id,
        curveType: 'CIRCLE',
        sameSense: !reverse,
        curveMatchesEdgeOrientation: !reverse,
        curve: {
            name: 'CIRCLE',
            linkedArgs: ['', createAxisPlacement([0, 0, z], xAxis), radius]
        },
        start: [...(reverse ? start : end).slice(0, 2), z],
        end: [...(reverse ? end : start).slice(0, 2), z]
    })

    return {
        id: complementary ? 3 : 2,
        surface: {
            entity: {
                name: 'CYLINDRICAL_SURFACE',
                linkedArgs: ['', createAxisPlacement([0, 0, 0]), radius]
            }
        },
        bounds: [
            {
                edges: [
                    circleEdge(10, 0, true),
                    { id: 11, curveType: 'LINE', start: [...end.slice(0, 2), 0], end: [...end.slice(0, 2), height] },
                    circleEdge(12, height, false),
                    { id: 13, curveType: 'LINE', start: [...start.slice(0, 2), height], end: [...start.slice(0, 2), 0] }
                ]
            }
        ]
    }
}

/**
 * Creates a closed circle edge at one cylinder axial coordinate.
 *
 * @param {number} id Edge id.
 * @param {number} radius Circle radius.
 * @param {number} axialCoordinate Cylinder V coordinate.
 * @returns {object} Minimal edge descriptor.
 */
function createCircleEdge(id, radius, axialCoordinate) {
    const endpoint = [radius, 0, axialCoordinate]
    return {
        id,
        curveType: 'CIRCLE',
        curve: {
            name: 'CIRCLE',
            linkedArgs: ['', createAxisPlacement([0, 0, axialCoordinate]), radius]
        },
        start: endpoint,
        end: endpoint
    }
}

/**
 * Creates one finite full-period cylindrical face.
 *
 * @param {number} radius Cylinder radius.
 * @param {number} height Cylinder height.
 * @returns {object} Minimal face descriptor.
 */
function createCylinderFace(radius, height) {
    return {
        id: 1,
        surface: {
            entity: {
                name: 'CYLINDRICAL_SURFACE',
                linkedArgs: ['', createAxisPlacement([0, 0, 0]), radius]
            }
        },
        bounds: [
            {
                edges: [createCircleEdge(1, radius, 0), createCircleEdge(2, radius, height)]
            }
        ]
    }
}

/**
 * Creates a Cartesian point entity for a synthetic curve definition.
 *
 * @param {number[]} point Point coordinates.
 * @returns {object} STEP-like Cartesian point entity.
 */
function createCartesianPoint(point) {
    return { name: 'CARTESIAN_POINT', linkedArgs: ['', point] }
}

/**
 * Creates a spherical face whose oriented pcurve walk spans one complete U period.
 *
 * The open wire is bounded by a short B-spline rail and the complementary circular latitude.
 * The missing seam repair recognizes the one-period pcurve displacement and adds
 * the missing north-pole seam before the shape box is measured.
 *
 * @param {number} radius Sphere radius.
 * @param {number} latitude Boundary latitude in sphere V coordinates.
 * @returns {object} Minimal face descriptor.
 */
function createNorthPoleMissingSeamSphereFace(radius, latitude) {
    const radial = radius * Math.cos(latitude)
    const height = radius * Math.sin(latitude)
    const start = [radius * Math.cos(latitude), 0, height]
    const end = [0, radial, height]
    return {
        id: 6,
        surface: {
            entity: {
                name: 'SPHERICAL_SURFACE',
                linkedArgs: ['', createAxisPlacement([0, 0, 0]), radius]
            }
        },
        bounds: [
            {
                edges: [
                    {
                        id: 40,
                        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
                        curveMatchesEdgeOrientation: true,
                        curve: {
                            name: 'B_SPLINE_CURVE_WITH_KNOTS',
                            linkedArgs: ['', 1, [createCartesianPoint(start), createCartesianPoint(end)], null, null, null, [2, 2], [0, 1]]
                        },
                        start,
                        end
                    },
                    {
                        id: 41,
                        curveType: 'CIRCLE',
                        curveMatchesEdgeOrientation: true,
                        curve: {
                            name: 'CIRCLE',
                            linkedArgs: ['', createAxisPlacement([0, 0, height]), radial]
                        },
                        start: end,
                        end: start
                    }
                ]
            }
        ]
    }
}

test('placed cylindrical topology bounds use radial extrema instead of transformed AABB corners', () => {
    const radius = 2
    const height = 10
    const rotation = [
        [SQRT_HALF, -SQRT_HALF, 0, 0],
        [0.5, 0.5, -SQRT_HALF, 0],
        [0.5, 0.5, SQRT_HALF, 0],
        [0, 0, 0, 1]
    ]

    const box = PlacedTopologyBounds.resolvePlacedTopologyBounds({ faces: [createCylinderFace(radius, height)] }, rotation)
    const radialExtent = radius * SQRT_HALF

    assert.deepEqual(
        box.min.map((value) => Number(value.toFixed(12))),
        [-radius, Number((-height * SQRT_HALF - radialExtent).toFixed(12)), Number((-radialExtent).toFixed(12))]
    )
    assert.deepEqual(
        box.max.map((value) => Number(value.toFixed(12))),
        [radius, Number(radialExtent.toFixed(12)), Number((height * SQRT_HALF + radialExtent).toFixed(12))]
    )
})

test('placed cylindrical topology bounds preserve complementary periodic half ranges', () => {
    const radius = 4
    const height = 3
    const complementaryFace = createHalfCylinderFace(radius, height, true)

    const box = PlacedTopologyBounds.resolvePlacedTopologyBounds({ faces: [complementaryFace] }, [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1]
    ])

    assert.deepEqual(
        box.min.map((value) => Number(value.toFixed(12))),
        [-radius, -radius, 0]
    )
    assert.deepEqual(
        box.max.map((value) => Number(value.toFixed(12))),
        [radius, 0, height]
    )
})

test('placed planar conic bounds follow the basis-curve orientation of reversed edge occurrences', () => {
    const radius = 10
    const face = {
        id: 4,
        surface: {
            entity: {
                name: 'PLANE',
                linkedArgs: ['', createAxisPlacement([0, 0, 0])]
            }
        },
        bounds: [
            {
                edges: [
                    {
                        id: 20,
                        curveType: 'CIRCLE',
                        sameSense: false,
                        curveSameSense: true,
                        curveMatchesEdgeOrientation: false,
                        curve: {
                            name: 'CIRCLE',
                            linkedArgs: ['', createAxisPlacement([0, 0, 0]), radius]
                        },
                        start: [0, radius, 0],
                        end: [radius, 0, 0]
                    }
                ]
            }
        ]
    }

    const box = PlacedTopologyBounds.resolvePlacedTopologyBounds({ faces: [face] }, [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1]
    ])

    assert.deepEqual(
        box.min.map((value) => Number(value.toFixed(12))),
        [0, 0, 0]
    )
    assert.deepEqual(
        box.max.map((value) => Number(value.toFixed(12))),
        [radius, radius, 0]
    )
})

test('placed cylinder bounds keep the short basis-curve arc when a rail frame opposes the surface axis', () => {
    const radius = 5
    const height = 2
    const halfAngle = 0.2
    const positivePoint = [radius * Math.cos(halfAngle), radius * Math.sin(halfAngle), 0]
    const negativePoint = [radius * Math.cos(halfAngle), -radius * Math.sin(halfAngle), 0]
    const circleEdge = (id, z, reversedAxis) => ({
        id,
        curveType: 'CIRCLE',
        sameSense: true,
        curveSameSense: true,
        curveMatchesEdgeOrientation: true,
        curve: {
            name: 'CIRCLE',
            linkedArgs: ['', createAxisPlacement([0, 0, z], [1, 0, 0], reversedAxis ? [0, 0, -1] : [0, 0, 1]), radius]
        },
        start: [...(reversedAxis ? positivePoint : negativePoint).slice(0, 2), z],
        end: [...(reversedAxis ? negativePoint : positivePoint).slice(0, 2), z]
    })
    const face = {
        id: 5,
        surface: {
            entity: {
                name: 'CYLINDRICAL_SURFACE',
                linkedArgs: ['', createAxisPlacement([0, 0, 0]), radius]
            }
        },
        bounds: [
            {
                edges: [
                    circleEdge(30, 0, true),
                    { id: 31, curveType: 'LINE', start: [...negativePoint.slice(0, 2), 0], end: [...negativePoint.slice(0, 2), height] },
                    circleEdge(32, height, false),
                    { id: 33, curveType: 'LINE', start: [...positivePoint.slice(0, 2), height], end: [...positivePoint.slice(0, 2), 0] }
                ]
            }
        ]
    }

    const box = PlacedTopologyBounds.resolvePlacedTopologyBounds({ faces: [face] }, [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1]
    ])

    assert.deepEqual(
        box.min.map((value) => Number(value.toFixed(12))),
        [Number((radius * Math.cos(halfAngle)).toFixed(12)), -Number((radius * Math.sin(halfAngle)).toFixed(12)), 0]
    )
    assert.deepEqual(
        box.max.map((value) => Number(value.toFixed(12))),
        [radius, Number((radius * Math.sin(halfAngle)).toFixed(12)), height]
    )
})

test('placed sphere bounds include the pole seam inserted for a one-period pcurve wire', () => {
    const radius = 2
    const latitude = 0.4
    const radial = radius * Math.cos(latitude)
    const height = radius * Math.sin(latitude)
    const face = createNorthPoleMissingSeamSphereFace(radius, latitude)

    const box = PlacedTopologyBounds.resolvePlacedTopologyBounds({ faces: [face] }, [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1]
    ])

    assert.deepEqual(
        box.min.map((value) => Number(value.toFixed(12))),
        [-Number(radial.toFixed(12)), -Number(radial.toFixed(12)), Number(height.toFixed(12))]
    )
    assert.deepEqual(
        box.max.map((value) => Number(value.toFixed(12))),
        [Number(radial.toFixed(12)), Number(radial.toFixed(12)), radius]
    )
})
