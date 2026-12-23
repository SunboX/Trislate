import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { OccurrenceMeshingSettings } from '../../../src/mesh/settings/occurrence-settings.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'

test('unplaced bounds and copied scoped results retain the complete reference support box', async () => {
    const faces = []
    const bytes = buildSplitPeriodicBsplineBandFixture({ railSplits: [[1, 3], [2]], quarterTurns: [1, 3] })
    await ReadStepFile(bytes, null, {
        parallelMesh: {
            /** Captures reference topology inputs before any face mesh is emitted. */
            async runMeshJobs(jobs) {
                faces.push(...jobs.flatMap((job) => job.faces))
                return jobs.map((job) => ({ ...job, mesh: null }))
            }
        }
    })
    assert.ok(faces.length > 1)
    const topology = new Map([
        [1, { faces: faces.slice(0, 1) }],
        [2, { faces: faces.slice(1) }]
    ])
    const options = { workingLengthScale: 1, modelPrecision: 1e-7, pcurveBoundingFaces: faces }
    const expected = WorkingSurfaceBounds.resolveBounds(faces, 1, undefined, options)
    assert.ok(expected)
    const rootScopes = [
        { storedWorkingBox: { min: [-20, -20, -20], max: [20, 20, 20] }, box: { min: [-20, -20, -20], max: [20, 20, 20] }, gap: 0 }
    ]
    const representationBounds = new Map()
    const scope = WorkingSurfaceBounds.withBoundsCache(options, () => {
        const first = WorkingSurfaceBounds.resolveBounds(topology.get(1).faces, 1, undefined, options)
        const saved = structuredClone(first)
        first.min[0] = -999
        assert.deepStrictEqual(WorkingSurfaceBounds.resolveBounds(topology.get(1).faces, 1, undefined, options), saved)
        return OccurrenceMeshingSettings.buildDocumentMeshingScope(topology, rootScopes, options, representationBounds)
    })
    assert.deepStrictEqual(scope.localWorkingBox, expected)
    assert.deepStrictEqual(OccurrenceMeshingSettings.resolveDocumentFaceBounds(faces, representationBounds, options, scope.localWorkingBox), {
        ...MeshingBounds.resolveFacesBoxAndGap(faces, options),
        workingBox: expected
    })
    assert.deepStrictEqual(scope.storedWorkingBox.min, [-20, -20, -20])
    assert.deepStrictEqual(scope.storedWorkingBox.max, [20, 20, 20])

    const expectedGap = OccurrenceMeshingSettings.buildDocumentMeshingScope(topology, rootScopes, options).gap
    const cachedGaps = OccurrenceMeshingSettings.withFaceGapCache(() => [
        OccurrenceMeshingSettings.buildDocumentMeshingScope(topology, rootScopes, options).gap,
        OccurrenceMeshingSettings.buildDocumentMeshingScope(topology, rootScopes, options).gap
    ])
    assert.deepStrictEqual(cachedGaps, [expectedGap, expectedGap])
})

test('unplaced document extrema preserve signed zero and void representations', () => {
    const faces = [[-0, -2, 3], [0, 4, -7]].map((vertex) => ({ bounds: [{ loopType: 'vertex', vertex }] }))
    const options = { pcurveBoundingFaces: faces }
    const parts = [[], [faces[0]], [], [faces[1]]]
    const bounds = new Map(parts.map((group, index) => [index, MeshingBounds.resolveFacesBoxAndGap(group, options)]))
    const whole = OccurrenceMeshingSettings.resolveDocumentFaceBounds(faces, bounds, options, null)
    assert.deepStrictEqual(whole, { ...MeshingBounds.resolveFacesBoxAndGap(faces, options), workingBox: null })
    assert.ok(Object.is(whole.box.min[0], -0))
    assert.ok(Object.is(whole.box.max[0], 0))
    assert.deepStrictEqual(OccurrenceMeshingSettings.resolveDocumentFaceBounds([], new Map(), {}, null), { ...MeshingBounds.resolveFacesBoxAndGap([]), workingBox: null })
})
