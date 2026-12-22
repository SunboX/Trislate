import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { ControlSurfaceEvaluation } from '../../../src/mesh/sampler/bspline/refinement/control-surface.mjs'
import { BsplinePrecontrol } from '../../../src/mesh/sampler/bspline/refinement/precontrol-and-scale.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { createRegisteredControlNodeTable } from '../../../src/mesh/sampler/bspline/refinement/registered-control-node-table.mjs'
import { BsplineRefinementCandidates } from '../../../src/mesh/sampler/bspline/refinement/candidate-collection.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/**
 * Builds a quadratic Bezier surface whose triangular corner plane has a controlled center deflection.
 *
 * @returns {object} B-spline surface descriptor.
 */
function buildThresholdSurface() {
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 0.5, 0],
                [0, 1, 0]
            ],
            [
                [0.5, 0, 0],
                [0.5, 0.5, 81 / 16],
                [0.5, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 0.5, 0],
                [1, 1, 0]
            ]
        ]
    }
}

test('deflection and minimum size share one point evaluation only for identical unobserved supports and placements', (t) => {
    const probe = t.mock.method(ControlSurfaceEvaluation, 'evaluateControlPoint')
    const size = t.mock.method(BsplinePrecontrol, 'rejectCandidateByMinSize')
    StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => {
        const entity = { linkedArgs: retainLinkedStepArguments([]) }
        const surface = StepGeometryScope.resolveDescriptor('surface', entity, buildThresholdSurface)
        const documentLocation = [[1, 0, 0, 7], [0, 0, -1, -3], [0, 1, 0, 2], [0, 0, 0, 1]]
        const same = structuredClone(documentLocation)
        const shifted = structuredClone(same)
        shifted[0][3] += 0.125
        const signed = structuredClone(same)
        signed[0][1] = -0
        for (const location of [documentLocation, same, shifted, signed]) {
            StepMeshingScope.registerLocation(location)
        }
        const boundary = [[0, 0], [1, 0], [0, 1]]
        const uv = [1 / 3, 1 / 3]
        const raw = ControlSurfaceEvaluation.evaluateControlPoint(surface, uv, { clampUv: false })
        const points = boundary.map((vertex) => AnalyticGeometry.evaluateSurface(surface, vertex).position)

        /**
         * Runs one over-threshold center through both checks and verifies the XYZ consumed by the node-size query.
         * @param {number[][]} location Working placement.
         * @param {number} expectedCalls Expected number of surface point evaluation calls after node registration.
         * @param {object} [overrides={}] Optional live hooks or independently allocated working support.
         * @param {object[]|null} [decisions=null] Optional reference control trace.
         * @returns {void}
         */
        function check(location, expectedCalls, overrides = {}, decisions = null) {
            const options = {
                registeredControlNodeTable: { evaluatedPrefix: 0 },
                nodeEvaluationCache: [],
                nodePositions: points,
                nodeWorkingPositions: points,
                supportTransform: documentLocation,
                workingSurfaceTransform: location,
                storedWorkingSurface: surface,
                deferNodeRegistration: true,
                ...overrides
            }
            probe.mock.resetCalls()
            size.mock.resetCalls()
            const candidates = BsplineRefinementCandidates.collectDeflectionRefinementCandidates(
                surface, boundary, { positions: boundary, indices: [0, 1, 2] }, 0.01, 1e-7, 1, decisions, 1, null, options
            )
            assert.deepStrictEqual(candidates, [uv])
            assert.equal(probe.mock.callCount(), expectedCalls)
            assert.deepStrictEqual(size.mock.calls[0].arguments[1], AffineTransform.point(raw, documentLocation))
        }
        check(same, 1)
        check(shifted, 2)
        check(signed, 2)
        check(structuredClone(same), 2)
        check(same, 2, { storedWorkingSurface: structuredClone(surface) })
        check(same, 2, { rejectLinkMidpointDeflectionUv: () => false })
        const decisions = []
        check(same, 2, {}, decisions)
        assert.deepStrictEqual(decisions[0].point, AffineTransform.point(raw, documentLocation))
        StepMeshingScope.exposeGeometry()
        check(same, 2)
    }))
})

