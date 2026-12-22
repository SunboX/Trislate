import assert from 'node:assert/strict'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { buildArcBsplineFixture } from '../helpers/reference-trim-variants-fixture.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { buildPeriodicBsplineAnnulusFixture } from '../helpers/periodic-bspline-annulus-fixture.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { capturePublicBsplineReplays } from './reference-pure-spline-replay-test-helpers.mjs'
import { meshingReaders } from './reference-meshing-trace-parity.helpers.mjs'

/**
 * Restores the ordered triangle coordinates before comparing independently compacted node tables.
 * @param {number[][]} positions UV table before or after compaction.
 * @param {number[]} indices Flattened oriented triangles.
 * @returns {number[][]} Traversal including every repeated vertex.
 */
function expanded(positions, indices) {
    return indices.map((slot) => positions[slot])
}

/**
 * Selects fields shared by the two control traces, including rejected proposals.
 * @param {object[]} decisions Candidate visits in the order they affected the live graph.
 * @returns {object[]} Geometric decision records.
 */
function decisionsOf(decisions) {
    return decisions.map(({ uv, source, iteration, outcome }) => ({ uv, source, iteration, outcome }))
}

/**
 * Checks the wire, node allocation, control passes, stored UVs and vertex renumbering.
 * @param {object} replay Live JavaScript triangulation.
 * @param {object} face Instrumented original pass for the same source face.
 * @returns {void}
 */
function checkStages(replay, face) {
    const mesh = replay.triangulation
    const scale = mesh.rangeScale
    assert.deepEqual([scale.gridStepU, scale.gridStepV], face.rangeSplitterDelta, 'surface metric')
    assert.equal(replay.meshingBudget.faceTolerance, face.faceTolerance / scale.workingUnitScale)
    assert.ok(replay.wireReplays.length > 0)
    for (const wire of replay.wireReplays) {
        const path = wire.classifierLoop.map(({ uv }) => uv)
        assert.ok(
            face.classifierWires.some((ring) => isDeepStrictEqual(path, ring)),
            'oriented classifier traversal'
        )
    }
    assert.deepEqual(replay.candidateSeedUvs, face.surfaceNodes, 'initial parameter grid')
    assert.deepEqual(mesh.preControlInteriorUvs, face.acceptedSurfaceNodes, 'accepted surface points')
    if (replay.candidateSeedUvs.length > 0) {
        // The three auxiliary nodes used to enclose the initial mesh do not belong to a physical edge.
        assert.deepEqual(mesh.preControlFrontierPositions, face.frontierUvNodes.slice(0, -3), 'frontier node order')
        assert.deepEqual(mesh.preControlFrontierIndices, face.frontierTriangles, 'frontier connectivity')
        assert.deepEqual(
            mesh.preControlBoundaryReplay.map((step) => step.replayOutcome),
            face.frontierNodeReplay.map((step) => step.outcome)
        )
    }
    assert.deepEqual(
        expanded(mesh.preControlPositions, mesh.preControlIndices),
        expanded(face.preControlUvNodes, face.preControlTriangles),
        'pre-control graph'
    )
    assert.ok(mesh.controlNodeDecisions.length > 0)
    assert.deepEqual(decisionsOf(mesh.controlNodeDecisions), decisionsOf(face.controlNodeDecisions), 'candidate lifecycle')
    assert.deepEqual(
        mesh.insertedInteriorUvs,
        face.controlNodes.map(({ uv }) => uv),
        'inserted control nodes'
    )
    // The full trace also records the final convergence check. A new graph is
    // committed only in iterations which actually inserted a control vertex.
    const committedIterations = [...new Set(face.controlNodes.map((record) => record.iteration))]
    assert.deepEqual(
        mesh.controlIterationTriangulations.map((stage) => stage.iteration),
        committedIterations,
        'every refinement pass in order'
    )
    for (const stage of mesh.controlIterationTriangulations) {
        const iteration = face.controlIterationTriangulations.find((record) => record.iteration === stage.iteration)
        assert.ok(iteration)
        assert.deepEqual(
            expanded(stage.positions, stage.indices),
            expanded(iteration.uvNodes, iteration.triangles),
            `iteration ${stage.iteration}`
        )
    }
    const committed = replay.compactedTriangulation
    assert.ok(committed.indices.length > 0)
    assert.deepEqual(committed.positions, face.uvNodes, 'stored UV slots')
    const oriented = committed.indices.slice()
    if (face.reversed) {
        for (let index = 0; index < oriented.length; index += 3) {
            oriented[index + 1] = committed.indices[index + 2]
            oriented[index + 2] = committed.indices[index + 1]
        }
    }
    assert.deepEqual(oriented, face.triangles, 'stored triangle winding')
}

