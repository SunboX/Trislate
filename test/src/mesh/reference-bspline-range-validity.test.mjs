import { BsplineNodeRegistry } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('NURBS range validity uses reference measured lengths independently of source units', async () => {
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print() {},
        printErr() {}
    })
    for (const scale of [1e-6, 1, 1000]) {
        const surface = {
            type: 'bspline_surface',
            uDegree: 1,
            vDegree: 1,
            uDomain: [0, 1],
            vDomain: [0, 1],
            uKnotVector: [0, 0, 1, 1],
            vKnotVector: [0, 0, 1, 1],
            controlPoints: [
                [
                    [0, 0, 0],
                    [0, 1 / scale, 0]
                ],
                [
                    [1 / scale, 0, 0],
                    [1 / scale, 1 / scale, 0]
                ]
            ]
        }
        for (const width of [1e-8, 1e-10]) {
            for (const axis of [0, 1]) {
                const maximum = axis === 0 ? [width, 1] : [1, width]
                const reference = referenceBuild.TraceDefaultRangeSplitterRange({
                    periodic: false,
                    rangeU: [0, maximum[0]],
                    rangeV: [0, maximum[1]]
                })
                const actual = BsplineNodeRegistry.resolveRangeContext(surface, [[0, 0], maximum], { lengthUnitScale: scale })
                assert.equal(reference.success, true)
                assert.equal(actual !== null, reference.valid, JSON.stringify({ scale, width, axis }))
            }
        }
    }
})
