import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PlanarEdgeAmplification } from '../../../src/mesh/sampler/planar/edge-amplification.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
let referencePromise
let baselinePromise

/** Loads the existing diagnostic build without emitting its detailed trace. */
function loadReference() {
    referencePromise ??= require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {},
        printErr: () => {}
    })
    return referencePromise
}

/** Builds the complete represented part topology and document meshing settings. */
function sourceInput(bytes, params) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const faces = [...semantic.nodes.values()]
        .filter((node) => node.kind === 'part' && node.representation)
        .flatMap((node) => PlanarTopology.build(linked, node.representation).faces)
    return { faces, settings: buildMeshingSettings(faces, params, semantic.units.length) }
}

for (const variation of [
    { radius: 8.3, gap: 0.018, phase: 0.13 },
    { radius: 5.7, gap: 0.011, phase: 0.41, rotated: true },
    { radius: 11.1, gap: 0.027, phase: 0.71 }
]) {
    test(`circular planar crossing amplification retains reference parameters ${JSON.stringify(variation)}`, async () => {
        const bytes = buildNarrowPlanarAnnulusFixture(variation)
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: variation.radius * 0.02, angularDeflection: 1 }
        const result = (await loadReference()).ReadStepFileWithTrace(bytes, params, {
            traceOnly: true,
            traceFullShape: true,
            outputFaceIds: [1],
            recordOutputFaces: true
        })
        assert.equal(result.success, true)
        const reference = result.trace.faces[0]
        const { faces, settings } = sourceInput(bytes, params)
        let amplified = 0
        for (const edge of faces[0].bounds.flatMap((bound) => bound.edges)) {
            const polygon = reference.edgePolygons.find((entry) => entry.edgeId === edge.id)
            if (polygon.deflection >= params.linearDeflection) continue
            amplified += 1
            const actual = PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
            assert.ok(actual, 'Intersecting circular pcurves must enter referenceBuild MeshRepair amplification')
            assert.equal(actual.deflection, polygon.deflection)
            assert.deepEqual(actual.parameters, polygon.parameters)
        }
        assert.ok(amplified > 0, 'Synthetic narrow clearance must require referenceBuild edge amplification')
        baselinePromise ??= require(REFERENCE_MODULE)()
        const baseline = (await baselinePromise).ReadStepFile(bytes, params)
        assert.equal(baseline.success, true)
        assertReferenceRenderedFace(SurfaceSampler.sample(faces[0], settings), extractPublicFace(baseline.meshes[0], 0))
    })
}

test('amplified circular planar parameters survive cloned mesh jobs', async () => {
    const bytes = buildNarrowPlanarAnnulusFixture({ radius: 5.7, gap: 0.011, phase: 0.41, rotated: true })
    const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.114, angularDeflection: 1 }
    baselinePromise ??= require(REFERENCE_MODULE)()
    const expected = (await baselinePromise).ReadStepFile(bytes, params)
    const actual = await ReadStepFile(bytes, params, {
        parallelMesh: {
            runMeshJobs: async (jobs, runJob) =>
                await Promise.all(jobs.toReversed().map(async (job) => structuredClone(await runJob(structuredClone(job)))))
        }
    })
    assert.equal(expected.success, true)
    assert.equal(actual.success, true)
    assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(expected.meshes[0], 0))
})

test('A narrow inner wire retains the complete reference healed planar graph', { timeout: 180000 }, async () => {
    const bytes = buildNarrowPlanarAnnulusFixture({ radius: 11, gap: 0.01, phase: 0.27 })
    const diagnostic = (await loadReference()).ReadStepFileWithTrace(bytes, null, {
        traceOnly: true,
        traceFullShape: true,
        outputFaceIds: [1],
        recordOutputFaces: true,
        recordControlIterationTriangulations: false,
        recordControlIterationReplay: false,
        recordControlNodeDecisions: false,
        recordSurfaceNodeReplay: false,
        recordFrontierNodeReplay: false
    })
    assert.equal(diagnostic.success, true)
    const { settings } = sourceInput(bytes, null)
    assert.ok(
        Math.abs(settings.linearDeflection - diagnostic.trace.meshingSettings.linearDeflection) < 1e-12,
        'Canonical endpoint projections and stored pcurve pole periods must produce the same referenceBuild support budget'
    )
    baselinePromise ??= require(REFERENCE_MODULE)()
    const baseline = (await baselinePromise).ReadStepFile(bytes, null)
    assert.equal(baseline.success, true)
    const actual = await ReadStepFile(bytes, null)
    assert.equal(actual.success, true)
    const mesh = actual.meshes[0]
    assert.equal(new Set(mesh.index.array).size, mesh.attributes.position.array.length / 3, 'The healed model must retain no unused nodes')
    assertReferenceRenderedFace(extractPublicFace(mesh, 0), extractPublicFace(baseline.meshes[0], 0))
})
