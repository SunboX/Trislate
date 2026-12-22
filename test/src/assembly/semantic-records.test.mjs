import assert from 'node:assert/strict'
import test from 'node:test'

import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'

/**
 * Links a synthetic exchange with the same entity ownership as a public import.
 * @param {string} records STEP data records in exchange order.
 * @returns {import('../../../src/step/types.mjs').StepDocument} Fresh linked exchange.
 */
function linkExchange(records) {
    const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${records}
ENDSEC;
END-ISO-10303-21;`
    return StepEntityLinker.linkForRead(parseStep(source))
}

test('free roots follow the exchange order of interleaved shape definitions and relationships', () => {
    const relationship = "#42=SHAPE_REPRESENTATION_RELATIONSHIP('','',#90,#33);"
    const definition = '#5=SHAPE_DEFINITION_REPRESENTATION(#66,#21);'
    for (const [first, second, expected] of [
        [relationship, definition, [33, 21]],
        [definition, relationship, [21, 33]]
    ]) {
        const linked = linkExchange(`#70=SHAPE_DEFINITION_REPRESENTATION(#66,#90);
${first}
#80=GEOMETRIC_SET('',(#99));
${second}
#66=PRODUCT_DEFINITION_SHAPE('','',$);
#90=SHAPE_REPRESENTATION('a',(#80),$);
#33=SHAPE_REPRESENTATION('b',(#80),$);
#21=SHAPE_REPRESENTATION('c',(#80),$);
#15=SHAPE_REPRESENTATION('d',(#80),$);
#99=CARTESIAN_POINT('',(0.,0.,0.));`)
        const document = SemanticDocumentBuilder.build(linked)
        assert.deepEqual(
            document.roots.map((root) => root.name),
            ['a']
        )
        assert.deepEqual(
            document.roots[0].representationLinks.map((entity) => entity.id),
            expected
        )
        for (const id of [90, 33, 21]) {
            assert.ok(linked.entities.get(id).shapeBinding)
        }
        assert.equal(linked.entities.get(15).shapeBinding, undefined)
    }
})

test('transferred shape units override disconnected contexts and reach both simple and complex geometry', () => {
    const linked = linkExchange(`#1=SHAPE_DEFINITION_REPRESENTATION(#2,#3);
#2=PRODUCT_DEFINITION_SHAPE('','',$);
#3=SHAPE_REPRESENTATION('',(#4),#7);
#4=GEOMETRIC_SET('',(#5));
#5=CARTESIAN_POINT('',(0.,0.,0.));
#6=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#11,#12))REPRESENTATION_CONTEXT('',''));
#7=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#8))
GLOBAL_UNIT_ASSIGNED_CONTEXT((#9,#10))REPRESENTATION_CONTEXT('',''));
#8=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.125),#9,'','');
#9=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.));
#10=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT(.MILLI.,.RADIAN.));
#11=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#12=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#13=CONICAL_SURFACE('',$,2.,0.3);
#14=TRIMMED_CURVE('',$,(PARAMETER_VALUE(0.)),(PARAMETER_VALUE(25.)),.T.,.PARAMETER.);
#15=(CONICAL_SURFACE(2.,0.3)ELEMENTARY_SURFACE($)GEOMETRIC_REPRESENTATION_ITEM()REPRESENTATION_ITEM('')SURFACE());`)
    const { units } = SemanticDocumentBuilder.build(linked)
    assert.equal(units.length.scale, 1000)
    assert.equal(units.length.precision, 0.125)
    assert.equal(units.angle.scale, 0.001)
    assert.deepEqual(units.angle, StepUnits.resolvePlaneAngle(linked))
    assert.equal(linked.entities.get(13).planeAngleUnitScale, 0.001)
    assert.equal(linked.entities.get(14).planeAngleUnitScale, 0.001)
    assert.equal(linked.entities.get(15).parts[0].planeAngleUnitScale, 0.001)
})
