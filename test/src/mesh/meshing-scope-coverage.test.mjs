import { OccurrenceMeshingSettings } from '../../../src/mesh/settings/occurrence-settings.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Creates a minimal placed scope to exercise fallback selection. */
function scope(nodeIds, overrides = {}) {
    return { nodeIds: new Set(nodeIds), faces: [{}], box: { min: [0, 0, 0] }, ...overrides }
}

test('document topology maps remain available for any uncovered renderable occurrence or definition', () => {
    const definition = { id: 10, kind: 'part' }
    const instance = { id: 20, kind: 'instance', reference: definition }
    const topology = new Map([[10, { groups: [{}] }]])
    assert.equal(OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage([definition, instance], topology, [scope([10, 20])]), true)
    assert.equal(OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage([definition, instance], topology, [scope([20])]), false)
    assert.equal(OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage([definition, instance], topology, [scope([10])]), false)
    assert.equal(OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage([definition, instance], topology, []), false)
})

test('coverage ignores nonrenderable nodes and rejects empty or unbounded scopes', () => {
    const part = { id: 1, kind: 'part' }
    const topology = new Map([
        [1, { groups: [{}] }],
        [2, { groups: [] }]
    ])
    const nodes = [part, { id: 2, kind: 'part' }, { id: 3, kind: 'metadata' }]
    assert.equal(OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage(nodes, topology, [scope([1])]), true)
    assert.equal(OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage(nodes, topology, [scope([1], { faces: [] })]), false)
    assert.equal(
        OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage(nodes, topology, [scope([1], { box: { min: [Infinity, Infinity, Infinity] } })]),
        false
    )
    assert.equal(
        OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage(nodes, topology, [
            scope([1], {
                box: { min: [Infinity, Infinity, Infinity] },
                storedWorkingBox: { min: [1, 2, 3] }
            })
        ]),
        true
    )
})
