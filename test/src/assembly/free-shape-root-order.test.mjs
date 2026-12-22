import assert from 'node:assert/strict'
import test from 'node:test'

import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'

/**
 * Writes the product chain and the shape of one part.
 * @param {number} base First entity number.
 * @param {string} name Product name.
 * @param {boolean} owned Whether the product definition refers to its formation.
 * @returns {string} STEP entities.
 */
function part(base, name, owned) {
    return `#${base}=PRODUCT('${name}','${name}','',());
#${base + 1}=PRODUCT_DEFINITION_FORMATION('','',#${base});
#${base + 2}=PRODUCT_DEFINITION('','',${owned ? `#${base + 1}` : '$'},$);
#${base + 3}=PRODUCT_DEFINITION_SHAPE('','',#${base + 2});
#${base + 4}=CARTESIAN_POINT('',(0.,0.,0.));
#${base + 5}=SHAPE_REPRESENTATION('shape of ${name}',(#${base + 4}),$);
#${base + 6}=SHAPE_DEFINITION_REPRESENTATION(#${base + 3},#${base + 5});`
}

/**
 * Builds the document and lists its root names, without products that have no shape.
 * @param {string[]} parts STEP entities of the parts in exchange order.
 * @returns {string[]} Names of the roots with a shape.
 */
function rootNames(parts) {
    const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${parts.join('\n')}
ENDSEC;
END-ISO-10303-21;`
    const document = SemanticDocumentBuilder.build(StepEntityLinker.link(parseStep(source)))
    return document.roots.filter((root) => root.representation).map((root) => root.name)
}

test('a shape without a product owner keeps its place among the product roots', () => {
    assert.deepEqual(rootNames([part(10, 'a', false), part(20, 'b', true)]), ['shape of a', 'b'])
    assert.deepEqual(rootNames([part(10, 'a', true), part(20, 'b', false)]), ['a', 'shape of b'])
    assert.deepEqual(rootNames([part(10, 'a', true), part(20, 'b', false), part(30, 'c', false), part(40, 'd', true)]), [
        'a',
        'shape of b',
        'shape of c',
        'd'
    ])
})
