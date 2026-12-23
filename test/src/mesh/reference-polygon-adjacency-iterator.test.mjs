import { ReplayNodeLinkIteration } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildCurvedStripShell } from '../helpers/curved-strip-shell.mjs'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { materializeClosedSplineTrims } from '../helpers/explicit-closed-spline-trims.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

// List node removal changes the live predecessor, but its incremental
// allocator keeps the removed node and its next pointer alive for other iterators.
test('reference node iterator follows removed current and next links', () => {
    const links = new Map([[0, [1, 2, 3, 4]]])
    ReplayNodeLinkIteration.beginLinkIteration(links)
    try {
        const iterator = ReplayNodeLinkIteration.iterateLinks(links, 0)
        assert.equal(iterator.next().value, 1)
        ReplayLinks.removeMeshNodeEdge(links, 0, 1)
        ReplayLinks.removeMeshNodeEdge(links, 0, 2)
        assert.deepEqual([...iterator], [2, 3, 4])
        assert.deepEqual([...ReplayNodeLinkIteration.iterateLinks(links, 0)], [3, 4])
    } finally {
        ReplayNodeLinkIteration.endLinkIteration(links)
    }
})

test('reference node iterator skips future links removed from a live predecessor', () => {
    const links = new Map([[0, [1, 2, 3, 4]], [1, [5, 6]]])
    ReplayNodeLinkIteration.beginLinkIteration(links)
    try {
        const iterator = ReplayNodeLinkIteration.iterateLinks(links, 0)
        assert.equal(iterator.next().value, 1)
        ReplayLinks.removeMeshNodeEdge(links, 0, 2)
        ReplayLinks.removeMeshNodeEdge(links, 1, 5)
        assert.deepEqual([...iterator], [3, 4])
        assert.deepEqual([...ReplayNodeLinkIteration.iterateLinks(links, 1)], [6])
    } finally {
        ReplayNodeLinkIteration.endLinkIteration(links)
    }
    assert.deepEqual([...ReplayNodeLinkIteration.iterateLinks(links, 0)], [1, 3, 4])
})

test('frontier polygon cleanup preserves reference fine mesh and normals', async () => {
    const bytes = buildCurvedStripShell()
    const wasmFactory = createRequire(import.meta.url)(REFERENCE_MODULE)
    const reference = await wasmFactory()
    const parameters = { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.25 }
    const referenceResult = reference.ReadStepFile(materializeClosedSplineTrims(bytes, parameters), parameters)
    const sourceResult = await ReadStepFile(bytes, parameters)
    const comparison = compareReferenceResults(sourceResult, referenceResult, { strictRender: true, exactAttributes: true })
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
})
