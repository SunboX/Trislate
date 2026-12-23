import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePromise = require(REFERENCE_MODULE)({ print() {}, printErr() {} })

const cases = [
    { railSplits: [[1, 3], [2]], quarterTurns: [1, 3], reverseFace: true, uvSwapped: true },
    { railSplits: [[1], []], quarterTurns: [0, 1], scale: 0.3, parameterOffset: 0.4, storedPcurves: true, lineShift: 0.4, uvSwapped: true },
    {
        railSplits: [[1], []],
        quarterTurns: [1, 3],
        scale: 0.3,
        parameterOffset: 0.4,
        storedPcurves: true,
        lineShift: 0.4,
        lineDirection: -1,
        uvSwapped: true
    },
    { railSplits: [[1], []], quarterTurns: [1, 3], storedPcurves: true, lineShift: -50 },
    {
        railSplits: [[1, 3], [2]],
        quarterTurns: [1, 3],
        scale: 0.3,
        parameterOffset: 0.4,
        storedPcurves: true,
        lineShift: 0.4,
        linearUnit: 'foot'
    }
]

for (const options of cases) {
    test(`periodic B-spline rails preserve reference positions, normals and topology ${JSON.stringify(options)}`, async () => {
        const bytes = buildSplitPeriodicBsplineBandFixture(options)
        const linearUnit = options.linearUnit ?? 'millimeter'
        const parameters = {
            linearUnit,
            linearDeflectionType: 'absolute_value',
            linearDeflection: linearUnit === 'foot' ? 0.025 / 304.8 : 0.025,
            angularDeflection: 1
        }
        const reference = (await referencePromise).ReadStepFile(bytes, parameters)
        const source = await ReadStepFile(bytes, parameters)
        assert.equal(reference.success, true)
        assert.equal(source.success, true)
        assert.equal(isDeepStrictEqual(source, reference), true, 'raw public output differs from reference')
    })
}
