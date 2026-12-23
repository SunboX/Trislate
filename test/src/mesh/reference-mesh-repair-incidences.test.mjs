import { startsWithEvent } from '../helpers/diagnostic-output.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('mesh repair retessellates every pcurve of an amplified shared rail and leaves the other incident rail intact', async () => {
    const require = createRequire(import.meta.url)
    const stock = await require(path.resolve(REFERENCE_MODULE))()
    const passes = new Map()
    /** Captures the original discrete polygons on entry to face boundary validation. */
    function capture(line) {
        if (!startsWithEvent(line, 'FACE_CHECKER|')) return
        const { faceId, intersecting, wires } = JSON.parse(line.slice(line.indexOf('|') + 1))
        if (!passes.has(faceId)) passes.set(faceId, [])
        passes.get(faceId).push({ intersecting, counts: wires.map((wire) => wire[0].points.length) })
    }
    const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: capture,
        printErr: capture
    })
    for (const [radius, gap, phase, rotated, linearUnit, scale] of [
        [8.3, 0.018, 0.37, false, 'millimeter', 1],
        [5.7, 0.011, 0.41, true, 'inch', 25.4]
    ]) {
        const bytes = buildNarrowPlanarAnnulusFixture({ radius, gap, phase, rotated, fillHole: true })
        const settings = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.114 / scale, angularDeflection: 1 }
        passes.clear()
        const trace = diagnostic.ReadStepFileWithTrace(bytes, settings, {
            faceIds: [12, 50, 60],
            recordShapeHealing: true,
            recordOriginalMeshingPass: true,
            traceOnly: true,
            traceFullShape: true
        })
        assert.equal(trace.success, true)
        const annulus = passes.get(12)
        const adjoining = passes.get(50)
        const disk = passes.get(60)
        assert.ok(annulus[0].intersecting > 0)
        assert.equal(annulus.at(-1).intersecting, 0)
        assert.equal(adjoining.length, annulus.length)
        assert.equal(disk.length, 1)
        for (const [index, pass] of adjoining.entries()) {
            assert.equal(pass.intersecting, 0)
            assert.equal(pass.counts[0], annulus[index].counts[1])
            assert.equal(pass.counts[1], disk[0].counts[0])
        }
        const expected = stock.ReadStepFile(bytes, settings)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(await ReadStepFile(bytes, settings), expected)
        let copies = 0
        const result = await ReadStepFile(bytes, settings, {
            parallelMesh: {
                /** Transfers each job and its result through an independent mutable graph. */
                async runMeshJobs(jobs, run) {
                    copies += jobs.length
                    return Promise.all(jobs.toReversed().map(async (job) => structuredClone(await run(structuredClone(job)))))
                }
            }
        })
        assert.ok(copies > 0)
        assert.deepStrictEqual(result, expected)
    }
})
