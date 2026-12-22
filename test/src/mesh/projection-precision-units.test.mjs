import assert from 'node:assert/strict'
import test from 'node:test'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { buildSharedEdgeFixture } from '../helpers/adjacent-patches.mjs'
import { linkGeneratedStep } from './generated-trim-geometry.mjs'

test('B-spline projection converts default precision to source units and honors declared uncertainty', () => {
    const { bytes, faceIds } = buildSharedEdgeFixture(false)
    for (const [lengthUnit, scale] of [
        ['inch', 25.4],
        ['millimeter', 1]
    ]) {
        const input = buildStepFaceSubsetFixture(new TextDecoder().decode(bytes), faceIds, {}, { lengthUnit, lengthPrecision: 0.0002 })
        for (const declared of [true, false]) {
            // Omit the context association to exercise the reader default. An unreferenced measure has no effect.
            const text = new TextDecoder().decode(input)
            const source = declared ? text : text.replace(/GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT\(\(#\d+\)\)/, '')
            const { linked, semantic } = linkGeneratedStep(new TextEncoder().encode(source))
            const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation)
            assert.equal(faces.length, 2)
            const settings = buildMeshingSettings(faces, null, semantic.units.length)
            assert.equal(settings.modelPrecision, declared ? 0.0002 : 1e-3 / scale)
        }
    }
})
