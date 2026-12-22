import { PlanarWireIntersectionCuts } from '../../../src/brep/planar/healing/wire-intersection-cuts.mjs'
import { WireIntersectionBounds } from '../../../src/brep/planar/healing/intersection-bounds.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)

test('the nonadjacent wire check excludes separated trimmed splines using both reference pcurve boxes', async () => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    for (const [scale, reverse] of [[1, false], [1 / 25.4, true]]) {
        const corners = [[0, 0], [7, 0], [7, 3], [0, 3]].map(([x, y]) => [x * scale, y * scale, 0])
        if (reverse) corners.reverse()
        const vertices = corners.map((point, id) => ({ id, point, tolerance: 1e-7 }))
        const referenceBoxes = []
        let intersectionEvaluations = 0
        const edges = corners.map((first, index) => {
            const next = (index + 1) % corners.length
            const last = corners[next]
            const poles = [first, first.map((v, axis) => (v + last[axis]) / 2), last]
            const weights = [1, 1.25, 1]
            const descriptor = { degree: 2, domain: [0, 1], knots: [0, 1], multiplicities: [3, 3], controlPoints: poles.map((p) => p.slice(0, 2)), weights }
            const trace = reference.TracePlanarCurveProjection({ curve: descriptor, point: [0, 0], lower: 0, upper: 1, traceBounds: true, tolerance: 0 })
            assert.equal(trace.success, true)
            referenceBoxes.push(trace.bounds)
            const curve = {
                ...descriptor, type: 'bspline_curve', controlPoints: poles, knotVector: [0, 0, 0, 1, 1, 1], domain: [0, 1],
                /** Counts the geometric evaluations requested by the narrow-phase intersector. */
                value(parameter) {
                    intersectionEvaluations += 1
                    return BsplineCurve.evaluateParametricPosition(this, parameter).slice(0, 2)
                }
            }
            return { id: index, curve, range: [0, 1], vertices: [vertices[index], vertices[next]], sharedParameter: true }
        })
        assert.equal(WireIntersectionBounds.planarIntersectionBoxesDisjoint(referenceBoxes[0], referenceBoxes[2]), true)
        assert.equal(WireIntersectionBounds.planarIntersectionBoxesDisjoint(referenceBoxes[1], referenceBoxes[3]), true)
        const result = PlanarWireIntersectionCuts.fixPlanarWireIntersections(edges)
        assert.equal(result.changed, false)
        assert.deepEqual(result.edges, edges)
        let physicalRequests = 0
        const projected = edges.map((edge) => ({ ...edge, vertices: null }))
        const checked = PlanarWireIntersectionCuts.fixPlanarWireIntersections(projected, {
            /** A disjoint projected pair never reaches reference 3D cut acceptance. */
            prepareGeometry() {
                physicalRequests += 1
                projected.forEach((edge, index) => { edge.vertices = edges[index].vertices })
            }
        })
        assert.equal(checked.changed, false)
        assert.equal(physicalRequests, 0)
        assert.equal(intersectionEvaluations, 0)
    }
})
