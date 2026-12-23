import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePromise = require(REFERENCE_MODULE)({ print() {}, printErr() {} })
const first = { quarterTurn: 1, first: 0.25, last: 0.75 }
const second = { quarterTurn: 2, first: 0.1, last: 0.2 }
const cases = [
    { holes: [first], linearUnit: 'millimeter' },
    { holes: [{ ...first, reversed: true }], scale: 0.3, linearUnit: 'foot' },
    { holes: [first], scale: 7, reverseFace: true, linearUnit: 'millimeter' },
    { holes: [{ ...second, reversed: true }], reverseFace: true, linearUnit: 'foot' },
    { holes: [first, second], linearUnit: 'millimeter' },
    { holes: [{ ...first, reversed: true }, { ...second, reversed: true }], linearUnit: 'foot' }
].flatMap((options) => [options, { ...options, uvSwapped: true }])

for (const [index, options] of cases.entries()) {
    test(`periodic spline composition preserves reference inner-wire output ${index + 1}`, async () => {
        const data = buildPeriodicBsplineInnerWiresFixture(options)
        const reference = (await referencePromise).ReadStepFile(data, { linearUnit: options.linearUnit })
        const source = await ReadStepFile(data, { linearUnit: options.linearUnit })
        assert.equal(reference.success, true)
        assert.equal(source.success, true)
        assert.equal(isDeepStrictEqual(source, reference), true, 'raw positions, normals, connectivity, and metadata must match')
    })
}

for (const uvSwapped of [false, true]) {
    for (const reverseFace of [false, true]) {
        for (const reversed of [false, true]) {
            test(`periodic spline stored pcurves preserve reference wire order ${uvSwapped}/${reverseFace}/${reversed}`, async () => {
                const data = buildPeriodicBsplineStoredPcurvesFixture({ uvSwapped, reverseFace, reversed })
                const params = { linearUnit: reversed ? 'foot' : 'millimeter' }
                const reference = (await referencePromise).ReadStepFile(data, params)
                const source = await ReadStepFile(data, params)
                assert.equal(reference.success, true)
                assert.equal(source.success, true)
                assert.equal(isDeepStrictEqual(source, reference), true, 'stored pcurves must retain reference geometry and connectivity')
            })
        }
    }
}
