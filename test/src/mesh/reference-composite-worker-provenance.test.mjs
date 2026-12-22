import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Creates a shape whose source coordinates came from reference working coordinates. */
function faceWithProvenance(scale) {
    const firstWorking = [Math.PI, Math.E, Math.SQRT2]
    const lastWorking = [-Math.E, 1 / 7, Math.PI]
    const start = firstWorking.map((value) => value / scale)
    const end = lastWorking.map((value) => value / scale)
    return {
        bounds: [
            {
                edges: [
                    {
                        start,
                        end,
                        compositeWorkingVertices: {
                            scale,
                            points: [
                                [start, firstWorking],
                                [end, lastWorking]
                            ]
                        }
                    }
                ]
            }
        ]
    }
}

test('cloned composite vertices retain their reference coordinates for any face support', () => {
    for (const scale of [25.4, 0.03937007874015748, 10]) {
        const clone = structuredClone(faceWithProvenance(scale)),
            edge = clone.bounds[0].edges[0]
        assert.equal(WorkingPoint.read(edge.start, scale), null)
        WorkingPoint.restoreEdgeVertices(clone, scale)
        assert.deepStrictEqual(WorkingPoint.read(edge.start, scale), [Math.PI, Math.E, Math.SQRT2])
        assert.deepStrictEqual(WorkingPoint.read(edge.end, scale), [-Math.E, 1 / 7, Math.PI])
    }
})

test('stale coordinates and mismatched scales cannot restore old provenance', () => {
    const scale = 25.4,
        changed = structuredClone(faceWithProvenance(scale)),
        edge = changed.bounds[0].edges[0]
    edge.start[0] += 1
    WorkingPoint.restoreEdgeVertices(changed, scale)
    assert.equal(WorkingPoint.read(edge.start, scale), null)
    assert.deepStrictEqual(WorkingPoint.read(edge.end, scale), [-Math.E, 1 / 7, Math.PI])
    const other = structuredClone(faceWithProvenance(scale))
    WorkingPoint.restoreEdgeVertices(other, scale * 2)
    assert.equal(WorkingPoint.read(other.bounds[0].edges[0].start, scale * 2), null)
})
