import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'
import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/replay-state-export.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


for (const direction of [[1, 0], [0, 1], [1, 1]]) {
    test(`rejected collinear circle detaches its allocated triangle along ${direction}`, () => {
        const points = [0, 1, 3].map((parameter) => direction.map((coordinate) => parameter * coordinate))
        points.push([-direction[1], direction[0]])
        const state = ReplayTriangles.createState([], new Set())
        state.computedCircleSelection = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)

        // Triangle insertion allocates the element before registering the circumcircle.
        // Its failed circle removes the element, preserving nodes, links and IDs.
        const rejectedId = ReplayTriangles.addTriangleFromNodes(state, [0, 1, 2], new Set())
        assert.equal(state.triangles.has(rejectedId), false)
        assert.equal(state.links.size, 3)
        assert.ok([...state.links.values()].every((link) => link.triangleIds.length === 0))
        assert.deepEqual(ReplayStateExport.exportTriangulation(state).triangles, [])
        assert.deepEqual(state.computedCircleSelection.selectTriangleIds(points[1]), [])

        const acceptedId = ReplayTriangles.addTriangleFromNodes(state, [0, 1, 3], new Set())
        assert.equal(acceptedId, rejectedId + 1)
        assert.deepEqual(ReplayStateExport.exportTriangulation(state).triangles, [[0, 1, 3]])
        assert.equal(state.links.size, 5, 'The new element must reuse the already allocated boundary link')
    })
}

test('elementary polygon circle binding uses the reference node arguments independently of link endpoint recovery', () => {
    const points = [[0, 0], [2, 0], [4, 0], [0, 3]]
    const state = ReplayTriangles.createState([], new Set())
    state.computedCircleSelection = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const links = [[0, 1], [2, 3], [3, 0]].map(([first, last]) => ReplayTriangles.ensureLink(state, first, last, true))

    // Frontier intersection correction may leave a discontinuous elementary
    // polygon. Triangulation registers its own vertex triplet for this polygon.
    // Triangle vertex lookup would recover a different third vertex from these links.
    const rejectedId = ReplayTriangles.addTriangleFromEdgeInfos(
        state,
        links.map(Math.abs),
        links.map((link) => link > 0),
        null,
        [0, 1, 2]
    )
    assert.equal(state.triangles.has(rejectedId), false)
    assert.equal(state.links.size, 3)
    assert.ok([...state.links.values()].every((link) => link.frontier && link.triangleIds.length === 0))
})

test('circle binding rejects coincident nodes and retains a valid narrow triangle', () => {
    const points = [[0, 0], [2, 0], [0, 0], [1, 2e-9]]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    assert.equal(selector.bindTriangleNodes(1, [0, 1, 2]), false)
    assert.equal(selector.bindTriangleNodes(2, [0, 1, 3]), true)
    assert.equal(selector.circles.has(1), false)
    assert.equal(selector.circles.has(2), true)
})
