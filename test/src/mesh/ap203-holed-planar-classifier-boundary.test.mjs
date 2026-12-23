import assert from 'node:assert/strict'
import test from 'node:test'

import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildPerforatedPlate } from '../helpers/planar-plate-fixtures.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { attachPlanarCapsToRailArcs } from '../helpers/cylindrical-wire-composition-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Measures one serialized face's local vertex count, triangle count, and integrated area.
 *
 * @param {object} mesh Serialized mesh containing the target face.
 * @param {number} faceIndex Part-local face index.
 * @returns {{vertices: number, triangles: number, area: number}} Observable face metrics.
 */
function measureSerializedFace(mesh, faceIndex) {
    const face = mesh.brep_faces[faceIndex]
    const indices = mesh.index.array.slice(face.first * 3, (face.last + 1) * 3)
    const positions = mesh.attributes.position.array
    let area = 0
    for (let index = 0; index < indices.length; index += 3) {
        const firstOffset = indices[index] * 3
        const secondOffset = indices[index + 1] * 3
        const thirdOffset = indices[index + 2] * 3
        const firstToSecond = [
            positions[secondOffset] - positions[firstOffset],
            positions[secondOffset + 1] - positions[firstOffset + 1],
            positions[secondOffset + 2] - positions[firstOffset + 2]
        ]
        const firstToThird = [
            positions[thirdOffset] - positions[firstOffset],
            positions[thirdOffset + 1] - positions[firstOffset + 1],
            positions[thirdOffset + 2] - positions[firstOffset + 2]
        ]
        const cross = [
            firstToSecond[1] * firstToThird[2] - firstToSecond[2] * firstToThird[1],
            firstToSecond[2] * firstToThird[0] - firstToSecond[0] * firstToThird[2],
            firstToSecond[0] * firstToThird[1] - firstToSecond[1] * firstToThird[0]
        ]
        area += Math.hypot(cross[0], cross[1], cross[2]) * 0.5
    }

    return {
        vertices: new Set(indices).size,
        triangles: indices.length / 3,
        area
    }
}

/**
 * Compares every face including the complete oriented graph and integrated surface area.
 * @param {Uint8Array|string} source Generated STEP model.
 * @param {number} [faceCount=1] Number of surfaces in the model.
 * @returns {Promise<{vertices:number,triangles:number,area:number}>} First face metrics.
 */
async function compareClassifier(source, faceCount = 1) {
    const bytes = typeof source === 'string' ? new TextEncoder().encode(source) : source
    const reference = await referencePromise
    const expected = reference.ReadStepFile(bytes, null)
    const actual = await ReadStepFile(bytes, null)
    assert.equal(expected.success, true)
    assert.equal(actual.success, true)
    assert.equal(actual.meshes.length, 1)
    assert.equal(actual.meshes[0].brep_faces.length, faceCount)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
    const metrics = []
    for (let index = 0; index < faceCount; index++) {
        const sample = measureSerializedFace(actual.meshes[0], index)
        const target = measureSerializedFace(expected.meshes[0], index)
        assert.equal(sample.vertices, target.vertices)
        assert.equal(sample.triangles, target.triangles)
        assert.ok(sample.area > 0 && Math.abs(sample.area - target.area) <= 1e-9)
        metrics.push(sample)
    }
    return metrics[0]
}

/**
 * Rounds the upper right corner of a plate with one circular hole.
 * @param {number} angle Angular extent of the corner in radians.
 * @returns {Uint8Array} Mixed straight and circular boundaries.
 */
function roundedPlate(angle) {
    const points = [
        [-5, -4, 0],
        [5, -4, 0],
        [5, 3, 0],
        [4 + Math.cos(angle), 3 + Math.sin(angle), 0],
        [-5, 4, 0],
        [1, 0, 0]
    ]
    const edgeCurves = []
    edgeCurves[2] = { type: 'circle', center: [4, 3, 0], radius: 1 }
    edgeCurves[5] = { type: 'circle', center: [0, 0, 0], radius: 1 }
    return createPlanarWireFixture(points, [[0, 1, 2, 3, 4], [5]], { edgeCurves }).bytes
}

test('retains every reference classifier node on mixed planar outer wires with a circular hole', async () => {
    for (const angle of [Math.PI / 2, 1.1, 0.75, 0.5]) {
        const face = await compareClassifier(roundedPlate(angle))
        assert.equal(face.triangles, face.vertices)
    }
})

test('uses the reference edge-local curve budget on a short outer arc around a planar hole', async () => {
    const face = await compareClassifier(roundedPlate(0.17))
    assert.equal(face.vertices, 48)
    assert.equal(face.triangles, 48)
})

test('keeps multi-hole paired arcs on their face-local reference curve budget', async () => {
    const face = await compareClassifier(buildPerforatedPlate(2, true))
    assert.equal(face.vertices, 180)
    assert.equal(face.triangles, face.vertices + 6)
})

for (const [description, options] of [
    ['cylindrical boundaries with a B-spline and circle preserve frontier diagonals', { splineLowerRail: true }],
    ['cylindrical boundaries with two B-spline rails preserve frontier diagonals', { splineRails: true }],
    ['keeps a split-circle and B-spline classifier on the reference cylinder frontier', { splineUpperRail: true, splitRail: true }],
    [
        'compact B-spline blend rails resolve cylinder frontier ties consistently',
        { splineRails: true, angle: 0.28, height: 0.9, radius: 1.75 }
    ]
]) {
    test(description, async () => {
        const source = buildLineRevolutionTrimFixture({ directCylinder: true, taper: 0, angle: 0.6, ...options })
        const face = await compareClassifier(source)
        assert.equal(face.triangles, face.vertices - 2)
    })
}

test('retains reference shared-edge sampling for mixed B-spline and circle cylinder boundaries', async () => {
    const source = buildLineRevolutionTrimFixture({ directCylinder: true, taper: 0, splineUpperRail: true })
    const caps = attachPlanarCapsToRailArcs(source, { boundIndex: 0 })
    assert.equal(caps.length, 1)
    await compareClassifier(caps[0].bytes, 2)
})

test('uses reference range metrics for line-generated surface-of-revolution frontiers', async () => {
    for (const rotated of [false, true]) {
        const face = await compareClassifier(buildLineRevolutionTrimFixture({ angle: 0.28, taper: 0.01, rotated }))
        assert.equal(face.triangles, face.vertices - 2)
    }
})

test('continues generated direct B-spline pcurves from the reference endpoint cache', async () => {
    const face = await compareClassifier(
        buildMultiwireBsplineFixture({ height: 0.5, holes: [], reverseCurves: true, outer: [0.05, 0.08, 0.92, 0.72] })
    )
    assert.equal(face.vertices, 48)
    assert.equal(face.triangles, 79)
})

test('retains reference range nodes after direct B-spline frontier constraints', async () => {
    const face = await compareClassifier(
        buildMultiwireBsplineFixture({
            height: 1.3,
            rotate: true,
            vInteriorKnot: 0.43,
            reverseCurves: true,
            outer: [0.08, 0.12, 0.95, 0.9]
        })
    )
    assert.equal(face.vertices, 112)
    assert.equal(face.triangles, 176)
})