test('extrusion control translates the basis point and defers normal evaluation to the angular check', (t) => {
    const tangent = t.mock.method(CurveGeometry, 'evaluateTangent')
    const matrix = [[0, 1, 0, 3], [-1, 0, 0, 4], [0, 0, 1, -2], [0, 0, 0, 1]]
    const original = {
        type: 'linear_extrusion',
        basisCurve: { type: 'ellipse', majorRadius: 2.5, minorRadius: 1.1, origin: [-3, 5, -0], xAxis: [1, 0, 0], yAxis: [0, 0, 1] },
        extrusionVector: [0, -1, 0]
    }
    StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => {
        const entity = { linkedArgs: retainLinkedStepArguments([]) }
        const source = StepGeometryScope.resolveDescriptor('surface', entity, () => original)
        const working = StepMeshingScope.recordWorkingSurface(source, { ...source, uDomain: [0.3, 5.4] })
        for (const uv of [[-0, -0], [0.77, 4.19], [4.2, -3.125]]) {
            const reference = AnalyticGeometry.evaluateSurface(working, uv)
            tangent.mock.resetCalls()
            const first = ControlSurfaceEvaluation.evaluateControlPoint(working, uv, undefined, matrix)
            assert.deepStrictEqual(first, AffineTransform.point(reference.position, matrix))
            first[0] = Infinity
            assert.deepStrictEqual(ControlSurfaceEvaluation.evaluateControlPoint(working, uv), reference.position)
            assert.equal(tangent.mock.callCount(), 0)
            assert.deepStrictEqual(ControlSurfaceEvaluation.evaluateControlNormal(working, uv), reference.normal)
            assert.equal(tangent.mock.callCount(), 1)
        }
        tangent.mock.resetCalls()
        ControlSurfaceEvaluation.evaluateControlPoint({ ...working }, [0.6, 2])
        assert.equal(tangent.mock.callCount(), 1)
        StepMeshingScope.exposeGeometry()
        working.extrusionVector = [0, 1, 0]
        const changed = AnalyticGeometry.evaluateSurface(working, [0.9, -3]).position
        tangent.mock.resetCalls()
        assert.deepStrictEqual(ControlSurfaceEvaluation.evaluateControlPoint(working, [0.9, -3]), changed)
        assert.equal(tangent.mock.callCount(), 1)
    }))
})

test('control edge pairs preserve first-visit order across growing triangulations and caller-supplied frontiers', () => {
    const surface = buildThresholdSurface()
    const boundary = [[0, 0], [1, 0], [1, 1], [0, 1]]
    const positions = [...boundary, [0.43, 0.57], [0.71, 0.68]]
    const passes = [
        { positions: positions.slice(0, 5), indices: [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4] },
        { positions, indices: [0, 1, 4, 1, 5, 4, 5, 2, 4, 2, 3, 4, 3, 0, 4, 1, 2, 5] }
    ]
    for (const boundaryEdgeKeys of [undefined, new Set(['0:1', '1:2', '2:3', '0:3', '0:4'])]) {
        const processedEdges = new Set()
        const processedNodePairs = new Set()
        for (const triangulation of passes) {
            const expected = []
            const actual = []
            assert.deepEqual(
                BsplineRefinementCandidates.collectDeflectionRefinementCandidates(surface, boundary, triangulation, 10, 1e-7, 0.5, actual, 0, null, {
                    processedNodePairs, boundaryEdgeKeys
                }),
                BsplineRefinementCandidates.collectDeflectionRefinementCandidates(surface, boundary, triangulation, 10, 1e-7, 0.5, expected, 0, null, {
                    processedEdges, boundaryEdgeKeys
                })
            )
            assert.deepEqual(actual, expected)
            assert.equal(processedNodePairs.size, processedEdges.size)
        }
        assert.ok(processedEdges.size > 0)
        assert.ok([...processedEdges].every((key) => typeof key === 'string'))
        assert.equal(processedEdges.has('0:4'), boundaryEdgeKeys === undefined)
    }
})

