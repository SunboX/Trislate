import { retainLinkedStepArguments } from '../../../src/step/linker.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { WorkingPoint, WorkingUv } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { RepeatedWire } from '../../../src/mesh/sampler/periodic/wire-domain.mjs'
import { buildPeriodicLatitudeBandFixture, buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'

/**
 * Runs an operation with one importer-owned support, as serial STEP meshing does.
 * @param {function(object): void} operation Receives the private cylinder descriptor.
 * @returns {void}
 */
function withPrivateSupport(operation) {
    StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            operation(
                StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({
                    type: 'cylinder',
                    origin: [0, 0, 0],
                    xAxis: [1, 0, 0],
                    yAxis: [0, 1, 0],
                    zAxis: [0, 0, 1],
                    radius: 2
                }))
            )
        )
    )
}

/**
 * Builds a repair setup whose continuation alternates between the values of two projections.
 * @returns {object} Edge, settings, continuation and a counted repair.
 */
function buildRepair() {
    const edge = { id: 7, start: [2, 0, 0], end: [0, 2, 0], startVertexId: 1, endVertexId: 2, transferredParameterRange: [0, 1] }
    const settings = {
        modelPrecision: 1e-7,
        edgeOwnerSamplingInputs: new Map([[7, [{ faceId: 4, edge }]]]),
        edgeToleranceById: new Map([[7, 1e-7]]),
        vertexToleranceById: new Map([[1, 1e-7]])
    }
    const continuation = { endpointUvs: [[0, 1], null], preparing: false, replaced: false }
    const setup = {
        edge,
        settings,
        continuation,
        runs: 0,
        healingQueries: [],
        /** Leaves a value derived from the previous continuation, so a wrong replay changes the result. */
        repair() {
            setup.runs += 1
            RepeatedWire.readContinuation(continuation)
            const previous = continuation.endpointUvs[0][1]
            const healing = setup.healingQueries.map((faceId) => RepeatedWire.isHealing(settings, faceId))
            continuation.endpointUvs = [
                [0, previous + 1],
                [edge.transferredParameterRange[1], previous]
            ]
            return { previous, healing }
        }
    }
    return setup
}

test('a repeated repair returns its result and leaves the endpoint UVs of a new repair', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        /** Requests the repair with the inputs currently held by the setup. */
        const request = () => RepeatedWire.resolve('wire', surface, [[setup.edge]], [4, NaN], setup.settings, setup.repair)
        const first = request()
        const left = setup.continuation.endpointUvs
        assert.deepEqual(left, [
            [0, 2],
            [1, 1]
        ])

        // The continuation moved on, so the same topology still requires another repair.
        assert.equal(request().previous, 2)
        assert.equal(setup.runs, 2)

        // Equal values in new arrays restore the first transition.
        setup.continuation.endpointUvs = [[0, 1], null]
        assert.equal(request(), first)
        assert.equal(setup.runs, 2)
        assert.deepEqual(setup.continuation.endpointUvs, left)
        // NaN is an equal scalar input, while the other kind and an additional edge are different repairs.
        setup.continuation.endpointUvs = [[0, 1], null]
        RepeatedWire.resolve('other', surface, [[setup.edge]], [4, NaN], setup.settings, setup.repair)
        assert.equal(setup.runs, 3)
        setup.continuation.endpointUvs = [[0, 1], null]
        RepeatedWire.resolve('wire', surface, [[setup.edge, { ...setup.edge }]], [4, NaN], setup.settings, setup.repair)
        assert.equal(setup.runs, 4)
    })
})

test('a repair of several wires depends on their edges and on the wire of each edge', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        const other = { ...setup.edge, id: 9 }
        /**
         * Requests the repair of some wires after the same projections.
         * @param {object[][]} wires Edges of every wire.
         * @returns {object} Result of the repair.
         */
        const request = (wires) => {
            setup.continuation.endpointUvs = [[0, 1], null]
            return RepeatedWire.resolve('face', surface, wires, [], setup.settings, setup.repair)
        }
        const together = request([[setup.edge, other]])
        const separate = request([[setup.edge], [other]])
        assert.equal(setup.runs, 2)
        request([[other], [setup.edge]])
        assert.equal(setup.runs, 3)
        assert.equal(request([[setup.edge, other]]), together)
        assert.equal(request([[setup.edge], [other]]), separate)
        assert.equal(setup.runs, 3)
    })
})

