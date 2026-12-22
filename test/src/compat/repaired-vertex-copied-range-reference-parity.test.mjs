import assert from 'node:assert/strict'
import test from 'node:test'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { compareShellFaces, shellImportCases } from '../helpers/periodic-shell-comparisons.mjs'

/**
 * Builds an annulus and a cylindrical wall sharing two arcs of one circle.
 * The upper rim starts at angle zero. Its meridian cuts one lower arc, so repair
 * must copy the parameter interval of the other arc at their common vertices.
 * @param {number} radius Inner radius of the annulus in millimetres.
 * @param {number} start First lower vertex angle in radians.
 * @param {number} end Second lower vertex angle in radians.
 * @returns {{bytes: Uint8Array, incidentId: number}} Generated model and the edge outside the seam cut.
 */
function annularWall(radius, start, end) {
    const step = new GeneratedStepFaces()
    const center = [1.7, -2.3, 0.9]
    /**
     * Places a point in the local cylindrical frame.
     * @param {number} distance Distance from the axis in millimetres.
     * @param {number} angle Polar angle in radians.
     * @param {number} [height=0] Offset from the annular plane in millimetres.
     * @returns {number[]} Model-space coordinates.
     */
    function point(distance, angle, height = 0) {
        return [center[0] + distance * Math.cos(angle), center[1] + distance * Math.sin(angle), center[2] + height]
    }
    const a = point(radius, start)
    const b = point(radius, end)
    const circle = step.add(`CIRCLE('',${step.placement(center)},${radius})`)
    const first = step.edge(circle, a, b)
    const second = step.edge(circle, b, a)
    const shared = GeneratedStepFaces.reverse([first, second])
    const outer = point(radius + 2, 0)
    step.face(step.plane(step.placement(center)), [[step.arc(center, radius + 2, outer, outer)], shared])

    const upper = point(radius, 0, 3)
    const rim = step.arc(point(0, 0, 3), radius, upper, upper)
    const cylinder = step.add(`CYLINDRICAL_SURFACE('',${step.placement(center)},${radius})`)
    step.face(cylinder, [shared, [rim]])
    const incident = start < end ? first : second
    return { bytes: step.bytes(), incidentId: Number(incident[0].slice(1)) }
}

for (const { radius, start, end } of [
    { radius: 3.05, start: 0.71, end: 3.8 },
    { radius: 3.6, start: 3.8, end: 0.7 }
]) {
    test(`repaired vertices copy the incident arc range before planar triangulation at radius ${radius}`, async () => {
        const { bytes, incidentId } = annularWall(radius, start, end)
        await compareShellFaces({ bytes, parameters: null, placement: {} }, 2)
        for (const variant of shellImportCases(bytes)) {
            const intervals = []
            await compareShellFaces(variant, 2, {
                parallelMesh: {
                    /**
                     * Collects the incident edge range from both owners before triangulation.
                     * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Transferred shell jobs.
                     * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Executes the original job.
                     * @returns {Promise<object[]>} Mesh results in dispatch order.
                     */
                    async runMeshJobs(jobs, run) {
                        for (const job of jobs) {
                            for (const face of job.faces) {
                                const incident = face.bounds.flatMap((bound) => bound.edges).find((edge) => edge.id === incidentId)
                                intervals.push(incident?.workingParameterRange?.slice())
                            }
                        }
                        return Promise.all(jobs.map((job) => run(job)))
                    }
                }
            })
            assert.equal(intervals.length, 2)
            assert.deepEqual(intervals[0], intervals[1])
            // An angular range is unchanged by the conversion from millimetres to inches.
            for (const range of intervals) {
                assert.ok(range, 'The incident curve must retain its copied working interval')
                assert.ok(Math.abs(range[0] - Math.min(start, end)) < 1e-12)
                assert.ok(Math.abs(range[1] - Math.max(start, end)) < 1e-12)
            }
        }
    })
}
