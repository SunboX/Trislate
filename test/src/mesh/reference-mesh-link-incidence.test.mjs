import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import assert from 'node:assert/strict'
import { buildCurvedStripShell } from '../helpers/curved-strip-shell.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { MeshingFailure } from '../../../src/mesh/sampler/triangulation/frontier.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { materializeClosedSplineTrims } from '../helpers/explicit-closed-spline-trims.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('a mesh link rejects a third incident triangle independently of node identifiers', () => {
    for (const [first, second] of [[0, 1], [5, 2], [17, 3]]) {
        const state = ReplayTriangles.createState([], new Set())
        ReplayTriangles.addTriangleFromNodes(state, [first, second, 30], new Set())
        ReplayTriangles.addTriangleFromNodes(state, [second, first, 31], new Set())
        assert.throws(() => ReplayTriangles.addTriangleFromNodes(state, [first, second, 32], new Set()), MeshingFailure)
    }
})

test('valid trimmed frontiers retain the full shell at a finer angular deflection', { timeout: 240000 }, async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    const bytes = buildCurvedStripShell()
    const parameters = { angularDeflection: 0.37 }
    const actual = await ReadStepFile(bytes, parameters)
    const expected = reference.ReadStepFile(materializeClosedSplineTrims(bytes, parameters), parameters)
    assert.equal(actual.meshes.length, expected.meshes.length)
    assert.equal(actual.meshes[0].attributes.position.array.length, expected.meshes[0].attributes.position.array.length)
    assert.equal(actual.meshes[0].index.array.length, expected.meshes[0].index.array.length)
    assert.equal(actual.meshes[0].brep_faces.length, expected.meshes[0].brep_faces.length)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
    assert.equal(comparison.equal, true, 'All faces must match reference attributes and triangle order')
})
