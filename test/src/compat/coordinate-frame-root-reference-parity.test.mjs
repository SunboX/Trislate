import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

const frameRepresentation = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('configuration controlled 3d designs of mechanical parts and assemblies');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT('frame','frame','',(#2));
#4=PRODUCT_DEFINITION_FORMATION('','',#3);
#5=PRODUCT_DEFINITION_CONTEXT('',#1,'design');
#6=PRODUCT_DEFINITION('','',#4,#5);
#7=PRODUCT_DEFINITION_SHAPE('','',#6);
#8=CARTESIAN_POINT('',(1.,2.,3.));
#9=DIRECTION('',(0.,0.,1.));
#10=DIRECTION('',(1.,0.,0.));
#11=AXIS2_PLACEMENT_3D('',#8,#9,#10);
#12=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#13=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#14=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#15=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#12,#13,#14))REPRESENTATION_CONTEXT('',''));
#16=SHAPE_REPRESENTATION('',(#11),#15);
#17=SHAPE_DEFINITION_REPRESENTATION(#7,#16);
ENDSEC;
END-ISO-10303-21;`

for (const parameters of [
    null,
    { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002 },
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.03 },
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, linearUnit: 'foot' }
]) {
    test(`coordinate-frame root follows reference void-bounds meshing policy ${JSON.stringify(parameters)}`, async () => {
        const reference = await referencePromise
        for (const name of ['frame', '']) {
            const source = frameRepresentation.replace("PRODUCT('frame','frame'", `PRODUCT('${name}','${name}'`)
            const expected = reference.ReadStepFile(new TextEncoder().encode(source), parameters)
            assert.equal(expected.success, true)
            assert.deepEqual(await ReadStepFile(source, parameters), expected)
        }
    })
}
