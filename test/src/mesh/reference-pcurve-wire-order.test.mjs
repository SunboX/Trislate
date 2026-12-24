import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { PcurveWireOrder } from '../../../src/mesh/sampler/pcurves/wire-order.mjs'
import { EdgeSampleChainUtils } from '../../../src/mesh/sampler/sampling/edge-sample-parameters.mjs'
import {
    resolveAnalyticWorkingWireOccurrences,
    resolveAnalyticWorkingWireOrder
} from '../../../src/mesh/sampler/wires/mesh-repair-tolerance-map.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})

/** Creates separated polygon loops with varied winding, phase, input order and endpoint gaps. */
function wireEdges(variant) {
    const edges = []
    for (let loop = 0; loop < 2 + (variant % 2); loop += 1) {
        const count = 3 + ((variant + loop) % 4)
        const vertices = Array.from({ length: count }, (unused, index) => {
            const angle = 0.17 * variant + ((variant % 3 === 0 ? -1 : 1) * index * Math.PI * 2) / count
            return [loop * (4 + variant / 9) + Math.cos(angle), Math.sin(angle) * (1 + loop / 3)]
        })
        edges.push(
            ...vertices.map((point, index) => [
                point,
                vertices[(index + 1) % vertices.length].map((value, axis) => value + (variant % 4 === 0 ? 1e-8 : 0) * (axis ? 1 : -1))
            ])
        )
    }
    const rotation = variant % edges.length
    const rotated = [...edges.slice(rotation), ...edges.slice(0, rotation)]
    return variant % 2 ? rotated.reverse().map((edge) => edge.toReversed()) : rotated
}

for (const variant of Array.from({ length: 16 }, (unused, index) => index)) {
    test(`reference pcurve ordering joins separated loops for geometric variation ${variant}`, async () => {
        const edges = wireEdges(variant)
        const expected = (await referencePromise).TracePcurveWireOrder({ edges })
        assert.equal(expected.success, true)
        const chains = edges.map((edge) => edge.map((uv) => ({ uv, position: [...uv, 0] })))
        const original = structuredClone(chains)
        const ordered = EdgeSampleChainUtils.orderConnectedWire(chains)
        assert.deepEqual(
            ordered.map((chain) => (chain.sourceIndex + 1) * (chain.reversed ? -1 : 1)),
            expected.indices
        )
        assert.deepEqual(chains, original)
        assert.equal(new Set(ordered.map((chain) => chain.sourceIndex)).size, edges.length)
    })
}

test('endpoint-only ordering matches the compiled solver on open, closed, reversed and repeated pcurve occurrences', async () => {
    const reference = await referencePromise
    const { orderWireIndices, orderConnectedWire } = EdgeSampleChainUtils
    for (const count of [1, 2, 5, 11]) {
        for (const closed of [false, true]) {
            const vertices = Array.from({ length: count + 1 }, (unused, index) => {
                const uv = [Math.cos(0.3 + index * 0.4), Math.sin(0.8 + index * index * 0.2)]
                return { uv, position: [...uv, index] }
            })
            if (closed) vertices[count] = vertices[0]
            const interior = { uv: [17, 18], position: [19, 20, 21], parameter: 12 }
            for (const repeat of [false, true]) {
                const chains = Array.from({ length: count }, (unused, index) => [vertices[index], interior, vertices[index + 1]])
                if (repeat) chains.splice(Math.floor(count / 2), 0, chains[0], [vertices[0], interior, vertices[0]])
                for (const reverse of [false, true]) {
                    const input = chains.map((chain, index) => (reverse && index % 2 === 0 ? chain.toReversed() : chain))
                    const expected = reference.TracePcurveWireOrder({ edges: input.map((chain) => [chain[0].uv, chain.at(-1).uv]) })
                    assert.equal(expected.success, true)
                    const before = structuredClone(input)
                    const indices = orderWireIndices(input)
                    assert.deepEqual(indices.map(({ sourceIndex, reversed }) => (sourceIndex + 1) * (reversed ? -1 : 1)), expected.indices)
                    const ordered = orderConnectedWire(input)
                    assert.deepEqual(ordered.map(({ reversed, sourceIndex }) => ({ reversed, sourceIndex })), indices)
                    for (const { samples } of ordered) {
                        samples[0].uv[0] = 99
                        samples.at(-1).position[0] = 99
                        samples[1].uv[0] = 99
                    }
                    assert.deepEqual(input, before)
                }
            }
        }
    }
})

