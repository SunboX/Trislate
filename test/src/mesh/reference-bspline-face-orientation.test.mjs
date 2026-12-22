import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineEvaluationTrace } from '../../../src/brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { BsplineWireOrientation } from '../../../src/mesh/sampler/bspline/face-orientation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Creates exact stored straight pcurves for independently oriented rectangular wires. */
function prepareWires(rectangles, faceSameSense = true) {
    const owner = { faceSameSense, faceBoundSameSenses: rectangles.map(() => true) }
    return rectangles.map(([u0, v0, u1, v1, clockwise], boundIndex) => {
        const corners = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]
        if (clockwise) corners.reverse()
        const chains = corners.map((start, index) => {
            const end = corners[(index + 1) % corners.length]
            const pcurve = {
                type: 'line', origin: [...start, 0],
                direction: [end[0] - start[0], end[1] - start[1], 0], domain: [0, 1]
            }
            return [start, end].map((uv, parameter) => ({ uv, parameter, pcurve }))
        })
        return { owner, boundIndex, chains }
    })
}

for (const faceSameSense of [false, true]) {
    test(`reference relative wire classification repairs before healing for face sense ${faceSameSense}`, () => {
        const wires = prepareWires([
            [0, 0, 4, 3, false],
            [0.4, 0.5, 1.4, 2.2, true],
            [2.2, 0.8, 3.5, 2.7, true]
        ], faceSameSense)
        const original = structuredClone(wires)
        assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations(wires), wires.map(() => !faceSameSense))
        assert.deepEqual(wires, original, 'Classification must not mutate shared curves or projection probes')
    })
}

test('reference relative wire classification derives a reversed hole from containment instead of a bound label', () => {
    const wires = prepareWires([[2, -7, 8, -1, false], [3, -6, 6, -3, false]])
    assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations(wires), [false, true])
})

test('disconnected outer wires retain their independent positive orientation', () => {
    const wires = prepareWires([[0, 0, 2, 2, false], [4, 1, 7, 3, false]])
    assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations(wires), [false, false])
})

test('a single wire uses its signed area to identify the outer boundary before mesh ordering', () => {
    // For a single wire, a nonnegative signed area identifies an outer
    // boundary before the mesher reorders the edges.
    for (const faceSameSense of [false, true]) {
        for (const clockwise of [false, true]) {
            const wires = prepareWires([[2.1, -3.7, 7.8, 4.2, clockwise]], faceSameSense)
            assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations(wires), [clockwise !== !faceSameSense])
        }
    }
})

test('unavailable stored pcurves leave the existing transfer orientation undecided', () => {
    const wires = prepareWires([[0, 0, 4, 3, false], [1, 1, 2, 2, true]])
    delete wires[1].chains[0][0].pcurve
    assert.equal(BsplineWireOrientation.resolveMultiwireOrientations(wires), null)
    wires[1].chains = []
    assert.equal(BsplineWireOrientation.resolveMultiwireOrientations(wires), null)
})

test('B-spline wire orientation follows the reference 2D adaptor at near-zero area and after a curve edit', () => {
    // Reference 2D curve evaluator and signed wire area give
    // +1.0408340855860843e-16 forward and -1.942890293094024e-16 reversed.
    const curve = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: [
            [0, -0.13365876162424684, 0],
            [0.5, -0.6333137708716094, 0],
            [1, -0.3958296114578843, 0],
            [1.5, 0.21375762484967709, 0],
            [2, 0.7382080908864737, 0],
            [2.5, 0.5913608176633716, 0],
            [3, 0.11485988988585609, 0],
            [0, -0.13365876162424684, 0]
        ],
        knotVector: [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 3, 3],
        domain: [0, 3],
        weights: null
    }
    const owner = { faceSameSense: true, faceBoundSameSenses: [true] }
    for (const reversed of [false, true]) {
        const wire = {
            owner,
            boundIndex: 0,
            chains: [[{ pcurve: curve, parameter: reversed ? 3 : 0 }, { pcurve: curve, parameter: reversed ? 0 : 3 }]]
        }
        assert.equal(BsplineWireOrientation.isWireOuter(wire), !reversed)
        assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations([wire]), [reversed])
    }

    const wire = {
        owner,
        boundIndex: 0,
        chains: [[{ pcurve: curve, parameter: 0 }, { pcurve: curve, parameter: 3 }]]
    }
    assert.equal(BsplineWireOrientation.isWireOuter(wire), true)
    // The reference area after this in-place edit is -0.5063919832946588. A new
    // 2D curve adaptor must rebuild its span coefficients from the edited poles.
    curve.controlPoints[3][1] += 1
    assert.equal(BsplineWireOrientation.isWireOuter(wire), false)
})

