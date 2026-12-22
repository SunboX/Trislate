import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { parseStep } from '../../../src/step/parser.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

/** Rotates a synthetic face and omits the torus placement's optional reference direction. */
function createOptionalAxisFixture(axis, parallelReference = false) {
    const length = Math.sqrt(axis.reduce((sum, value) => sum + value * value, 0))
    const z = axis.map((value) => value / length)
    const reference = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    const dot = reference.reduce((sum, value, index) => sum + value * z[index], 0)
    const projection = reference.map((value, index) => value - dot * z[index])
    const projectionLength = Math.sqrt(projection.reduce((sum, value) => sum + value * value, 0))
    const x = projection.map((value) => value / projectionLength)
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]]
    const source = new TextDecoder().decode(buildSplitMeridianTorusFixture())
        .replace(/(CARTESIAN_POINT|DIRECTION)\('',\(([^)]+)\)\)/g, (record, type, values) => {
            const vector = values.split(',').map(Number)
            const transformed = x.map((_, index) => vector[0] * x[index] + vector[1] * y[index] + vector[2] * z[index])
            return `${type}('',(${transformed.join(',')}))`
        })
        .replace("#21=AXIS2_PLACEMENT_3D('',#100,#110,#111)", `#21=AXIS2_PLACEMENT_3D('',#100,#110,${parallelReference ? '#110' : '$'})`)
    return { source, bytes: new TextEncoder().encode(source) }
}

for (const axis of [[0, 0, -1], [0, -1, 0], [1, 0, 0], [3, 4, 5], [-3, 5, 4], [5, -4, 3]]) {
    test(`optional STEP reference direction preserves the reference frame for axis ${axis}`, async () => {
        const referenceBuild = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
        for (const parallelReference of [false, true]) {
            const { source, bytes } = createOptionalAxisFixture(axis, parallelReference)
            const result = referenceBuild.TraceStepTopology(bytes, { faceIds: [12], disableShapeProcessing: true })
            assert.equal(result.success, true)
            const frame = AnalyticGeometry.axisPlacementFrame(StepEntityLinker.link(parseStep(source)).entities.get(21))
            const expected = result.faces[0].localTorus
            for (const key of ['origin', 'xAxis', 'yAxis', 'zAxis']) {
                assert.deepEqual(frame[key], expected[key], `${key}, parallelReference=${parallelReference}`)
            }
        }
    })
}
