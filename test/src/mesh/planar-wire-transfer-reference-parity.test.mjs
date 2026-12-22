import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { PlanarFaceIntersectionHealing } from '../../../src/brep/planar/healing/face-intersection-healing.mjs'
import { PlanarWireIntersectionCuts } from '../../../src/brep/planar/healing/wire-intersection-cuts.mjs'
import { createPlanarWireClassifier } from '../../../src/brep/planar/wires/wire-classifier.mjs'
import { transferPlanarFaceWires } from '../../../src/brep/planar/wires/wire-transfer.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'
import { startsWithEvent } from '../helpers/diagnostic-output.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

const settings = { lengthUnitScale: 1, modelPrecision: 0.03 }
const records = []
const referenceBuild = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    printErr: () => {},
    print: (line) => {
        if (startsWithEvent(line, 'SHAPE_HEALING|')) {
            records.push(JSON.parse(line.slice(line.indexOf('|') + 1)))
        }
    }
})

/**
 * Joins two rings with a bridge walked in both directions. The return endpoints deliberately
 * have independent STEP vertex identities. One slightly offset spline inflates the shared
 * vertex tolerance, allowing the coincident segments to be removed during intersection repair.
 * @param {boolean} curved Use quadratic splines for the bridge instead of line segments.
 * @param {boolean} reverseHole Flip the inner ring and retrace the entire bridge for orientation correction.
 * @returns {{bytes:Uint8Array, faceId:number}} Generated planar STEP face.
 */
function buildBridge(curved, reverseHole) {
    const y = reverseHole ? -2 : 2
    const offset = reverseHole ? 0 : 1
    const rise = curved ? 0.4 * offset : 0
    const points = [
        [-5 - offset, 0],
        [-2 + offset, 0],
        [-2 + offset, y],
        [2, y],
        [2, -y],
        [-2, -y],
        [-2, rise],
        [-5, rise],
        [-5, -5],
        [5, -5],
        [5, 5],
        [-5, 5]
    ].map(([x, v]) => [x, v, 0])
    const edgeCurves = []
    edgeCurves[2] = { type: 'bspline', poles: [[-2 + offset, y - 0.0007, 0], [-1, 1.2 * y, 0], [1, 1.2 * y, 0], points[3]] }
    if (curved) {
        // Restrict y = 0.1 (x + 6) (-1 - x) to [-5, -2] on the return trip.
        // Partial overlap leaves a short arc on either side of the removed segment.
        edgeCurves[0] = { type: 'bspline', poles: [points[0], [-3.5, 1.25, 0], points[1]] }
        edgeCurves[6] = { type: 'bspline', poles: [points[6], [-3.5, reverseHole ? 1.25 : 0.85, 0], points[7]] }
    }
    return createPlanarWireFixture(points, [points.map((_, index) => index)], { lengthUncertainty: settings.modelPrecision, edgeCurves })
}

/**
 * Transfers only the source topology so that the test controls when the intersection pass runs.
 * @param {Uint8Array} bytes Generated shell with one bounded plane.
 * @returns {object} Face before intersection repair.
 */
function sourceFace(bytes) {
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    const topology = PlanarTopology.build(document, representation, { fixPlanarIntersections: false })
    assert.equal(topology.faces.length, 1)
    return topology.faces[0]
}

/**
 * Checks both the directed edge ranges and shared topology, independently renumbering vertices
 * by first encounter because the two implementations allocate fresh identities on a cut.
 * @param {object[]} edges Transferred or repaired directed edges.
 * @param {object[]} reference Corresponding wire stage of the live reference import.
 * @returns {void}
 */
function checkEdges(edges, reference) {
    assert.equal(edges.length, reference.length)
    const actualGraph = new Map()
    const expectedGraph = new Map()
    for (const [index, edge] of edges.entries()) {
        const expected = reference[index]
        assert.equal(edge.reversed, expected.reversed)
        assert.ok(
            edge.range.every((parameter, endpoint) => Math.abs(parameter - expected.range[endpoint]) < 1e-8),
            `Edge ${index} range ${edge.range} differs from ${expected.range}`
        )
        for (let endpoint = 0; endpoint < 2; endpoint += 1) {
            const vertex = edge.vertices[endpoint]
            const referenceVertex = expected.vertices[endpoint]
            if (!actualGraph.has(vertex.id)) {
                actualGraph.set(vertex.id, actualGraph.size)
            }
            if (!expectedGraph.has(referenceVertex.id)) {
                expectedGraph.set(referenceVertex.id, expectedGraph.size)
            }
            assert.equal(actualGraph.get(vertex.id), expectedGraph.get(referenceVertex.id))
            assert.ok(vertex.point.every((value, axis) => Math.abs(value - referenceVertex.point[axis]) < 1e-8))
            assert.ok(Math.abs(vertex.tolerance - referenceVertex.tolerance) < 1e-6)
        }
    }
}

/**
 * Runs the same intersection pass with eager and deferred vertex preparation.
 * @param {object[]} edges Wire in traversal order. Eager repair updates its vertices and ranges in place.
 * @param {object[]} expected Live reference graph after nonadjacent intersection repair.
 * @param {boolean} remove True for overlapping bridges, false for a transverse crossing.
 * @returns {void}
 */