test('B-spline deflection control inserts triangle centers at the reference equality threshold', () => {
    const surface = buildThresholdSurface()
    const boundaryUvs = [
        [0, 0],
        [1, 0],
        [0, 1]
    ]
    const triangulation = {
        positions: boundaryUvs.map((uv) => uv.slice()),
        indices: [0, 1, 2]
    }
    const centerUv = [1 / 3, 1 / 3]
    const centerDeflection = AnalyticGeometry.evaluateSurface(surface, centerUv).position[2]

    const candidates = BsplineRefinementCandidates.collectDeflectionRefinementCandidates(surface, boundaryUvs, triangulation, centerDeflection, 1e-7, 1)

    assert.deepStrictEqual(candidates, [centerUv])
})

test('settled control triangles preserve diagnostics and notice reused elements or changed registrations', () => {
    const surface = buildThresholdSurface()
    const boundary = [[0, 0], [1, 0], [0, 1]]
    const nodePositions = boundary.map((uv) => AnalyticGeometry.evaluateSurface(surface, uv).position)
    const triangles = new Map([[19, {}]])
    const triangulation = { positions: boundary, indices: [0, 1, 2], triangleOrders: [19], replayState: { triangles } }
    const options = { nodePositions, nodeEvaluationCache: [], processedNodePairs: new Set(), settledTriangles: new WeakMap() }
    /** Runs the same live element with an optional diagnostic decision sink. */
    function collect(decisions = null) {
        return BsplineRefinementCandidates.collectDeflectionRefinementCandidates(surface, boundary, triangulation, 2, 1e-7, 1, decisions, 1, null, options)
    }
    withBsplineSurfaceEvaluationContext(surface, (context) => {
        const entry = context.resolveSurface(surface)
        const lookup = entry.getPolynomialEntry.bind(entry)
        let calls = 0
        /** Counts point evaluations at the center. */
        entry.getPolynomialEntry = (...args) => {
            calls++
            return lookup(...args)
        }
        assert.deepEqual(collect(), [])
        assert.deepEqual(collect(), [])
        assert.equal(calls, 1)
        const decisions = []
        assert.deepEqual(collect(decisions), [])
        assert.equal(decisions[0].outcome, 'within_deflection')
        assert.equal(calls, 2)

        triangles.set(19, {})
        assert.deepEqual(collect(), [])
        assert.equal(calls, 3)
        for (const point of nodePositions) point[2] = 4
        assert.deepEqual(collect(), [[1 / 3, 1 / 3]])
        assert.deepEqual(collect(), [[1 / 3, 1 / 3]])
        assert.equal(calls, 5, 'over-threshold centers revisit the current minimum-size neighborhood')
    })
})

