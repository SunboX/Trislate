import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PeriodicCircleSeam } from '../../../src/mesh/sampler/periodic/circular-periodic-seam-sampling.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { retainPeriodicVertexReplacementRanges } from '../../../src/brep/placement/periodic-vertex-replacement-ranges.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const shipping = require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })

/** Reads the original rails immediately before inserting the missing seam. */
function getTransferFaces(bytes) {
    const step = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(step)
    return PlanarTopology.build(step, semantic.roots[0].representation, { fixPlanarIntersections: false }).faces
}

/** Observes the selected face's complete wire diagnostics during one synchronous read. */
function captureSeamReads(faceId, run) {
    const previous = process.env.TRACE_CAD_PERIODIC_MISSING_SEAM
    const savedError = console.error
    const reads = []
    process.env.TRACE_CAD_PERIODIC_MISSING_SEAM = String(faceId)
    console.error = (tag, data, ...rest) => {
        if (tag === 'TRACE_PERIODIC_MISSING_SEAM') reads.push(JSON.parse(data))
        else savedError(tag, data, ...rest)
    }
    try {
        run()
        return reads
    } finally {
        console.error = savedError
        if (previous === undefined) delete process.env.TRACE_CAD_PERIODIC_MISSING_SEAM
        else process.env.TRACE_CAD_PERIODIC_MISSING_SEAM = previous
    }
}

test('periodic circle cut scans observe each new geometry and preserve per-edge diagnostics', async () => {
    let faces
    const priorCuts = []
    for (const [firstAngle, secondAngle] of [[0.8, 2.4], [1.2, 2.8], [0.8, 2.4]]) {
        const bytes = buildSeparateCircularCylinderFixture({ firstAngle, secondAngle, coneContinuation: true })
        const fresh = getTransferFaces(bytes)
        if (!faces) faces = fresh
        else {
            // Retain the exact face, bound, edge-array and edge object identities across edits.
            // Only the physical rail geometry is replaced between the independent operations.
            faces.forEach((face, f) => face.bounds.forEach((bound, b) => {
                bound.edges.forEach((edge, e) => Object.assign(edge, fresh[f].bounds[b].edges[e]))
            }))
        }
        const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs(faces)
        const settings = { lengthUnitScale: 1, modelPrecision: 0.0001, edgeOwnerSamplingInputs: owners }
        const traced = (await diagnostic).TraceStepTopology(bytes, { faceIds: faces.map((face) => face.id) })
        assert.equal(traced.success, true)
        const shared = [...owners.values()].find((entries) => entries.length > 1 && AnalyticGeometry.describeCurve(entries[0].edge.curve).type === 'circle')
        const edge = shared[0].edge
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const split = PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings, { includeStages: true })
        const referenceChildren = traced.faces[0].wires.flatMap((wire) => wire.edges).filter((child) => child.sourceId === edge.id)
        assert.equal(referenceChildren.length, 2)
        const referenceCut = referenceChildren[0].lastParameter
        assert.equal(referenceCut, referenceChildren[1].firstParameter)
        assert.deepEqual(split.cuts, [referenceCut])
        assert.deepEqual(split.stages.map((stage) => stage.faceId), shared.map((owner) => owner.faceId))
        assert.deepEqual(split.stages.flatMap((stage) => stage.cuts), [referenceCut])
        priorCuts.push(referenceCut)

        retainPeriodicVertexReplacementRanges(faces, settings)
        const independent = captureSeamReads(faces[0].id, () => {
            for (const entries of owners.values()) {
                const member = entries[0].edge
                const circle = AnalyticGeometry.describeCurve(member.curve)
                if (circle.type === 'circle') PeriodicCircleSeam.resolveMissingSeamCuts(member, circle, settings)
            }
        })
        const collected = captureSeamReads(faces[0].id, () => retainPeriodicVertexReplacementRanges(faces, settings))
        assert.ok(independent.length > 1)
        assert.deepEqual(collected, independent)
    }
    assert.notEqual(priorCuts[0], priorCuts[1])
    assert.equal(priorCuts[0], priorCuts[2])
})

test('placed and shared periodic owners preserve the complete reference public mesh through transferred mesh jobs', async () => {
    const shapes = [
        { firstAngle: 0.8, secondAngle: 2.4, coneContinuation: true },
        { firstAngle: 0.8, secondAngle: 2.4, coneContinuation: true, rotated: true, scale: 0.67 },
        { rotated: true, scale: 1.7, holes: [{ startAngle: 2.7, endAngle: 3.2 }] }
    ]
    for (const shape of shapes) {
        const bytes = buildSeparateCircularCylinderFixture(shape)
        for (const linearUnit of ['millimeter', 'inch']) {
            const parameters = { linearUnit }
            const reference = (await shipping).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /** Exercises both input and output boundaries on independently owned data. */
                    async runMeshJobs(jobs, run) {
                        return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
                    }
                }
            })
            assert.deepEqual(actual, reference)
        }
    }
})

test('serial conical wire replay preserves physical circle cuts at coarse and fine edge budgets', async () => {
    const reference = await shipping
    const bytes = buildSeparateCircularCylinderFixture({ firstAngle: 0.8, secondAngle: 2.4, coneContinuation: true, rotated: true })
    for (const angularDeflection of [0.1, 0.5]) {
        const parameters = { angularDeflection, linearDeflectionType: 'absolute_value', linearDeflection: 0.02 }
        const expected = reference.ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
    }
})

test('periodic owner preparations remain local during a reentrant import and cloned mesh jobs', async () => {
    const outer = buildSeparateCircularCylinderFixture({ firstAngle: 0.8, secondAngle: 2.4, coneContinuation: true })
    const inner = buildSeparateCircularCylinderFixture({ firstAngle: 1.2, secondAngle: 2.8, coneContinuation: true, rotated: true })
    const working = { linearUnit: 'inch' }
    let pending
    let completedJobs = 0
    const actual = await ReadStepFile(outer, null, {
        /** Starts another input with the same STEP entity numbers when the first has sampled a face. */
        onProgress(event) {
            if (pending || event.stage !== 'mesh' || !(event.completedFaces > 0)) return
            pending = ReadStepFile(inner, working, {
                parallelMesh: {
                    /** Independent workers own their transferred edge, wire and curve arrays. */
                    async runMeshJobs(jobs, run) {
                        completedJobs += jobs.length
                        return Promise.all(jobs.map((job) => run(structuredClone(job))))
                    }
                }
            })
        }
    })
    const reference = await shipping
    assert.deepEqual(actual, reference.ReadStepFile(outer, null))
    assert.ok(pending)
    assert.deepEqual(await pending, reference.ReadStepFile(inner, working))
    assert.ok(completedJobs > 0)
})
