import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE, REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { buildSharedEdgeFixture } from '../helpers/adjacent-patches.mjs'

const require = createRequire(import.meta.url)
const diagnosticPromise = require(REFERENCE_DIAGNOSTIC_MODULE)({
    /**
     * The assertions consume the structured trace, so skip the per-edge console log.
     * @param {string} _line Diagnostic output from topology transfer.
     * @returns {void}
     */
    print(_line) {}
})
const referencePromise = require(REFERENCE_MODULE)()

for (const offsetFirst of [true, false]) {
    test(`adjacent spline faces keep separate pcurve bases when the ${offsetFirst ? 'first' : 'last'} face copies the edge`, async () => {
        const diagnostic = await diagnosticPromise
        const reference = await referencePromise
        const { bytes, faceIds, sharedId } = buildSharedEdgeFixture(offsetFirst)
        for (const linearUnit of ['millimeter', 'inch']) {
            const expected = diagnostic.TraceStepTopology(bytes, { faceIds, linearUnit })
            assert.equal(expected.success, true)
            assert.deepEqual(expected.faces.map((face) => face.sourceId), faceIds)
            let faces
            const output = await ReadStepFile(bytes, { linearUnit }, {
                parallelMesh: {
                    /**
                     * Captures topology before meshing can request further projections.
                     * @param {object[]} jobs Transferred mesh jobs containing face occurrences.
                     * @param {(job: object) => Promise<object>} run Standard worker implementation.
                     * @returns {Promise<object[]>} Completed worker results.
                     */
                    async runMeshJobs(jobs, run) {
                        faces = structuredClone(jobs.flatMap((job) => job.faces))
                        return Promise.all(jobs.map(run))
                    }
                }
            })
            assert.equal(output.success, true)
            assert.deepStrictEqual(output, reference.ReadStepFile(bytes, { linearUnit }))
            const ends = []
            for (const face of expected.faces) {
                const actual = faces.find((entry) => entry.id === face.sourceId)
                const occurrences = actual.bounds.flatMap((wire) => wire.edges)
                for (const edge of face.wires.flatMap((wire) => wire.edges)) {
                    const basis = edge.pcurveBspline
                    if (!basis) {
                        continue
                    }
                    const occurrence = occurrences.find((candidate) => candidate.id === edge.sourceId)
                    const retained = occurrence.transferredOwnerPcurve?.pcurve
                    assert.ok(retained, 'the pcurve must already belong to this face before meshing')
                    assert.equal(retained.degree, basis.degree)
                    const referenceKnots = basis.knots.flatMap((knot, index) => Array(basis.multiplicities[index]).fill(knot))
                    assert.deepEqual(retained.knotVector, referenceKnots)
                    // Wire gap repair can join two endpoints after projection. It leaves the interior poles unchanged.
                    assert.deepEqual(retained.controlPoints.slice(1, -1).map((pole) => pole.slice(0, 2)), basis.controlPoints.slice(1, -1))
                    if (edge.sourceId === sharedId) {
                        assert.equal(basis.degree, 3)
                        assert.ok(basis.knots.length > 2)
                        assert.equal(retained.domain[1], basis.knots.at(-1))
                        ends.push(retained.domain[1])
                    }
                }
            }
            // Only faces visited after the support offset triggers repair see the copied range.
            assert.deepEqual(ends, [0.3, offsetFirst ? 0.30000000000000004 : 0.3])
        }
    })
}
