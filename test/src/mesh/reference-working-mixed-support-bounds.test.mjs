import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePromise = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const distPromise = require(REFERENCE_MODULE)({ print() {}, printErr() {} })
const placements = [{}, { permutation: [2, 0, 1], translation: [7, -3, 2] }]

/**
 * Builds three planar faces with straight, elliptic and cubic trims, two sectors
 * on surfaces of revolution and a quadratic patch with a raised interior pole.
 * @param {{permutation?: number[], translation?: number[]}} placement Rigid change of frame in millimetres.
 * @returns {{bytes: Uint8Array, faceIds: number[]}} Complete surface model and trace selection.
 */
function fixture(placement) {
    const model = new GeneratedStepFaces()
    const triangle = [
        [-20, -8, 0],
        [-10, -5, 0],
        [-14, 3, 0]
    ]
    model.face(model.plane(), [triangle.map((point, index) => model.line(point, triangle[(index + 1) % triangle.length]))])

    const frame = model.placement([15, 0, 0])
    const ellipse = model.add(`ELLIPSE('',${frame},7.,3.)`)
    const left = [8, 0, 0]
    const right = [22, 0, 0]
    model.face(model.plane(frame), [[model.edge(ellipse, right, left), model.line(left, right)]])

    const start = [-8, 6, 3]
    const end = [-3, 6, 3]
    const cubic = model.cubic([start, [-7, 3, 3], [-5, 3, 3], end])
    model.face(model.plane(model.placement([0, 0, 3])), [[model.edge(cubic, start, end), model.line(end, start)]])

    // A circular arc at each end and two axial generators bound each quarter turn.
    for (const [x, radius] of [
        [0, 3],
        [9, 5]
    ]) {
        const base = [x, -10, -3]
        const top = [x, -10, 7]
        const axis = model.placement(base)
        const semiAngle = Math.atan((radius - 3) / (top[2] - base[2]))
        const surface = semiAngle === 0 ? `CYLINDRICAL_SURFACE('',${axis},3.)` : `CONICAL_SURFACE('',${axis},3.,${semiAngle})`
        const a = [x + 3, -10, -3]
        const b = [x, -7, -3]
        const c = [x, -10 + radius, 7]
        const d = [x + radius, -10, 7]
        const lower = model.arc(base, 3, a, b)
        const upper = model.arc(top, radius, d, c)
        model.face(model.add(surface), [[lower, model.line(b, c), ...GeneratedStepFaces.reverse([upper]), model.line(d, a)]])
    }

    const grid = [1, 3, 5].map((x) => [5, 7, 9].map((y) => [x, y, x === 3 && y === 7 ? 2 : 0]))
    const rows = grid.map((row) => '(' + row.map((point) => model.point(point)).join(',') + ')')
    const patch = model.add(
        `B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${rows.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(3,3),(0.,1.),(0.,1.),.UNSPECIFIED.)`
    )
    const corners = [grid[0][0], grid[2][0], grid[2][2], grid[0][2]]
    model.face(patch, [corners.map((point, index) => model.line(point, corners[(index + 1) % corners.length]))])

    const source = new TextDecoder().decode(model.bytes())
    const faceIds = Array.from(source.matchAll(/#(\d+)=ADVANCED_FACE\(/g), (match) => Number(match[1]))
    return { bytes: buildStepFaceSubsetFixture(source, faceIds, placement), faceIds }
}

for (const placement of placements) {
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        test(`mixed support adaptors retain the exact working budget ${JSON.stringify({ placement, linearUnit })}`, async () => {
            const { bytes, faceIds } = fixture(placement)
            assert.equal(faceIds.length, 6)
            const parameters = { linearUnit }
            const reference = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, {
                faceIds,
                traceOnly: true,
                recordOriginalMeshingPass: true,
                recordSurfaceNodeReplay: false,
                recordControlIterationTriangulations: false,
                recordControlIterationReplay: false,
                recordControlNodeDecisions: false
            })
            assert.equal(reference.success, true)
            const budgets = []
            const faces = []
            await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /**
                     * Captures occurrence inputs without tessellating them.
                     * @param {{faces: object[], options: {meshingSettings: {workingLinearDeflection: number}}}[]} jobs Unmeshed face groups.
                     * @returns {Promise<{faces: object[], mesh: null}[]>} Jobs with empty mesh slots.
                     */
                    async runMeshJobs(jobs) {
                        budgets.push(...jobs.map((job) => job.options.meshingSettings.workingLinearDeflection))
                        faces.push(...jobs.flatMap((job) => job.faces))
                        return jobs.map((job) => ({ ...job, mesh: null }))
                    }
                }
            })
            assert.ok(budgets.length > 0)
            assert.equal(faces.length, faceIds.length)
            for (const budget of budgets) {
                assert.equal(budget, reference.trace.meshingSettings.linearDeflection)
            }
            const scale = linearUnit === 'millimeter' ? 1 : linearUnit === 'inch' ? 1 / 25.4 : 1 / 304.8
            for (const face of faces) {
                const box = WorkingSurfaceBounds.resolveBounds([face], scale, undefined, { workingLengthScale: scale })
                assert.ok(box, 'each support must have a working-coordinate implementation')
                const expected = reference.trace.faces.find((candidate) => candidate.faceId === face.id)
                assert.ok(expected)
                for (let axis = 0; axis < 3; axis++) {
                    assert.ok(Math.abs(box.min[axis] - expected.boundingBoxGap - expected.boundingBoxMin[axis]) < 1e-11)
                    assert.ok(Math.abs(box.max[axis] + expected.boundingBoxGap - expected.boundingBoxMax[axis]) < 1e-11)
                }
            }
        })
    }
    for (const linearUnit of ['millimeter', 'inch']) {
        test(`mixed working supports preserve complete public meshes ${JSON.stringify({ placement, linearUnit })}`, async () => {
            const { bytes } = fixture(placement)
            const parameters = { linearUnit }
            const actual = await ReadStepFile(bytes, parameters)
            const expected = (await distPromise).ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(expected.meshes.flatMap((mesh) => mesh.brep_faces).length, 6)
            const comparison = compareReferenceResults(actual, expected)
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
        })
    }
}