test('the edges of a long wire are compared once after the repair of the topology', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        let reads = 0
        const wire = Array.from({ length: 50 }, (unused, index) => ({
            ...setup.edge,
            id: 100 + index,
            /**
             * Counts how often the edge is read.
             * @returns {number[]} Start vertex.
             */
            get start() {
                reads += 1
                return setup.edge.start
            }
        }))
        /** Requests the repair of the wire after the same projections, as each of its edges does. */
        const request = () => {
            setup.continuation.endpointUvs = [[0, 1], null]
            RepeatedWire.resolve('wire', surface, [wire], [], setup.settings, setup.repair)
        }
        request()
        reads = 0
        request()
        assert.ok(reads >= wire.length, `${reads} reads before`)
        StepMeshingScope.completeTopology()
        request()
        reads = 0
        request()
        assert.equal(reads, 0)
        assert.equal(setup.runs, 1)
    })
})

test('every changed repair input requires a new repair', () => {
    const changes = {
        /** Publishes a new parameter range on the shared edge. */
        edgeRange: ({ edge }) => {
            edge.transferredParameterRange = [0, 1]
        },
        /** Adds a field written by topology healing. */
        edgeField: ({ edge }) => {
            edge.pcurve = null
        },
        /** Assigns a healed vertex position that happens to have equal coordinates. */
        vertexPosition: ({ edge }) => {
            edge.start = [2, 0, 0]
        },
        /** Registers working coordinates that differ from the scaled vertex by one rounding step. */
        vertexRegistration: ({ edge }) => {
            WorkingPoint.retain(edge.end, [0, 2000.0000000000002, 0], 1000)
        },
        /** Registers a negative zero where the scaled vertex has a positive one. */
        vertexRegistrationSign: ({ edge }) => {
            WorkingPoint.retain(edge.end, [-0, 2000, 0], 1000)
        },
        /** Registers working coordinates for a position that the vertex no longer has. */
        vertexMoved: ({ edge }) => {
            WorkingPoint.retain(edge.end, [0, 2000, 0], 1000)
            edge.end[1] = 3
        },
        /** Replaces the owner list of the edge. */
        owners: ({ settings }) => {
            settings.edgeOwnerSamplingInputs.set(7, [])
        },
        /** Publishes a healed edge tolerance. */
        edgeTolerance: ({ settings }) => {
            settings.edgeToleranceById.set(7, 2e-7)
        },
        /** Publishes the first tolerance of the end vertex. */
        vertexTolerance: ({ settings }) => {
            settings.vertexToleranceById.set(2, 1e-7)
        },
        /** Changes the transfer precision. */
        precision: ({ settings }) => {
            settings.modelPrecision = 1e-6
        },
        /** Adds a setting that the importer does not know. */
        setting: ({ settings }) => {
            settings.unknownSetting = undefined
        },
        /** Starts an empty healing path. */
        healingPath: ({ settings }) => {
            settings.activeHealingFaceIds = new Set()
        },
        /** Attaches an output sink of the enclosing transfer. */
        symbol: ({ settings }) => {
            settings[Symbol('sink')] = new Map()
        },
        /** Exchanges the projector state of the occurrence. */
        replaced: ({ continuation }) => {
            RepeatedWire.replaceContinuation(continuation)
        },
        /** Requests the wire while its predecessor is still being projected. */
        preparing: ({ continuation }) => {
            continuation.preparing = true
        },
        /** Distinguishes a negative zero in the continuation. */
        continuationSign: ({ continuation }) => {
            continuation.endpointUvs[0][0] = -0
        },
        /** Distinguishes working provenance at equal document coordinates. */
        continuationProvenance: ({ continuation }) => {
            continuation.endpointUvs[0] = WorkingUv.retain([0, 1], [0, 1000], [1, 1000])
        }
    }
    for (const [name, change] of Object.entries(changes)) {
        withPrivateSupport((surface) => {
            const setup = buildRepair()
            /** Requests the repair from the initial continuation values. */
            const request = () => RepeatedWire.resolve('wire', surface, [[setup.edge]], [], setup.settings, setup.repair)
            request()
            setup.continuation.endpointUvs = [[0, 1], null]
            request()
            assert.equal(setup.runs, 1, name)
            setup.continuation.endpointUvs = [[0, 1], null]
            change(setup)
            request()
            assert.equal(setup.runs, 2, name)
        })
    }
})

