import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPrivateBsplineCurvePointEvaluator } from '../../../src/brep/surfaces/bspline/curves/private-curve-point-evaluator.mjs'
import { transferParametricEdge } from '../../../src/brep/transfer/parametric-edge-transfer.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Creates a read-only converted source from minimal code-owned linked STEP data. */
function createSource() {
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;
    #1=CARTESIAN_POINT('',(0.,0.,0.));#2=CARTESIAN_POINT('',(1.,1.,1.));
    #3=B_SPLINE_CURVE_WITH_KNOTS('',1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);
    ENDSEC;END-ISO-10303-21;`
    return AnalyticGeometry.describeCurve(StepEntityLinker.link(parseStep(text)).entities.get(3))
}

/** Runs a synchronous test with the same input provenance as private serial meshing. */
function withPrivateSource(operation) {
    return StepGeometryScope.withScope(() => {
        const source = createSource()
        return StepMeshingScope.withPrivateStepMeshingInputs(() => operation(source, StepMeshingScope.capturePrivateStepGeometryInput(source)))
    })
}

/** Builds independent rational or polynomial supports with varied knot multiplicity. */
function createCurve(degree, rational, shift, middleMultiplicity, scale) {
    const knots = [shift, shift + 0.37, shift + 1]
    const multiplicities = [degree + 1, middleMultiplicity, degree + 1]
    const knotVector = knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
    const count = knotVector.length - degree - 1
    return {
        type: 'bspline_curve',
        degree,
        knots,
        multiplicities,
        knotVector,
        domain: [knots[0], knots[2]],
        controlPoints: Array.from({ length: count }, (unused, index) =>
            [0.2 + index * 0.37, Math.sin(0.23 * index), 0.03 * index * index].map((value) => value * scale)
        ),
        ...(rational ? { weights: Array.from({ length: count }, (unused, index) => 0.7 + 0.013 * index) } : {})
    }
}

test('private interior points match reference positions, return independent arrays and retain boundary fallback', async () => {
    const referenceBuild = await referencePromise
    withPrivateSource((source, input) => {
        assert(input)
        for (const degree of [1, 2, 3, 5, 7])
            for (const rational of [false, true])
                for (const shift of [-2, 0, 1000])
                    for (const middleMultiplicity of new Set([1, degree]))
                        for (const scale of [1, 1 / 25.4]) {
                            const curve = createCurve(degree, rational, shift, middleMultiplicity, scale)
                            const values = Array.from(
                                { length: 23 },
                                (unused, index) => ((22 - index) * curve.domain[0] + index * curve.domain[1]) / 22
                            )
                            const epsilon = Number.EPSILON * Math.max(1, Math.abs(curve.knots[1]))
                            const parameters = [
                                ...values,
                                curve.knots[1] - epsilon,
                                curve.knots[1],
                                curve.knots[1] + epsilon,
                                ...values.toReversed()
                            ]
                            const expected = referenceBuild.TraceBSplineCurveProjection({
                                curve,
                                point: [0.19, 0.29, 0.11],
                                precision: 1e-7,
                                parameters
                            })
                            assert.equal(expected.success, true)
                            const evaluate = createPrivateBsplineCurvePointEvaluator(curve, input, (parameter) =>
                                BsplineCurve.evaluatePoint(curve, parameter)
                            )
                            assert(evaluate)
                            for (const sample of expected.evaluations)
                                assert.deepStrictEqual(evaluate(sample.parameter), sample.adaptorD0Point)
                            for (const parameter of [curve.domain[0] - 0.1, curve.domain[1] + 0.1, NaN, -Infinity, Infinity])
                                assert.deepStrictEqual(evaluate(parameter), BsplineCurve.evaluatePoint(curve, parameter))
                            const parameter = values[11],
                                point = evaluate(parameter),
                                independent = point.slice()
                            point[0] += 12
                            assert.deepStrictEqual(evaluate(parameter), independent)
                        }
    })
})

test('private point lifetimes reject foreign flags and fall back during suspension, after completion and in a later import', () => {
    const unreadable = new Proxy(
        {},
        {
            get() {
                throw Error('Foreign curve was inspected')
            }
        }
    )
    assert.equal(
        createPrivateBsplineCurvePointEvaluator(unreadable, null, () => []),
        null
    )
    let escaped, previousInput
    withPrivateSource((source, input) => {
        previousInput = input
        assert.equal(
            createPrivateBsplineCurvePointEvaluator(unreadable, true, () => []),
            null
        )
        const curve = createCurve(1, false, 0, 1, 1)
        escaped = createPrivateBsplineCurvePointEvaluator(curve, input, (parameter) => [91 + parameter, 5, 6])
        assert(escaped)
        assert.notDeepStrictEqual(escaped(0.37), [91.37, 5, 6])
        StepMeshingScope.withoutPrivateStepMeshingInputs(() => {
            assert.equal(StepMeshingScope.isPrivateStepGeometryInputActive(input), false)
            assert.deepStrictEqual(escaped(0.37), [91.37, 5, 6])
        })
        assert.equal(StepMeshingScope.isPrivateStepGeometryInputActive(input), true)
        Object.defineProperty(curve, 'periodic', {
            get() {
                throw Error('Expired evaluator inspected geometry')
            }
        })
    })
    assert.equal(StepMeshingScope.isPrivateStepGeometryInputActive(previousInput), false)
    assert.deepStrictEqual(escaped(0.37), [91.37, 5, 6])
    withPrivateSource((source, input) => {
        assert.notEqual(input, previousInput)
        assert.deepStrictEqual(escaped(0.37), [91.37, 5, 6])
    })
})

test('a transferred curve evaluator restores ordinary dispatch and getter reads after its private lifetime', () => {
    let transferred
    withPrivateSource((source) => {
        transferred = transferParametricEdge(
            {
                id: 1,
                start: [0, 0, 0],
                end: [1, 1, 1],
                startVertexId: 2,
                endVertexId: 3,
                curveMatchesEdgeOrientation: true
            },
            { lengthUnitScale: 1, modelPrecision: 1e-7 },
            source
        )
        assert.deepStrictEqual(transferred.value3d(0.37), CurveGeometry.evaluatePoint(transferred.curve, 0.37))
    })
    const reads = []
    const type = transferred.curve.type
    Object.defineProperty(transferred.curve, 'type', {
        configurable: true,
        get() {
            reads.push('type')
            return type
        }
    })
    const expected = CurveGeometry.evaluatePoint(transferred.curve, 0.37),
        expectedReads = reads.slice()
    reads.length = 0
    assert.deepStrictEqual(transferred.value3d(0.37), expected)
    assert.deepStrictEqual(reads, expectedReads)
})

test('private compiled points retain ordinary diagnostics and unsupported representations', () => {
    withPrivateSource((source, input) => {
        for (const flag of ['DEBUG_CURVE_CACHE_COEFFICIENTS', 'DEBUG_ISO_CACHE']) {
            const previous = process.env[flag]
            try {
                process.env[flag] = '1'
                assert.equal(
                    createPrivateBsplineCurvePointEvaluator(createCurve(3, true, 0, 1, 1), input, () => []),
                    null
                )
            } finally {
                if (previous === undefined) delete process.env[flag]
                else process.env[flag] = previous
            }
        }
        for (const patch of [{ periodic: true }, { parameterPeriodic: true }, { degree: 0 }, { knotVector: [] }]) {
            const curve = { ...createCurve(3, false, 0, 1, 1), ...patch }
            assert.equal(
                createPrivateBsplineCurvePointEvaluator(curve, input, () => []),
                null
            )
        }
    })
})

test('private projection points retain the reference trim endpoint and shared repeated-knot span', async () => {
    const referenceBuild = await referencePromise
    withPrivateSource((source, input) => {
        for (const rational of [false, true]) {
            const curve = createCurve(3, rational, 0, 3, 1)
            const bounds = [-0.02, 1.03]
            const near = curve.knots[1] - Number.EPSILON / 4
            const parameters = [bounds[0], 0, 0.25, near, curve.knots[1], 0.8, near, 1, bounds[1], 0.8, near]
            const expected = referenceBuild.TraceBSplineCurveProjection({
                curve: { ...curve, domain: bounds },
                point: [0.31, 0.53, 0.07],
                precision: 1e-7,
                parameters
            })
            assert.equal(expected.success, true)
            const cache = { span: null }
            const fallbacks = []
            const evaluate = createPrivateBsplineCurvePointEvaluator(curve, input, (parameter) => {
                fallbacks.push(parameter)
                return BsplineCurve.evaluateAdaptorPoint(curve, parameter, bounds, null, cache)
            }, bounds, cache)
            for (const sample of expected.evaluations) {
                assert.deepStrictEqual(evaluate(sample.parameter), sample.adaptorD0Point)
            }
            assert.deepStrictEqual(fallbacks, bounds)
            const reference = { span: null }
            for (const parameter of parameters) {
                // The curve evaluator keeps its cache when switching from second derivatives back to positions.
                for (const state of [reference, cache]) {
                    BsplineCurve.evaluateDerivatives(curve, parameter, 2, { clampParameter: false, adaptorBounds: bounds, adaptorCache: state })
                }
                const next = near
                assert.deepStrictEqual(evaluate(next), BsplineCurve.evaluateAdaptorPoint(curve, next, bounds, null, reference))
                assert.equal(cache.span, reference.span)
            }
        }
    })
})
