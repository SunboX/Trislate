import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'

/** Builds a surface product with a separate finite wire and a construction point. */
function buildMixedShape(options = {}) {
    return createPlanarWireFixture(
        [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]],
        [[0, 1, 2, 3]],
        {
            auxiliaryCurves: [
                { type: 'line', origin: [1, 2, 3], direction: [1, 0, 0], magnitude: 2, domain: [1, 3] },
                { type: 'point', origin: [5, 6, 7] }
            ],
            ...options
        }
    ).bytes
}

test('extended STEP output adds only authored set curves and honors declared length units', async () => {
    const bytes = buildMixedShape({ millimetersPerUnit: 2.5 })
    const baseline = await ReadStepFile(bytes)
    const { lines, ...triangles } = await ReadFile('stp', bytes, null, { includeWires: true })
    assert.equal(baseline.success, true)
    assert.equal(baseline.meshes.length, 1)
    assert.equal(Object.hasOwn(baseline, 'lines'), false)
    assert.deepEqual(triangles, baseline)
    assert.equal(lines.length, 1)
    assert.deepEqual(lines[0].index.array, [0, 1])
    assert.deepEqual(lines[0].attributes.position.array, [7.5, 5, 7.5, 17.5, 5, 7.5])
    const centimeters = await ReadStepFile(bytes, { linearUnit: 'centimeter' }, { includeWires: true })
    assert.deepEqual(centimeters.lines[0].attributes.position.array, [0.75, 0.5, 0.75, 1.75, 0.5, 0.75])
})

test('a curve-only root retains its polyline corners, styling and representation placement', async () => {
    const source = new TextDecoder().decode(buildFiniteExtrusionFixture(false))
        .replace("('',(#10),#40)", "('',(#10,#153),#40)")
        .replace("GEOMETRIC_SET('',(#11))", "GEOMETRIC_CURVE_SET('',(#150))")
        .replace('ENDSEC;\nEND-ISO-10303-21;', `#150=POLYLINE('profile',(#100,#101,#103));
#151=CARTESIAN_POINT('',(4.,5.,6.));
#152=DIRECTION('',(0.,1.,0.));
#153=AXIS2_PLACEMENT_3D('',#151,#15,#152);
#154=COLOUR_RGB('',1.,0.,0.);
#155=CURVE_STYLE('',$,$,#154);
#156=PRESENTATION_STYLE_ASSIGNMENT((#155));
#157=STYLED_ITEM('',(#156),#150);
ENDSEC;
END-ISO-10303-21;`)
    const result = await ReadStepFile(source, null, { includeWires: true })
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 0)
    assert.equal(result.lines.length, 1)
    const [line] = result.lines
    assert.equal(line.name, 'profile')
    assert.deepEqual(line.color, [1, 0, 0])
    assert.deepEqual(line.index.array, [0, 1, 1, 2])
    assert.deepEqual(line.attributes.position.array, [4, 5, 6, 3.7, 5.25, 6, 4, 6, 6])
})

test('each placed instance gets its own rotated and translated line geometry', async () => {
    const bytes = buildRepeatedStepInstanceFixture(buildMixedShape(), [
        { origin: [8, 2, 3], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
        { origin: [-3, 5, 6], zAxis: [0, 0, 1], xAxis: [0, 1, 0] }
    ])
    const result = await ReadStepFile(bytes, null, { includeWires: true })
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 2)
    assert.deepEqual(result.lines.map((line) => line.attributes.position.array), [
        [11, 4, 6, 15, 4, 6],
        [-5, 8, 9, -5, 12, 9]
    ])
})

test('standalone curve publication leaves ordinary surface boundaries and unbounded supports alone', async () => {
    const bytes = buildMixedShape({
        auxiliaryCurves: [{ type: 'point', origin: [1, 1, 1] }, { type: 'line', origin: [1, 2, 3], direction: [0, 0, 1] }]
    })
    const baseline = await ReadStepFile(bytes)
    assert.equal(baseline.success, true)
    assert.deepEqual(await ReadStepFile(bytes, null, { includeWires: true }), baseline)
})
