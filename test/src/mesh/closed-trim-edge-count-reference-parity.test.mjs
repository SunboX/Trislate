import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const load = createRequire(import.meta.url)
const settings = [null, { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.004, angularDeflection: 0.3 }]
const profile = [
    [0, 0],
    [3, 5],
    [7, -3],
    [10, 2]
]

/**
 * Evaluates the cubic extrusion profile.
 * @param {number} u Curve parameter from zero to one.
 * @returns {number[]} XY point.
 */
function profilePoint(u) {
    const weights = [(1 - u) ** 3, 3 * u * (1 - u) ** 2, 3 * u * u * (1 - u), u ** 3]
    return [0, 1].map((axis) => weights.reduce((sum, weight, index) => sum + weight * profile[index][axis], 0))
}

/** Surfaces with their evaluator, STEP writer and closed trims given as UV center and half extents. */
const supports = {
    sphere: {
        evaluate: ([u, v]) => [6 * Math.cos(v) * Math.cos(u), 6 * Math.cos(v) * Math.sin(u), 6 * Math.sin(v)],
        write: (step) => step.add(`SPHERICAL_SURFACE('',${step.placement()},6.)`),
        trims: [
            [
                [1.2, 0.2],
                [0.8, 0.6]
            ],
            [
                [0, 0.1],
                [0.7, 0.5]
            ],
            [
                [3.4, 0.9],
                [1.1, 0.45]
            ]
        ]
    },
    torus: {
        evaluate: ([u, v]) => [(9 + 3 * Math.cos(v)) * Math.cos(u), (9 + 3 * Math.cos(v)) * Math.sin(u), 3 * Math.sin(v)],
        write: (step) => step.add(`TOROIDAL_SURFACE('',${step.placement()},9.,3.)`),
        trims: [
            [
                [1.2, 0.8],
                [0.5, 0.7]
            ],
            [
                [0.1, 6.2],
                [0.6, 0.5]
            ],
            [
                [4, 3.1],
                [1.5, 0.4]
            ]
        ]
    },
    extrusion: {
        evaluate: ([u, v]) => [...profilePoint(u), v],
        write: (step) => {
            const vector = step.add(`VECTOR('',${step.direction([0, 0, 1])},1.)`)
            return step.add(`SURFACE_OF_LINEAR_EXTRUSION('',${step.cubic(profile.map((pole) => [...pole, 0]))},${vector})`)
        },
        trims: [
            [
                [0.5, 4],
                [0.3, 2]
            ],
            [
                [0.3, 1],
                [0.25, 0.9]
            ],
            [
                [0.7, 9],
                [0.1, 5]
            ]
        ]
    },
    // Bicubic plate with interior knots. Only its last span rises, so every trim lies in the flat part. The range
    // splitter keeps the knots inside the trimmed UV box, which therefore has to follow the whole closed pcurve.
    spline: {
        evaluate: ([x, y]) => [x, y, 0],
        write: (step) => {
            const indices = [0, 1, 2, 3, 4, 5, 6]
            const poles = indices.map((i) => `(${indices.map((j) => step.point([10 * i, 10 * j, i === 6 && j === 6 ? 40 : 0])).join(',')})`)
            const knots = '(4,1,1,1,4),(4,1,1,1,4),(0.,1.,2.,3.,4.),(0.,1.,2.,3.,4.)'
            return step.add(`B_SPLINE_SURFACE_WITH_KNOTS('',3,3,(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,${knots},.UNSPECIFIED.)`)
        },
        trims: [
            [
                [18, 18],
                [11, 11]
            ],
            [
                [12, 20],
                [4, 9]
            ],
            [
                [16, 9],
                [13, 7]
            ]
        ]
    }
}

/**
 * Compares public results with the released WebAssembly build in all parameter sets.
 * @param {Uint8Array} bytes STEP bytes.
 * @param {string} label Failure label.
 * @returns {Promise<void>} Completion after all comparisons.
 */
async function assertReferenceResult(bytes, label) {
    const referenceBuild = await load(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    for (const parameters of settings) {
        const actual = await ReadStepFile(bytes, parameters)
        assert.ok(actual.meshes[0].index.array.length > 0, label)
        assert.deepStrictEqual(actual, referenceBuild.ReadStepFile(bytes, parameters), `${label} ${JSON.stringify(parameters)}`)
    }
}

test('the number of edges in a closed spline trim does not select the meshing algorithm', async () => {
    for (const [name, support] of Object.entries(supports)) {
        for (const [trimIndex, [center, extent]] of support.trims.entries()) {
            /**
             * Evaluates the closed trim in space.
             * @param {number} angle Angle in the parameter plane.
             * @returns {number[]} Point on the support surface.
             */
            const trim = (angle) => support.evaluate([center[0] + extent[0] * Math.cos(angle), center[1] + extent[1] * Math.sin(angle)])
            for (const count of [1, 2, 3]) {
                const step = new GeneratedStepFaces()
                const wire = Array.from({ length: count }, (_, index) => {
                    const first = (index * 2 * Math.PI) / count
                    const last = ((index + 1) * 2 * Math.PI) / count
                    return step.edge(step.interpolated(trim, first, last, 48 / count), trim(first), trim(index === count - 1 ? 0 : last))
                })
                step.face(support.write(step), [wire])
                await assertReferenceResult(step.bytes(), `${name} trim ${trimIndex}, ${count} edges`)
            }
        }
    }
})

test('a two-edge strip on an extruded spline keeps the reference range nodes', async () => {
    for (const [height, sag] of [
        [2, 0],
        [9, 0],
        [2, 1],
        [9, 4.5]
    ]) {
        const step = new GeneratedStepFaces()
        /**
         * Writes one spline between the two shared vertices.
         * @param {number} lift Height of the inner poles.
         * @returns {string} Curve reference.
         */
        const rail = (lift) => step.cubic(profile.map((pole, index) => [...pole, index === 0 || index === 3 ? 0 : lift]))
        const ends = [
            [...profile[0], 0],
            [...profile[3], 0]
        ]
        const lower = step.edge(rail(-sag), ...ends)
        const upper = step.edge(rail(height), ...ends)
        step.face(supports.extrusion.write(step), [[lower, ...GeneratedStepFaces.reverse([upper])]])
        await assertReferenceResult(step.bytes(), `height ${height}, sag ${sag}`)
    }
})

test('a circle cuts the same spherical cap in every orientation as the reference range splitter', async () => {
    for (const tilt of [0, 0.9, 1.4, Math.PI / 2, 2.2]) {
        for (const azimuth of [0, 0.7, 3]) {
            const step = new GeneratedStepFaces()
            const opening = 0.3
            const axis = [Math.sin(tilt) * Math.cos(azimuth), Math.sin(tilt) * Math.sin(azimuth), Math.cos(tilt)]
            const reference = [Math.cos(tilt) * Math.cos(azimuth), Math.cos(tilt) * Math.sin(azimuth), -Math.sin(tilt)]
            const center = axis.map((value) => value * 6 * Math.cos(opening))
            const radius = 6 * Math.sin(opening)
            const start = center.map((value, index) => value + radius * reference[index])
            step.face(supports.sphere.write(step), [[step.arc(center, radius, start, start, { axis, reference })]])
            await assertReferenceResult(step.bytes(), `tilt ${tilt}, azimuth ${azimuth}`)
        }
    }
})
