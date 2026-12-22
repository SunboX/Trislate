import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { reservePolygonLoopEdgeIds } from '../../../src/brep/topology/generated-shape-ids.mjs'
import { buildCurveBoundedAnalyticFixture } from '../helpers/curve-bounded-analytic-fixture.mjs'
import { attachPlanarCapsToRailArcs, replaceCylindricalWirePaths } from '../helpers/cylindrical-wire-composition-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

/** Creates a varying or retracing circular rail with physical arcs that can be shared with a planar cap. */
function windingCylinder(retraced = false) {
    const radius = 2.9
    const height = 6.1
    const band = buildSeparateCircularCylinderFixture({
        radius,
        height,
        firstAngle: 0.23,
        secondAngle: 0,
        faceSameSense: true,
        forwardRailOccurrences: true
    })
    const upperPath = retraced
        ? [
              [0, 1],
              [1.1, 1],
              [0.8, 1],
              [3.1, 1],
              [2 * Math.PI, 1]
          ]
        : [
              [0, 1],
              [0.3, 1],
              [0.3, 1 + (0.2 * radius) / height],
              [-0.2, 1 + (0.2 * radius) / height],
              [-0.2, 1 + (0.4 * radius) / height],
              [0.7, 1 + (0.4 * radius) / height],
              [0.7, 1],
              [2 * Math.PI, 1]
          ]
    return replaceCylindricalWirePaths(band, { upperPath })
}

/** Combines independently generated product data sections while preserving each part's internal references. */
function combineIndependentProducts(inputs) {
    let maximumId = 0
    const decoder = new TextDecoder()
    const data = inputs.map((bytes) => {
        const content = decoder.decode(bytes).match(/DATA;([\s\S]*?)ENDSEC;/)[1]
        const offset = maximumId
        return content.replace(/#(\d+)/g, (_, sourceId) => {
            const id = Number(sourceId) + offset
            maximumId = Math.max(maximumId, id)
            return '#' + id
        })
    })
    const document = decoder.decode(inputs[0]).replace(/DATA;[\s\S]*?ENDSEC;/, 'DATA;\n' + data.join('\n') + '\nENDSEC;')
    return new TextEncoder().encode(document)
}

test('reused polygon loops retain their physical edges across intervening healed shapes and overlapping STEP label intervals', () => {
    const identities = { nextId: 0 }
    const firstLoop = { id: 1 }
    const secondLoop = { id: 2 }
    const first = reservePolygonLoopEdgeIds(identities, firstLoop, 1501)
    const healedEdge = --identities.nextId
    const second = reservePolygonLoopEdgeIds(identities, secondLoop, 3)
    assert.ok(first - 1500 > healedEdge && second < healedEdge)
    assert.equal(reservePolygonLoopEdgeIds(identities, firstLoop, 1501), first)
    assert.equal(identities.nextId, second - 2)
})

test('independent products retain their vertex identities when a later composite wire creates new edge vertices', async () => {
    const band = windingCylinder()
    const bytes = combineIndependentProducts([band, band, buildCurveBoundedAnalyticFixture()])
    for (const linearUnit of ['millimeter', 'centimeter']) {
        const params = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.028, angularDeflection: 0.87 }
        const expected = reference.ReadStepFile(bytes, params)
        assert.equal(expected.meshes.length, 3)
        const owner = new Map()
        const actual = await ReadStepFile(bytes, params, {
            parallelMesh: {
                async runMeshJobs(jobs, run) {
                    const copies = structuredClone(jobs)
                    for (const job of copies) {
                        for (const face of job.faces) {
                            for (const bound of face.bounds) {
                                for (const edge of bound.edges) {
                                    for (const id of [edge.startVertexId, edge.endVertexId]) {
                                        if (id >= 0) continue
                                        if (owner.has(id)) assert.equal(owner.get(id), face.id)
                                        else owner.set(id, face.id)
                                    }
                                }
                            }
                        }
                    }
                    return Promise.all(copies.map(run))
                }
            }
        })
        assert.equal(new Set(owner.values()).size, 3)
        assert.deepStrictEqual(actual, expected)
        assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
    }
})

test('shell replacement publishes a cut or notched rail on planar co-owners in either wire sense and face visitation order', async () => {
    for (const retraced of [false, true]) {
        const band = windingCylinder(retraced)
        for (const mode of [
            { first: true, reversed: false },
            { first: false, reversed: true }
        ]) {
            const caps = attachPlanarCapsToRailArcs(band, mode)
            assert.ok(caps.length > 1)
            for (const { bytes } of caps) {
                const params = {
                    linearUnit: 'centimeter',
                    linearDeflectionType: 'absolute_value',
                    linearDeflection: 0.028,
                    angularDeflection: 0.87
                }
                const expected = reference.ReadStepFile(bytes, params)
                assert.ok(expected.success)
                assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
                const cloned = await ReadStepFile(bytes, params, {
                    parallelMesh: { runMeshJobs: (jobs, run) => Promise.all(structuredClone(jobs).map(run)) }
                })
                assert.deepStrictEqual(cloned, expected)
            }
        }
    }
})
