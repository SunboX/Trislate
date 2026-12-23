import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { assertReferenceMesh } from '../helpers/reference-mesh-geometry.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('conversion-based STEP length factors govern coordinates and absolute deflection independently of labels', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const [millimetersPerUnit, lengthUnitName] of [[25.4, 'length unit'], [3.7, 'inch'], [0.00125, 'small unit']]) {
        const { bytes } = createPlanarWireFixture(
            [[1, 2, 0], [5, 2, 0], [4, 6, 0], [1, 5, 0]],
            [[0, 1, 2, 3]],
            { millimetersPerUnit, lengthUnitName }
        )
        const semantic = SemanticDocumentBuilder.build(StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes))))
        const absolute = { linearDeflectionType: 'absolute_value', linearDeflection: 0.15, angularDeflection: 0.5 }
        const settings = SurfaceSampler.buildMeshingSettingsForBoundingBox([], absolute, semantic.units.length, { min: [1, 2, 0], max: [5, 6, 0] }, 0)
        assert.ok(Math.abs(settings.linearDeflection * semantic.units.length.unitConversionFactor - 0.15) < 1e-14)
        for (const linearUnit of ['millimeter', 'centimeter', 'meter', 'inch', 'foot']) {
            for (const params of [{ linearUnit }, { ...absolute, linearUnit }]) {
                const expected = reference.ReadStepFile(bytes, params)
                const actual = await ReadStepFile(bytes, params)
                assert.equal(expected.success, true)
                assert.equal(actual.success, true)
                assert.equal(actual.meshes.length, expected.meshes.length)
                assertReferenceMesh(actual.meshes[0], expected.meshes[0])
            }
        }
    }
})
