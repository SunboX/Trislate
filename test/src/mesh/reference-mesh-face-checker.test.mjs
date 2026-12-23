import { startsWithEvent } from '../helpers/diagnostic-output.mjs'
import { MeshFaceChecker } from '../../../src/mesh/sampler/triangulation/mesh-face-checker.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('reference face checker selects a substantial crossing loop and rejects sub-deflection loops', () => {
    const wires = [
        [
            {
                edgeId: 3,
                points: [
                    [-2, -1],
                    [2, 1],
                    [2, -1]
                ]
            },
            {
                edgeId: 8,
                points: [
                    [2, -1],
                    [-2, 1],
                    [-2, -1]
                ]
            }
        ]
    ]
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, 0.01)], [3, 8])
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, 10)], [])
    const transformed = wires.map((wire) =>
        wire.map((chain) => ({
            ...chain,
            points: chain.points.map(([u, v]) => [11 - 7 * v, -4 + 7 * u])
        }))
    )
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(transformed, 0.07)], [3, 8])
})

test('reference face checker ignores shallow crossings and shared endpoints', () => {
    assert.equal(
        MeshFaceChecker.collectIntersectingEdges(
            [
                [
                    {
                        edgeId: 1,
                        points: [
                            [-1, 0],
                            [1, 0]
                        ]
                    }
                ],
                [
                    {
                        edgeId: 2,
                        points: [
                            [-1, -0.01],
                            [1, 0.01]
                        ]
                    }
                ]
            ],
            0.001
        ).size,
        0
    )
    assert.equal(
        MeshFaceChecker.collectIntersectingEdges(
            [
                [
                    {
                        edgeId: 1,
                        points: [
                            [-1, 0],
                            [0, 0]
                        ]
                    }
                ],
                [
                    {
                        edgeId: 2,
                        points: [
                            [0, 0],
                            [0, 1]
                        ]
                    }
                ]
            ],
            0.001
        ).size,
        0
    )
})

test('reference face checker does not apply same-wire enclosed-area rejection between different wires', () => {
    assert.deepEqual(
        [
            ...MeshFaceChecker.collectIntersectingEdges(
                [
                    [
                        {
                            edgeId: 1,
                            points: [
                                [-1, -1],
                                [1, 1]
                            ]
                        }
                    ],
                    [
                        {
                            edgeId: 2,
                            points: [
                                [-1, 1],
                                [1, -1]
                            ]
                        }
                    ]
                ],
                100
            )
        ],
        [1, 2]
    )
})

test('reference segment-box rejection preserves crossings among separated wires at different coordinate scales', () => {
    for (const scale of [1e-6, 1, 1e6]) {
        const wires = [
            [{ edgeId: 1, points: [[-scale, -scale], [scale, scale]] }],
            [{ edgeId: 2, points: [[-scale, scale], [scale, -scale]] }]
        ]
        for (let index = 0; index < 31; index += 1) {
            const offset = (index + 4) * scale
            wires.push([{ edgeId: index + 3, points: [[offset, offset], [offset + scale * 0.1, offset + scale * 0.2]] }])
        }
        assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, scale)], [1, 2])
    }
})

test('segment-box traversal preserves stored order through disjoint subtrees and rebuilt wires', () => {
    const crossings = [
        [12, 7, 9],
        [7, -1, 1],
        [2, 8, 10],
        [8, -1, 1],
        [4, -1, 1],
        [11, 4, 5]
    ].map(([id, low, high]) => ({ edgeId: id, points: [[id, low], [id, high]] }))
    const wires = [[], [{ edgeId: 19, points: [[0, -0], [16, 0]] }], crossings]
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, 1)], [19, 7, 8, 4])
    crossings[0].points[0][1] = -2
    crossings[3].points[1][1] = 0
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, 1)], [19, 12, 7, 4])
})

test('segment bounds retain original reference checker selections through edge amplification', async () => {
    const require = createRequire(import.meta.url)
    const checkpoints = []
    const prefix = 'FACE_CHECKER|'
    const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print(message) {
            if (startsWithEvent(message, prefix)) checkpoints.push(JSON.parse(message.slice(message.indexOf('|') + 1)))
        },
        printErr() {}
    })
    const reference = await require(REFERENCE_MODULE)()
    const initialIntersections = []
    for (const geometry of [
        { radius: 8.3, gap: 0.018, phase: 0.13 },
        { radius: 5.7, gap: 0.011, phase: 0.41, rotated: true },
        { radius: 5.7, gap: 2, phase: 0.41, rotated: true }
    ]) {
        const bytes = buildNarrowPlanarAnnulusFixture(geometry)
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02 * geometry.radius, angularDeflection: 1 }
        const entities = [...parseStep(bytes).entities.values()]
        const faceIds = entities.filter((entity) => entity.name === 'ADVANCED_FACE').map((entity) => entity.id)
        const edgeIds = entities.filter((entity) => entity.name === 'EDGE_CURVE').map((entity) => entity.id)
        checkpoints.length = 0
        const traced = diagnostic.ReadStepFileWithTrace(bytes, params, {
            faceIds,
            edgeIds,
            recordOriginalMeshingPass: true,
            recordShapeHealing: true,
            traceFullShape: true,
            traceOnly: true
        })
        assert.equal(traced.success, true)
        const physicalEdges = traced.trace.faces[0].edgePolygons.map((polygon) => polygon.edgeId)
        assert.deepEqual(physicalEdges.toSorted(), edgeIds.toSorted())
        assert.ok(checkpoints.length > 0)
        initialIntersections.push(checkpoints[0].intersecting)
        assert.equal(checkpoints.at(-1).intersecting, 0)
        // Each circular wire owns one edge. Crossings between their coarse polygons
        // select both physical edges until mesh repair has refined them sufficiently.
        for (const stage of checkpoints) {
            const wires = stage.wires.map((wire, index) => {
                assert.equal(wire.length, 1)
                return [{ edgeId: physicalEdges[index], points: wire[0].points.map(([, u, v]) => [u, v]) }]
            })
            const selected = [...MeshFaceChecker.collectIntersectingEdges(wires, stage.deflection)]
            assert.equal(selected.length, stage.intersecting)
            assert.deepEqual(selected, stage.intersecting > 0 ? physicalEdges : [])
        }
        const ordinary = compareReferenceResults(await ReadStepFile(bytes, params), reference.ReadStepFile(bytes, params), { exactResult: true })
        assert.equal(ordinary.equal, true, JSON.stringify(ordinary.differences))
    }
    assert.deepEqual(initialIntersections, [2, 2, 0])
})
