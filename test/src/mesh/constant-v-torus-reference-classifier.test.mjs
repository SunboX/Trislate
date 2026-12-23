import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildPeriodicLatitudeBandFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePath = REFERENCE_DIAGNOSTIC_MODULE
const diagnosticPromise = require(referencePath)({
    locateFile: (file) => path.join(path.dirname(referencePath), file),
    print: () => {},
    printErr: () => {}
})
const referencePromise = require(REFERENCE_MODULE)()
const owners = [
    { lower: 0.28, upper: 1.39, seam: 0.7 },
    { lower: -1.05, upper: 0.36, seam: 1.4 },
    { lower: 0.1, upper: 0.7, lowerFirst: true },
    { lower: -0.5, upper: 0.3, reverseLowerCurve: true }
]

/**
 * Builds the projected 2D context for the generated toroidal band.
 * @param {Parameters<typeof buildPeriodicLatitudeBandFixture>[0]} options Phases and rail orientation.
 * @returns {{bytes:Uint8Array, faceId:number, context:object}} Input, selected face and its pcurve entries.
 */
function buildOwner(options) {
    const bytes = buildPeriodicLatitudeBandFixture(options)
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const node = [...semantic.nodes.values()].find((candidate) => candidate.representation)
    const face = PlanarTopology.build(linked, node.representation).faces[0]
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, { lengthUnitScale: 1, modelPrecision: 1e-7 })
    return { bytes, context, faceId: face.id }
}

for (const owner of owners) {
    test(`constant-latitude torus pcurves occupy the reference support period ${JSON.stringify(owner)}`, async () => {
        const { bytes, context, faceId } = buildOwner(owner)
        const expected = (await diagnosticPromise).TraceStepTopology(bytes, { faceIds: [faceId] })
        assert.equal(expected.success, true)
        const edges = expected.faces[0].wires.flatMap((wire) => wire.edges)
        for (const entry of context.entries) {
            const referenceEdge = edges.find((edge) => edge.sourceId === entry.edge.id)
            assert.ok(referenceEdge)
            for (const sample of referenceEdge.pcurveSamples) {
                assert.deepEqual(entry.evaluateUv(sample.parameter), sample.uv)
            }
        }
    })
    for (const parameters of [
        { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.5 },
        { linearDeflectionType: 'absolute_value', linearDeflection: 0.012, angularDeflection: 0.35 }
    ]) {
        test(`constant-latitude torus retains the reference graph ${JSON.stringify({ owner, parameters })}`, async () => {
            const { bytes } = buildOwner(owner)
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.equal(actual.meshes.length, expected.meshes.length)
            const report = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
            assert.equal(report.equal, true, JSON.stringify(report))
        })
    }
}

for (const parameters of [
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.5 },
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.012, angularDeflection: 0.35 }
]) {
    for (const options of [
        {},
        { seam: 0 },
        { seam: Math.PI },
        { seam: 4 },
        { seam: 5.6 },
        { lower: 0, upper: Math.PI },
        { lower: -0.2, upper: 0.65 },
        { lower: -0.6, upper: 0.2 },
        { lower: -1.1, upper: -0.2 },
        { lower: 0.2, upper: 1.8 }
    ]) {
        test(`synthetic latitude bands preserve the reference retained graph ${JSON.stringify({ options, parameters })}`, async () => {
            const bytes = buildPeriodicLatitudeBandFixture(options)
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.equal(actual.meshes.length, expected.meshes.length)
            const report = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
            assert.equal(report.equal, true, JSON.stringify(report))
        })
    }
}

for (const placement of [{ permutation: [2, 0, 1] }, { permutation: [1, 2, 0], translation: [2, -4, 1] }]) {
    test(`latitude seam ownership preserves the reference graph after ${JSON.stringify(placement)}`, async () => {
        const source = new TextDecoder().decode(buildPeriodicLatitudeBandFixture({ lower: 0, upper: Math.PI }))
        const bytes = buildStepFaceSubsetFixture(source, 28, placement)
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.012, angularDeflection: 0.35 }
        const expected = (await referencePromise).ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(actual.success, true)
        assert.equal(expected.success, true)
        assert.equal(actual.meshes.length, expected.meshes.length)
        const report = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
        assert.equal(report.equal, true, JSON.stringify(report))
    })
}

for (const [options, parameters] of [
    [
        { major: 5, minor: 1.4, lowerFirst: true },
        { linearUnit: 'inch', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.35 }
    ],
    [
        { lower: 0.2, upper: 1.8 },
        { linearDeflectionType: 'absolute_value', linearDeflection: 0.012, angularDeflection: 0.35 }
    ]
]) {
    test(`closed latitude polygons contribute every physical classifier station once ${JSON.stringify(options)}`, async () => {
        const bytes = buildPeriodicLatitudeBandFixture(options)
        const faceId = [...parseStep(bytes).entities.values()].find((entity) => entity.name === 'ADVANCED_FACE').id
        const diagnostic = await diagnosticPromise
        const traced = diagnostic.ReadStepFileWithTrace(bytes, parameters, {
            faceIds: [faceId],
            recordOriginalMeshingPass: true,
            traceFullShape: true,
            traceOnly: true
        })
        assert.equal(traced.success, true)
        const face = traced.trace.faces.find((entry) => entry.faceId === faceId)
        const expected = face.classifierWires.at(-1)
        // The two rails and both seam occurrences each contribute their oriented
        // samples except for their terminal UV, which the next edge already owns.
        assert.equal(expected.length, face.edgePolygons.reduce((sum, edge) => sum + edge.nodes.length - 1, 0))
        const priorFace = process.env.DEBUG_TORUS_REPLAY_FACE_ID
        const priorResult = Object.getOwnPropertyDescriptor(globalThis, '__torusReplayDebugResult')
        try {
            process.env.DEBUG_TORUS_REPLAY_FACE_ID = String(faceId)
            delete globalThis.__torusReplayDebugResult
            const actual = await ReadStepFile(bytes, parameters)
            assert.deepEqual(actual, (await referencePromise).ReadStepFile(bytes, parameters))
            const classifier = globalThis.__torusReplayDebugResult.wire.classifierLoop
            assert.deepEqual(classifier.map((sample) => sample.uv), expected)
        } finally {
            if (priorFace === undefined) {
                delete process.env.DEBUG_TORUS_REPLAY_FACE_ID
            } else {
                process.env.DEBUG_TORUS_REPLAY_FACE_ID = priorFace
            }
            if (priorResult) {
                Object.defineProperty(globalThis, '__torusReplayDebugResult', priorResult)
            } else {
                delete globalThis.__torusReplayDebugResult
            }
        }
    })
}
