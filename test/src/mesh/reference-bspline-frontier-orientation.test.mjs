import assert from 'node:assert/strict'
import test from 'node:test'
import { allocateBsplineSurfaceWireReplay } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'
import { createUvNodeRegistry } from '../../../src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'
import { sampleBsplineTrimControlReplay } from '../../../src/mesh/sampler/bspline/trim-control-replay.mjs'

/** Builds prepared pcurve occurrences whose direction is independent of polygon area. */
function prepareWire(clockwise, isOuterWire, reverseStoredCurve) {
    const corners = [
        [2, -3],
        [5, -3],
        [5, 1],
        [2, 1]
    ]
    if (clockwise) corners.reverse()
    const samples = corners.map((uv) => ({ uv, position: [...uv, 0] }))
    return {
        edges: samples.map(() => ({ curveMatchesEdgeOrientation: !reverseStoredCurve })),
        healedEdgeSampleChains: samples.map((sample, sourceIndex) => ({
            sourceIndex,
            reversed: false,
            samples: [sample, samples[(sourceIndex + 1) % samples.length]]
        })),
        classifierLoop: samples,
        isOuterWire
    }
}

test('unsupported B-spline replay inputs do not claim a completed empty reference frontier', () => {
    for (const [face, surface] of [
        [{ bounds: [] }, { type: 'bspline_surface' }],
        [{ bounds: [{ edges: [] }] }, { type: 'bspline_surface' }],
        [{ bounds: [{ edges: [] }] }, { type: 'plane' }]
    ]) {
        const sample = sampleBsplineTrimControlReplay(face, surface, {})
        assert.equal(sample.replayComplete, undefined)
        assert.deepEqual(sample.indices, [])
    }
})

/** Maps allocated links back to directed pcurve coordinates without losing orientation. */
function directedUvLinks(links, samples) {
    return links.map((pair) => pair.map((index) => samples[index].uv.join(',')).join('>')).sort()
}

for (const clockwise of [false, true]) {
    for (const isOuterWire of [false, true]) {
        for (const reverseStoredCurve of [false, true]) {
            test(`B-spline frontier retains pcurve orientation ${JSON.stringify({ clockwise, isOuterWire, reverseStoredCurve })}`, () => {
                const wire = prepareWire(clockwise, isOuterWire, reverseStoredCurve)
                const context = { samples: [], registry: createUvNodeRegistry(1e-12, 1e-12) }
                const actual = allocateBsplineSurfaceWireReplay(wire, context)
                const expected = wire.healedEdgeSampleChains
                    .map((chain) => chain.samples.map((sample) => sample.uv.join(',')).join('>'))
                    .sort()
                // Mesh link insertion uses the stored pcurve orientation. It does
                // not repair its material side by guessing from outer/hole signed area.
                assert.deepEqual(directedUvLinks(actual.constraintEdges, context.samples), expected)
                assert.deepEqual(directedUvLinks(actual.boundaryConstraintEdges, context.samples), expected)
                assert.equal(context.samples.length, 4)
            })
        }
    }
}

for (const reverseStoredCurve of [false, true]) {
    test(`opposing pcurve occurrences retain their own registration directions ${JSON.stringify({ reverseStoredCurve })}`, () => {
        const wire = prepareWire(false, true, reverseStoredCurve)
        const first = wire.healedEdgeSampleChains[0]
        // Separate physical edges may collapse onto the same UV node pair after
        // healing. Mesh link insertion retains the first occurrence's direction. A later
        // occurrence must not rewrite it through an undirected-key lookup.
        wire.edges.push({ curveMatchesEdgeOrientation: !reverseStoredCurve })
        wire.healedEdgeSampleChains.push({
            sourceIndex: wire.edges.length - 1,
            reversed: false,
            samples: first.samples.slice().reverse()
        })
        const context = { samples: [], registry: createUvNodeRegistry(1e-12, 1e-12) }
        const actual = allocateBsplineSurfaceWireReplay(wire, context)
        const firstDirection = actual.constraintEdges[0]
        const lastDirection = actual.constraintEdges.at(-1)
        assert.deepEqual(lastDirection, firstDirection.slice().reverse())
        assert.deepEqual(
            firstDirection.map((index) => context.samples[index].uv),
            first.samples.map((sample) => sample.uv)
        )
        assert.equal(context.samples.length, 4)
    })
}
