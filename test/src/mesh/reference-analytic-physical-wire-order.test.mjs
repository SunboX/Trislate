import { AnalyticWireReplay } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { AnalyticPhysicalWire } from '../../../src/mesh/sampler/wires/mesh-repair-tolerance-map.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePath = REFERENCE_DIAGNOSTIC_MODULE
const referencePromise = createRequire(import.meta.url)(referencePath)({ print() {}, printErr() {} })

test('both stored seam pcurves allocate their reference polygon nodes before the next physical edge', async () => {
    const referenceBuild = await referencePromise
    for (const options of [{}, { reversedFirst: true }, { faceSameSense: false, boundSameSense: false, reversedFirst: true, rotated: true }]) {
        const bytes = buildExplicitConicalSeamFixture(options)
        let job
        await ReadStepFile(bytes, null, {
            parallelMesh: {
                /** Retains the original transferred face and its meshing context for a direct wire replay. */
                runMeshJobs(jobs) {
                    job = jobs[0]
                    return []
                }
            }
        })
        const face = job.faces[0]
        const bound = face.bounds[0]
        const settings = job.options.meshingSettings
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const ids = [...new Set(bound.edges.map((edge) => edge.id))]
        assert.ok(ids.length < bound.edges.length)
        const reference = referenceBuild.ReadStepFileWithTrace(bytes, null, {
            faceIds: [face.id],
            edgeIds: ids,
            recordOriginalMeshingPass: true,
            traceFullShape: true,
            recordFrontierNodeReplay: true,
            traceOnly: true
        })
        assert.equal(reference.success, true)
        const polygons = reference.trace.faces.find((entry) => entry.faceId === face.id).edgePolygons
        const byEdge = new Map()
        for (const polygon of polygons) {
            if (!byEdge.has(polygon.edgeId)) byEdge.set(polygon.edgeId, [])
            byEdge.get(polygon.edgeId).push(polygon)
        }
        // An object identity can represent each physical edge even when all keys have identical contents.
        const identities = new Map(ids.map((id) => [id, {}]))
        for (const edge of bound.edges) edge.physicalEdgeIdentity = identities.get(edge.id)
        const replay = AnalyticWireReplay.buildWireReplay(bound, surface, settings, face.sameSense)
        const allocated = replay.edgeSourceIndexes.map((index) => bound.edges[index].id)
        assert.deepEqual(allocated, [...byEdge.values()].flatMap((group) => group.map((polygon) => polygon.edgeId)))
        for (const [slot, edgeId] of allocated.entries()) {
            const remaining = byEdge.get(edgeId)
            const match = remaining.findIndex((polygon) => isDeepStrictEqual(polygon.nodes, replay.edgePolygons[slot]))
            assert.notEqual(match, -1)
            assert.deepEqual(replay.edgeParameters[slot], remaining[match].parameters)
            remaining.splice(match, 1)
        }

        // Distinct physical identities with identical STEP ids do not share an allocation list.
        for (const edge of bound.edges) edge.physicalEdgeIdentity = {}
        const unique = AnalyticWireReplay.buildWireReplay(bound, surface, settings, face.sameSense, { collectDeflectionEdges: true })
        assert.deepEqual(unique.edgeSourceIndexes, unique.deflectionEdges.map(({ edge }) => bound.edges.indexOf(edge)))
    }
})

test('split wires retain increasing physical child ranges when the parent wire or an individual curve is reversed', () => {
    const edges = [{ id: 51 }, { id: 52 }, { id: 53 }]
    const parameters = [[0, 1, 3, 5], [8, 6, 4, 2], [12, 13]]
    const chains = parameters.map((values) => values.map((parameter) => ({ parameter, position: [parameter, 0, 0] })))
    const ranges = new Map([[0, [[0, 1], [1, 3]]], [1, [[0, 1], [1, 3]]]])
    const physical = AnalyticPhysicalWire.expandPhysicalWire(edges, chains, ranges)
    const curves = [
        [[0, 1], [1, 5]],
        [[2, 4], [4, 8]],
        [[12, 13]]
    ]
    for (const reverse of [false, true]) {
        const order = AnalyticPhysicalWire.orderPhysicalChildren(edges, physical, reverse)
        const orderedRanges = order.map((index) => {
            const chain = physical.chains[index]
            return [chain[0].parameter, chain.at(-1).parameter].sort((a, b) => a - b)
        })
        assert.deepEqual(orderedRanges, (reverse ? curves.toReversed() : curves).flat())
    }
    // Equal and unavailable endpoint parameters preserve the stored order of replacement children.
    const tied = {
        sourceIndexes: [0, 0, 0, 1],
        chains: [[{ parameter: 0 }, { parameter: 4 }], [{ parameter: 2 }, { parameter: 0 }], [{}], []]
    }
    assert.deepEqual(AnalyticPhysicalWire.orderPhysicalChildren(edges.slice(0, 2), tied, false), [0, 1, 2, 3])
    assert.deepEqual(AnalyticPhysicalWire.orderPhysicalChildren(edges.slice(0, 2), tied, true), [3, 0, 1, 2])
})
