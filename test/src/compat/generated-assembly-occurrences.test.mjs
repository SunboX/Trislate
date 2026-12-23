import test from 'node:test'
import assert from 'node:assert/strict'
import { buildBoxAssembly } from '../../helpers/box-assembly.mjs'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildSteppedSleeveFixture } from '../helpers/stepped-sleeve-fixture.mjs'
import { createStyledFace } from '../helpers/styled-face-fixture.mjs'

const placements = [[4.7, -1.2, 0.83], [-6.4, 17.5, 2.71], [21.37, 19.31, 0.71]].map((origin, i) => ({
    origin,
    zAxis: i === 2 ? [0, 1, 0] : [0, 0, 1],
    xAxis: i === 2 ? [0, 0, 1] : [Math.cos(i * 0.71), Math.sin(i * 0.71), 0]
}))

const components = [
    ['conical seam', buildConicalLatitudeFixture({ angle: 0.37, upperFirst: true }), 1],
    ['cylinder and cone', buildSeparateCircularCylinderFixture({ coneContinuation: true }), 2],
    ['mixed spline and circle', buildPeriodicBsplineCircleBandFixture({ planarCaps: true }), 3],
    ['shared spline rail', buildPeriodicBsplineCircleBandFixture({ planarCaps: true, splineRails: true }), 3],
    ['bounded spline', buildMultiwireBsplineFixture({ height: 0.23, holes: [], outer: [0.07, 0.23, 0.91, 0.89] }), 1],
    ['bored sleeve', buildSteppedSleeveFixture({ sections: [[2, 1.2], [3, 2], [2, 1]], bore: 0.8 }), 8]
]

for (const [component, product, faceCount] of components) {
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        for (const cloned of [false, true]) {
            test(`placed ${component} preserves shared points, normals and local ranges in ${linearUnit}, cloned reverse order ${cloned}`, async () => {
                const bytes = buildRepeatedStepInstanceFixture(product, placements)
                const completed = []
                const { actual } = await compareGeneratedSurface(bytes, { linearUnit }, {
                    parallelMesh: {
                        runMeshJobs: async (jobs, runJob) => {
                            // The shared product definition has an additional unplaced job.
                            assert.equal(jobs.length, placements.length + 1)
                            const results = new Map()
                            for (const job of cloned ? jobs.toReversed() : jobs) {
                                assert.equal(job.faces.length, faceCount)
                                const mesh = await runJob(cloned ? structuredClone(job) : job)
                                completed.push(job.order)
                                results.set(job.order, cloned ? structuredClone(mesh) : mesh)
                            }
                            return jobs.map((job) => results.get(job.order))
                        }
                    }
                })
                assert.equal(new Set(completed).size, placements.length + 1)
                assert.equal(actual.meshes.length, placements.length)
                const [assembly] = actual.root.children
                assert.deepEqual(assembly.children.map((child) => child.meshes), [[0], [1], [2]])
                for (const mesh of actual.meshes) {
                    assert.equal(mesh.brep_faces.length, faceCount)
                    assert.ok(mesh.brep_faces.every((face) => face.first <= face.last))
                }
            })
        }
    }
}

for (const linearUnit of ['millimeter', 'centimeter', 'meter', 'inch', 'foot']) {
    for (const linearDeflection of [0, -0.1, 1e-16]) {
        test(`relative deflection ${linearDeflection} uses a physical one-millimetre fallback in ${linearUnit}`, async () => {
            const bytes = buildSteppedSleeveFixture({ sections: [[8.9, 2.1], [3.7, 0.85]], bore: 2.2, phase: 0.41 })
            await compareGeneratedSurface(bytes, { linearUnit, linearDeflection })
        })
    }
}

for (const side of ['BOTH', 'POSITIVE', 'NEGATIVE']) {
    for (const enclosingStyle of [false, true]) {
        for (const color of [[0, 1, 1], [0, 0, 0], [1, 1, 1], [0.27, 0.39, 0.63]]) {
            test(`placed face retains ${side} style ${color.join(',')} with enclosing style ${enclosingStyle}`, async () => {
                const sheet = new TextDecoder().decode(createStyledFace(side, enclosingStyle))
                const styled = sheet.replace('0.25,0.5,0.75', color.join(','))
                const bytes = buildRepeatedStepInstanceFixture(new TextEncoder().encode(styled), placements)
                const { actual } = await compareGeneratedSurface(bytes)
                assert.equal(actual.meshes.length, placements.length)
                for (const mesh of actual.meshes) {
                    assert.equal(Boolean(mesh.color), enclosingStyle)
                    const [face] = mesh.brep_faces
                    assert.ok(Array.isArray(face.color))
                    if (color.every((channel) => Number.isInteger(channel))) {
                        assert.deepEqual(face.color, color)
                    }
                }
            })
        }
    }
}

for (const [mode, nested, related] of [
    ['occurrence', false, false],
    ['occurrence', false, true],
    ['occurrence', true, true],
    ['combined', false, false]
]) {
    for (const unit of ['inch', 'millimeter']) {
        test(`AP203 ${unit} multibody colors and labels with ${mode} placement, nested ${nested}, related geometry ${related}`, async () => {
            const groups = [
                { name: 'strip', count: 3, positions: [[0, 0, 0], [4, 2, 1], [9, 0, 0]] },
                { name: 'block', count: 1, positions: [[2, 1, 1]] }
            ]
            const separate = mode === 'occurrence'
            const bytes = buildBoxAssembly({ mode, groups, related, nested, unit, separate })
            const { actual } = await compareGeneratedSurface(bytes, null, {}, { referenceLosesColors: !separate })
            assert.equal(actual.meshes.length, 10)
            assert.ok(actual.meshes.every((mesh) => mesh.brep_faces.length === 6))
            assert.ok(actual.meshes.every((mesh) => mesh.color.length === 3))
            const colors = actual.meshes.map((mesh) => mesh.color.join(','))
            assert.deepEqual(colors.slice(0, 3).concat(colors[9]), ['0,1,1', '0,0,1', '1,0,0', '0,0,1'])
            if (!separate) {
                // In a mapped compound the child solids have no independent occurrence label, but each keeps its stated color.
                assert.ok(actual.meshes.slice(0, 9).every((mesh) => mesh.name === ''))
            }
            assert.equal(new Set(colors).size, 3)
            assert.deepEqual(colors.slice(0, 3), colors.slice(3, 6))
            assert.deepEqual(colors.slice(0, 3), colors.slice(6, 9))
        })
    }
}