test('edge polygons and exact projection caches do not separate equal repairs', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        RepeatedWire.resolve('wire', surface, [[setup.edge]], [], setup.settings, setup.repair)
        setup.continuation.endpointUvs = [[0, 1], null]
        const settings = { ...setup.settings, edgePointOverrides: new Map(), stepEdgeParameterCache: new Map() }
        RepeatedWire.resolve('wire', surface, [[setup.edge]], [], settings, setup.repair)
        assert.equal(setup.runs, 1)
    })
})

test('a repair receives the transfer settings only and is shared between meshing jobs', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        const received = []
        /** Records the settings that a repair can read. */
        const repair = (settings) => {
            received.push(settings)
            return setup.repair()
        }
        const meshing = { linearDeflection: 0.1, occurrenceLinearDeflection: 0.2, supportTransform: [[1]], owningFace: {} }
        const first = RepeatedWire.resolve('wire', surface, [[setup.edge]], [], { ...meshing, ...setup.settings }, repair)
        assert.deepEqual(received, [setup.settings])
        assert.equal(received[0].edgeOwnerSamplingInputs, setup.settings.edgeOwnerSamplingInputs)

        setup.continuation.endpointUvs = [[0, 1], null]
        const other = { ...setup.settings, linearDeflection: 0.3, supportTransform: [[2]] }
        assert.equal(RepeatedWire.resolve('wire', surface, [[setup.edge]], [], other, repair), first)
        assert.equal(received.length, 1)

        // A repair that cannot be compared is an ordinary call with the settings of its caller.
        RepeatedWire.resolve('wire', { ...surface }, [[setup.edge]], [], other, repair)
        assert.equal(received[1], other)
    })
})

test('registering the scaled vertex coordinates keeps a repair shared', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        setup.edge.end = [-0, 0.1, 3]
        /** Requests the repair from the initial continuation values. */
        const request = () => {
            setup.continuation.endpointUvs = [[0, 1], null]
            RepeatedWire.resolve('wire', surface, [[setup.edge]], [], setup.settings, setup.repair)
        }
        request()
        WorkingPoint.retain(
            setup.edge.end,
            setup.edge.end.map((value) => value * 25.4),
            25.4
        )
        request()
        assert.equal(setup.runs, 1)
    })
})

test('endpoint UVs replaced before they are read are no input of a repair', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        const { continuation } = setup
        let runs = 0
        /** Projects the occurrence from its predecessors and reads its own result afterwards. */
        const project = () => {
            runs += 1
            RepeatedWire.visitContinuation(continuation)
            RepeatedWire.writeContinuation(continuation)
            continuation.endpointUvs = [
                [3, 1],
                [4, 1]
            ]
            RepeatedWire.readContinuation(continuation)
            return continuation.endpointUvs[0][0]
        }
        /** Requests the projecting repair. */
        const request = () => RepeatedWire.resolve('wire', surface, [[setup.edge]], [], setup.settings, project)
        request()
        for (const endpointUvs of [
            [[7, 7], null],
            null,
            [
                [3, 1],
                [4, 1]
            ]
        ]) {
            continuation.endpointUvs = endpointUvs
            assert.equal(request(), 3)
            assert.equal(runs, 1)
            assert.deepEqual(continuation.endpointUvs, [
                [3, 1],
                [4, 1]
            ])
        }
        // The identity of the state stays an input even where its values are none.
        RepeatedWire.replaceContinuation(continuation)
        request()
        assert.equal(runs, 2)
    })
})

test('a predecessor projected by the first repair counts as found', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        const predecessor = { endpointUvs: null, preparing: false, replaced: false }
        const runs = { repair: 0, projection: 0 }
        /** Requires the predecessor and projects it on the first request. */
        const repair = () => {
            runs.repair += 1
            RepeatedWire.visitContinuation(predecessor)
            if (!predecessor.endpointUvs) {
                const enclosing = RepeatedWire.beginPreparation(predecessor)
                assert.equal(predecessor.preparing, true)
                runs.projection += 1
                RepeatedWire.writeContinuation(predecessor)
                predecessor.endpointUvs = [
                    [0, 5],
                    [1, 5]
                ]
                RepeatedWire.endPreparation(predecessor, enclosing)
                assert.equal(predecessor.preparing, false)
            }
            RepeatedWire.readContinuation(predecessor)
            return predecessor.endpointUvs[0][1]
        }
        /** Requests the repair. */
        const request = () => RepeatedWire.resolve('wire', surface, [[setup.edge]], [], setup.settings, repair)
        assert.equal(request(), 5)
        assert.equal(request(), 5)
        assert.deepEqual(runs, { repair: 1, projection: 1 })
        predecessor.endpointUvs = [
            [0, 6],
            [1, 6]
        ]
        assert.equal(request(), 6)
        assert.deepEqual(runs, { repair: 2, projection: 1 })
    })
})

