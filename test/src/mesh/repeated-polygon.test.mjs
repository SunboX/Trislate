import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { buildMultiFaceFixture } from '../helpers/multi-face-bspline-fixture.mjs'
import { buildBoxFixture } from '../../helpers/box.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { ReplayBoundaryTriangles } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { RepeatedPolygon } from '../../../src/mesh/sampler/bspline/polygons/polygon-predicates.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-point.mjs'

/**
 * Runs an operation as serial STEP meshing does and counts the frontier triangulations it starts.
 * @param {function({frontiers: number}): void} operation Receives the live counter.
 * @returns {void}
 */
function withPrivateMeshing(operation) {
    const build = ReplayBoundaryTriangles.buildPrivateBaseTriangulation
    const counter = { frontiers: 0 }
    ReplayBoundaryTriangles.buildPrivateBaseTriangulation = (...args) => {
        counter.frontiers += 1
        return build(...args)
    }
    try {
        withMeshEvaluationScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => operation(counter)))
    } finally {
        ReplayBoundaryTriangles.buildPrivateBaseTriangulation = build
    }
}

/**
 * Builds the arguments of one face: an ellipse with a slit, a regular interior grid and a working metric.
 * @returns {{boundary: number[][], interior: number[][], options: object}} New arrays on every call.
 */
function buildFace() {
    const count = 24
    const boundary = Array.from({ length: count }, (unused, index) => {
        const angle = (index / count) * Math.PI * 2
        return [Math.cos(angle) * 9.7, Math.sin(angle) * 4.3]
    })
    boundary.push([-3, 0], [3, 0])
    const interior = []
    for (let u = -6; u <= 6; u += 2) {
        for (let v = -2; v <= 2; v += 1) {
            interior.push([u, v + 0.5])
        }
    }
    const perimeter = Array.from({ length: count }, (unused, index) => [index, (index + 1) % count])
    return {
        boundary,
        interior,
        options: {
            constraintMode: 'replay',
            retainReplayState: false,
            boundaryInsertionOrder: 'sum',
            interiorInsertionOrder: 'sum',
            constraintEdges: [...perimeter, [count, count + 1]],
            constraintBoundaryEdges: perimeter,
            circleCellCounts: [4, 2],
            geometryScale: { rangeU: [-9.7, 9.7], rangeV: [-4.3, 4.3], deltaU: 1.9, deltaV: 0.7, replaySquaredTolerance: 1e-14 }
        }
    }
}

/**
 * Triangulates one face.
 * @param {{boundary: number[][], interior: number[][], options: object}} face Triangulation arguments.
 * @returns {object} Triangulation result.
 */
function triangulate({ boundary, interior, options }) {
    return StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, interior, options)
}

test('an equal polygon repeats the result of an independent triangulation with its own arrays', () => {
    const expected = triangulate(buildFace())
    withPrivateMeshing((counter) => {
        const first = triangulate(buildFace())
        assert.deepStrictEqual(first, expected)
        // The receiving face reorders its triangles and trims its nodes in place.
        first.indices.reverse()
        first.triangleOrders.length = 1
        first.positions[0][0] = NaN
        const face = buildFace()
        const second = triangulate(face)
        assert.deepStrictEqual(second, expected)
        assert.notEqual(second.positions[0], face.boundary[0])
        second.indices.fill(0)
        assert.deepStrictEqual(triangulate(buildFace()), expected)
        assert.equal(counter.frontiers, 1)
    })
})

test('every changed input is triangulated again', () => {
    const changes = {
        /** Moves one frontier node by one rounding step. */
        boundary: ({ boundary }) => {
            boundary[3][0] = boundary[3][0] * (1 + Number.EPSILON)
        },
        /** Changes only the sign of a zero ordinate. */
        sign: ({ boundary }) => {
            boundary[24][1] = -0
        },
        /** Moves one interior node. */
        interior: ({ interior }) => {
            interior[7][1] = 0.6
        },
        /** Registers the interior nodes in another order. */
        order: ({ interior }) => {
            interior.reverse()
        },
        /** Omits the last interior node. */
        count: ({ interior }) => {
            interior.pop()
        },
        /** Turns the last frontier nodes into interior ones. */
        frontier: (face) => {
            face.interior = [...face.boundary.splice(24), ...face.interior]
            face.options.constraintEdges.pop()
        },
        /** Rounds the metric of the face differently. */
        metric: ({ options }) => {
            options.geometryScale.deltaV = 0.7000000000000001
        },
        /** Stores a transferred coordinate that differs from the scaled parameter. */
        provenance: ({ boundary }) => {
            WorkingUv.retain(boundary[5], [boundary[5][0], boundary[5][1] * (1 + 2 ** -50)], [1, 1])
        },
        /** Uses a different squared distance tolerance. */
        tolerance: ({ options }) => {
            options.geometryScale.replaySquaredTolerance = 2e-14
        },
        /** Overrides the squared distance tolerance of the range. */
        explicitTolerance: ({ options }) => {
            options.replaySquaredTolerance = 3e-14
        },
        /** Divides the circle filter differently. */
        cells: ({ options }) => {
            options.circleCellCounts = [5, 2]
        },
        /** Stores one link in the opposite direction. */
        linkDirection: ({ options }) => {
            options.constraintBoundaryEdges = options.constraintBoundaryEdges.map(([a, b], index) => (index === 2 ? [b, a] : [a, b]))
        },
        /** Orients stored links along the boundary. */
        linkMode: ({ options }) => {
            options.constraintEdgeOrderMode = 'boundary'
        },
        /** Seeds the links in another order. */
        linkOrder: ({ options }) => {
            options.constraintEdges = options.constraintEdges.toReversed()
        },
        /** Removes the distinction of fixed links. */
        boundaryLinks: ({ options }) => {
            delete options.constraintBoundaryEdges
        },
        /** Uses the closed loop without its own seed order. */
        emptyLinks: ({ options }) => {
            options.constraintEdges = []
        },
        /** Uses the closed loop with its own seed order. */
        absentLinks: ({ options }) => {
            options.constraintEdges = null
        },
        /** Inserts the frontier in source order. */
        boundaryOrder: ({ options }) => {
            options.boundaryInsertionOrder = 'source'
        },
        /** Inserts the interior nodes in source order. */
        interiorOrder: ({ options }) => {
            delete options.interiorInsertionOrder
        },
        /** Omits the frontier cleanup. */
        cleanup: ({ options }) => {
            options.applyReplayFrontierAdjust = false
        }
    }
    withPrivateMeshing((counter) => {
        triangulate(buildFace())
        let expectedFrontiers = 1
        for (const [name, change] of Object.entries(changes)) {
            const face = buildFace()
            change(face)
            const actual = triangulate(face)
            expectedFrontiers += 1
            assert.equal(counter.frontiers, expectedFrontiers, name)
            assert.deepStrictEqual(
                actual,
                StepMeshingScope.withoutPrivateStepMeshingInputs(() => triangulate(face)),
                name
            )
            expectedFrontiers += 1
            assert.deepStrictEqual(triangulate(face), actual, name)
            assert.equal(counter.frontiers, expectedFrontiers, name)
        }
    })
})

