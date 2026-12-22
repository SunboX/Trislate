import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { ReadStepFile } from '../../../src/index.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { resolveTrimmedRuledAnalyticFaceBoundingBox } from '../../../src/mesh/sampler/ruled-surfaces/ruled-analytic-face-bounding-box.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const distPromise = createRequire(import.meta.url)(REFERENCE_MODULE)()
let referencePromise

for (const variant of [
    { radius: 2.7, height: 0.07, angle: 0.6 },
    { radius: 4.7, height: 1.4, angle: 2.3 },
    { splitRail: true, angle: 1.7 },
    { radius: 6.7, height: 4.2, angle: 4.1, rotated: true, scale: 2.3 }
]) {
    test(`stored cylinder pcurves bound the reference support across varied wire structures ${JSON.stringify(variant)}`, async () => {
        const source = buildLineRevolutionTrimFixture({ ...variant, taper: 0, directCylinder: true, lineMeridians: true })
        const bytes = new TextEncoder().encode(source)
        referencePromise ??= createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
            print: () => {},
            printErr: () => {}
        })
        const reference = (await referencePromise).ReadStepFileWithTrace(bytes, null, { traceOnly: false, traceFullShape: true })
        assert.equal(reference.success, true)
        const expected = (await distPromise).ReadStepFile(bytes, null)
        // The trace stores diagnostic geometry in 32-bit floating-point buffers.
        // Verify that quantization explicitly before trusting its independent bounds trace.
        const floatExpected = {
            ...expected,
            meshes: expected.meshes.map((mesh) => ({
                ...mesh,
                attributes: Object.fromEntries(Object.entries(mesh.attributes).map(([key, attribute]) =>
                    [key, { ...attribute, array: Array.from(attribute.array, Math.fround) }]
                ))
            }))
        }
        assert.equal(compareReferenceResults(reference, floatExpected).equal, true, 'diagnostic geometry must equal referenceBuild float-buffer output')
        const publicResult = await ReadStepFile(bytes, null)
        const comparison = compareReferenceResults(publicResult, expected)
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
        const linked = StepEntityLinker.link(parseStep(source))
        const semantic = SemanticDocumentBuilder.build(linked)
        const part = [...semantic.nodes.values()].find((node) => node.kind === 'part' && node.representation)
        const topology = PlanarTopology.build(linked, part.representation)
        const face = topology.faces[0]
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const actual = resolveTrimmedRuledAnalyticFaceBoundingBox(face, surface)
        assert.ok(actual, 'analytic stored pcurve wires must provide the support bounds')
        const whole = MeshingBounds.resolveFacesBox(topology.faces)
        const settings = reference.trace.meshingSettings
        for (const end of ['min', 'max']) {
            const expected = settings[end === 'min' ? 'boundingBoxMin' : 'boundingBoxMax']
            for (let axis = 0; axis < 3; axis += 1) {
                const support = expected[axis] + (end === 'min' ? settings.boundingBoxGap : -settings.boundingBoxGap)
                assert.ok(Math.abs(actual[end][axis] - support) < 2e-11, JSON.stringify({ end, axis, actual, support }))
                assert.ok(Math.abs(whole[end][axis] - support) < 2e-11, JSON.stringify({ end, axis, whole, support }))
            }
        }
    })
}