test('a registered element reuses its accepted center only for the same three ordered nodes', (t) => {
    const surface = buildThresholdSurface()
    const vertices = [[0, 0], [1, 0], [0, 1], [1, 1]]
    const points = new Map(vertices.map((uv) => [uv, AnalyticGeometry.evaluateSurface(surface, uv).position]))
    const triangles = new Map([[257, {}]])
    const triangulation = {
        positions: vertices, computedScaledPositions: vertices, predicateUsesRawUvs: true,
        indices: [0, 1, 2], triangleOrders: [257], replayState: { triangles }
    }
    const table = createRegisteredControlNodeTable(triangulation, 4, {}, null, null, 'stored', {
        read: points.get.bind(points), readWorking: points.get.bind(points)
    })
    const options = { registeredControlNodeTable: table, processedNodePairs: new Set(), settledTriangles: new WeakMap(), nodeEvaluationCache: [] }
    const d0 = t.mock.method(ControlSurfaceEvaluation, 'evaluateControlPoint')
    /**
     * Evaluates the element center with an intentionally loose tolerance, reusing the ordered reference link-pair map.
     * @returns {number} Total center evaluations since the start of this test.
     */
    function visit() {
        assert.deepEqual(BsplineRefinementCandidates.collectDeflectionRefinementCandidates(
            surface, vertices, triangulation, 100, 1e-7, 100, null, 1, null, options
        ), [])
        return d0.mock.callCount()
    }
    const initial = visit()
    assert.ok(initial > 0)
    assert.equal(table.evaluatedPrefix, 4)
    assert.equal(visit(), initial)
    triangles.set(257, {})
    assert.equal(visit(), initial)
    triangulation.indices = [0, 2, 1]
    assert.equal(visit(), initial + 1)
    triangulation.indices = [0, 3, 1]
    // The new triplet adds a center and its previously unseen free link.
    const changed = visit()
    assert.equal(changed, initial + 3)
    assert.equal(visit(), changed)
    triangulation.triangleOrders[0] = 1
    triangles.set(1, {})
    assert.equal(visit(), changed + 1)
})

test('reference deflection control keeps retained boundary nodes in the placed surface frame', () => {
    const surface = buildThresholdSurface()
    const boundaryUvs = [
        [0, 0],
        [1, 0],
        [0, 1]
    ]
    const triangulation = { positions: boundaryUvs, indices: [0, 1, 2] }
    const nodePositions = boundaryUvs.map((uv) => AnalyticGeometry.evaluateSurface(surface, uv).position)
    const placement = [
        [0, -1, 0, 32],
        [1, 0, 0, -16],
        [0, 0, 1, 8],
        [0, 0, 0, 1]
    ]
    const baseline = BsplineRefinementCandidates.collectDeflectionRefinementCandidates(surface, boundaryUvs, triangulation, 2, 1e-7, 1, null, 0, null, {
        nodePositions
    })
    const placed = BsplineRefinementCandidates.collectDeflectionRefinementCandidates(surface, boundaryUvs, triangulation, 2, 1e-7, 1, null, 0, null, {
        nodePositions,
        supportTransform: placement
    })

    assert.deepEqual(baseline, [])
    assert.deepEqual(placed, baseline)
})

test('minimum-size checks reuse the point evaluated for the deflection candidate', () => {
    const surface = buildThresholdSurface()
    const boundaryUvs = [
        [0, 0],
        [1, 0],
        [0, 1]
    ]
    const triangulation = { positions: boundaryUvs, indices: [0, 1, 2] }
    const nodePositions = boundaryUvs.map((uv) => AnalyticGeometry.evaluateSurface(surface, uv).position)
    const centerUv = [1 / 3, 1 / 3]
    for (const supportTransform of [
        null,
        [
            [0, -1, 0, 32],
            [1, 0, 0, -16],
            [0, 0, 1, 8],
            [0, 0, 0, 1]
        ]
    ]) {
        withBsplineSurfaceEvaluationContext(surface, (context) => {
            const entry = context.resolveSurface(surface)
            const original = entry.getPolynomialEntry.bind(entry)
            let pointEvaluations = 0
            /** Counts polynomial reductions without altering the arithmetic. */
            entry.getPolynomialEntry = (...args) => {
                pointEvaluations += 1
                return original(...args)
            }
            const decisions = []
            const candidates = BsplineRefinementCandidates.collectDeflectionRefinementCandidates(
                surface,
                boundaryUvs,
                triangulation,
                0.1,
                1e-7,
                1,
                decisions,
                0,
                null,
                {
                    nodePositions,
                    supportTransform
                }
            )
            assert.deepEqual(candidates, [centerUv])
            assert.equal(decisions[0].outcome, 'inserted')
            assert.equal(pointEvaluations, 1, 'usePoint evaluates the point once before deflection and minimum-size tests')
        })
    }
})