test('equivalent spellings of absent options share one triangulation', () => {
    withPrivateMeshing((counter) => {
        const face = buildFace()
        face.options.constraintEdges = [...face.options.constraintEdges, undefined]
        delete face.options.circleCellCounts
        const expected = triangulate(face)
        face.options = {
            ...face.options,
            circleCellCounts: undefined,
            applyReplayFrontierAdjust: true,
            constraintEdgeOrderMode: 'stored',
            collectReplayOutcomes: false
        }
        assert.deepStrictEqual(triangulate(face), expected)
        assert.equal(counter.frontiers, 1)
    })
})

test('kept graphs, diagnostics, other base meshes and public calls are never shared', () => {
    const variants = [
        { retainReplayState: undefined },
        { retainReplayState: true },
        { retainReplayState: 'private' },
        { collectReplayOutcomes: true },
        { collectReplayDetails: true },
        { debugBoundaryReplay: true },
        { boundaryInsertionOrder: Array.from({ length: 26 }, (unused, index) => 25 - index) },
        { interiorInsertionOrder: [4, 2] }
    ]
    const resolve = RepeatedPolygon.resolve
    withPrivateMeshing((counter) => {
        triangulate(buildFace())
        for (const variant of variants) {
            const before = counter.frontiers
            const results = [0, 1].map(() => {
                const face = buildFace()
                Object.assign(face.options, variant)
                return triangulate(face)
            })
            assert.equal(counter.frontiers, before + 2, JSON.stringify(variant))
            assert.deepEqual(results[0].indices, results[1].indices)
            assert.notEqual(results[0].indices, results[1].indices)
        }
        // A base mesh selected by the caller reads coordinates that the record does not contain.
        for (const boundaryBaseMode of ['ordered_polygon', 'classifier_replay']) {
            const { boundary, interior, options } = buildFace()
            assert.equal(
                resolve(boundary.length, [...boundary, ...interior], [...boundary, ...interior], { ...options, boundaryBaseMode }),
                null
            )
        }
    })
    // Without a mesh operation there is no storage with a limited lifetime.
    const { boundary, options } = buildFace()
    assert.equal(resolve(boundary.length, boundary, boundary, options), null)
})

test('a record ends with its mesh operation and a polygon larger than the encoding buffer is kept apart', () => {
    /** Builds a closed polygon whose encoding exceeds every earlier one. */
    const buildLarge = () => ({
        boundary: Array.from({ length: 700 }, (unused, index) => {
            const angle = (index / 700) * Math.PI * 2
            return [Math.cos(angle) * 5, Math.sin(angle) * 5]
        }),
        interior: [],
        options: { constraintMode: 'replay', retainReplayState: false, boundaryInsertionOrder: 'sum' }
    })
    const expected = [triangulate(buildFace()), triangulate(buildLarge())]
    for (let operation = 0; operation < 2; operation += 1) {
        withPrivateMeshing((counter) => {
            for (let pass = 0; pass < 2; pass += 1) {
                assert.deepStrictEqual(triangulate(buildFace()), expected[0])
                assert.deepStrictEqual(triangulate(buildLarge()), expected[1])
            }
            assert.equal(counter.frontiers, 2)
        })
    }
})

test('complete imports equal a reference that triangulates every face', async () => {
    const resolve = RepeatedPolygon.resolve
    let shared = 0
    try {
        for (const bytes of [buildBoxFixture(), buildExplicitConicalSeamFixture(), buildMultiFaceFixture(6)]) {
            for (const parameters of [
                null,
                { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.4 }
            ]) {
                RepeatedPolygon.resolve = (...args) => {
                    const record = resolve(...args)
                    shared += record?.read() ? 1 : 0
                    return record
                }
                const actual = await ReadStepFile(bytes, parameters)
                RepeatedPolygon.resolve = () => null
                assert.deepStrictEqual(actual, await ReadStepFile(bytes, parameters))
                assert.equal(actual.success, true)
            }
        }
    } finally {
        RepeatedPolygon.resolve = resolve
    }
    assert.ok(shared > 0, 'congruent faces share one triangulation')
})
