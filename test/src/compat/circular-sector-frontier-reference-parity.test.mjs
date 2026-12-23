import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Creates one STEP sector with two circular rails, each with its own curve axis.
 * @param {object} options Sector dimensions, conical semi-angle, placement and occurrence orientation.
 * @returns {Uint8Array} Independently declared circular arcs and generator edges on their common support.
 */
function createSector({ radius, height, sweep, phase = 0.37, semiAngle = 0, split = false, reverse = false }) {
    /** Returns the support radius at an axial height. */
    const radiusAt = (z) => radius + z * Math.tan(semiAngle)
    /** Evaluates a source vertex directly in the fixture frame. */
    const point = (u, z) => [radiusAt(z) * Math.cos(u), radiusAt(z) * Math.sin(u), z]
    /** The upper circle traverses the opposite direction through its own STEP curve frame. */
    const circle = (z, direction) => ({ type: 'circle', center: [0, 0, z], radius: radiusAt(z), zAxis: [0, 0, direction] })
    const points = [point(phase, 0), point(phase + sweep, 0)]
    if (split) points.push(point(phase + sweep, 0.41 * height))
    points.push(point(phase + sweep, height), point(phase, height))
    const { bytes } = createPlanarWireFixture(points, [points.map((unused, index) => index)], {
        edgeCurves: { 0: circle(0, 1), [points.length - 2]: circle(height, -1) },
        faceSameSense: !reverse
    })
    const support = semiAngle === 0 ? 'CYLINDRICAL_SURFACE' : 'CONICAL_SURFACE'
    const parameters = semiAngle === 0 ? String(radius) : [radius, semiAngle].join(',')
    const step = new TextDecoder().decode(bytes).replace(/PLANE\('',(#\d+)\)/, support + "('',$1," + parameters + ')')
    return new TextEncoder().encode(step)
}

for (const geometry of [
    { radius: 0.042, height: 0.81, sweep: 0.71 },
    { radius: 0.051, height: 0.27, sweep: 0.913, split: true },
    { radius: 0.093, height: 1.24, sweep: 1.567, reverse: true },
    { radius: 0.471, height: 1.01, sweep: 1.614, split: true },
    { radius: 2.4, height: 0.72, sweep: 4.28, phase: -1.23 },
    { radius: 1.3, height: 2.81, sweep: 2.23, semiAngle: 0.179, split: true },
    { radius: 0.35, height: 0.91, sweep: 1.583, semiAngle: 0.041, reverse: true },
    { radius: 3.4, height: 2.7, sweep: 3.89, semiAngle: 0.27 }
]) {
    test('analytic sector applies its physical reference rails ' + JSON.stringify(geometry), async () => {
        const bytes = createSector(geometry)
        for (const params of [
            null,
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.0037 / 25.4, angularDeflection: 0.91 },
            { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0017, angularDeflection: 0.31 }
        ]) {
            const expected = reference.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes[0].index.array.length > 0)
            assert.deepEqual(await ReadStepFile(bytes, params), expected)
        }
    })
}
