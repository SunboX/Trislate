import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildCircularCapStep } from '../helpers/circular-cap-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds actual transferred topology from a code-owned STEP surface. */
function topology(bytes) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    return PlanarTopology.build(linked, semantic.roots[0].representation).faces
}

for (const scale of [0.2, 1, 2.7]) {
    test(`paired circular rails retain the reference edge deflection beside toroidal supports at scale ${scale}`, async () => {
        const radius = 3.7 * scale
        const bytes = buildCircularCapStep({ radius, sweep: Math.PI })
        const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.05 * scale, angularDeflection: 0.5 }
        const expected = reference.ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        const referenceHalfCircleSegments = expected.meshes[0].attributes.position.array.length / 3 - 1
        const faces = [...topology(bytes), ...topology(buildSplitMeridianTorusFixture({ scale, rotated: scale !== 1 }))]
        const settings = buildMeshingSettings(faces, params, { scale: 1 }, { skipTopologyMaps: true })
        // Curve tessellator receives each edge's precise budget independently of the
        // presence or size of a neighboring torus, so each source semicircle retains the reference walk.
        assert.equal(CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, Math.PI, settings), referenceHalfCircleSegments)
    })
}
