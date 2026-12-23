import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { resolveMeshBoundaryLoop } from '../helpers/mesh-boundary-edges.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'

const comparisonBuild = await createRequire(import.meta.url)(REFERENCE_MODULE)()
const millimetresPerUnit = { millimeter: 1, inch: 25.4, foot: 304.8, centimeter: 10, meter: 1000 }
const placement = { permutation: [1, 2, 0], translation: [3.7, -2.1, 0.9] }
const patches = [
    {
        name: 'Spherical triangle with three shared circular arcs',
        bytes: buildSharedSphereCylinderFixture({ radius: 4.5, firstAngle: 0.08, placement: { translation: [0, 0, 0] } }),
        center: [0, 0, 0],
        radius: 4.5,
        sphereIndex: 0,
        faceCount: 4
    },
    {
        name: 'Placed spherical patch with a subdivided equator',
        bytes: buildSharedSphereCylinderFixture({ radius: 2.2, firstAngle: -0.28, splitArc: true, placement }),
        center: placement.translation,
        radius: 2.2,
        sphereIndex: 0,
        faceCount: 5
    },
    {
        name: 'Hemisphere sharing a full circle with the cylinder below it',
        bytes: buildSeparateCircularCylinderFixture({ radius: 3.5, height: 5.3, firstAngle: 0.08, sphericalCap: { axis: [0, 0, 1] } }),
        center: [1.3, -2.7, 4.1 + 5.3],
        radius: 3.5,
        sphereIndex: 1,
        faceCount: 2
    },
    {
        name: 'Placed spherical cap with a two-arc latitude and a polar seam',
        bytes: buildClosedSphericalCircleFixture({ radius: 2.2, latitude: 0.27, phase: 1.02, ...placement }),
        center: placement.translation,
        radius: 2.2,
        sphereIndex: 0,
        faceCount: 1
    }
]

/**
 * Checks the analytic support in source units. Boundary samples belong to the physical curves,
 * so only interior nodes should be measured directly against the sphere.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh Complete surface mesh.
 * @param {{sphereIndex: number, faceCount: number, center: number[], radius: number}} patch Sphere placement and face layout.
 * @param {number} scale Millimetres per output unit.
 * @returns {void}
 */
function assertSphericalNodes(mesh, patch, scale) {
    assert.equal(mesh.brep_faces.length, patch.faceCount)
    const sphere = extractPublicFace(mesh, patch.sphereIndex)
    const boundary = new Set(resolveMeshBoundaryLoop(sphere))
    assert.ok(boundary.size > 0 && boundary.size < sphere.positions.length, 'Expected both boundary and interior nodes')
    const rim = new Set()
    for (const [index, point] of sphere.positions.entries()) {
        if (boundary.has(index)) {
            rim.add(point.join(','))
            continue
        }
        const radius = Math.hypot(...point.map((value, axis) => value * scale - patch.center[axis]))
        assert.ok(Math.abs(radius - patch.radius) < 1e-10, 'Interior node left the spherical support')
    }
    for (let index = 0; index < patch.faceCount; index += 1) {
        if (index === patch.sphereIndex) {
            continue
        }
        const neighbor = extractPublicFace(mesh, index)
        const shared = new Set(neighbor.positions.map((point) => point.join(',')).filter((point) => rim.has(point)))
        assert.ok(shared.size > 2, 'Each cylindrical patch must share the sampled arc beyond its endpoints')
    }
}

for (const patch of patches) {
    for (const parameters of [
        null,
        { linearUnit: 'inch' },
        { linearUnit: 'foot' },
        { linearUnit: 'centimeter' },
        { linearUnit: 'meter' },
        { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
        { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 1 },
        { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.25 }
    ]) {
        test(`${patch.name} ${JSON.stringify(parameters)}`, async () => {
            const actual = await ReadStepFile(patch.bytes, parameters)
            const expected = comparisonBuild.ReadStepFile(patch.bytes, parameters)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
            assert.deepStrictEqual(actual, expected)
            assert.equal(actual.meshes.length, 1)
            assertSphericalNodes(actual.meshes[0], patch, millimetresPerUnit[parameters?.linearUnit ?? 'millimeter'])
        })
    }
}
