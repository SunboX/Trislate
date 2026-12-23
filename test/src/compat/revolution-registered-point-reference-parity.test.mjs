import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Revolves a cubic profile into two adjacent patches, reusing the physical spline at their join.
 * @param {number[][]} profile Clamped cubic poles as radius and height in millimetres.
 * @param {number[]} angles Increasing start, join and end azimuths in radians.
 * @param {boolean} reverseOwners Whether to transfer the higher-angle patch first.
 * @returns {Uint8Array} One connected STEP shell with oppositely directed occurrences of the shared edge.
 */
function buildJoinedPatches(profile, angles, reverseOwners) {
    const model = new GeneratedStepFaces()
    const axis = model.add(`AXIS1_PLACEMENT('',${model.point([0, 0, 0])},${model.direction([0, 0, 1])})`)

    /**
     * Places a copy of the generating polynomial at a given angle.
     * @param {number} angle Rotation about the Z axis in radians.
     * @returns {number[][]} Cartesian poles in millimetres.
     */
    function poles(angle) {
        return profile.map(([radius, z]) => [radius * Math.cos(angle), radius * Math.sin(angle), z])
    }

    const surface = model.add(`SURFACE_OF_REVOLUTION('',${model.cubic(poles(0))},${axis})`)
    const meridians = angles.map((angle) => {
        const points = poles(angle)
        return model.edge(model.cubic(points), points[0], points.at(-1))
    })
    for (const i of reverseOwners ? [1, 0] : [0, 1]) {
        const start = poles(angles[i])
        const end = poles(angles[i + 1])
        const bottom = model.arc([0, 0, profile[0][1]], profile[0][0], start[0], end[0])
        const top = model.arc([0, 0, profile.at(-1)[1]], profile.at(-1)[0], start.at(-1), end.at(-1))
        model.face(surface, [[bottom, meridians[i + 1], [top[0], false], [meridians[i][0], false]]])
    }
    return model.bytes()
}

/**
 * Reads each retained station of the common meridian in height order.
 * @param {ReturnType<typeof extractPublicFace>} face A single revolved patch.
 * @param {number} angle Azimuth of the shared spline in radians.
 * @returns {number[][]} All registered XYZ triples on the shared curve in output units.
 */
function sharedStations(face, angle) {
    return face.positions.filter(([x, y]) => Math.abs(Math.atan2(y, x) - angle) < 1e-10).sort((a, b) => a[2] - b[2])
}

for (const { profile, angles, reverseOwners } of [
    {
        profile: [
            [4, 0],
            [5, 1.5],
            [3.5, 2.5],
            [4.5, 4]
        ],
        angles: [0, 1.3, 2.8],
        reverseOwners: true
    },
    {
        profile: [
            [4, 0],
            [4.25, 0.25],
            [3.5, 1.5],
            [4, 2]
        ],
        angles: [0.3, 1.48, 2.06],
        reverseOwners: false
    }
]) {
    test(`revolved polynomial trims preserve registered XYZ through unit conversion at azimuth ${angles[1]}`, async () => {
        const reference = await referencePromise
        const bytes = buildJoinedPatches(profile, angles, reverseOwners)
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'centimeter' }, { linearUnit: 'meter' }]) {
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.ok(actual.success && expected.success)
            assert.equal(actual.meshes.length, 1)
            assert.equal(actual.meshes[0].brep_faces.length, 2)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
            assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))

            const first = sharedStations(extractPublicFace(actual.meshes[0], 0), angles[1])
            const second = sharedStations(extractPublicFace(actual.meshes[0], 1), angles[1])
            assert.ok(
                first.some((point) => point[2] > 0 && point[2] < first.at(-1)[2]),
                'Expected interior polynomial samples'
            )
            assert.deepEqual(first, second)
        }
    })
}
