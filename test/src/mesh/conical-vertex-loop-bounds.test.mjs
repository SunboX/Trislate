import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'

for (const options of [{}, { scale: 1.7, rotated: true }, { radius: 1.8, height: 4.1 }]) {
    test(`conical vertex-loop support participates in the shape box ${JSON.stringify(options)}`, () => {
        const bytes = buildSeparateCircularCylinderFixture({ ...options, apexPredecessor: true })
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const { faces } = getRootFaces(linked, SemanticDocumentBuilder.build(linked))
        const apex = faces.find((face) => face.id === 70).bounds.find((bound) => bound.loopType === 'vertex').vertex
        const box = MeshingBounds.resolveFacesBox(faces)
        const workingBox = WorkingSurfaceBounds.resolveBounds(faces, 1)
        assert.ok(workingBox)
        for (let axis = 0; axis < 3; axis += 1) {
            assert.ok(box.min[axis] <= apex[axis] && box.max[axis] >= apex[axis], `Vertex-loop support on axis ${axis}`)
            // Expanding the bounding box adds a linear tolerance gap around the evaluated
            // singularity, whose rounding can differ from the STEP vertex.
            assert.ok(
                workingBox.min[axis] - 1e-7 <= apex[axis] && workingBox.max[axis] + 1e-7 >= apex[axis],
                `Working vertex-loop support on axis ${axis}`
            )
        }
    })
}
