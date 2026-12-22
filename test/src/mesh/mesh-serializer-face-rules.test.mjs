import { MeshGroupWriter } from '../../../src/mesh/serialization/group.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { orderFaceEntries } from '../../../src/mesh/serialization/face-rules.mjs'

test('reference serialization preserves coincident seams on vertex-loop spheres', () => {
    const face = createFace(101, createSphericalSurfaceEntity(0.75), [])
    face.surface.type = 'SPHERICAL_SURFACE'
    face.bounds[0].loopType = 'vertex'
    face.bounds[0].vertex = [0, 0, 0.75]

    const settings = buildMeshingSettings([face], { linearDeflectionType: 'absolute_value', linearDeflection: 0.05 }, { scale: 1 })
    const sample = SurfaceSampler.sample(face, settings)
    const mesh = MeshGroupWriter.write([{ face, sample }], { matrix: AffineTransform.identity(), positionScale: 1 })
    assert.ok(new Set(sample.positions.map((point) => point.join(','))).size < sample.positions.length)
    assert.deepEqual(mesh.attributes.position.array, sample.workingUnitPositions.flat())
    assert.deepEqual(mesh.index.array, sample.indices)
})

test('reference face ordering preserves separated cylinder seam twins that share line connectors', () => {
    const surface = createCylindricalSurfaceEntity(0.5)
    const circleLeading = createFace(101, surface, [
        createEdge(11, 'CIRCLE', false, createCircleCurveEntity(0.5, [0, 0, 1])),
        createEdge(21, 'LINE', true),
        createEdge(12, 'CIRCLE', false, createCircleCurveEntity(0.5, [0, 0, -1])),
        createEdge(22, 'LINE', false)
    ])
    const firstPlanarCap = createFace(102, createPlaneSurfaceEntity(), [
        createEdge(31, 'LINE', true),
        createEdge(32, 'LINE', true),
        createEdge(33, 'LINE', true)
    ])
    const secondPlanarCap = createFace(103, createPlaneSurfaceEntity(), [
        createEdge(41, 'LINE', true),
        createEdge(42, 'LINE', true),
        createEdge(43, 'LINE', true)
    ])
    const lineLeading = createFace(104, surface, [
        createEdge(21, 'LINE', false),
        createEdge(13, 'CIRCLE', false, createCircleCurveEntity(0.5, [0, 0, 1])),
        createEdge(22, 'LINE', true),
        createEdge(14, 'CIRCLE', false, createCircleCurveEntity(0.5, [0, 0, -1]))
    ])

    const ordered = orderFaceEntries([circleLeading, firstPlanarCap, secondPlanarCap, lineLeading].map(createFaceEntry))

    assert.deepEqual(
        ordered.map((entry) => entry.face.id),
        [101, 102, 103, 104]
    )
})

test('reference face ordering preserves transferred complementary cone-half traversal', () => {
    const first = createFace(201, createConicalSurfaceEntity(0.5, 0.25), [
        createEdge(61, 'CIRCLE', true),
        createEdge(52, 'LINE', true),
        createEdge(62, 'CIRCLE', false),
        createEdge(51, 'LINE', false)
    ])
    const cap = createFace(202, createPlaneSurfaceEntity(), [
        createEdge(71, 'LINE', true),
        createEdge(72, 'LINE', true),
        createEdge(73, 'LINE', true)
    ])
    const second = createFace(203, createConicalSurfaceEntity(0.5, 0.25), [
        createEdge(51, 'LINE', true),
        createEdge(63, 'CIRCLE', true),
        createEdge(52, 'LINE', false),
        createEdge(64, 'CIRCLE', false)
    ])

    const ordered = orderFaceEntries([first, cap, second].map(createFaceEntry))

    assert.deepEqual(
        ordered.map((entry) => entry.face.id),
        [201, 202, 203]
    )
})

/**
 * Wraps a face in a sampled-entry shape.
 *
 * @param {object} face Face descriptor.
 * @returns {{face: object, sample: object}} Face entry.
 * @private
 */
function createFaceEntry(face) {
    return { face, sample: { positions: [], normals: [], indices: [] } }
}

/**
 * Creates a minimal face descriptor.
 *
 * @param {number} id Face id.
 * @param {object} surfaceEntity STEP surface entity.
 * @param {object[]} edges Bound edges.
 * @returns {object} Face descriptor.
 * @private
 */
function createFace(id, surfaceEntity, edges) {
    return {
        id,
        sameSense: false,
        surface: {
            entity: surfaceEntity
        },
        bounds: [
            {
                edges
            }
        ]
    }
}

/**
 * Creates a minimal edge descriptor.
 *
 * @param {number} id Edge id.
 * @param {string} curveType Curve type.
 * @param {boolean} sameSense Edge orientation.
 * @param {object|null} [curve=null] STEP curve entity.
 * @returns {object} Edge descriptor.
 * @private
 */
function createEdge(id, curveType, sameSense, curve = null) {
    return { id, curveType, sameSense, curve }
}

/**
 * Creates a minimal STEP cylindrical surface entity.
 *
 * @param {number} radius Cylinder radius.
 * @returns {object} STEP surface entity.
 * @private
 */
function createCylindricalSurfaceEntity(radius) {
    return {
        name: 'CYLINDRICAL_SURFACE',
        linkedArgs: ['', createAxisPlacementEntity(), radius]
    }
}

/**
 * Creates a minimal STEP conical surface entity.
 *
 * @param {number} radius Cone reference radius.
 * @param {number} semiAngle Cone semi-angle.
 * @returns {object} STEP surface entity.
 * @private
 */
function createConicalSurfaceEntity(radius, semiAngle) {
    return {
        name: 'CONICAL_SURFACE',
        linkedArgs: ['', createAxisPlacementEntity(), radius, semiAngle]
    }
}

/**
 * Creates a minimal STEP spherical surface entity.
 *
 * @param {number} radius Sphere radius.
 * @returns {object} STEP surface entity.
 * @private
 */
function createSphericalSurfaceEntity(radius) {
    return {
        name: 'SPHERICAL_SURFACE',
        linkedArgs: ['', createAxisPlacementEntity(), radius]
    }
}

/**
 * Creates a minimal STEP plane surface entity.
 *
 * @returns {object} STEP surface entity.
 * @private
 */
function createPlaneSurfaceEntity() {
    return {
        name: 'PLANE',
        linkedArgs: ['', createAxisPlacementEntity()]
    }
}

/**
 * Creates a minimal STEP circle curve entity.
 *
 * @param {number} radius Circle radius.
 * @param {number[]} zAxis Circle axis.
 * @returns {object} STEP curve entity.
 * @private
 */
function createCircleCurveEntity(radius, zAxis) {
    return {
        name: 'CIRCLE',
        linkedArgs: ['', createAxisPlacementEntity(zAxis), radius]
    }
}

/**
 * Creates a minimal STEP axis placement entity.
 *
 * @param {number[]} [zAxis=[0, 0, 1]] Placement Z axis.
 * @returns {object} STEP axis placement entity.
 * @private
 */
function createAxisPlacementEntity(zAxis = [0, 0, 1]) {
    return {
        name: 'AXIS2_PLACEMENT_3D',
        linkedArgs: [
            '',
            { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, 0]] },
            { name: 'DIRECTION', linkedArgs: ['', zAxis] },
            { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }
        ]
    }
}
