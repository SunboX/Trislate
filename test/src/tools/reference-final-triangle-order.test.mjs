import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const diagnosticPath = path.resolve(REFERENCE_DIAGNOSTIC_MODULE)

test(
    'final reference domain element IDs retain original meshing and output triangle order',
    {
        skip: !existsSync(diagnosticPath)
    },
    async () => {
        const diagnostic = await require(diagnosticPath)({
            locateFile: (file) => path.join(path.dirname(diagnosticPath), file),
            print() {},
            printErr() {}
        })
        const reference = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
        for (const variant of [{ radius: 3.7 }, { radius: 5.1, sameSense: false, splitArc: true }]) {
            const bytes = buildCircularSphericalTrimFixture(variant)
            const faceIds = diagnostic.TraceStepTopology(bytes, {}).shells.flatMap((shell) => shell.faceIds)
            const expected = reference.ReadStepFile(bytes, null)
            const actual = diagnostic.ReadStepFileWithTrace(bytes, null, {
                faceIds,
                traceOnly: true,
                traceFullShape: true,
                recordOriginalMeshingPass: true
            })
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            assert.equal(actual.trace.faces.length, 1)
            const face = actual.trace.faces[0]
            assert.deepEqual(face.points.flat(), expected.meshes[0].attributes.position.array)
            assert.deepEqual(face.triangles, expected.meshes[0].index.array)
            assert.equal(face.triangleElementIds.length, face.triangles.length / 3)
            assert.ok(face.triangleElementIds.every((id) => Number.isSafeInteger(id) && id > 0))
            assert.equal(new Set(face.triangleElementIds).size, face.triangleElementIds.length)
        }
    }
)