test('reference working wire order reads only endpoint pcurves and preserves the empty wire', () => {
    const chains = wireEdges(2).map((edge) => [{ uv: edge[0] }, null, { uv: edge[1] }])
    for (const reverse of [false, true]) {
        assert.deepEqual(
            resolveAnalyticWorkingWireOrder(chains, reverse),
            resolveAnalyticWorkingWireOrder(chains.map((chain) => [chain[0], chain.at(-1)]), reverse)
        )
    }
    assert.deepEqual(resolveAnalyticWorkingWireOrder([], false), [])
    assert.equal(resolveAnalyticWorkingWireOrder([[{ uv: [2, 3] }]], false), null)
    assert.deepEqual(EdgeSampleChainUtils.orderWireIndices(null), [])
})

test('analytic classifiers traverse each signed occurrence of the published physical wire', async () => {
    const reference = await referencePromise
    for (let variation = 0; variation < 8; variation++) {
        const chains = wireEdges(variation).map((edge, index) => {
            const points = index % 3 === 0 ? edge.toReversed() : edge
            return points.map((uv) => ({ uv }))
        })
        for (const reverse of [false, true]) {
            const sourceOrder = chains.map((unused, index) => index)
            if (reverse) sourceOrder.reverse()
            const expandedOrder = [...sourceOrder.slice(1), sourceOrder[0]]
            for (const physicalOrder of [null, expandedOrder]) {
                const order = physicalOrder ?? sourceOrder
                const edges = order.map((index) => {
                    const samples = reverse ? chains[index].toReversed() : chains[index]
                    return samples.map(({ uv }) => [uv[0], uv[1] * 2.5])
                })
                const expected = reference.TracePcurveWireOrder({ edges })
                assert.equal(expected.success, true)
                assert.deepEqual(
                    resolveAnalyticWorkingWireOccurrences(chains, reverse, [1, 2.5], physicalOrder),
                    expected.indices.map((index) => ({ sourceIndex: order[Math.abs(index) - 1], reversed: reverse !== (index < 0) }))
                )
            }
        }
    }
})

test('full wire healing keeps each returned occurrence and its positions and UVs independently mutable', () => {
    const point = { uv: [1, 2], position: [1, 2, 3] }
    const chain = { samples: [point, point, point] }
    const { healOrderedWire } = EdgeSampleChainUtils
    const [first, second] = healOrderedWire([chain, chain])
    first.samples[0].uv[0] = 4
    first.samples[1].position[0] = 5
    assert.deepEqual(first.samples.at(-1), point)
    assert.deepEqual(second, chain)
    assert.deepEqual(point, { uv: [1, 2], position: [1, 2, 3] })
})

test('reference pcurve wire oracle rejects malformed endpoint descriptors', async () => {
    const reference = await referencePromise
    for (const input of [
        null,
        {},
        { edges: 17 },
        { edges: [[0, 1]] },
        {
            edges: [
                [
                    [0, 0],
                    [1, Infinity]
                ]
            ]
        },
        {
            edges: [
                [
                    [0, 0],
                    [1, 1]
                ]
            ],
            keepLoops: 1
        }
    ]) {
        assert.equal(reference.TracePcurveWireOrder(input).success, false)
    }
    const empty = reference.TracePcurveWireOrder({ edges: [] })
    assert.equal(empty.success, true)
    assert.deepEqual(empty.indices, [])
})

test('edges with a fixed direction follow each other like in a search over all remaining ones', () => {
    let state = 11
    /**
     * Returns the next pseudo-random number.
     * @returns {number} Value from 0 to 1.
     */
    const random = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
    for (let round = 0; round < 600; round += 1) {
        const count = 1 + Math.floor(40 * random())
        // Points on a coarse grid repeat and have equal distances.
        const cells = [3, 20, 1e9][round % 3]
        const [begins, ends] = [0, 1].map(() =>
            Array.from({ length: count }, () => [Math.floor(cells * random()) / 4, Math.floor(cells * random()) / 4])
        )
        const expected = [0]
        while (expected.length < count) {
            const [u, v] = ends[expected.at(-1)]
            const gaps = begins.map((begin, index) => (expected.includes(index) ? Infinity : Math.hypot(begin[0] - u, begin[1] - v)))
            expected.push(gaps.indexOf(Math.min(...gaps)))
        }
        for (const axis of [0, 1]) {
            assert.deepEqual(PcurveWireOrder.resolveNearestOrder(begins, ends, axis), expected, `Round ${round}, axis ${axis}`)
        }
    }
})
