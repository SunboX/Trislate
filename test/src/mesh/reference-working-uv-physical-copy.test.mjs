import { WorkingExtrusionGeometry } from '../../../src/mesh/sampler/extrusion/working-geometry.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const diagnostic = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {}, printErr() {}
})

test('a copy of a curved trim uses the physical station whose coordinates were materialized', () => {
    for (const faceSameSense of [false, true]) {
        const bytes = buildPeriodicNotchedExtrusionFixture({ axis: [0.3, 0.53, 0.79], seam: 1.7, curvedTrim: true, faceSameSense })
        const faceId = Number(new TextDecoder().decode(bytes).match(/#(\d+)\s*=\s*ADVANCED_FACE/)[1])
        for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 1 / 25.4]]) {
            const options = { linearUnit, faceIds: [faceId], traceSurfaceGeometry: true }
            const face = diagnostic.TraceStepTopology(bytes, options).faces[0]
            const edge = face.wires.flatMap((wire) => wire.edges).find((item) => item.pcurveBspline?.controlPoints.length > 3)
            const start = edge.pcurveSamples[4].uv
            // Select a different physical station that also round-trips through the displayed length unit.
            const end = edge.pcurveSamples.slice(10).map((sample) => sample.uv).find(([u, v]) => u !== start[0] && Object.is((v / scale) * scale, v))
            assert.ok(end)
            const referencePoints = diagnostic.TraceStepTopology(bytes, { ...options, evaluationUvs: [start, end] }).faces[0].surfaceEvaluations
            assert.notDeepEqual(referencePoints[0].registeredAdaptorPoint, referencePoints[1].registeredAdaptorPoint)

            const original = [start[0], start[1] / scale]
            const changed = [end[0], end[1] / scale]
            const uv = WorkingUv.retain(original.slice(), start, [1, scale])
            for (const axis of [0, 1]) {
                let reads = 0
                Object.defineProperty(uv, axis, { enumerable: true, configurable: true, get() { return reads++ === 0 ? changed[axis] : original[axis] } })
            }
            const copy = WorkingUv.clone(uv)
            assert.deepEqual(copy, changed)
            assert.equal(WorkingUv.read(copy, [1, scale]), null)
            const [transferred] = WorkingExtrusionGeometry.buildExtrusionBoundary([{ position: [0, 0, 0], uv: copy }], scale)
            assert.deepEqual(transferred.uv, end)
        }
    }
})
