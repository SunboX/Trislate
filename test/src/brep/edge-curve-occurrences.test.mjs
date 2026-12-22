import assert from 'node:assert/strict'
import test from 'node:test'
import { StepEdgeGeometry } from '../../../src/brep/topology/wires/edge-curves.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Links a direct edge, a seam with parameter-space geometry, and a cyclic pair of surface curves.
 * @returns {Map<number, import('../../../src/step/types.mjs').StepEntity>} Fresh record identities per test.
 */
function edgeEntities() {
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.)); #2=CARTESIAN_POINT('',(2.,0.,0.));
#3=VERTEX_POINT('',#1); #4=VERTEX_POINT('',#2);
#5=DIRECTION('',(1.,0.,0.)); #6=VECTOR('',#5,1.); #7=LINE('',#1,#6);
#8=EDGE_CURVE('',#3,#4,#7,.T.);
#9=AXIS2_PLACEMENT_3D('',#1,$,$); #10=PLANE('',#9);
#11=CARTESIAN_POINT('',(0.,0.)); #12=DIRECTION('',(1.,0.)); #13=VECTOR('',#12,1.);
#14=LINE('',#11,#13); #15=DEFINITIONAL_REPRESENTATION('',(#14),$); #16=PCURVE('',#10,#15);
#17=SEAM_CURVE('',#7,(#16),.CURVE_3D.); #18=EDGE_CURVE('',#4,#3,#17,.F.);
#19=SURFACE_CURVE('',#20,(),.CURVE_3D.); #20=INTERSECTION_CURVE('',#19,(),.CURVE_3D.);
#21=EDGE_CURVE('',#3,#4,#19,.T.);ENDSEC;END-ISO-10303-21;`
    return StepEntityLinker.link(parseStep(source), {}).entities
}

test('direct edge occurrences own their coordinates and copy exact limits only when supplied', () => {
    const entities = edgeEntities()
    const source = entities.get(8)
    const forward = StepEdgeGeometry.describeCurve(source, true, entities.get(10))
    assert.equal(Object.hasOwn(forward, 'transferredParameterRange'), false)
    assert.equal(forward.pcurve, null)
    assert.equal(forward.curve, entities.get(7))
    assert.equal(forward.curveMatchesEdgeOrientation, true)
    const exact = [-0, 2.0000000000000004]
    const reversed = StepEdgeGeometry.describeCurve({ ...source, transferredParameterRange: exact }, false)
    assert.deepEqual(reversed.transferredParameterRange, exact)
    assert.notEqual(reversed.transferredParameterRange, exact)
    assert.equal(reversed.curveMatchesEdgeOrientation, false)
    assert.deepEqual(reversed.start, [2, 0, 0])
    assert.deepEqual(reversed.end, [0, 0, 0])
    assert.notEqual(reversed.start, forward.end)
    assert.notEqual(reversed.end, forward.start)
})

test('surface curves retain owner identity and edge sense while cyclic wrappers fail transfer', () => {
    const entities = edgeEntities()
    const surface = entities.get(10)
    const source = entities.get(18)
    const edge = StepEdgeGeometry.describeCurve(source, false, surface)
    assert.equal(edge.sourceCurveType, 'SEAM_CURVE')
    assert.equal(edge.curve, entities.get(7))
    assert.equal(edge.curveType, 'LINE')
    assert.equal(edge.curveSameSense, false)
    assert.equal(edge.curveMatchesEdgeOrientation, true)
    assert.equal(edge.pcurve.sourceEntity, entities.get(16))
    assert.equal(edge.pcurve.curve, entities.get(14))
    assert.equal(StepEdgeGeometry.describeCurve(source, false, { ...surface }).pcurve, null)
    assert.equal(StepEdgeGeometry.describeCurve(entities.get(21), true, surface), null)
})
