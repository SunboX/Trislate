import assert from 'node:assert/strict'
import test from 'node:test'

import { BsplineWireTolerances } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'
import { resolveTransferredCurveVertexTolerance } from '../../../src/mesh/sampler/wires/degenerated-surface-wire-edges.mjs'

/**
 * Creates a STEP line entity.
 * @param {number[]} origin Line origin.
 * @param {number[]} direction Direction ratios.
 * @param {number} magnitude Vector magnitude.
 * @returns {object} STEP-like LINE entity.
 */
function lineEntity(origin, direction, magnitude) {
    return {
        name: 'LINE',
        linkedArgs: [
            '',
            { name: 'CARTESIAN_POINT', linkedArgs: ['', origin] },
            { name: 'VECTOR', linkedArgs: ['', { name: 'DIRECTION', linkedArgs: ['', direction] }, magnitude] }
        ]
    }
}

/**
 * Creates a STEP circle entity in a plane parallel to XY.
 * @param {number} radius Circle radius.
 * @param {number} z Plane height.
 * @returns {object} STEP-like CIRCLE entity.
 */
function circleEntity(radius, z) {
    return {
        name: 'CIRCLE',
        linkedArgs: [
            '',
            {
                name: 'AXIS2_PLACEMENT_3D',
                linkedArgs: [
                    '',
                    { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, z]] },
                    { name: 'DIRECTION', linkedArgs: ['', [0, 0, 1]] },
                    { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }
                ]
            },
            radius
        ]
    }
}

/**
 * Builds owners whose edges leave their vertices off the curves by different gaps, with and
 * without retained ranges, so both the range lookup and the projection path are measured.
 * @returns {object[]} Owners in transfer order.
 */
function buildOwners() {
    const cubic = {
        repairedBsplineCurve: {
            type: 'bspline_curve',
            degree: 3,
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
            domain: [0, 1],
            controlPoints: [
                [0, 0, 0],
                [1, 0.5, 0],
                [2, 0.5, 0.1],
                [3, 0, 0]
            ],
            weights: null
        }
    }
    const edges = [
        // Retained range on a line whose vertices sit off the curve.
        {
            id: 1,
            startVertexId: 11,
            endVertexId: 12,
            start: [0, 0.003, 0],
            end: [2, -0.0004, 0],
            curve: lineEntity([0, 0, 0], [1, 0, 0], 2),
            transferredParameterRange: [0, 1]
        },
        // No range: the vertex is projected onto the line.
        {
            id: 2,
            startVertexId: 12,
            endVertexId: 13,
            start: [2, -0.0004, 0],
            end: [2, 3, 0.002],
            curve: lineEntity([2, 0, 0], [0, 1, 0], 1)
        },
        // A circle without range, and its vertices displaced radially.
        { id: 3, startVertexId: 13, endVertexId: 14, start: [1.0005, 0, 0.5], end: [0, 0.9991, 0.5], curve: circleEntity(1, 0.5) },
        // A B-spline without range: STEP transfer projection of each vertex.
        {
            id: 4,
            startVertexId: 14,
            endVertexId: 11,
            start: [0.0002, 0, 0],
            end: [3, 0.0007, 0],
            curve: cubic,
            vertexTolerances: [3e-3, 0]
        },
        // An edge without a describable curve keeps the base tolerance.
        { id: 5, startVertexId: 15, endVertexId: 15, start: [5, 5, 5], end: [5, 5, 5], curve: null, vertexTolerance: 0.25 }
    ]
    return [{ faceBoundEdges: [edges.slice(0, 3)] }, { faceBoundEdges: [edges.slice(2), [edges[0]]] }]
}

/**
 * Former state construction, measuring each edge twice at every endpoint.
 * @param {object[]} owners Owners in transfer order.
 * @param {object} settings Transfer settings.
 * @returns {{edgeToleranceById: Map<number, number>, vertexToleranceById: Map<number, number>, scale: number}} Reference state.
 */
