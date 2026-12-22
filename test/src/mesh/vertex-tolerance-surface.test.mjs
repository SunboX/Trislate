import test from 'node:test'
import assert from 'node:assert/strict'

import { BsplineWireTolerances } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'

/**
 * Builds a curved biquadratic support with signed-zero coordinates and a zero knot origin.
 * @returns {object} New B-spline surface descriptor in source units.
 */
function buildSurface() {
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        controlPoints: Array.from({ length: 4 }, (_, u) =>
            Array.from({ length: 3 }, (_, v) => [u * 0.31 - 0.4, v * 0.47 + (u === 0 ? -0 : 0.05), Math.sin(u + v) * 0.2])
        ),
        uKnotVector: [0, 0, 0, 0.4, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1]
    }
}

/**
 * Builds one bound with endpoint coordinates near the surface and pcurve samples whose UVs
 * include +0, -0, knot values and extrapolated parameters.
 * @returns {{edges: object[], chains: object[][]}} Source-oriented edges and samples.
 */
function buildWire() {
    const uvs = [
        [0, 0],
        [-0, 0.5],
        [0.4, -0],
        [1, 1],
        [1.05, 0.25],
        [-0, -0]
    ]
    const edges = []
    const chains = []
    for (let index = 0; index < uvs.length - 1; index += 1) {
        const start = uvs[index]
        const end = uvs[index + 1]
        edges.push({
            id: 100 + index,
            startVertexId: index,
            endVertexId: (index + 1) % (uvs.length - 1),
            start: [start[0] * 0.9 - 0.39, start[1] * 0.94 + 0.01, 0.05 * index],
            end: [end[0] * 0.9 - 0.4, end[1] * 0.93, -0.03 * index]
        })
        chains.push([{ uv: start.slice() }, { uv: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2] }, { uv: end.slice() }])
    }
    return { edges, chains }
}

/**
 * Creates mutable topological tolerances in source units.
 * @param {number} scale Reference working units per source unit.
 * @returns {{scale: number, edgeToleranceById: Map<number, number>, vertexToleranceById: Map<number, number>, replacedVertexIds: Set<number>}} State.
 */
function buildState(scale) {
    return {
        scale,
        edgeToleranceById: new Map([[101, 0.002]]),
        vertexToleranceById: new Map([[2, 0.5]]),
        replacedVertexIds: new Set()
    }
}

for (const scale of [1, 25.4, 0.001, 1 / 3]) {
    test(`vertex tolerance passes sharing one working support match fresh copies at scale ${scale}`, () => {
        const surface = buildSurface()
        const reference = buildState(scale)
        const shared = buildState(scale)
        const first = buildWire()
        const second = buildWire()
        // A second pass with moved samples, as after wire gap repair, reads parameters already cached.
        second.chains.forEach((chain, index) => {
            chain[chain.length - 1].uv = index % 2 ? [chain.at(-1).uv[0], -0] : chain.at(-1).uv
        })

        BsplineWireTolerances.updateWireVertexTolerances(first.edges, first.chains, surface, {}, reference)
        BsplineWireTolerances.updateWireVertexTolerances(second.edges, second.chains, surface, {}, reference)

        const workingSurface = BsplineWireTolerances.resolveVertexToleranceSurface(surface, scale)
        assert.equal(workingSurface === surface, scale === 1)
        BsplineWireTolerances.updateWireVertexTolerances(first.edges, first.chains, surface, {}, shared, workingSurface)
        BsplineWireTolerances.updateWireVertexTolerances(second.edges, second.chains, surface, {}, shared, workingSurface)

        assert.deepEqual([...shared.vertexToleranceById.keys()], [...reference.vertexToleranceById.keys()])
        for (const [id, tolerance] of reference.vertexToleranceById) {
            assert.ok(Object.is(shared.vertexToleranceById.get(id), tolerance), `vertex ${id}`)
        }
        assert.deepEqual([...shared.replacedVertexIds], [...reference.replacedVertexIds])
        assert.deepEqual(surface, buildSurface())
    })
}
