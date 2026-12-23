import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('rational B-spline cylinder hole wires preserve reference polygons for varied topology and placement', async (context) => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const variants = [
        { holes: [{ startAngle: 1.2, endAngle: 1.9, splineRails: true }] },
        {
            radius: 3.8,
            height: 6.7,
            rotated: true,
            holes: [
                { startAngle: 1.1, endAngle: 1.6, splineRails: true },
                { startAngle: 2.6, endAngle: 3.4, splineRails: true }
            ]
        },
        {
            radius: 2.1,
            height: 8.9,
            scale: 1.7,
            faceSameSense: true,
            holes: [
                { startAngle: 0.8, endAngle: 1.3, lower: 1.5, upper: 3.1, splineRails: true },
                { startAngle: 2.1, endAngle: 2.7, lower: 3.9, upper: 5.2, splineRails: true },
                { startAngle: 4.1, endAngle: 4.6, lower: 5.8, upper: 7.4, splineRails: true }
            ]
        }
    ]
    for (const [index, options] of variants.entries()) {
        await context.test(`variant ${index}`, async () => {
            const bytes = buildSeparateCircularCylinderFixture(options)
            const actual = await ReadStepFile(bytes, null)
            const expected = reference.ReadStepFile(bytes, null)
            assert.equal(actual.success, true)
            assert.deepEqual(actual, expected)
        })
    }
})

test('missing-seam holes keep the reference physical vertex and edge order after occurrence reversal', async (context) => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    for (const faceSameSense of [false, true]) {
        for (const boundSameSense of [false, true]) {
            const bytes = buildSeparateCircularCylinderFixture({
                faceSameSense,
                rotated: true,
                radius: 3.8,
                height: 6.7,
                coneContinuation: true,
                holes: [
                    { startAngle: 1.2, endAngle: 1.9, boundSameSense },
                    { startAngle: 2.6, endAngle: 3.4, boundSameSense, splineRails: true }
                ]
            })
            for (const parameters of [null, { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.001 }]) {
                await context.test(JSON.stringify({ faceSameSense, boundSameSense, parameters }), async () => {
                    const expected = reference.ReadStepFile(bytes, parameters)
                    assert.equal(expected.success, true)
                    assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
                })
            }
        }
    }
})

test('a generated seam and tilted ellipse retain the reference cylinder face deflection in working units', async (context) => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const parameters = { linearUnit: 'foot' }
    for (const rotated of [false, true]) {
        await context.test(rotated ? 'rotated placement' : 'original placement', async () => {
            const bytes = buildSeparateCircularCylinderFixture({ rotated, firstAngle: 0.37, secondAngle: 2.17, secondRailTilt: 0.31 })
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
        })
    }
})

test('intersecting cylinders retain each shared ellipse child through bounds, seam and shell repair', async (context) => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const variants = [
        {
            firstAngle: 0.31,
            secondAngle: 2.1,
            secondRailTilt: 0.41,
            intersectingCylinder: { length: 3.4, meridian: -0.82, vertexAngle: 1.36 }
        },
        {
            rotated: true,
            firstAngle: 0.51,
            secondAngle: 1.32,
            secondRailTilt: 0.69,
            intersectingCylinder: { length: 3.4, meridian: 0.74, vertexAngle: -0.96 }
        },
        {
            firstAngle: 0.31,
            secondAngle: 2.1,
            secondRailTilt: 0.48,
            intersectingCylinder: { length: 3.4, meridian: 1.35, vertexAngle: 2.68, first: true }
        }
    ]
    const settings = [
        null,
        { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.0073, angularDeflection: 0.77 }
    ]
    for (const [index, variant] of variants.entries()) {
        const bytes = buildSeparateCircularCylinderFixture(variant)
        for (const parameters of settings) {
            await context.test(`placement ${index + 1}, ${parameters?.linearUnit ?? 'millimeter'}`, async () => {
                const expected = reference.ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
            })
        }
    }
})
