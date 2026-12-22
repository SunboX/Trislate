import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { SurfacePointAdaptorContext } from '../../../src/brep/surfaces/bspline/adaptors/surface-point-adaptor-context.mjs'
import { measureSharedParameterPcurveTolerance } from '../../../src/mesh/sampler/pcurves/shared-parameter-validation.mjs'
import {
    createValidationSurfaceContext
} from '../../../src/mesh/validation-adaptor-scope.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Builds varied code-owned nonrational and rational tensor supports. */
function createSurface(degree, rational, shift) {
    const uKnots = [shift, shift + 0.37, shift + 1],
        vKnots = [-2, -0.5, 3]
    const uMultiplicities = [degree + 1, degree, degree + 1],
        vMultiplicities = [degree + 1, 1, degree + 1]
    const uKnotVector = uKnots.flatMap((knot, index) => Array(uMultiplicities[index]).fill(knot))
    const vKnotVector = vKnots.flatMap((knot, index) => Array(vMultiplicities[index]).fill(knot))
    const controlPoints = Array.from({ length: uKnotVector.length - degree - 1 }, (_, i) =>
        Array.from({ length: vKnotVector.length - degree - 1 }, (_, j) => [
            0.17 + i * 0.41,
            0.13 + j * 0.29,
            0.03 * i * j + 0.019 * (i - j) ** 2
        ])
    )
    return {
        type: 'bspline_surface',
        uDegree: degree,
        vDegree: degree,
        uKnots,
        vKnots,
        uMultiplicities,
        vMultiplicities,
        uKnotVector,
        vKnotVector,
        uDomain: [shift, shift + 1],
        vDomain: [-2, 3],
        controlPoints,
        ...(rational ? { weights: controlPoints.map((row, i) => row.map((unused, j) => 1 + 0.11 * ((i + 2 * j) % 5))) } : {})
    }
}

