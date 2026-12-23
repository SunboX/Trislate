import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'

/** Adds a related wireframe representation with trimmed straight, piecewise linear and circular edges. */
function buildRelatedWireframe() {
    const records = `#200=EDGE_BASED_WIREFRAME_SHAPE_REPRESENTATION('',(#201),#40);
#201=EDGE_BASED_WIREFRAME_MODEL('',(#202,#203));
#202=CONNECTED_EDGE_SET('',(#216,#224));
#203=CONNECTED_EDGE_SET('',(#230));
#204=SHAPE_REPRESENTATION_RELATIONSHIP('','',#9,#200);
#210=CARTESIAN_POINT('',(-10.,0.,0.));
#211=CARTESIAN_POINT('',(2.,0.,0.));
#212=CARTESIAN_POINT('',(4.,0.,0.));
#213=VERTEX_POINT('',#211);
#214=VERTEX_POINT('',#212);
#215=LINE('',#210,#21);
#216=EDGE_CURVE('segment',#213,#214,#215,.T.);
#217=CARTESIAN_POINT('',(-40.,4.,0.));
#218=CARTESIAN_POINT('',(0.,4.,0.));
#219=CARTESIAN_POINT('',(0.,44.,0.));
#220=CARTESIAN_POINT('',(-2.,4.,0.));
#221=CARTESIAN_POINT('',(0.,9.,0.));
#222=VERTEX_POINT('',#220);
#223=VERTEX_POINT('',#221);
#224=EDGE_CURVE('corner',#222,#223,#225,.T.);
#225=B_SPLINE_CURVE_WITH_KNOTS('',1,(#217,#218,#219),.UNSPECIFIED.,.F.,.F.,(2,1,2),(0.,1.,2.),.UNSPECIFIED.);
#226=CARTESIAN_POINT('',(0.,2.,0.));
#227=VERTEX_POINT('',#226);
#228=CIRCLE('',#20,2.);
#229=EDGE_CURVE('arc',#213,#227,#228,.F.);
#230=ORIENTED_EDGE('',*,*,#229,.F.);
#231=COLOUR_RGB('',0.,1.,0.);
#232=CURVE_STYLE('',$,$,#231);
#233=PRESENTATION_STYLE_ASSIGNMENT((#232));
#234=STYLED_ITEM('',(#233),#202);`
    return new TextDecoder().decode(buildFiniteExtrusionFixture(false))
        .replace('ENDSEC;\nEND-ISO-10303-21;', records + '\nENDSEC;\nEND-ISO-10303-21;')
}

test('a related edge-based wireframe clips each support to its own vertices and preserves disconnected pieces', async () => {
    const source = buildRelatedWireframe()
    const ordinary = await ReadStepFile(source)
    const { lines = [], ...triangles } = await ReadStepFile(source, null, { includeWires: true })
    assert.equal(ordinary.success, true)
    assert.deepEqual(triangles, ordinary)
    assert.deepEqual(lines.map((line) => line.name), ['segment', 'corner', 'arc'])
    assert.deepEqual(lines[0].attributes.position.array, [2, 0, 0, 4, 0, 0])
    assert.deepEqual(lines[0].index.array, [0, 1])
    assert.deepEqual(lines[0].color, [0, 1, 0])
    assert.deepEqual(lines[1].attributes.position.array, [-2, 4, 0, 0, 4, 0, 0, 9, 0])
    assert.deepEqual(lines[1].index.array, [0, 1, 1, 2])
    const arc = lines[2].attributes.position.array
    assert.deepEqual(arc.slice(0, 3), [0, 2, 0])
    assert.deepEqual(arc.slice(-3), [2, 0, 0])
    assert.ok(arc.some((value, index) => index % 3 === 0 && value < -1.8))
    assert.ok(arc.some((value, index) => index % 3 === 1 && value < -1.8))
    for (let i = 0; i < arc.length; i += 3) assert.ok(Math.abs(Math.hypot(arc[i], arc[i + 1]) - 2) < 1e-8)
})

test('a wire-only product transfers separate uses of one support in the requested length unit', async () => {
    const source = buildRelatedWireframe()
        .replace('SHAPE_DEFINITION_REPRESENTATION(#7,#9)', 'SHAPE_DEFINITION_REPRESENTATION(#7,#200)')
        .replace("#204=SHAPE_REPRESENTATION_RELATIONSHIP('','',#9,#200);", '')
        .replace("#10=GEOMETRIC_SET('',(#11));", "#10=CARTESIAN_POINT('',(0.,0.,0.));")
        .replace("CONNECTED_EDGE_SET('',(#216,#224))", "CONNECTED_EDGE_SET('',(#216,#242))")
        .replace('ENDSEC;\nEND-ISO-10303-21;', `#240=CARTESIAN_POINT('',(7.,0.,0.));
#241=VERTEX_POINT('',#240);
#242=EDGE_CURVE('other segment',#241,#214,#215,.F.);
ENDSEC;
END-ISO-10303-21;`)
    const output = await ReadStepFile(source, { linearUnit: 'centimeter' }, { includeWires: true })
    assert.equal(output.success, true)
    assert.deepEqual(output.meshes, [])
    assert.deepEqual(output.lines.map((line) => line.name), ['segment', 'other segment', 'arc'])
    assert.deepEqual(output.lines[0].attributes.position.array, [0.2, 0, 0, 0.4, 0, 0])
    assert.deepEqual(output.lines[1].attributes.position.array, [7 * 0.1, 0, 0, 0.4, 0, 0])
})