test('a first projection that fails or changes another occurrence is not repeated', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        for (const changesOther of [false, true]) {
            let runs = 0
            /** Prepares a new predecessor, either without a result or with an effect on the other occurrence. */
            const repair = () => {
                runs += 1
                const predecessor = { endpointUvs: null, preparing: false, replaced: false }
                const enclosing = RepeatedWire.beginPreparation(predecessor)
                if (changesOther) {
                    RepeatedWire.writeContinuation(setup.continuation)
                    setup.continuation.endpointUvs = [
                        [8, 8],
                        [9, 9]
                    ]
                    predecessor.endpointUvs = [
                        [0, 0],
                        [1, 1]
                    ]
                }
                RepeatedWire.endPreparation(predecessor, enclosing)
            }
            RepeatedWire.resolve(`wire-${changesOther}`, surface, [[setup.edge]], [], setup.settings, repair)
            RepeatedWire.resolve(`wire-${changesOther}`, surface, [[setup.edge]], [], setup.settings, repair)
            assert.equal(runs, 2)
        }
    })
})

test('first projections, open reads and foreign supports are repaired on every request', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        let runs = 0
        const projected = { endpointUvs: null, preparing: false, replaced: false }
        /** Projects an occurrence that had no endpoint UVs yet. */
        const project = () => {
            runs += 1
            RepeatedWire.readContinuation(projected)
            projected.endpointUvs ??= [
                [0, 0],
                [1, 0]
            ]
        }
        /** Requests the projecting repair. */
        const request = () => RepeatedWire.resolve('first', surface, [[setup.edge]], [], setup.settings, project)
        request()
        request()
        assert.equal(runs, 2)
        request()
        assert.equal(runs, 2)

        /** Reads state that cannot be compared. */
        const open = () => {
            runs += 1
            RepeatedWire.markOpenRead()
        }
        RepeatedWire.resolve('open', surface, [[setup.edge]], [], setup.settings, open)
        RepeatedWire.resolve('open', surface, [[setup.edge]], [], setup.settings, open)
        assert.equal(runs, 4)

        // A caller-owned support has no private import state, and a wire without edges has no identity.
        RepeatedWire.resolve('first', { ...surface }, [[setup.edge]], [], setup.settings, project)
        RepeatedWire.resolve('first', { ...surface }, [[setup.edge]], [], setup.settings, project)
        RepeatedWire.resolve('first', surface, [[]], [], setup.settings, project)
        RepeatedWire.resolve('first', surface, [[]], [], setup.settings, project)
        assert.equal(runs, 8)
    })
})

test('an outer repair depends on everything its nested repairs read', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        const outerEdge = { ...setup.edge, id: 8 }
        let outerRuns = 0
        /** Heals the predecessor with the outer face on the healing path. */
        const request = () =>
            RepeatedWire.resolve('outer', surface, [[outerEdge]], [], setup.settings, () => {
                outerRuns += 1
                const settings = { ...setup.settings, activeHealingFaceIds: new Set([4]) }
                return RepeatedWire.resolve('inner', surface, [[setup.edge]], [], settings, () => {
                    // The answer for the calling face follows from the call, the other one from the outer path.
                    assert.equal(RepeatedWire.isHealing(settings, 4), true)
                    assert.equal(RepeatedWire.isHealing(settings, 5), false)
                    return setup.repair()
                })
            })
        const first = request()
        setup.continuation.endpointUvs = [[0, 1], null]
        assert.equal(request(), first)
        assert.equal(outerRuns, 1)
        assert.deepEqual(setup.continuation.endpointUvs, [
            [0, 2],
            [1, 1]
        ])

        // A changed predecessor edge reaches the outer repair through the nested one, even after a nested reuse.
        setup.continuation.endpointUvs = [[0, 1], null]
        outerEdge.revision = 1
        request()
        assert.equal(outerRuns, 2)
        assert.equal(setup.runs, 1)
        setup.continuation.endpointUvs = [[0, 1], null]
        setup.edge.transferredParameterRange = [0, 3]
        request()
        assert.equal(outerRuns, 3)
        assert.equal(setup.runs, 2)
        assert.deepEqual(setup.continuation.endpointUvs, [
            [0, 2],
            [3, 1]
        ])
    })
})

