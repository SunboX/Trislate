import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

let referencePromise

for (const variant of [{}, { splitRail: true, angle: 1.7 }, { radius: 6.7, height: 4.2, taper: 0.28, rotated: true, scale: 2.3 }]) {
    test(`curved support bounds follow the reference surface box without adding conservative edge boxes ${JSON.stringify(variant)}`, async () => {
        const source = buildLineRevolutionTrimFixture({ ...variant, directCone: true, splineRails: true })
        const bytes = new TextEncoder().encode(source)
        referencePromise ??= createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
            print: () => {},
            printErr: () => {}
        })
        const reference = (await referencePromise).ReadStepFileWithTrace(bytes, null, { traceOnly: true, traceFullShape: true })
        assert.equal(reference.success, true)
        const linked = StepEntityLinker.link(parseStep(source))
        const semantic = SemanticDocumentBuilder.build(linked)
        const part = [...semantic.nodes.values()].find((node) => node.kind === 'part' && node.representation)
        const topology = PlanarTopology.build(linked, part.representation)
        const actual = MeshingBounds.resolveFacesBox(topology.faces)
        const settings = reference.trace.meshingSettings
        for (const end of ['min', 'max']) {
            const expected = settings[end === 'min' ? 'boundingBoxMin' : 'boundingBoxMax']
            for (let axis = 0; axis < 3; axis += 1) {
                const support = expected[axis] + (end === 'min' ? settings.boundingBoxGap : -settings.boundingBoxGap)
                assert.ok(Math.abs(actual[end][axis] - support) < 2e-11, JSON.stringify({ end, axis, actual, support }))
            }
        }
    })
}