/** Converts fresh linked STEP geometry without marking arbitrary caller arrays as private. */
function createOwnedSurface() {
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
    #1=CARTESIAN_POINT('',(0.,0.,0.));#2=CARTESIAN_POINT('',(0.,1.,0.));#3=CARTESIAN_POINT('',(1.,0.,0.));#4=CARTESIAN_POINT('',(1.,1.,1.));
    #5=B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((#1,#2),(#3,#4)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);
    ENDSEC;END-ISO-10303-21;`
    return AnalyticGeometry.describeSurface(StepEntityLinker.link(parseStep(source)).entities.get(5))
}

test('validation-local point adaptors retain compiled-reference polynomial values and tolerance samples', async () => {
    const reference = await referencePromise
    for (const degree of [1, 2, 3, 4])
        for (const rational of [false, true])
            for (const shift of [-2, 0, 1000]) {
                const surface = createSurface(degree, rational, shift)
                for (const axis of [0, 1])
                    for (const reverse of [false, true]) {
                        const varying = axis === 0 ? surface.uDomain : surface.vDomain
                        const fixed = axis === 0 ? surface.vKnots[1] : surface.uKnots[1]
                        const domain = [0, varying[1] - varying[0]]
                        const parameters = Array.from(
                            { length: 23 },
                            (unused, index) => ((22 - index) * domain[0] + index * domain[1]) / 22
                        )
                        const values = parameters.map((parameter) => (reverse ? varying[1] - parameter : varying[0] + parameter))
                        // Duplicating each variable coordinate forces the grid evaluator to use the cached
                        // point evaluation even when a span contains only one distinct UV.
                        const repeatedValues = values.flatMap((value) => [value, value])
                        const expected = reference.TraceBSplineSurfaceNewton({
                            surface,
                            point: [0, 0, 0],
                            seedUv: [0, 0],
                            precision: 1e-7,
                            gridU: axis === 0 ? repeatedValues : [fixed],
                            gridV: axis === 0 ? [fixed] : repeatedValues
                        })
                        assert.equal(expected.success, true)
                        const referencePoints = values.map((unused, index) =>
                            axis === 0 ? expected.grid[index * 2][0] : expected.grid[0][index * 2]
                        )
                        const context = new SurfacePointAdaptorContext(surface)
                        const points = values.map((value) =>
                            CachedSurfaceEvaluation.evaluateCachedPoint(surface, axis === 0 ? [value, fixed] : [fixed, value], {
                                clampUv: false,
                                evaluationContext: context
                            })
                        )
                        assert.deepStrictEqual(points, referencePoints)
                        const origin =
                            axis === 0 ? [reverse ? varying[1] : varying[0], fixed, 0] : [fixed, reverse ? varying[1] : varying[0], 0]
                        const direction = axis === 0 ? [reverse ? -1 : 1, 0, 0] : [0, reverse ? -1 : 1, 0]
                        const curve = { type: 'line', origin: [0.17, 0.23, 0.31], direction: [1, 0, 0], domain }
                        const pcurve = { type: 'line', origin, direction, domain }
                        const maximum = Math.max(
                            ...referencePoints.map((point, index) => {
                                const dx = 0.17 + parameters[index] - point[0],
                                    dy = 0.23 - point[1],
                                    dz = 0.31 - point[2]
                                return dx * dx + dy * dy + dz * dz
                            })
                        )
                        assert.equal(
                            measureSharedParameterPcurveTolerance(
                                curve,
                                surface,
                                pcurve,
                                { domain },
                                new SurfacePointAdaptorContext(surface)
                            ),
                            Math.sqrt(maximum) * 1.00001
                        )
                        assert.equal(context.resolveSurface({ ...surface }), null)
                        const firstUv = axis === 0 ? [values[0], fixed] : [fixed, values[0]]
                        const copy = CachedSurfaceEvaluation.evaluateCachedPoint(surface, firstUv, { clampUv: false, evaluationContext: context })
                        assert.deepStrictEqual(copy, referencePoints[0])
                        copy[0] += 12
                        assert.deepStrictEqual(
                            CachedSurfaceEvaluation.evaluateCachedPoint(surface, firstUv, { clampUv: false, evaluationContext: context }),
                            referencePoints[0]
                        )
                        assert.deepStrictEqual(points, referencePoints)
                    }
            }
})

test('foreign callback mutations and option getter reads retain the ordinary validation path', () => {
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 1, 0]
            ]
        ]
    }
    const curve = { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0], domain: [0, 1] }
    const pcurve = { ...curve }
    const reads = []
    let samples = 0
    const options = new Proxy(
        {
            domain: [0, 1],
            evaluateUv(parameter) {
                if (samples++ === 11) surface.controlPoints[0][0][2] = 1
                return [parameter, 0]
            }
        },
        {
            get(target, key, receiver) {
                reads.push(key)
                return Reflect.get(target, key, receiver)
            }
        }
    )
    const tolerance = StepMeshingScope.withPrivateStepMeshingInputs(() => measureSharedParameterPcurveTolerance(curve, surface, pcurve, options))
    assert.equal(tolerance, 0.5 * 1.00001)
    assert.equal(samples, 23)
    assert.deepStrictEqual(reads, ['domain', 'evaluateUv', 'evaluateUv'])
})

test('private validation ownership is synchronous, independent, exception-safe and bypassed by tracing', () => {
    StepGeometryScope.withScope(() => {
        const surface = createOwnedSurface()
        assert.equal(createValidationSurfaceContext(surface), null)
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const first = createValidationSurfaceContext(surface),
                second = createValidationSurfaceContext(surface)
            assert(first && second)
            assert.notEqual(first, second)
            StepMeshingScope.withoutPrivateStepMeshingInputs(() => assert.equal(createValidationSurfaceContext(surface), null))
            assert(createValidationSurfaceContext(surface))
            let foreignReads = 0
            const foreign = new Proxy(
                { ...surface },
                {
                    get(target, key, receiver) {
                        foreignReads++
                        return Reflect.get(target, key, receiver)
                    }
                }
            )
            assert.equal(createValidationSurfaceContext(foreign), null)
            assert.equal(foreignReads, 0)
        })
        assert.equal(createValidationSurfaceContext(surface), null)
        assert.throws(
            () =>
                StepMeshingScope.withPrivateStepMeshingInputs(() => {
                    throw new Error('scope probe')
                }),
            /scope probe/
        )
        assert.equal(createValidationSurfaceContext(surface), null)
        const previous = process.env.DEBUG_BSPLINE_CACHE
        try {
            process.env.DEBUG_BSPLINE_CACHE = '1'
            withMeshEvaluationScope(() =>
                StepMeshingScope.withPrivateStepMeshingInputs(() => assert.equal(createValidationSurfaceContext(surface), null))
            )
        } finally {
            if (previous === undefined) delete process.env.DEBUG_BSPLINE_CACHE
            else process.env.DEBUG_BSPLINE_CACHE = previous
        }
    })
})

test('a reentrant custom mesh runner cannot inherit a serial import validation capability', async () => {
    const bytes = createPlanarWireFixture(
        [
            [0, 0, 0],
            [2, 0, 0],
            [2, 1, 0],
            [0, 1, 0]
        ],
        [[0, 1, 2, 3]]
    ).bytes
    let nested,
        triggered = false,
        runnerChecked = false,
        restored = false
    const outer = await StepGeometryScope.withScope(() => {
        const surface = createOwnedSurface()
        return ReadStepFile(bytes, null, {
            onProgress() {
                if (triggered || !createValidationSurfaceContext(surface)) return
                triggered = true
                nested = ReadStepFile(bytes, null, {
                    parallelMesh: {
                        async runMeshJobs(jobs, execute) {
                            assert(StepGeometryScope.descriptorOwner(surface))
                            assert.equal(createValidationSurfaceContext(surface), null)
                            runnerChecked = true
                            return await Promise.all(jobs.map(execute))
                        }
                    }
                })
                assert(createValidationSurfaceContext(surface))
                restored = true
            }
        })
    })
    const inner = await nested
    assert.equal(outer.success, true)
    assert.equal(inner.success, true)
    assert(runnerChecked && restored)
})
