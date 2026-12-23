import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Adds a valid unreferenced representation context with unrelated units. */
function withInactiveContext(bytes, degreeInput = false) {
    let source = new TextDecoder().decode(bytes)
    let nextId = Math.max(...[...source.matchAll(/#(\d+)=/g)].map((match) => Number(match[1])))
    const records = []
    /** Appends an independently declared unit or representation entity. */
    const add = (body) => {
        records.push(`#${++nextId}=${body};`)
        return `#${nextId}`
    }
    const inactiveLength = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.))')
    const inactiveAngle = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const context = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${inactiveLength},${inactiveAngle}))REPRESENTATION_CONTEXT('',''))`)
    add(`SHAPE_REPRESENTATION('',(),${context})`)
    if (degreeInput) {
        const radians = /#(\d+)=\(NAMED_UNIT\(\*\)PLANE_ANGLE_UNIT\(\)SI_UNIT\(\$,.RADIAN.\)\)/.exec(source)[1]
        const measure = add(`PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${Math.PI / 180}),#${radians})`)
        const degrees = add(`(CONVERSION_BASED_UNIT('DEGREE',${measure})NAMED_UNIT(*)PLANE_ANGLE_UNIT())`)
        source = source.replace(/GLOBAL_UNIT_ASSIGNED_CONTEXT\(\(([^)]*)\)\)/g, (match, units) =>
            `GLOBAL_UNIT_ASSIGNED_CONTEXT((${units.split(',').map((unit) => unit === `#${radians}` ? degrees : unit).join(',')}))`)
        source = source.replace(/(CONICAL_SURFACE\('[^']*',#\d+,[^,]+,)([^)]+)/g, (_, prefix, angle) => `${prefix}${Number(angle) * 180 / Math.PI}`)
    }
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
for (const descriptor of ['length', 'angle']) {
    test(`unused representation contexts do not override active ${descriptor} units`, async () => {
        const base = descriptor === 'angle'
            ? buildConicalLatitudeFixture({ height: 4.1, angle: 0.37, phase: 0.7 })
            : new TextEncoder().encode(new TextDecoder().decode(createPlanarWireFixture(
                [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]], [[0, 1, 2, 3]]
            ).bytes).replace('SI_UNIT(.MILLI.,.METRE.)', 'SI_UNIT(.CENTI.,.METRE.)'))
        const bytes = withInactiveContext(base, descriptor === 'angle')
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'meter' }]) {
            const actual = await ReadStepFile(bytes, parameters)
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
        }
    })
}
