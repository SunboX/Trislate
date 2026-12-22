import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PlanarEdgeAmplification } from '../../../src/mesh/sampler/planar/edge-amplification.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

test('distinct planar fragments with the same STEP provenance retain independent reference failure status', () => {
    const faces = [
        [
            [-2, -1, 0],
            [2, 1, 0],
            [2, -1, 0],
            [-2, 1, 0]
        ],
        [
            [0, 0, 0],
            [4, 0, 0],
            [4, 3, 0],
            [0, 3, 0]
        ]
    ].map((points, index) => {
        const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3]])
        const source = new TextDecoder().decode(bytes).replace(/#(\d+)/g, (_, id) => `#${Number(id) + index * 1000}`)
        const linked = StepEntityLinker.link(parseStep(source))
        const semantic = SemanticDocumentBuilder.build(linked)
        // Exercise mesh repair on the crossing wire itself. Default STEP transfer
        // now splits this wire into two faces before mesh failure classification.
        const face = PlanarTopology.build(linked, semantic.roots[0].representation, { fixPlanarIntersections: false }).faces[0]
        // Topology repair fragments keep their ADVANCED_FACE provenance while owning
        // distinct topological face identities and independent checker status.
        return { ...face, id: 777 }
    })
    const settings = buildMeshingSettings(faces, { linearDeflectionType: 'absolute_value', linearDeflection: 0.01 })
    assert.equal(PlanarEdgeAmplification.hasSharedEdgeAmplificationFailure(faces[0], settings), true)
    assert.equal(PlanarEdgeAmplification.hasSharedEdgeAmplificationFailure(faces[1], settings), false)
    assert.equal(PlanarEdgeAmplification.hasSharedEdgeAmplificationFailure(faces[0], settings), true)
    assert.equal(SurfaceSampler.sample(faces[0], settings).indices.length, 0)
    assert.equal(SurfaceSampler.sample(faces[1], settings).indices.length, 6)
})