const { stock, diagnostic } = await meshingReaders()
for (const [family, faceId, bytes] of [
    ['quadratic iso and linear rails', 80, buildConicTrimmedBsplineFixture({ splineRails: false })],
    ['reversed conic with spline rails', 80, buildConicTrimmedBsplineFixture({ reverse: true, swapped: true })],
    ['two inner wires', 113, buildMultiwireBsplineFixture()],
    [
        'translated opposite trims',
        113,
        buildMultiwireBsplineFixture({ rotate: true, reverseCurves: true, reversed: true, translation: [-12.31, 7.3, 1.9] })
    ],
    ['periodic circular rails', 22, buildPeriodicBsplineCircleBandFixture()],
    [
        'capped periodic rails with different splits',
        22,
        buildSplitPeriodicBsplineBandFixture({ railSplits: [[1], [1, 3]], reverseFace: true })
    ],
    ['rational meridian and circular hole', 22, buildPeriodicBsplineInnerWiresFixture()],
    ['stored reversed inner pcurves', 22, buildPeriodicBsplineStoredPcurvesFixture({ reversed: true, uvSwapped: true })],
    ['mixed circular and spline cap', 32, buildArcBsplineFixture()],
    ['near-closed spline support', 44, buildNearClosedSplineSupportFixture()],
    [
        'independent annular seams',
        12,
        buildPeriodicBsplineAnnulusFixture({ radius: 3, gap: 0.11, phase: 0.48, rotated: false, seamQuarterTurns: 1 })
    ]
]) {
    for (const [linearUnit, scale] of [
        ['millimeter', 1],
        ['meter', 0.001]
    ]) {
        test(`${family} — directed trim and refinement stages in ${linearUnit} units`, async () => {
            const params = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.025 * scale, angularDeflection: 0.6 }
            const { result, replays } = await capturePublicBsplineReplays(bytes, [faceId], params)
            const expected = stock.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.ok(isDeepStrictEqual(result, expected), 'complete hierarchy, face ranges, unused nodes, attributes and connectivity')
            const reference = diagnostic.ReadStepFileWithTrace(bytes, params, {
                faceIds: [faceId],
                traceFullShape: true,
                recordOriginalMeshingPass: true,
                recordControlNodeDecisions: true,
                recordControlIterationTriangulations: true,
                recordFrontierNodeReplay: true,
                recordSurfaceNodeReplay: true,
                recordControlIterationReplay: false
            })
            assert.equal(reference.success, true)
            assert.deepEqual(reference.root, expected.root)
            assert.equal(reference.meshes.length, expected.meshes.length)
            for (const [index, mesh] of expected.meshes.entries()) {
                const traced = reference.meshes[index]
                assert.deepEqual(traced.brep_faces, mesh.brep_faces)
                assert.deepEqual(traced.index.array, Uint32Array.from(mesh.index.array))
                for (const [name, attribute] of Object.entries(mesh.attributes)) {
                    assert.deepEqual(traced.attributes[name].array, Float32Array.from(attribute.array))
                }
            }
            const face = reference.trace.faces.find((candidate) => candidate.faceId === faceId)
            assert.ok(face)
            checkStages(replays.get(faceId), face)
        })
    }
}