test('a failed repair propagates its exception and retains nothing', () => {
    withPrivateSupport((surface) => {
        const setup = buildRepair()
        /** Fails like an invalid projection. */
        const fail = () => {
            throw new RangeError('projection')
        }
        assert.throws(() => RepeatedWire.resolve('wire', surface, [[setup.edge]], [], setup.settings, fail), RangeError)
        RepeatedWire.resolve('wire', surface, [[setup.edge]], [], setup.settings, setup.repair)
        assert.equal(setup.runs, 1)
    })
})

test('endpoint comparison agrees with the clone a continuation would retain', () => {
    const values = [
        [1, 2],
        [1, -0],
        [1, 0],
        [NaN, 0],
        [1, 2, 0],
        WorkingUv.retain([1, 2], [1, 2000], [1, 1000]),
        WorkingUv.retain([1, 2], [1, 2000.0000000000002], [1, 1000]),
        WorkingUv.retain([1, 2], [1, 2000], [1, 25.4]),
        WorkingUv.create(1, 2, 1, 2000, 1, 1000),
        WorkingUv.create(1, 2, 1, 2000, 1, 25.4),
        WorkingUv.retain([1, 2, 0], [1, 2000, 0], [1, 1000]),
        WorkingUv.retain([1, 2], [1, 2000], [1, 1000, 1])
    ]
    const scales = [
        [1, 1000],
        [1, 25.4],
        [1, 1000, 1]
    ]
    /** Describes the observable values and working provenance of one UV. */
    const observe = (uv) => [[...uv], ...scales.map((scale) => WorkingUv.read(uv, scale))]
    for (const [index, value] of values.entries()) {
        const retained = [WorkingUv.clone(value), null]
        for (const [other, candidate] of values.entries()) {
            let equal = true
            try {
                assert.deepStrictEqual(observe(WorkingUv.clone(candidate)), observe(retained[0]))
            } catch {
                equal = false
            }
            assert.equal(RepeatedWire.sameEndpoints(retained, [candidate, undefined]), equal, `${index}:${other}`)
            assert.equal(RepeatedWire.sameEndpoints(retained, [candidate, candidate]), false)
        }
        assert.equal(RepeatedWire.sameEndpoints(retained, [null, null]), false)
        assert.equal(RepeatedWire.sameEndpoints(null, [value]), false)
    }
})

test('complete imports equal a reference that repairs every requested wire again', async () => {
    const cylinder = { coneContinuation: true, secondRailTilt: 0.3 }
    const band = { major: 3.25, minor: 0.8, lower: -0.45, upper: 0.69, seam: 0.37 }
    const fixtures = [
        buildSeparateCircularCylinderFixture(),
        buildSeparateCircularCylinderFixture(cylinder),
        buildSeparateCircularCylinderFixture({ ...cylinder, rotated: true, faceSameSense: true }),
        buildSeparateCircularCylinderFixture({ ...cylinder, secondRailTilt: 0, apexPredecessor: true }),
        buildPeriodicLatitudeBandFixture({ ...band, earlierSharedFacePhase: 0.18 }),
        buildPeriodicLatitudeBandFixture({ ...band, sameSense: false, earlierSharedFacePhase: [0.18, 0.83] }),
        buildPeriodicNotchedTorusFixture({ major: 6, minor: 0.91, lower: -0.73, upper: 0.58, seam: 0.8, earlierSharedFacePhase: 2.58 })
    ]
    const resolve = RepeatedWire.resolve
    const shared = { periodic: 0, torus: 0 }
    try {
        for (const bytes of fixtures) {
            for (const parameters of [
                null,
                { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.4 }
            ]) {
                RepeatedWire.resolve = (...args) => {
                    const repair = args.pop()
                    let repeated = true
                    const result = resolve(...args, (settings) => {
                        repeated = false
                        return repair(settings)
                    })
                    shared[args[0]] += repeated ? 1 : 0
                    return result
                }
                const actual = await ReadStepFile(bytes, parameters)
                RepeatedWire.resolve = (kind, surface, wires, context, settings, repair) => repair(settings)
                const expected = await ReadStepFile(bytes, parameters)
                assert.equal(actual.success, true)
                assert.deepStrictEqual(actual, expected)
            }
        }
    } finally {
        RepeatedWire.resolve = resolve
    }
    assert.ok(shared.periodic > 0, 'periodic wires are shared')
    assert.ok(shared.torus > 0, 'toroidal wires are shared')
})