function referenceState(owners, settings) {
    const scale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
    const state = { edgeToleranceById: new Map(), vertexToleranceById: new Map(), scale }
    const raise = (map, id, value) => {
        if (Number.isFinite(id) && Number.isFinite(value) && value > (map.get(id) ?? 0)) {
            map.set(id, value)
        }
    }
    for (const owner of owners) {
        for (const edge of owner.faceBoundEdges.flat()) {
            raise(state.edgeToleranceById, edge.id, 1e-7 / scale)
            for (const [endpoint, vertex] of [edge.startVertexId, edge.endVertexId].entries()) {
                const transferred = resolveTransferredCurveVertexTolerance(edge, edge, vertex, 1e-7 / scale, settings)
                const retained = edge.vertexTolerances?.[endpoint] ?? edge.vertexTolerance
                raise(state.vertexToleranceById, vertex, Math.max(transferred, Number(retained) || 0))
            }
        }
    }
    return state
}

for (const settings of [{ lengthUnitScale: 1 }, { lengthUnitScale: 25.4 }, { lengthUnitScale: 0.001, modelPrecision: 1e-9 }, {}]) {
    test(`one measurement per edge endpoint gives the former vertex tolerances, ${JSON.stringify(settings)}`, () => {
        const expected = referenceState(buildOwners(), { ...settings })
        const actual = BsplineWireTolerances.createWireToleranceState(buildOwners(), { ...settings })
        assert.equal(actual.scale, expected.scale)
        for (const name of ['edgeToleranceById', 'vertexToleranceById']) {
            assert.deepEqual([...actual[name].keys()], [...expected[name].keys()])
            for (const [id, value] of expected[name]) {
                assert.ok(Object.is(actual[name].get(id), value), `${name} ${id}: ${actual[name].get(id)} !== ${value}`)
            }
        }
        // The fixture measures real gaps, not only the base tolerance.
        assert.ok(actual.vertexToleranceById.get(11) > 0.0029)
        assert.ok(actual.vertexToleranceById.get(13) > 0.0019)
        assert.equal(actual.vertexToleranceById.get(15), 0.25)
    })
}

test('a single supplied edge measures exactly what the same edge supplied twice measures', () => {
    for (const owner of buildOwners()) {
        for (const edge of owner.faceBoundEdges.flat()) {
            for (const vertex of [edge.startVertexId, edge.endVertexId, -1]) {
                for (const base of [1e-7, 0.01, 0]) {
                    const settings = { lengthUnitScale: 25.4 }
                    const twice = resolveTransferredCurveVertexTolerance(edge, edge, vertex, base, settings)
                    const once = resolveTransferredCurveVertexTolerance(edge, null, vertex, base, settings)
                    assert.ok(Object.is(once, twice), `edge ${edge.id} vertex ${vertex}: ${once} !== ${twice}`)
                }
            }
        }
    }
})

test('wire transfer respects existing tolerances and applies both occurrences of a closed vertex', () => {
    const state = { scale: 1, edgeToleranceById: new Map([[7, 0.01]]), vertexToleranceById: new Map([[1, 0.02]]) }
    const edge = {
        id: 7,
        curve: circleEntity(1, 0),
        startVertexId: 1,
        endVertexId: 1,
        start: [1, 0, 0],
        end: [1, 0, 0],
        vertexTolerances: [0.001, 0.03]
    }
    const next = { ...edge, id: 8, endVertexId: 2, vertexTolerances: [0.002, 0.004] }
    const owners = [{ faceBoundEdges: [[edge], [], [next]] }]
    const updated = BsplineWireTolerances.createWireToleranceState(owners, { lengthUnitScale: 1 }, state)
    assert.equal(updated, state)
    assert.deepEqual([...updated.edgeToleranceById], [[7, 0.01], [8, 1e-7]])
    assert.deepEqual([...updated.vertexToleranceById], [[1, 0.03], [2, 0.004]])
})
