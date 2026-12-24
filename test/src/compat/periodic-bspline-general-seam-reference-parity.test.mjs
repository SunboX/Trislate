import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const parameterOffset of [0.37, -2.2]) {
    for (const uvSwapped of [false, true]) {
        for (const splineRails of [false, true]) {
            for (const reverseBounds of [false, true]) {
                test(`periodic NURBS seam matches reference for shifted domain ${parameterOffset}, axis ${Number(uvSwapped)}, spline rails ${splineRails}, reversed bounds ${reverseBounds}`, async () => {
                    const reference = await referencePromise
                    for (const reverseFace of [false, true]) {
                        const bytes = buildPeriodicBsplineCircleBandFixture({
                            scale: 0.7,
                            parameterOffset,
                            uvSwapped,
                            splineRails,
                            reverseBounds,
                            reverseFace
                        })
                        for (const linearUnit of ['millimeter', 'foot']) {
                            const parameters = { linearUnit }
                            const expected = reference.ReadStepFile(bytes, parameters)
                            const actual = await ReadStepFile(bytes, parameters)
                            assert.deepEqual(actual, expected, JSON.stringify({ reverseFace, linearUnit }))
                        }
                    }
                })
            }
        }
    }
}

for (const railQuarterTurns of [
    [0, 1],
    [2, 0],
    [1, 3],
    [3, 2]
]) {
    // The seam of the surface divides both circles. The part behind the closing point keeps its own curve on the surface.
    test(`a spline band between circles that begin ${railQuarterTurns.join(' and ')} quarter turns beside its seam matches the reference`, async () => {
        const reference = await referencePromise
        for (const parameterOffset of [0, -2.2]) {
            for (const uvSwapped of [false, true]) {
                for (const reverseBounds of [false, true]) {
                    const choice = { scale: 0.7, railQuarterTurns, parameterOffset, uvSwapped, reverseBounds }
                    const bytes = buildPeriodicBsplineCircleBandFixture(choice)
                    const expected = reference.ReadStepFile(bytes, null)
                    assert.deepEqual(await ReadStepFile(bytes, null), expected, JSON.stringify(choice))
                }
            }
        }
    })
}
