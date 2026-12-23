import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { transferPolyloopLine } from '../../../src/brep/curves/line-segments.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceImporter = require(REFERENCE_MODULE)()
const workingUnits = [
    null,
    { linearUnit: 'inch' },
    { linearUnit: 'centimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.003 }
]

/** Verifies signed scalar data, ordered mesh buffers, hierarchy and own-property order. */
function assertReferenceImport(actual, expected) {
    const report = compareReferenceResults(actual, expected, { exactResult: true })
    assert.equal(report.equal, true, JSON.stringify(report))
}

/** Builds a planar faceted face with two intersecting inner boundaries. */
function overlappingBoundaries(faceSameSense) {
    const corners = [
        [0, 0],
        [10, 0],
        [10, 6],
        [0, 6],
        [1, 1],
        [4, 1],
        [4, 4],
        [1, 4],
        [3, 3],
        [6, 3],
        [6, 5],
        [3, 5]
    ]
    const loops = [
        [0, 1, 2, 3],
        [4, 7, 6, 5],
        [8, 11, 10, 9]
    ]
    return createPlanarWireFixture(
        corners.map(([x, y]) => [x, y, 0]),
        loops,
        { faceted: true, faceSameSense }
    ).bytes
}

test('split faceted wires retain reference curve intervals in both face orientations and working units', async () => {
    const reference = await referenceImporter
    const crossing = [
        [0, 0, 0],
        [4, 2, 0],
        [0, 3, 0],
        [3, 0, 0]
    ]
    for (const faceSameSense of [true, false]) {
        const bowtie = createPlanarWireFixture(crossing, [[0, 1, 2, 3]], { faceted: true, faceSameSense }).bytes
        for (const params of workingUnits) {
            for (const bytes of [bowtie, overlappingBoundaries(faceSameSense)]) {
                const expected = reference.ReadStepFile(bytes, params)
                assert.ok(expected.meshes.every((mesh) => mesh.index.array.length > 0))
                assertReferenceImport(await ReadStepFile(bytes, params), expected)
            }
        }
    }
})

test('worker-cloned repaired faceted occurrences retain the same parameter, point and orientation records', async () => {
    const reference = await referenceImporter
    const bytes = overlappingBoundaries(false)
    const params = { linearUnit: 'inch' }
    let copies = 0
    const result = await ReadStepFile(bytes, params, {
        parallelMesh: {
            /** Reschedules a structured clone of every job to model worker transport. */
            async runMeshJobs(jobs, run) {
                const copied = structuredClone(jobs)
                copies += copied.length
                assert.notEqual(copied[0].faces[0].bounds[0].edges, jobs[0].faces[0].bounds[0].edges)
                return Promise.all(copied.map(run))
            }
        }
    })
    assert.ok(copies > 0)
    assertReferenceImport(result, reference.ReadStepFile(bytes, params))
})

test('a physical faceted line and its incident plane have independently normalized directions and the same retained interval', () => {
    const plane = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }
    const start = [0, 0, 0]
    const end = [3, 0, 4]
    const edge = {
        sourceCurveType: 'POLY_LOOP',
        curveType: 'LINE',
        start: end,
        end: start,
        polylineCurveOrigin: start,
        polylineCurveEnd: end,
        polylineSourceStart: end,
        polylineSourceEnd: start,
        polylineCurveForward: false,
        curveMatchesEdgeOrientation: true,
        workingParameterScale: 10,
        workingParameterRange: [-0, 25]
    }
    const transferred = transferPolyloopLine(edge, plane, 10)
    assert.equal(transferred.reversed, true)
    assert.deepStrictEqual(transferred.curve.direction, [0.6, 0, 0.8])
    assert.deepStrictEqual(transferred.pcurve.direction, [1, 0])
    assert.deepStrictEqual(transferred.value3d(25), [15, 0, 20])
    assert.deepStrictEqual(transferred.pcurve.evaluateUv(25), [25, 0])
    assert.deepStrictEqual(transferred.range, [-0, 25])
    edge.workingParameterRange[0] = 10
    assert.deepStrictEqual(transferred.range, [-0, 25])
    assert.deepStrictEqual(transferPolyloopLine(edge, plane, 10).range, [10, 25])
})
