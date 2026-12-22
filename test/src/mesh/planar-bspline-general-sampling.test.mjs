import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'

test('planar B-spline meshing derives active vertices from the edge walk and triangulator', async () => {
    const source = await fs.readFile(
        new URL('../../../src/mesh/sampler/planar/loops/single-loop-entry.mjs', import.meta.url),
        'utf8'
    )
    assert.doesNotMatch(
        source,
        /\b(?:positions|classifierPositions|activePositions)\.length\s*!==\s*\d+/,
        'A retained planar node count must not select a captured mesh family'
    )
    assert.doesNotMatch(
        source,
        /classifierPositions\.slice\(\s*\d+\s*,\s*\d+\s*\)/,
        'The active triangulation must not come from a captured vertex subset'
    )
    assert.doesNotMatch(
        source,
        /poleCount\s*===\s*\d+\s*&&\s*knotCount\s*===\s*\d+/,
        'Curve cardinality alone cannot establish an endpoint-only tessellation'
    )
})

test('planar mesh-repair amplification does not select geometric fingerprints', async () => {
    const source = await fs.readFile(
        new URL('../../../src/mesh/sampler/sampling/shared-edge-classifier-sampling.mjs', import.meta.url),
        'utf8'
    )
    assert.doesNotMatch(
        source,
        /hasAlignedSiblingPlaneCylinderOwner|dot3\(|\.zAxis/,
        'Only intersections of parameter curves should trigger finer sampling here'
    )
})
