import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds two independent shell identities and an optional subshape-validation SDR binder. */
function createAliasedShells(active, related, reverseSecond) {
    let source = new TextDecoder().decode(createPlanarWireFixture(
        [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]], [[0, 1, 2, 3]]
    ).bytes)
    let nextId = Math.max(...[...source.matchAll(/#(\d+)=/g)].map((match) => Number(match[1])))
    const records = []
    /** Adds a source entity without sharing the original shell's topological identity. */
    const add = (body) => {
        records.push(`#${++nextId}=${body};`)
        return `#${nextId}`
    }
    const shell = /#(\d+)=OPEN_SHELL\('',\(([^)]*)\)\)/.exec(source)
    const model = /#(\d+)=SHELL_BASED_SURFACE_MODEL/.exec(source)[1]
    const representation = /#(\d+)=MANIFOLD_SURFACE_SHAPE_REPRESENTATION\('',\([^)]*\),#(\d+)\)/.exec(source)
    const definition = /#(\d+)=PRODUCT_DEFINITION_SHAPE/.exec(source)[1]
    const faceBody = new RegExp(`#${shell[2].slice(1)}=(ADVANCED_FACE[^;]+);`).exec(source)[1]
    const otherFace = add(reverseSecond ? faceBody.replace(/\.T\.\)$/, '.F.)') : faceBody)
    const otherShell = add(`OPEN_SHELL('independent shell',(${otherFace}))`)
    const otherModel = add(`SHELL_BASED_SURFACE_MODEL('surface set',(${otherShell}))`)
    source = source.replace(
        `MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#${model}),#${representation[2]})`,
        `MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#${model},${otherModel}),#${representation[2]})`
    )
    const alias = add(`SHAPE_REPRESENTATION('',(${otherModel}),#${representation[2]})`)
    if (active !== 'unbound') {
        const aspect = add(`${active === 'datum' ? 'DATUM_FEATURE' : 'SHAPE_ASPECT'}('','',#${definition},.F.)`)
        const property = add(`PROPERTY_DEFINITION('','',${aspect})`)
        add(`SHAPE_DEFINITION_REPRESENTATION(${property},${alias})`)
    }
    if (related) {
        const frame = /#(\d+)=AXIS2_PLACEMENT_3D/.exec(source)[1]
        const root = add(`SHAPE_REPRESENTATION('',(#${frame}),#${representation[2]})`)
        source = source.replace(`SHAPE_DEFINITION_REPRESENTATION(#${definition},#${representation[1]})`,
            `SHAPE_DEFINITION_REPRESENTATION(#${definition},${root})`)
        add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${root},#${representation[1]})`)
    }
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
for (const active of ['unbound', 'validation', 'datum']) {
    for (const related of [false, true]) {
        for (const reverseSecond of [false, true]) {
            test(`reference representation binder labels: ${active}, related ${related}, reversed shell ${reverseSecond}`, async () => {
                const bytes = createAliasedShells(active, related, reverseSecond)
                for (const parameters of [null, { linearUnit: 'inch' }]) {
                    const actual = await ReadStepFile(bytes, parameters)
                    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify(comparison))
                }
            })
        }
    }
}

test('complex shape representation binders read the inherited representation item aggregate', async () => {
    const source = new TextDecoder().decode(createAliasedShells('validation', false, false))
        .replace(/=SHAPE_REPRESENTATION\('',\(([^)]*)\),(#\d+)\)/g,
            (_, items, context) => `=(DEFINITIONAL_REPRESENTATION()REPRESENTATION('',(${items}),${context})SHAPE_REPRESENTATION())`)
    const bytes = new TextEncoder().encode(source)
    const expected = (await referencePromise).ReadStepFile(bytes, null)
    const actual = await ReadStepFile(bytes, null)
    assert.equal(actual.success, true)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
})
