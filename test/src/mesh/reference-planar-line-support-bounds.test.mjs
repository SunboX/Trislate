import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

let diagnosticPromise

for (const variant of [
    { magnitude: 1, offset: 24031, angle: 0, scale: 1 },
    { magnitude: 1000, offset: -3709, angle: 0.37, scale: 1 },
    { magnitude: 0.003, offset: 7103, angle: 0.81, scale: 2.54 }
]) {
    test(`reference line support bounds retain independent STEP vector and curve parameters ${JSON.stringify(variant)}`, async () => {
        const points = [
            [0.1, 0.2, 0],
            [3.7, 0.9, 0],
            [4.2, 2.8, 0],
            [-0.4, 2.1, 0]
        ].map(([x, y, z]) => [
            x * Math.cos(variant.angle) - y * Math.sin(variant.angle),
            x * Math.sin(variant.angle) + y * Math.cos(variant.angle),
            z
        ])
        const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3]], {
            lineVectorMagnitude: variant.magnitude,
            lineParameterOffset: variant.offset,
            millimetersPerUnit: variant.scale
        })
        diagnosticPromise ??= createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
            print: () => {},
            printErr: () => {}
        })
        const reference = (await diagnosticPromise).ReadStepFileWithTrace(bytes, null, { traceOnly: true, traceFullShape: true })
        assert.equal(reference.success, true)
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        const part = [...semantic.nodes.values()].find((node) => node.kind === 'part' && node.representation)
        const topology = PlanarTopology.build(linked, part.representation)
        const box = MeshingBounds.resolveFacesBox(topology.faces, { workingLengthScale: variant.scale })
        const workingBox = WorkingSurfaceBounds.resolveBounds(topology.faces, variant.scale)
        assert.ok(workingBox)
        const referenceBox = reference.trace.meshingSettings
        for (const end of ['min', 'max']) {
            const expected = referenceBox[end === 'min' ? 'boundingBoxMin' : 'boundingBoxMax']
            for (let axis = 0; axis < 3; axis += 1) {
                const support = expected[axis] + (end === 'min' ? referenceBox.boundingBoxGap : -referenceBox.boundingBoxGap)
                assert.ok(Math.abs(box[end][axis] * variant.scale - support) < 2e-11, `Reference ${end}[${axis}] support`)
                assert.ok(Math.abs(workingBox[end][axis] - support) < 2e-11, `Reference working ${end}[${axis}] support`)
            }
        }
    })
}
