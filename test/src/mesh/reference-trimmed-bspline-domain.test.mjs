import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildTrimmedBsplineBoundaryFixture } from '../helpers/trimmed-bspline-boundary-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })
const publicReferencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const degree of [2, 3, 5]) {
    for (const rational of [false, true]) {
        test(`STEP trim selects clamp to the reference bounded degree ${degree} ${rational ? 'rational' : 'polynomial'} curve`, async () => {
            const reference = await referencePromise
            const publicReference = await publicReferencePromise
            for (const [first, last] of [[-1e-11, 1 + 1e-11], [-0.23, 1.37], [0, 1]]) {
                const bytes = buildTrimmedBsplineBoundaryFixture({ degree, rational, first, last })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const params = { linearUnit }
                    const topology = reference.TraceStepTopology(bytes, { ...params, faceIds: [80] })
                    assert.equal(topology.success, true)
                    const edge = topology.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.sourceId === 50)
                    const expected = publicReference.ReadStepFile(bytes, params)
                    let sourceCurve
                    const actual = await ReadStepFile(bytes, params, {
                        parallelMesh: {
                            /** Inspects the transferred descriptor through a real mesh worker boundary. */
                            async runMeshJobs(jobs, run) {
                                const clone = structuredClone(jobs)
                                const sourceEdge = clone.flatMap((job) => job.faces).flatMap((face) => face.bounds)
                                    .flatMap((bound) => bound.edges).find((edge) => edge.id === 50)
                                sourceCurve = AnalyticGeometry.describeCurve(sourceEdge.curve)
                                return Promise.all(clone.map(run))
                            }
                        }
                    })
                    assert.equal(actual.success, true)
                    assert.deepEqual(sourceCurve.domain, [edge.firstParameter, edge.lastParameter])
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ degree, rational, first, last, linearUnit, comparison }))
                }
            }
        })
    }
}
