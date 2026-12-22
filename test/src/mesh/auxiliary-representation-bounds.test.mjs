import { AuxiliaryRepresentationBounds } from '../../../src/mesh/bounds/auxiliary-representation.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Builds related representation data containing one finite auxiliary line.
 * @param {boolean} reversed Whether the trim selects descending source parameters.
 * @returns {object} Linked generic STEP entities.
 */
function createTrimmedAuxiliaryLine(reversed) {
    return StepEntityLinker.link(parseStep(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(2.,3.,5.));
#2=DIRECTION('',(0.,1.,0.));
#3=VECTOR('',#2,10.);
#4=LINE('',#1,#3);
#5=TRIMMED_CURVE('',#4,(${reversed ? '0.8' : '0.2'}),(${reversed ? '0.2' : '0.8'}),.${reversed ? 'F' : 'T'}.,.PARAMETER.);
#6=GEOMETRIC_SET('',(#5));
#7=SHAPE_REPRESENTATION('',(),$);
#8=GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(#6),$);
#9=SHAPE_REPRESENTATION_RELATIONSHIP('','',#7,#8);
ENDSEC;
END-ISO-10303-21;`))
}

for (const reversed of [false, true]) {
    test(`finite auxiliary lines contribute their reference trimmed endpoints, reversed=${reversed}`, () => {
        const linked = createTrimmedAuxiliaryLine(reversed)
        const matrix = AffineTransform.identity()
        matrix[0][3] = 7
        matrix[1][3] = -13
        matrix[2][3] = 17
        const scope = { box: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }, gap: 0 }
        AuxiliaryRepresentationBounds.accumulateRepresentationAuxiliaryBounds(scope, linked.entities.get(7), matrix, AuxiliaryRepresentationBounds.indexRepresentationLinks(linked))
        // The bounding box includes edges outside faces. For a finite line, the
        // algorithm includes both endpoints after applying the placement.
        assert.deepEqual(scope.box, { min: [9, -8, 22], max: [9, -2, 22] })
    })
}
