import { StepTokenizer } from '../../../src/step/tokenizer.mjs'

/**
 * Extracts public STEP faces and their reference closure into a generic millimetre surface model.
 * @param {string} source Existing public STEP source.
 * @param {number|number[]} faceId Face entities to retain.
 * @param {{permutation?: number[], translation?: number[]}} [placement={}] Optional rigid coordinate placement.
 * @param {{lengthPrecision?: number, lengthUnit?: 'millimeter'|'inch', planeAngleFactor?: number}} [representation={}] Declared transfer units and uncertainty.
 * @returns {Uint8Array} Minimal geometry-only fixture with generic product metadata.
 */
export function buildStepFaceSubsetFixture(source, faceId, placement = {}, representation = {}) {
    const tokens = StepTokenizer.tokenize(source)
    const records = new Map()
    for (let index = 0; index < tokens.length; index += 1) {
        if (tokens[index].type !== 'entity_ref' || tokens[index + 1]?.value !== '=') continue
        const start = index
        while (tokens[index]?.value !== ';') index += 1
        records.set(Number(tokens[start].value.slice(1)), {
            text: source.slice(tokens[start].start, tokens[index].end),
            references: tokens
                .slice(start + 2, index)
                .filter((token) => token.type === 'entity_ref')
                .map((token) => Number(token.value.slice(1)))
        })
    }
    const retained = new Set()
    const faceIds = Array.isArray(faceId) ? faceId : [faceId]
    const queue = faceIds.slice()
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const id = queue[cursor]
        if (retained.has(id)) continue
        const record = records.get(id)
        if (!record) throw new Error(`Missing STEP fixture reference #${id}`)
        retained.add(id)
        queue.push(...record.references)
    }
    const offset = [...records.keys()].reduce((maximum, id) => Math.max(maximum, id), 0) + 1
    /** Resolves one wrapper entity reference without colliding with retained geometry. */
    function ref(index) {
        return `#${offset + index}`
    }
    const angleFactor = representation.planeAngleFactor ?? 1
    const angleOffset = representation.lengthUnit === 'inch' ? 19 : 16
    const wrapper = [
        "APPLICATION_CONTEXT('mechanical design')",
        `PRODUCT_CONTEXT('',${ref(0)},'mechanical')`,
        `PRODUCT('surface','surface','',(${ref(1)}))`,
        `PRODUCT_DEFINITION_FORMATION('','',${ref(2)})`,
        `PRODUCT_DEFINITION_CONTEXT('',${ref(0)},'design')`,
        `PRODUCT_DEFINITION('','',${ref(3)},${ref(4)})`,
        `PRODUCT_DEFINITION_SHAPE('','',${ref(5)})`,
        `SHAPE_DEFINITION_REPRESENTATION(${ref(6)},${ref(8)})`,
        `MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${ref(9)}),${ref(11)})`,
        `SHELL_BASED_SURFACE_MODEL('',(${ref(10)}))`,
        `OPEN_SHELL('',(${faceIds.map((id) => `#${id}`).join(',')}))`,
        `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${ref(15)}))` +
            `GLOBAL_UNIT_ASSIGNED_CONTEXT((${ref(12)},${ref(13)},${ref(14)}))REPRESENTATION_CONTEXT('',''))`,
        representation.lengthUnit === 'inch'
            ? `(CONVERSION_BASED_UNIT('INCH',${ref(18)})LENGTH_UNIT()NAMED_UNIT(${ref(16)}))`
            : '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))',
        angleFactor === 1
            ? '(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))'
            : `(CONVERSION_BASED_UNIT('angle',${ref(angleOffset + 1)})NAMED_UNIT(${ref(angleOffset)})PLANE_ANGLE_UNIT())`,
        '(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())',
        `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${(representation.lengthPrecision ?? 1e-7).toExponential(15).toUpperCase()}),${ref(12)},'','')`,
        ...(representation.lengthUnit === 'inch'
            ? [
                  'DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.)',
                  '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))',
                  `MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),${ref(17)})`
              ]
            : []),
        ...(angleFactor === 1
            ? []
            : [
                  'DIMENSIONAL_EXPONENTS(0.,0.,0.,0.,0.,0.,0.)',
                  `PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${stepReal(angleFactor)}),${ref(angleOffset + 2)})`,
                  '(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))'
              ])
    ].map((body, index) => `${ref(index)}=${body};`)
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Public face subset'),'2;1');
FILE_NAME('surface','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${[...retained]
    .sort((a, b) => a - b)
    .map((id) => transformRecordPlacement(records.get(id).text, placement))
    .join('\n')}
${wrapper.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}

/** Applies an exact coordinate permutation and optional translation to 3D geometry records. */
function transformRecordPlacement(record, { permutation = [0, 1, 2], translation = [0, 0, 0] }) {
    return record.replace(/(CARTESIAN_POINT|DIRECTION)\(('(?:[^']|'')*'),\(([^()]*)\)\)/g, (match, type, label, coordinates) => {
        const values = coordinates.split(',').map(Number)
        if (values.length !== 3) return match
        const transformed = permutation.map((sourceAxis, axis) => values[sourceAxis] + (type === 'CARTESIAN_POINT' ? translation[axis] : 0))
        return `${type}(${label},(${transformed.map(stepReal).join(',')}))`
    })
}

/** Serializes ISO 10303-21 real literals with a decimal mantissa and uppercase exponent. */
function stepReal(value) {
    const [mantissa, exponent] = (Object.is(value, -0) ? '-0' : String(value)).toUpperCase().split('E')
    return `${mantissa.includes('.') ? mantissa : `${mantissa}.`}${exponent === undefined ? '' : `E${exponent}`}`
}
