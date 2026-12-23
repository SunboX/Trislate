import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds a disk intersected by an independently placed two-arc wire, optionally closed by a chord. */
function createIntersectedArcs({ chord, reverseFace }) {
    const points = []
    const loops = []
    const edgeCurves = []
    for (const [index, [cx, cy, radius, phase, supportAngle]] of [
        [0.37, -0.63, 3.6, 0.28, -0.64],
        [3.72, -0.25, 2.2, -1.05, 0.31]
    ].entries()) {
        const start = points.length
        const withChord = index === 1 && chord
        const count = withChord ? 3 : 2
        for (let j = 0; j < count; j++) {
            const parameter = phase + ((withChord ? 1.31 * Math.PI : 2 * Math.PI) * j) / 2
            if (j < 2) {
                edgeCurves[points.length] = {
                    type: 'circle',
                    center: [cx, cy, 0],
                    radius,
                    xAxis: [Math.cos(supportAngle), Math.sin(supportAngle), 0]
                }
            }
            points.push([cx + radius * Math.cos(parameter), cy + radius * Math.sin(parameter), 0])
        }
        loops.push(Array.from({ length: count }, (_, j) => start + j))
    }
    return createPlanarWireFixture(points, loops, { edgeCurves, faceSameSense: !reverseFace }).bytes
}

test('crossing and coincident circular wires publish the original reference faces, coordinates and connectivity', async () => {
    const reference = await referencePromise
    const inputs = [
        createIntersectedArcs({ chord: false, reverseFace: false }),
        createIntersectedArcs({ chord: true, reverseFace: true }),
        buildNarrowPlanarAnnulusFixture({ radius: 3.8, gap: 0, phase: 0.77 }),
        buildNarrowPlanarAnnulusFixture({ radius: 2.17, gap: 0, phase: 1.13, rotated: true })
    ]
    const options = { parallelMesh: { runMeshJobs: (jobs, run) => Promise.all(structuredClone(jobs).map(run)) } }
    for (const bytes of inputs) {
        for (const params of [
            null,
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.00157, angularDeflection: 0.633 }
        ]) {
            const expected = reference.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert(expected.meshes.some((mesh) => mesh.index.array.length > 0))
            for (const execution of [undefined, options]) {
                const actual = await ReadStepFile(bytes, params, execution)
                const comparison = compareReferenceResults(actual, expected, { exactResult: true, maxDifferences: 1 })
                assert.equal(comparison.equal, true, JSON.stringify(comparison.differences))
            }
        }
    }
})
