import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { MeshSplineOccurrences } from '../../../src/mesh/sampler/wires/mesh-repair-tolerance-map.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Constructs a rational linear pcurve on a B-spline support.
 * @param {number[]} a Initial point in UV space.
 * @param {number[]} b Terminal point in UV space.
 * @returns {object} New independently editable two-pole curve with unit knot interval.
 */
function pcurve(a, b) {
    return {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: [a.slice(), b.slice()],
        weights: [1, 1],
        knotVector: [0, 0, 1, 1],
        domain: [0, 1]
    }
}

/**
 * Builds a closed three-edge wire. The stale sample UVs distinguish evaluating
 * the stored pcurves from trusting coordinates sampled before topology repair.
 * @returns {{edges:object[], curves:object[], wire:{edges:object[], chains:object[][]}}} Bound, pcurves and completed wire.
 */
function createShape() {
    const points = [
        [-0, 0, 0],
        [2, 0, 0],
        [0, 2, 0]
    ]
    const edges = points.map((_, i) => ({
        id: i + 1,
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: [0, 1],
        matchingDomain: true
    }))
    const curves = points.map((a, i) => pcurve(a, points[(i + 1) % points.length]))
    const chains = curves.map((curve) => [0, 1].map((parameter) => ({ parameter, pcurve: curve, uv: [999, 999] })))
    return { edges, curves, wire: { edges: edges.slice(), chains } }
}
test('reconstructed 2D curve values control forward, reversed and double-reversed wire order', () => {
    const { edges, wire } = createShape()
    const refs = MeshSplineOccurrences.capture(edges, wire, true, true)
    const reversed = MeshSplineOccurrences.capture(edges, wire, true, false)
    wire.computedOrientationReversed = true
    const twice = MeshSplineOccurrences.capture(edges, wire, true, false)
    assert.deepEqual(
        refs.map((x) => x.sourceIndex),
        [0, 1, 2]
    )
    assert.deepEqual(
        reversed.map((x) => x.sourceIndex),
        [2, 1, 0]
    )
    assert.deepEqual(
        twice.map((x) => x.sourceIndex),
        [0, 1, 2]
    )
})
test('a new independent evaluator receives privately editable coordinates and signed zeros', () => {
    const { edges, curves, wire } = createShape()
    const records = MeshSplineOccurrences.capture(edges, wire, true, true)
    assert.ok(Object.isFrozen(records))
    assert.ok(records.every(Object.isFrozen))
    const before = records[0].copyPcurve()
    assert.ok(Object.is(before.controlPoints[0][0], -0))
    curves[0].controlPoints[0][0] = 47
    before.weights[0] = 9
    before.controlPoints[0][0] = 11
    const restored = records[0].copyPcurve()
    assert.equal(restored.weights[0], 1)
    assert.ok(Object.is(restored.controlPoints[0][0], -0))
})
for (const [label, modify] of [
    [
        'later physical trim',
        ({ edges }) => {
            edges[0].transferredParameterRange = [0.25, 1]
        }
    ],
    [
        'changed signed lower bound',
        ({ edges }) => {
            edges[0].transferredParameterRange = [-0, 1]
        }
    ],
    [
        'replacement occurrence',
        ({ wire }) => {
            wire.edges[0] = { ...wire.edges[0] }
        }
    ],
    [
        'endpoint representations differ',
        ({ wire }) => {
            wire.chains[0][1].pcurve = { ...wire.chains[0][0].pcurve }
        }
    ],
    [
        'different pcurve/C3D ranges',
        ({ edges }) => {
            edges[0].matchingDomain = false
        }
    ],
    [
        'missing current pcurve',
        ({ wire }) => {
            delete wire.chains[1][0].pcurve
        }
    ],
    [
        'added natural bounds',
        ({ wire }) => {
            wire.computedNaturalBoundaryRequired = true
        }
    ]
]) {
    test('ineligible ' + label + ' preserves both independent inputs', () => {
        const shape = createShape()
        modify(shape)
        const before = structuredClone(shape)
        assert.equal(MeshSplineOccurrences.capture(shape.edges, shape.wire, true, true), null)
        assert.deepEqual(shape, before)
    })
}
test('an unregistered external model rejects before reading its face or settings', () => {
    const unreadable = new Proxy(
        {},
        {
            get() {
                throw new Error('unexpected topology access')
            }
        }
    )
    assert.equal(MeshSplineOccurrences.prepare(unreadable, new Map(), unreadable), null)
})
test('a stored linear pcurve on a 3D spline preserves its interval and returns independent coordinates', () => {
    const { edges, wire } = createShape()
    const line = { type: 'line', origin: [-0, 0], direction: [2, 0], domain: [0, 1] }
    wire.chains[0].forEach((sample) => {
        sample.pcurve = line
    })
    delete edges[0].transferredParameterRange
    const records = MeshSplineOccurrences.capture(edges, wire, true, true, [
        [0, 1],
        [0, 1],
        [0, 1]
    ])
    assert.equal(records[0].copyPcurve().type, 'line')
    records[0].copyPcurve().direction[0] = 7
    assert.equal(line.direction[0], 2)
    assert.equal(records[0].copyPcurve().direction[0], 2)
})

test('trimmed pcurve occurrence order follows the compiled wire ordering on the forward face', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )()
    const { edges, wire } = createShape()
    // Each underlying curve is longer than its physical interval. The coordinates
    // stored in the old samples are stale, while [1, 2] closes the retained wire.
    const vertices = [
        [0, 1],
        [2, 3],
        [4, -1]
    ]
    const indices = [1, 0, 2]
    const physical = indices.map((index, i) => {
        const begin = vertices[index]
        const end = vertices[(index + 1) % vertices.length]
        const direction = end.map((value, axis) => value - begin[axis])
        const curve = { type: 'line', origin: begin.map((value, axis) => value - direction[axis]), direction }
        edges[i].transferredParameterRange = [1, 2]
        wire.chains[i] = [1, 2].map((parameter) => ({ parameter, uv: [9, -9], pcurve: curve }))
        return [begin, end]
    })
    for (const faceSense of [true, false]) {
        const orderedEndpoints = faceSense ? physical : physical.toReversed().map((pair) => pair.toReversed())
        const output = reference.TracePcurveWireOrder({ edges: orderedEndpoints })
        assert.equal(output.success, true)
        const sourceIndices = output.indices.map((signed) => (faceSense ? Math.abs(signed) - 1 : edges.length - Math.abs(signed)))
        const records = MeshSplineOccurrences.capture(edges, wire, faceSense, true)
        assert.deepEqual(
            records.map((entry) => entry.sourceIndex),
            sourceIndices
        )
    }
})
