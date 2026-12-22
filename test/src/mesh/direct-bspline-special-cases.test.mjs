import { PcurveWireHealing } from '../../../src/mesh/sampler/pcurves/wire-healing.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { EdgeSampleChainUtils } from '../../../src/mesh/sampler/sampling/edge-sample-chain-utils.mjs'

test('six-edge B-spline wire merging preserves reference wire order independently of seam lengths', () => {
    const uvs = [[0, 0], [4, 0], [4, 3], [3, 3], [3, 1], [0, 1]]
    const chains = uvs.map((uv, index) => ({
        samples: [uv, uvs[(index + 1) % uvs.length]].map((point) => ({
            position: [...point, 0],
            uv: point.slice()
        }))
    }))
    // Wire ordering starts from edge 1 and extends the connected pcurve wire.
    const referenceOrder = EdgeSampleChainUtils.orderConnectedWire(chains.map((chain) => chain.samples))
    const healed = EdgeSampleChainUtils.healOrderedWire(referenceOrder)
    assert.deepEqual(referenceOrder.map((chain) => chain.sourceIndex), [0, 1, 2, 3, 4, 5])
    assert.deepEqual(healed.map((chain) => chain.samples[0].uv), uvs)
})

test('ordered B-spline boundary merge copies neighboring pcurve endpoint ownership', () => {
    const chains = [
        {
            samples: [
                { position: [0, 0, 0], uv: [1.000002, 0] },
                { position: [1, 0, 0], uv: [1, 1] }
            ]
        },
        {
            samples: [
                { position: [1, 0, 0], uv: [1, 1.000004] },
                { position: [1, 1, 0], uv: [0, 1] }
            ]
        },
        {
            samples: [
                { position: [1, 1, 0], uv: [0, 1] },
                { position: [0, 1, 0], uv: [0, 0] }
            ]
        },
        {
            samples: [
                { position: [0, 1, 0], uv: [0, 0] },
                { position: [0, 0, 0], uv: [1, 0] }
            ]
        }
    ]

    const boundaryLoop = EdgeSampleChainUtils.healOrderedWire(chains).map((chain) => chain.samples[0])

    assert.equal(boundaryLoop[0].uv[0], 1)
    assert.equal(boundaryLoop[0].uv[1], 0)
    assert.equal(boundaryLoop[1].uv[0], 1)
    assert.equal(boundaryLoop[1].uv[1], 1.000004)
})

test('ordered B-spline boundary merge propagates averaged pcurve endpoint control deltas', () => {
    const pcurve = {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: [
            [0, 0, 0],
            [1.002, 0, 0]
        ],
        knotVector: [0, 0, 1, 1],
        weights: null,
        domain: [0, 1]
    }
    const chains = [
        {
            samples: [
                { position: [0, 0, 0], uv: [0, 0], parameter: 0, pcurve },
                { position: [0.5, 0, 0], uv: [0.501, 0], parameter: 0.5, pcurve },
                { position: [1, 0, 0], uv: [1.002, 0], parameter: 1, pcurve }
            ]
        },
        {
            samples: [
                { position: [1, 0, 0], uv: [1, 0] },
                { position: [1, 1, 0], uv: [1, 1] }
            ]
        },
        {
            samples: [
                { position: [1, 1, 0], uv: [1, 1] },
                { position: [0, 1, 0], uv: [0, 1] }
            ]
        },
        {
            samples: [
                { position: [0, 1, 0], uv: [0, 1] },
                { position: [0, 0, 0], uv: [0, 0] }
            ]
        }
    ]

    const harmonizedChains = PcurveWireHealing.averageCoincidentBoundaryChainJunctionUvs(chains)

    assert.ok(Math.abs(harmonizedChains[0].samples[1].uv[0] - 0.5005) <= 1e-15)
    assert.equal(harmonizedChains[0].samples[1].uv[1], 0)
    assert.ok(Math.abs(harmonizedChains[0].samples[2].uv[0] - 1.001) <= 1e-15)
    assert.ok(Math.abs(harmonizedChains[1].samples[0].uv[0] - 1.001) <= 1e-15)
})
