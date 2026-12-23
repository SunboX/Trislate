import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds auxiliary transferred geometry with either a relationship or an independent SDR. */
function createAuxiliaryShape(curveSet, separateDefinition, blankProduct) {
    const fixture = createPlanarWireFixture(
        [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]],
        [[0, 1, 2, 3]],
        { auxiliaryCurves: [{ type: 'circle', origin: [3, 2, 0], radius: 5 }] }
    )
    let source = new TextDecoder().decode(fixture.bytes)
    if (curveSet) source = source.replace('GEOMETRIC_SET(', 'GEOMETRIC_CURVE_SET(')
    if (separateDefinition) {
        const definitionShape = /SHAPE_DEFINITION_REPRESENTATION\(#(\d+),/.exec(source)[1]
        source = source.replace(/SHAPE_REPRESENTATION_RELATIONSHIP\('','',#\d+,#(\d+)\)/,
            (_, representation) => `SHAPE_DEFINITION_REPRESENTATION(#${definitionShape},#${representation})`)
    }
    if (blankProduct) {
        source = source.replace(/PRODUCT\('[^']*','[^']*'/, "PRODUCT('',''")
        source = source.replace("PRODUCT_DEFINITION('',''", "PRODUCT_DEFINITION('definition identifier',''")
    }
    return new TextEncoder().encode(source)
}

for (const curveSet of [false, true]) {
    for (const separateDefinition of [false, true]) {
        test(`auxiliary geometry preserves reference transfer bounds and SDR labels: curve set ${curveSet}, SDR ${separateDefinition}`, async () => {
            const bytes = createAuxiliaryShape(curveSet, separateDefinition, separateDefinition)
            const reference = await referencePromise
            for (const parameters of [null, { linearUnit: 'inch' }]) {
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(bytes, parameters)
                assert.ok(expected.meshes.length > 0)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
            }
        })
    }
}

/** Assigns a surface style solely to the auxiliary transferred set. */
function colorAuxiliarySet(bytes) {
    let source = new TextDecoder().decode(bytes)
    let nextId = Math.max(...[...source.matchAll(/#(\d+)=/g)].map((match) => Number(match[1])))
    const target = /#(\d+)=GEOMETRIC_(?:CURVE_)?SET\(/.exec(source)[1]
    const records = []
    /** Appends one style entity and returns its reference. */
    const add = (body) => {
        records.push(`#${++nextId}=${body};`)
        return `#${nextId}`
    }
    const color = add("COLOUR_RGB('',0.2,0.4,0.7)")
    const fill = add(`FILL_AREA_STYLE_COLOUR('',${color})`)
    const area = add(`FILL_AREA_STYLE('',(${fill}))`)
    const surface = add(`SURFACE_STYLE_FILL_AREA(${area})`)
    const sides = add(`SURFACE_SIDE_STYLE('',(${surface}))`)
    const usage = add(`SURFACE_STYLE_USAGE(.BOTH.,${sides})`)
    const assignment = add(`PRESENTATION_STYLE_ASSIGNMENT((${usage}))`)
    add(`STYLED_ITEM('',(${assignment}),#${target})`)
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}

for (const curveSet of [false, true]) {
    for (const separateDefinition of [false, true]) {
        test(`auxiliary colors stay on their reference transferred owner: curve set ${curveSet}, SDR ${separateDefinition}`, async () => {
            const bytes = colorAuxiliarySet(createAuxiliaryShape(curveSet, separateDefinition, false))
            for (const parameters of [null, { linearUnit: 'inch' }]) {
                const actual = await ReadStepFile(bytes, parameters)
                const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                assert.equal(expected.meshes[0].color, undefined)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            }
        })
    }
}

for (const colored of [false, true]) {
    test(`a single representation's auxiliary shape keeps its body sublabel unnamed: colored ${colored}`, async () => {
        let bytes = createAuxiliaryShape(true, false, false)
        if (colored) bytes = colorAuxiliarySet(bytes)
        let source = new TextDecoder().decode(bytes)
        const set = /#(\d+)=GEOMETRIC_CURVE_SET/.exec(source)[1]
        source = source.replace(/MANIFOLD_SURFACE_SHAPE_REPRESENTATION\('',\((#\d+)\),/, (_, model) =>
            `MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model},#${set}),`)
        source = source.replace(/#\d+=SHAPE_REPRESENTATION_RELATIONSHIP\([^;]+;/, '')
        const actual = await ReadStepFile(new TextEncoder().encode(source), null)
        const expected = (await referencePromise).ReadStepFile(new TextEncoder().encode(source), null)
        assert.equal(expected.meshes[0].name, '')
        const comparison = compareReferenceResults(actual, expected, { strictRender: true })
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    })
}
