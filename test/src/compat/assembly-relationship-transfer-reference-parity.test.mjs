import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const translation = { origin: [2, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }
const rotation = { origin: [-3, 4, 7], zAxis: [0, 1, 0], xAxis: [0, 0, 1] }

/** Generates a shell whose product or representation relationship can independently own transfer. */
function assemblySource(frames = [translation]) {
    const plane = createPlanarWireFixture([[1, 2, 0], [13, 2, 0], [13, 7, 0], [1, 7, 0]], [[0, 1, 2, 3]])
    return new TextDecoder().decode(buildRepeatedStepInstanceFixture(plane.bytes, frames))
}

/** Removes the requested product SDR bindings while leaving the occurrence's CDSR intact. */
function removeBindings(source, which = 'both') {
    let index = 0
    return source.replace(/^#\d+=SHAPE_DEFINITION_REPRESENTATION[^\n]+\n/gm, (line) => {
        const side = index++ === 0 ? 'child' : 'parent'
        return which === 'both' || which === side ? '' : line
    })
}

/** Gives the parent endpoint a distinct shell containing the same transferred face as the child. */
function giveBothEndpointsShapes(source) {
    const face = source.match(/OPEN_SHELL\('',\((#\d+)\)\)/)[1]
    const model = source.match(/(#\d+)=SHELL_BASED_SURFACE_MODEL\(/)[1]
    let next = Math.max(...Array.from(source.matchAll(/#(\d+)=/g), (match) => Number(match[1]))) + 1
    const shell = '#' + next++
    const surfaceModel = '#' + next
    return source.replace(/(=SHAPE_REPRESENTATION\('',\()/, '$1' + surfaceModel + ',' + model + ',')
        .replace('ENDSEC;\nEND-ISO', shell + "=OPEN_SHELL('',(" + face + '));\n' +
            surfaceModel + "=SHELL_BASED_SURFACE_MODEL('',(" + shell + '));\nENDSEC;\nEND-ISO')
}

/** Registers a later SRR sharing the selected representation. It carries no transformation. */
function addPlainRelationship(source) {
    const parent = source.match(/(#\d+)=SHAPE_REPRESENTATION\(/)[1]
    const child = source.match(/(#\d+)=MANIFOLD_SURFACE_SHAPE_REPRESENTATION\(/)[1]
    const next = Math.max(...Array.from(source.matchAll(/#(\d+)=/g), (match) => Number(match[1]))) + 1
    return source.replace('ENDSEC;\nEND-ISO', '#' + next + "=SHAPE_REPRESENTATION_RELATIONSHIP('',''," + parent + ',' + child + ');\nENDSEC;\nEND-ISO')
}

/** Replaces the IDT with a Cartesian operator, whose axes, units and inverse scale belong to Rep2. */
function cartesianOperator(source, scale, explicitZ = true) {
    let id = Math.max(...Array.from(source.matchAll(/#(\d+)=/g), (match) => Number(match[1])))
    const x = '#' + ++id, y = '#' + ++id, z = '#' + ++id, origin = '#' + ++id
    const data = [x + "=DIRECTION('',(1.,2.,0.));", y + "=DIRECTION('',(0.3,2.,0.));",
        z + "=DIRECTION('',(1.,-1.,2.));", origin + "=CARTESIAN_POINT('',(2.13,4.2,-1.63));"]
    const operator = "CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',''," + [x, y, origin, scale, explicitZ ? z : '$'].join(',') + ')'
    return source.replace(/ITEM_DEFINED_TRANSFORMATION\([^;]+/, operator).replace('ENDSEC;\nEND-ISO', data.join('\n') + '\nENDSEC;\nEND-ISO')
}

/** Gives both representation endpoints standalone faces outside any transferred shell. */
function standaloneEndpoints(source) {
    const face = source.match(/OPEN_SHELL\('',\((#\d+)\)\)/)[1]
    return source.replace(/(MANIFOLD_SURFACE_SHAPE_REPRESENTATION\('',\()#\d+,/, '$1' + face + ',')
        .replace(/(=SHAPE_REPRESENTATION\('',\()/, '$1' + face + ',')
}

const unassigned = removeBindings(assemblySource())
const cases = new Map([
    ['no product SDR', unassigned],
    ['missing child SDR', removeBindings(assemblySource(), 'child')],
    ['missing parent SDR', removeBindings(assemblySource(), 'parent')],
    ['two SDRs', assemblySource()],
    ['rotated and translated axes', removeBindings(assemblySource([rotation]))],
    ['identity datum', removeBindings(assemblySource([{ ...translation, origin: [0, 0, 0] }]))],
    ['reversed representation arguments', unassigned.replace(/(REPRESENTATION_RELATIONSHIP\('','',)(#\d+),(#\d+)\)/, '$1$3,$2)')],
    ['exchanged transformation axes', unassigned.replace(/(ITEM_DEFINED_TRANSFORMATION\('','',)(#\d+),(#\d+)\)/, '$1$3,$2)')],
    ['both endpoints transfer overlapping shells', giveBothEndpointsShapes(unassigned)],
    ['both endpoints transfer standalone faces', standaloneEndpoints(unassigned)],
    ['a later relationship supplies the shape', addPlainRelationship(unassigned)],
    ['Cartesian operator with oblique axes and fractional scale', cartesianOperator(unassigned, 1.73)],
    ['Cartesian operator with a derived normal and reflected scale', cartesianOperator(unassigned, -1.7, false)],
    ['Cartesian operator on a product-owned child', cartesianOperator(assemblySource(), 1.73)],
    ['an undefined functional transformation', unassigned.replace(/ITEM_DEFINED_TRANSFORMATION\([^;]+/, "FUNCTIONALLY_DEFINED_TRANSFORMATION('','')")],
    ['the second occurrence finds an already-bound relation', removeBindings(assemblySource([translation, rotation]))]
])

for (const [name, source] of cases) {
    test('assembly relationship shape transfer matches reference with ' + name, async () => {
        const bytes = new TextEncoder().encode(source)
        for (const parameters of [null, { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.02 }]) {
            const expected = (await reference).ReadStepFile(bytes, parameters)
            assert.ok(expected.meshes.length > 0)
            assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
        }
    })
}

test('a relationship-only shape reaches reference relative mesher validation', async () => {
    const bytes = new TextEncoder().encode(unassigned)
    const parameters = { angularDeflection: 0 }
    const wasm = await reference
    assert.throws(() => wasm.ReadStepFile(bytes, parameters))
    await assert.rejects(ReadStepFile(bytes, parameters), /invalid parameter value/)
})
