import { BsplineNodeRegistry } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { allocateBsplineSurfaceWireReplay } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'

/** Creates an anisotropic bilinear support with independent document and output units. */
function surfaceAtScale(scale) {
    return {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 10 / scale, 0]
            ],
            [
                [200 / scale, 0, 0],
                [200 / scale, 10 / scale, 0]
            ]
        ]
    }
}

/** Creates prepared stored-parameter chains independently of node allocation. */
function prepareWire(uvs, coordinateOffset = 0) {
    const samples = uvs.map((uv, index) => ({ uv, position: [coordinateOffset + index, coordinateOffset, 0] }))
    return {
        classifierLoop: samples,
        edges: samples.map(() => ({ curveMatchesEdgeOrientation: true })),
        healedEdgeSampleChains: samples.map((sample, index) => ({
            sourceIndex: index,
            reversed: false,
            samples: [sample, samples[(index + 1) % samples.length]]
        })),
        isOuterWire: coordinateOffset === 0,
        lackingPcurveJunctionCount: 0
    }
}

for (const scale of [1, 25.4, 304.8]) {
    test(`B-spline frontier node identity follows reference scaled UV tolerance at working scale ${scale}`, () => {
        const classifier = [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1]
        ]
        const registry = BsplineNodeRegistry.createNodeRegistry(surfaceAtScale(scale), classifier, { lengthUnitScale: scale })
        assert.equal(registry.register([0.5, 0.5]), 0)
        // The proximity check uses Euclidean distance in scaled UV coordinates. The
        // parameter-span tolerance dominates the anisotropic derivative bound.
        assert.equal(registry.register([0.5 + 1e-8, 0.5 + 1e-8]), 0)
        assert.equal(registry.register([0.5 + 2e-7, 0.5]), 1)
        assert.equal(registry.register([0.5, 0.6]), 2)
    })
}

test('one B-spline face shares reference node identity across wires and retains the first XYZ', () => {
    const outer = prepareWire([
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1]
    ])
    const inner = prepareWire(
        [
            [1e-8, 1e-8],
            [0.2, 0.4],
            [0.4, 0.2]
        ],
        100
    )
    const originalClassifier = structuredClone(inner.classifierLoop)
    const context = {
        samples: [],
        registry: BsplineNodeRegistry.createNodeRegistry(
            surfaceAtScale(1),
            [...outer.classifierLoop, ...inner.classifierLoop].map((s) => s.uv)
        )
    }
    const first = allocateBsplineSurfaceWireReplay(outer, context)
    const second = allocateBsplineSurfaceWireReplay(inner, context)
    assert.equal(first.meshBoundaryLoop, second.meshBoundaryLoop)
    assert.equal(context.samples.length, 6)
    assert.deepEqual(context.samples[0].uv, [0, 0])
    assert.deepEqual(context.samples[0].position, [0, 0, 0])
    assert.deepEqual(inner.classifierLoop, originalClassifier)
    assert.ok(second.constraintEdges.some((edge) => edge.includes(0)))
    assert.ok(second.constraintEdges.every(([firstIndex, lastIndex]) => firstIndex !== lastIndex))
})
