import assert from 'node:assert/strict'
import test from 'node:test'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { createExactDataTupleKey } from '../../../src/runtime/exact-data-key.mjs'
import { ReadStepFile } from '../../../src/index.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../../src/mesh/sampler/periodic/analytic-edge-domain.mjs'

test('placed healing uses the complete matrix key and re-reads external and later placements', () => {
    const matrix = AffineTransform.identity()
    matrix[0][1] = -0
    matrix.uniformScale = 1
    matrix.homogeneousRotation = matrix.slice(0, 3).map((row) => row.slice(0, 3))
    const external = structuredClone(matrix)
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        StepMeshingScope.registerLocation(matrix)
        const original = createExactDataTupleKey(0.01, matrix, external)
        assert.equal(StepMeshingScope.meshingBudgetKey(0.01, matrix, external), original)
        external[0][1] = 0
        const changed = StepMeshingScope.meshingBudgetKey(0.01, matrix, external)
        assert.equal(changed, createExactDataTupleKey(0.01, matrix, external))
        assert.notEqual(changed, original)
        StepMeshingScope.withoutPrivateStepMeshingInputs(() => {
            assert.equal(StepMeshingScope.meshingBudgetKey(0.01, matrix, external), changed)
        })
    })
    const earlier = StepMeshingScope.meshingBudgetKey(matrix)
    matrix.uniformScale = 2
    assert.notEqual(StepMeshingScope.meshingBudgetKey(matrix), earlier)
    assert.equal(StepMeshingScope.meshingBudgetKey(matrix), createExactDataTupleKey(matrix))
})

test('a diagnostic observer can edit a previously keyed location for the remainder of the import', () => {
    const matrix = AffineTransform.identity()
    const previous = process.env.TRACE_CAD_CYLINDER_MULTIWIRE
    try {
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            StepMeshingScope.registerLocation(matrix)
            const original = StepMeshingScope.meshingBudgetKey(matrix)
            process.env.TRACE_CAD_CYLINDER_MULTIWIRE = '*'
            StepMeshingScope.observeDiagnosticEnvironment()
            delete process.env.TRACE_CAD_CYLINDER_MULTIWIRE
            matrix[1][1] = -0
            assert.notEqual(StepMeshingScope.meshingBudgetKey(matrix), original)
            assert.equal(StepMeshingScope.meshingBudgetKey(matrix), createExactDataTupleKey(matrix))
        })
    } finally {
        if (previous === undefined) {
            delete process.env.TRACE_CAD_CYLINDER_MULTIWIRE
        } else {
            process.env.TRACE_CAD_CYLINDER_MULTIWIRE = previous
        }
    }
})

test('a browser environment shim can publish a live placement and curve through a hidden or inherited diagnostic flag', async () => {
    const bytes = buildSeparateCircularCylinderFixture({
        radius: 3.1,
        height: 7.4,
        rotated: true,
        // Open arcs require endpoint projection. A full ring with a repaired seam
        // would already have an explicit parameter interval before observation.
        includeCircularBounds: false,
        holes: [
            { startAngle: 0.51, endAngle: 2.91, lower: 1, upper: 6 },
            { startAngle: 0.91, endAngle: 1.75, lower: 2.4, upper: 4.7, boundSameSense: false }
        ]
    })
    const originalEnvironment = process.env
    const property = '__cylinderMultiwireDebugResult'
    const previous = Object.getOwnPropertyDescriptor(globalThis, property)
    try {
        for (const inherited of [false, true]) {
            const flags = Object.create(null)
            Object.defineProperty(flags, 'TRACE_CAD_CYLINDER_MULTIWIRE', { value: '*' })
            process.env = inherited ? Object.create(null) : flags
            let observed = 0
            Object.defineProperty(globalThis, property, {
                configurable: true,
                /**
                 * Checks both kinds of cache against observable mutations during actual mesh replay.
                 * @param {{settings: object, wires: object[]}} result Cylinder diagnostic with its active transferred geometry.
                 * @returns {void}
                 */
                set(result) {
                    const matrix = result.settings.workingSurfaceTransform
                    const circle = result.wires.flatMap((wire) => wire.replay?.deflectionEdges ?? []).find((record) => record.curve.type === 'circle')
                    assert.ok(matrix && circle)
                    const coordinate = matrix[0][0]
                    const origin = circle.curve.origin.slice()
                    try {
                        const before = StepMeshingScope.meshingBudgetKey(matrix)
                        const range = resolvePeriodicAnalyticEdgeDomain(circle.edge, circle.curve, result.settings)
                        matrix[0][0] += 1
                        circle.curve.origin[1] += 0.7
                        circle.curve.origin[2] += 0.3
                        assert.notEqual(StepMeshingScope.meshingBudgetKey(matrix), before)
                        assert.equal(StepMeshingScope.meshingBudgetKey(matrix), createExactDataTupleKey(matrix))
                        const expected = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
                            resolvePeriodicAnalyticEdgeDomain(circle.edge, circle.curve, result.settings)
                        )
                        assert.notDeepStrictEqual(range, expected)
                        assert.deepStrictEqual(resolvePeriodicAnalyticEdgeDomain(circle.edge, circle.curve, result.settings), expected)
                        observed += 1
                    } finally {
                        matrix[0][0] = coordinate
                        circle.curve.origin[1] = origin[1]
                        circle.curve.origin[2] = origin[2]
                    }
                }
            })
            const result = await ReadStepFile(bytes, { linearDeflectionType: 'absolute_value', linearDeflection: 15, angularDeflection: 3 }, {
                /**
                 * Enables the inherited observer after the serial importer has entered meshing.
                 * @param {{stage: string, state: string}} event Progress from the active STEP read.
                 * @returns {void}
                 */
                onProgress(event) {
                    if (inherited && event.stage === 'mesh' && event.state === 'progress') {
                        process.env = Object.create(flags)
                    }
                }
            })
            assert.equal(result.success, true)
            assert.ok(observed > 0)
        }
    } finally {
        process.env = originalEnvironment
        if (previous) {
            Object.defineProperty(globalThis, property, previous)
        } else {
            delete globalThis[property]
        }
    }
})

