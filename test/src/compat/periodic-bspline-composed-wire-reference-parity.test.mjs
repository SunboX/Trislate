import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const uvSwapped of [false, true]) {
    for (const reverseBounds of [false, true]) {
        test(`composed periodic wire matches reference for axis ${Number(uvSwapped)} and reversed bounds ${reverseBounds}`, async () => {
            const reference = await referencePromise
            const bytes = buildPeriodicBsplineCircleBandFixture({
                scale: 0.7,
                railQuarterTurns: [0, 1],
                uvSwapped,
                reverseBounds
            })
            for (const linearUnit of ['millimeter', 'foot']) {
                const parameters = { linearUnit }
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.deepEqual(actual, expected, `output unit ${linearUnit}`)
            }
        })
    }
}

for (const { parameterOffset, uvSwapped, reverseBounds, linearUnit } of [
    { parameterOffset: 0, uvSwapped: false, reverseBounds: false, linearUnit: 'foot' },
    { parameterOffset: 0.37, uvSwapped: true, reverseBounds: true, linearUnit: 'millimeter' }
]) {
    test(`split circular rail matches reference after periodic range repair in ${linearUnit}`, async () => {
        const reference = await referencePromise
        const bytes = buildPeriodicBsplineCircleBandFixture({
            scale: 0.7,
            parameterOffset,
            railQuarterTurns: [2, 0],
            uvSwapped,
            reverseBounds
        })
        const parameters = { linearUnit }
        assert.deepEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
    })
}

for (const reverseBounds of [false, true]) {
    test(`periodic seam and original-support pcurve match reference in foot with reversed bounds ${reverseBounds}`, async () => {
        const reference = await referencePromise
        const bytes = buildPeriodicBsplineCircleBandFixture({
            scale: 0.7,
            railQuarterTurns: [1, 3],
            uvSwapped: true,
            reverseBounds
        })
        const parameters = { linearUnit: 'foot' }
        assert.deepEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
    })
}

test('periodic seam matches reference after a shifted interval and reversed bounds', async () => {
    const reference = await referencePromise
    const bytes = buildPeriodicBsplineCircleBandFixture({ scale: 0.7, parameterOffset: -2.2, reverseBounds: true })
    assert.deepEqual(await ReadStepFile(bytes, { linearUnit: 'millimeter' }), reference.ReadStepFile(bytes, { linearUnit: 'millimeter' }))
})

for (const reverseBounds of [false, true]) {
    test(`trimmed periodic B-spline rail uses the reference range with reversed bounds ${reverseBounds}`, async () => {
        const reference = await referencePromise
        const bytes = buildPeriodicBsplineCircleBandFixture({
            scale: 0.7,
            parameterOffset: 0.37,
            railQuarterTurns: [1, 3],
            splineRails: true,
            reverseBounds
        })
        for (const linearUnit of ['millimeter', 'foot']) {
            const parameters = { linearUnit }
            assert.deepEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters), `output unit ${linearUnit}`)
        }
    })
}

for (const parameterOffset of [0.37, -2.2]) {
    for (const reverseBounds of [false, true]) {
        for (const linearUnit of ['millimeter', 'foot']) {
            const description =
                `shared planar caps retain reference B-spline adaptor endpoints at ${parameterOffset}, ` +
                `reverse ${reverseBounds}, ${linearUnit}`
            test(description, async () => {
                const bytes = buildPeriodicBsplineCircleBandFixture({
                    scale: 0.7,
                    parameterOffset,
                    railQuarterTurns: [3, 2],
                    splineRails: true,
                    planarCaps: true,
                    reverseBounds
                })
                const parameters = { linearUnit }
                const reference = await referencePromise
                assert.deepEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
            })
        }
    }
}