test('private single-wire orientation reuses copied pcurves and freshly classifies edited reference inputs', (t) => {
    const evaluate = t.mock.method(BsplineCurve, 'evaluateAdaptorPoint')
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const surface = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({}))
        const owner = { faceId: 45, surface }
        const wires = prepareWires([[0, 0, 3, 2, false]])
        const curve = {
            type: 'bspline_curve', degree: 2, domain: [0, 1], knots: [0, 1], multiplicities: [3, 3],
            knotVector: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [2, -0.5, 0], [3, 0, 0]], weights: [1, 0.8, 1]
        }
        const chain = wires[0].chains[0]
        for (const point of chain) {
            point.pcurve = curve
        }
        const first = BsplineWireOrientation.resolveMultiwireOrientations(wires, owner)
        const samples = evaluate.mock.callCount()
        assert.deepEqual(first, [false])
        assert.ok(samples > 0)
        first[0] = true
        assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations(structuredClone(wires), owner), [false])
        assert.equal(evaluate.mock.callCount(), samples)
        for (const edit of [
            () => { curve.controlPoints[1][1] = 25 },
            () => { curve.weights[1] = 1.25 },
            () => { curve.controlPoints[0][0] = -0 },
            () => { curve.domain[0] = -0.5 },
            () => { curve.knotVector[0] = -0.25 },
            () => { chain[1].parameter = 0.875 },
            () => { wires[0].chains[1][0].pcurve.direction[1] = -1 },
            () => { wires[0].owner.faceSameSense = false }
        ]) {
            edit()
            const expected = BsplineWireOrientation.resolveMultiwireOrientations(wires)
            const before = evaluate.mock.callCount()
            assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations(wires, owner), expected)
            assert.ok(evaluate.mock.callCount() > before)
        }
        // Numeric evaluation diagnostics must still receive every interior adaptor call.
        const priorFlag = process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
        const trace = t.mock.method(BsplineEvaluationTrace, 'traceCurveCachePoint', () => {})
        try {
            process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = '1'
            BsplineWireOrientation.resolveMultiwireOrientations(wires, owner)
            assert.ok(trace.mock.callCount() > 0)
        } finally {
            if (priorFlag === undefined) {
                delete process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
            } else {
                process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = priorFlag
            }
        }
        StepMeshingScope.exposeGeometry()
        const before = evaluate.mock.callCount()
        BsplineWireOrientation.resolveMultiwireOrientations(wires, owner)
        assert.ok(evaluate.mock.callCount() > before)
    }))
})

test('private orientation of several wires is reused only while every wire is unchanged', (t) => {
    const evaluate = t.mock.method(BsplineCurve, 'evaluateAdaptorPoint')
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const surface = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({}))
        const owner = { faceId: 46, surface }
        const outer = [0, 0, 6, 5, false]
        const wires = prepareWires([outer, [1, 1, 2, 2, false], [3, 1, 5, 3, true]])
        const curve = {
            type: 'bspline_curve', degree: 2, domain: [0, 1], knots: [0, 1], multiplicities: [3, 3],
            knotVector: [0, 0, 0, 1, 1, 1], controlPoints: [[1, 1, 0], [1.5, 0.75, 0], [2, 1, 0]], weights: [1, 0.8, 1]
        }
        for (const point of wires[1].chains[0]) {
            point.pcurve = curve
        }
        const expected = BsplineWireOrientation.resolveMultiwireOrientations(wires)
        assert.deepEqual(expected, [false, true, false])
        const first = BsplineWireOrientation.resolveMultiwireOrientations(wires, owner)
        assert.deepEqual(first, expected)
        // The caller owns its result; the retained classification must not change with it.
        first.fill(true)
        const samples = evaluate.mock.callCount()
        assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations(structuredClone(wires), owner), expected)
        assert.equal(evaluate.mock.callCount(), samples)
        /**
         * Compares the private result with an independent classification of the same wires.
         * @param {object[]} current Wires of this step.
         * @returns {void}
         */
        function assertFresh(current) {
            const reference = BsplineWireOrientation.resolveMultiwireOrientations(current)
            const before = evaluate.mock.callCount()
            assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations(current, owner), reference)
            assert.ok(evaluate.mock.callCount() > before)
        }
        // Fewer wires, another order and an edit in the last wire each need a new classification.
        assertFresh(wires.slice(0, 2))
        assertFresh([wires[1], wires[0], wires[2]])
        assertFresh(wires)
        wires[2].chains[0][0].pcurve.origin[0] = 2.75
        assertFresh(wires)
        curve.controlPoints[0][0] = -0
        assertFresh(wires)
    }))
})
