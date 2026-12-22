import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { DegenerateMeshingEdge } from '../../../src/mesh/sampler/wires/meshing-edge-degeneration.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { LengthUnitUtils } from '../../../src/mesh/settings/length-unit-utils.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

/** Builds an obliquely placed latitude trim with a movable existing boundary vertex. */
function buildCap(phase, rotated) {
    const radius = 3.7
    const height = 2.9
    const railRadius = Math.sqrt(radius * radius - height * height)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=SPHERICAL_SURFACE('',#4,${radius});
#6=CARTESIAN_POINT('',(0.,0.,${height}));
#7=DIRECTION('',(${Math.cos(phase)},${Math.sin(phase)},0.));
#8=AXIS2_PLACEMENT_3D('',#6,#2,#7);
#9=CIRCLE('',#8,${railRadius});
#10=CARTESIAN_POINT('',(${railRadius * Math.cos(phase)},${railRadius * Math.sin(phase)},${height}));
#11=VERTEX_POINT('',#10);
#12=EDGE_CURVE('',#11,#11,#9,.T.);
#13=ORIENTED_EDGE('',*,*,#12,.T.);
#14=EDGE_LOOP('',(#13));
#15=FACE_OUTER_BOUND('',#14,.T.);
#16=ADVANCED_FACE('',(#15),#5,.T.);
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, 16, { permutation: rotated ? [2, 0, 1] : [0, 1, 2] })
}

for (const linearUnit of ['millimeter', 'inch', 'foot']) {
    for (const phase of [0, 0.7]) {
        for (const rotated of [false, true]) {
            test(`spherical meridian tolerance follows reference incident vertices ${JSON.stringify({ linearUnit, phase, rotated })}`, async () => {
                const bytes = buildCap(phase, rotated)
                const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
                const semantic = SemanticDocumentBuilder.build(linked)
                const node = [...semantic.nodes.values()].find((candidate) => candidate.representation)
                const faces = PlanarTopology.build(linked, node.representation).faces
                const lengthUnitScale = linearUnit === 'foot' ? 1 / 304.8 : linearUnit === 'inch' ? 1 / 25.4 : 1
                const scale = LengthUnitUtils.workingUnitScale(lengthUnitScale)
                const vertices = new Map([[11, 1e-7 / scale]])
                const faceTolerances = new Map()
                DegenerateMeshingEdge.updateMissingSeamVertexTolerances(faces, { lengthUnitScale, modelPrecision: 1e-7 }, vertices, faceTolerances)
                const reference = (await referencePromise).TraceStepTopology(bytes, { faceIds: [16], linearUnit })
                assert.equal(reference.success, true)
                const edges = reference.faces[0].wires.flatMap((wire) => wire.edges)
                const incident = edges.flatMap((edge) =>
                    edge.vertexSourceIds.map((id, index) => ({ id, tolerance: edge.vertexTolerances[index] }))
                )
                const expected = incident.find((vertex) => vertex.id === 11)
                assert.ok(expected)
                assert.ok(Math.abs(vertices.get(11) * scale - expected.tolerance) < 1e-12)
                assert.ok(Math.abs(faceTolerances.get(16) * scale - Math.max(...incident.map((vertex) => vertex.tolerance))) < 1e-12)
            })
        }
    }
}
