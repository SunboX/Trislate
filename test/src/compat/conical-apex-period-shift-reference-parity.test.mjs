import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds a cone sector whose two meridians meet without an explicit degenerate edge. */
function createConeSector({ radius, height, phase, sweep, reversed, sourceScale, apexOrigin = false, frameAngle = 0, translation = [0, 0, 0] }) {
    const angles = [phase, phase + sweep]
    const rim = angles.map((angle) => [radius * Math.cos(angle), radius * Math.sin(angle), 0])
    const fixture = createPlanarWireFixture([rim[0], [0, 0, -height], rim[1]], [[0, 1, 2]], {
        faceSameSense: !reversed,
        boundSameSense: !reversed,
        millimetersPerUnit: sourceScale,
        lengthUnitName: 'length unit',
        edgeCurves: { 2: { type: 'circle', center: [0, 0, 0], radius } }
    })
    let source = new TextDecoder().decode(fixture.bytes).replace(/PLANE\('',(#\d+)\)/,
        (_, frame) => `CONICAL_SURFACE('',${frame},${apexOrigin ? 0 : radius},${Math.atan(radius / height)})`)
    if (apexOrigin) source = source.replace("CARTESIAN_POINT('',(0.,0.,0.))", `CARTESIAN_POINT('',(0.,0.,${-height}))`)
    // Transform every geometric frame together; the projected seam must keep
    // working-coordinate cancellation residues at translated cone apices.
    source = source.replace(/(CARTESIAN_POINT|DIRECTION)\('',\(([^)]+)\)\)/g, (_, type, coordinates) => {
        const [x, y, z] = coordinates.split(',').map(Number)
        const point = [Math.cos(frameAngle) * x - Math.sin(frameAngle) * y, Math.sin(frameAngle) * x + Math.cos(frameAngle) * y, z]
        if (type === 'CARTESIAN_POINT') point.forEach((value, axis) => point[axis] = value + translation[axis])
        return `${type}('',(${point.join(',')}))`
    })
    return new TextEncoder().encode(source)
}

test('cone apex singularities retain reference meridian periods before shell orientation and meshing', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const descriptor of [
        { radius: 2.3, height: 1.8, phase: 0, sweep: Math.PI, reversed: true, sourceScale: 25.4 },
        { radius: 1.7, height: 4.2, phase: 0.7, sweep: 1.9, reversed: false, sourceScale: 1 },
        { radius: 3.6, height: 2.7, phase: 0, sweep: Math.PI, reversed: true, sourceScale: 1, apexOrigin: true, frameAngle: -0.43, translation: [43.7, -28.3, 11.2] },
        { radius: 1.9, height: 3.4, phase: 0, sweep: Math.PI, reversed: false, sourceScale: 25.4, apexOrigin: true, frameAngle: 0.71, translation: [-7.3, 13.4, -2.8] }
    ]) {
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            await context.test(JSON.stringify({ descriptor, linearUnit }), async () => {
                const bytes = createConeSector(descriptor)
                const parameters = { linearUnit }
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})

/** Drops the unused lower latitude so reference must construct the missing apex wire. */
async function createSingleLatitudeCone(descriptor) {
    const { buildConicalLatitudeFixture } = await import('../helpers/conical-latitude-fixture.mjs')
    const source = new TextDecoder().decode(buildConicalLatitudeFixture(descriptor))
        .replace("ADVANCED_FACE('',(#13,#14),", "ADVANCED_FACE('',(#14),")
    return new TextEncoder().encode(source)
}

test('single periodic cone loops acquire the reference degenerate apex wire before meshing', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const descriptor of [
        { radius: 1.3, height: 2.1, angle: 0.61, phase: 0, upperPhase: 0, faceSameSense: false },
        { radius: 2.4, height: 1.7, angle: 0.37, phase: 0.23, upperPhase: 1.2, faceSameSense: true, rotated: true }
    ]) {
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            await context.test(JSON.stringify({ descriptor, linearUnit }), async () => {
                const bytes = await createSingleLatitudeCone(descriptor)
                const parameters = { linearUnit }
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})

/** Builds an explicitly seamed cone band with two physical lower semicircles. */
async function createExplicitSeamCone({ radius, height, angle, rotated }) {
    const { buildConicalLatitudeFixture } = await import('../helpers/conical-latitude-fixture.mjs')
    const origin = [1.7, -2.9, 4.3]
    const upperRadius = radius + height * Math.tan(angle)
    /** Applies the fixture frame to one point. */
    const point = (p) => (rotated ? [p[2], p[0], p[1]] : p).map((value, axis) => value + origin[axis]).join(',')
    /** Applies the fixture frame to one direction. */
    const direction = (p) => (rotated ? [p[2], p[0], p[1]] : p).join(',')
    let source = new TextDecoder().decode(buildConicalLatitudeFixture({ radius, height, angle, rotated, origin, phase: 0, upperPhase: 0, faceSameSense: false }))
        .replace("ADVANCED_FACE('',(#13,#14),", "ADVANCED_FACE('',(#13),")
        .replace("EDGE_LOOP('',(#17))", "EDGE_LOOP('',(#202,#203,#204,#205,#206))")
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `
#200=CARTESIAN_POINT('',(${point([-radius, 0, 0])}));
#201=VERTEX_POINT('',#200);
#202=ORIENTED_EDGE('',*,*,#31,.F.);
#203=ORIENTED_EDGE('',*,*,#210,.F.);
#204=ORIENTED_EDGE('',*,*,#211,.T.);
#205=ORIENTED_EDGE('',*,*,#212,.T.);
#206=ORIENTED_EDGE('',*,*,#210,.T.);
#207=DIRECTION('',(${direction([upperRadius - radius, 0, height])}));
#208=VECTOR('',#207,1.);
#209=LINE('',#102,#208);
#210=EDGE_CURVE('',#33,#34,#209,.T.);
#211=EDGE_CURVE('',#33,#201,#22,.T.);
#212=EDGE_CURVE('',#201,#33,#22,.T.);
ENDSEC;
END-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}

test('explicit cone seam nodes retain separate frontier identities through serialization', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const descriptor of [
        { radius: 2.7, height: 0.38, angle: 0.73, rotated: false },
        { radius: 1.8, height: 0.27, angle: 0.51, rotated: true }
    ]) {
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            await context.test(JSON.stringify({ descriptor, linearUnit }), async () => {
                const bytes = await createExplicitSeamCone(descriptor)
                const parameters = { linearUnit }
                const comparison = compareReferenceResults(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters), { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})