function checkCuts(edges, expected, remove) {
    // Clone the entire array in one pass so the deferred wire retains every shared vertex.
    const vertices = structuredClone(edges.map((edge) => edge.vertices))
    const deferredEdges = edges.map((edge) => ({ ...edge, vertices: null, range: edge.range.slice() }))
    let requests = 0
    const deferred = PlanarWireIntersectionCuts.fixPlanarWireIntersections(deferredEdges, {
        /**
         * Supplies working geometry only when a real intersection requires it.
         * @returns {void}
         */
        prepareGeometry() {
            requests += 1
            deferredEdges.forEach((edge, index) => {
                edge.vertices = vertices[index]
            })
        }
    })
    const actual = PlanarWireIntersectionCuts.fixPlanarWireIntersections(edges)
    assert.equal(requests, 1)
    assert.deepEqual(
        deferred.edges.map(({ id, range, vertices }) => ({ id, range, vertices })),
        actual.edges.map(({ id, range, vertices }) => ({ id, range, vertices }))
    )
    assert.equal(actual.removedSegments, remove)
    assert.equal(deferred.removedSegments, remove)
    checkEdges(actual.edges, expected)
}

test('nonadjacent crossing splines split at a single shared vertex in both geometry preparation modes', async () => {
    const points = [
        [0, 0, 0],
        [6, 5, 0],
        [0, 5, 0],
        [6, 0, 0]
    ]
    const edgeCurves = []
    edgeCurves[0] = { type: 'bspline', poles: [points[0], [2, 1.8, 0], [4, 3.8, 0], points[1]] }
    edgeCurves[2] = { type: 'bspline', poles: [points[2], [2, 3, 0], [4, 1.7, 0], points[3]] }
    const { bytes, faceId } = createPlanarWireFixture(points, [[0, 1, 2, 3]], { edgeCurves, lengthUncertainty: settings.modelPrecision })
    const reference = await referenceBuild
    records.length = 0
    assert.equal(reference.TraceStepTopology(bytes, { faceIds: [faceId], traceHealing: true }).success, true)
    const edges = transferPlanarFaceWires(sourceFace(bytes), settings)[0]
    const after = records.find((record) => record.stage === 'after_nonadjacent_intersection').edges
    assert.equal(after.length, edges.length + 2)
    checkCuts(edges, after, false)
})

for (const curved of [false, true]) {
    test(`planar wire transfer retains tolerance inflation, shared vertices and redundant segment removal, curved bridge ${curved}`, async () => {
        const { bytes, faceId } = buildBridge(curved, false)
        const reference = await referenceBuild
        records.length = 0
        assert.equal(reference.TraceStepTopology(bytes, { faceIds: [faceId], traceHealing: true }).success, true)
        const before = records.find((record) => record.stage === 'before_nonadjacent_intersection').edges
        const after = records.find((record) => record.stage === 'after_nonadjacent_intersection').edges
        const edges = transferPlanarFaceWires(sourceFace(bytes), settings)[0]
        assert.ok(edges.some((edge) => edge.vertices.some((vertex) => vertex.tolerance > 1e-7)))
        assert.equal(after.length, before.length)
        assert.ok(after[0].range[1] < before[0].range[1])
        checkEdges(edges, before)
        checkCuts(edges, after, true)
    })
    for (const correctOrientation of [false, true]) {
        test(`directed trims preserve both rings, curved bridge ${curved}, orientation correction ${correctOrientation}`, async () => {
            const { bytes, faceId } = buildBridge(curved, true)
            const expected = (await referenceBuild).TraceStepTopology(bytes, {
                faceIds: [faceId],
                traceClassification: !correctOrientation,
                ...(correctOrientation ? {} : { shapeFixParameters: { 'FixShape.FixOrientationMode': 0 } })
            })
            assert.equal(expected.success, true)
            const actual = PlanarFaceIntersectionHealing.healPlanarFaceIntersections(sourceFace(bytes), { ...settings, correctOrientation })
            const transferred = transferPlanarFaceWires(actual, settings)
            const reference = expected.faces[0].wires
            assert.equal(reference.length, 2)
            assert.equal(transferred.length, reference.length)
            for (const [index, wire] of transferred.entries()) {
                const referenceEdges = reference[index].edges
                // Compare the same cyclic starting edge after composing the bound sense.
                const first = wire.findIndex((edge) => edge.id === referenceEdges[0].sourceId)
                assert.ok(first >= 0)
                assert.deepEqual(
                    wire
                        .slice(first)
                        .concat(wire.slice(0, first))
                        .map((edge) => [edge.id, edge.reversed]),
                    referenceEdges.map((edge) => [edge.sourceId, edge.reversed])
                )
            }
            if (!correctOrientation) {
                const classifiers = transferred.map(createPlanarWireClassifier)
                for (let wire = 0; wire < classifiers.length; wire += 1) {
                    const classification = reference[wire].classification
                    assert.equal(classifiers[wire].infiniteState, classification.infiniteState)
                    const samples = classification.wireMidpoints[1 - wire]
                    assert.ok(samples.length > 0)
                    for (const point of samples) {
                        assert.equal(classifiers[wire].classify(point.point), point.state)
                    }
                }
            }
            assert.doesNotThrow(() => structuredClone(actual))
        })
    }
}
