import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { MeshGroupWriter } from '../../../src/mesh/serialization/group.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { sampleConicalTrimFrontier } from '../../../src/mesh/sampler/bands/conical/trim-frontier.mjs'
import { sampleCylinderFaceFrontier } from '../../../src/mesh/sampler/cylinder/multiwire-frontier.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const matrix = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
const geometries = [
    {},
    { splitRail: true, angle: 1.7 },
    { radius: 6.7, height: 4.2, rotated: true, scale: 2.3 },
    { height: 0.3, angle: Math.PI },
    { lineMeridians: false, splitRail: true, angle: 2.2 },
    { splineRails: true },
    { angle: 0.1 },
    { angle: 4.9, rotated: true }
]

for (const type of ['cone', 'cylinder']) {
    for (const geometry of geometries) {
        test(`open ${type} frontier matches raw reference buffers ${JSON.stringify(geometry)}`, async () => {
            const source = buildLineRevolutionTrimFixture({
                lineMeridians: true,
                ...(type === 'cone' ? { directCone: true } : { directCylinder: true, taper: 0 }),
                ...geometry
            })
            const linked = StepEntityLinker.link(parseStep(source))
            const document = SemanticDocumentBuilder.build(linked)
            const faces = PlanarTopology.build(linked, document.roots[0].representation).faces
            const face = faces[0]
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const settings = buildMeshingSettings(faces, null, document.units.length)
            const sample = (type === 'cone' ? sampleConicalTrimFrontier : sampleCylinderFaceFrontier)(face, surface, settings)
            const actual = MeshGroupWriter.write([{ face, sample }], { name: 'trim', color: null, matrix, positionScale: 1 })
            const expected = (await referencePromise).ReadStepFile(new TextEncoder().encode(source), null)
            assert.equal(expected.success, true)
            assert.equal(expected.meshes.length, 1)
            for (const field of ['position', 'normal']) {
                assert.deepEqual(Array.from(actual.attributes[field].array), Array.from(expected.meshes[0].attributes[field].array))
            }
            assert.deepEqual(Array.from(actual.index.array), Array.from(expected.meshes[0].index.array))
        })
    }
}
