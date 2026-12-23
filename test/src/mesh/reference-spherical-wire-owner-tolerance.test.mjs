import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { resolveSphericalOwnerTolerance } from '../../../src/mesh/sampler/sphere/edge-amplification.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'

test('spherical edge validation uses the projected wire intervals after unit conversion and cloning', async () => {
    const require = createRequire(import.meta.url)
    const referenceBuild = await require(REFERENCE_MODULE)()
    const trace = await require(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })
    for (const geometry of [
        { radius: 2.4, splitArc: true },
        { radius: 5.1, axis: [0.6, 0.3, 1] }
    ]) {
        const source = new TextDecoder().decode(buildCircularSphericalTrimFixture(geometry))
        const faceIds = [...source.matchAll(/#(\d+)=ADVANCED_FACE/g)].map((match) => Number(match[1]))
        assert.equal(faceIds.length, 1)
        for (const [linearUnit, scale, modelPrecision] of [
            ['meter', 0.0254, 1 / 25.4],
            ['foot', 1 / 12, 0.012]
        ]) {
            const bytes = buildStepFaceSubsetFixture(source, faceIds, {}, { lengthUnit: 'inch', lengthPrecision: modelPrecision })
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const root = SemanticDocumentBuilder.build(linked).roots[0]
            const { faces } = PlanarTopology.build(linked, root.representation, { lengthUnitScale: scale })
            const reference = trace.TraceStepTopology(bytes, { linearUnit, faceIds })
            assert.equal(reference.success, true)
            const [face] = faces
            const edges = face.bounds.flatMap((bound) => bound.edges)
            assert.equal(edges.length, geometry.splitArc ? 4 : 3)
            for (const edge of edges) {
                const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                const options = { owningFace: face, lengthUnitScale: scale, workingLengthScale: scale, modelPrecision }
                const referenceFace = reference.faces.find((item) => item.sourceId === face.id)
                const referenceEdge = referenceFace.wires.flatMap((wire) => wire.edges).find((item) => item.sourceId === edge.id)
                // A new STEP edge starts at the linear tolerance. Edge validation
                // raises it only when the retained chord or interpolant requires it.
                for (const occurrence of [edge, structuredClone(edge)]) {
                    const measured = resolveSphericalOwnerTolerance(occurrence, surface, options)
                    assert.notEqual(measured, null)
                    assert.equal(Math.max(1e-7, measured * scale), referenceEdge.tolerance)
                }
            }
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: (0.1 / 25.4) * scale,
                angularDeflection: 1
            }
            assert.deepEqual(await ReadStepFile(bytes, parameters), referenceBuild.ReadStepFile(bytes, parameters))
        }
    }
})