test('a nested serial observer revokes its outer location cache without evaluating shim accessors', () => {
    const environment = process.env
    const flags = Object.create(null)
    const matrix = AffineTransform.identity()
    let reads = 0
    try {
        process.env = flags
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            StepMeshingScope.registerLocation(matrix)
            const original = StepMeshingScope.meshingBudgetKey(matrix)
            Object.defineProperty(flags, 'TRACE_CAD_CYLINDER_MULTIWIRE', {
                configurable: true,
                /** @returns {string} A diagnostic selector whose access belongs to the sampler. */
                get() {
                    reads += 1
                    return '*'
                }
            })
            StepMeshingScope.withPrivateStepMeshingInputs(() => {
                delete flags.TRACE_CAD_CYLINDER_MULTIWIRE
            })
            matrix[0][0] = 2
            assert.equal(reads, 0)
            assert.notEqual(StepMeshingScope.meshingBudgetKey(matrix), original)
            assert.equal(StepMeshingScope.meshingBudgetKey(matrix), createExactDataTupleKey(matrix))
        })
    } finally {
        process.env = environment
    }
})

test('only an explicit empty diagnostic selector makes an unidentified entity observable', () => {
    const previous = process.env
    try {
        for (const flag of ['', undefined, false, 0]) {
            const flags = Object.create(null)
            Object.defineProperty(flags, 'DEBUG_PROJECTED_PCURVE_EDGE_ID', { value: flag })
            process.env = Object.create(flags)
            const matrix = AffineTransform.identity()
            StepMeshingScope.withPrivateStepMeshingInputs(() => {
                StepMeshingScope.registerLocation(matrix)
                const original = StepMeshingScope.meshingBudgetKey(matrix)
                matrix[1][1] = -0
                const current = StepMeshingScope.meshingBudgetKey(matrix)
                assert.equal(current === original, flag !== '')
            })
        }
    } finally {
        process.env = previous
    }
})

test('consecutive meshing budgets preserve scalar bits, registration and foreign placement edits', () => {
    const location = AffineTransform.identity()
    const foreign = AffineTransform.identity()
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        StepMeshingScope.registerLocation(location)
        for (const scalar of [1, 1, -0, 0, NaN]) {
            assert.equal(StepMeshingScope.meshingBudgetKey(scalar, location), createExactDataTupleKey(scalar, location))
        }
        const first = StepMeshingScope.meshingBudgetKey(0, location)
        location[0][3] = 3
        StepMeshingScope.registerLocation(location)
        assert.notEqual(StepMeshingScope.meshingBudgetKey(0, location), first)
        assert.equal(StepMeshingScope.meshingBudgetKey(0, location), createExactDataTupleKey(0, location))
        assert.equal(StepMeshingScope.meshingBudgetKey(0, location, foreign), createExactDataTupleKey(0, location, foreign))
        foreign[1][3] = -0
        assert.equal(StepMeshingScope.meshingBudgetKey(0, location, foreign), createExactDataTupleKey(0, location, foreign))
    })
})
