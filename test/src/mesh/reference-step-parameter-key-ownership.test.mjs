import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Supplies linked transfer ownership independently of the synthetic descriptor's numerical values. */
function ownerEntity() {
    return StepEntityLinker.link(parseStep(`ISO-10303-21; HEADER; ENDSEC; DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));
        #2=CARTESIAN_POINT('',(2.,0.,0.));
        #3=B_SPLINE_CURVE_WITH_KNOTS('',1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);
        ENDSEC; END-ISO-10303-21;`)).entities.get(3)
}

/** Creates a generic clamped polynomial curve with independent mutable coefficients. */
function geometry(degree = 1) {
    return {
        type: 'bspline_curve', degree, domain: [0, 1], knots: [0, 1], multiplicities: [degree + 1, degree + 1],
        knotVector: [...new Array(degree + 1).fill(0), ...new Array(degree + 1).fill(1)],
        controlPoints: Array.from({ length: degree + 1 }, (_, i) => [2 * i / degree, degree === 1 ? 0 : 0.2 * i * (degree - i), 0])
    }
}

/** Runs a private serial transfer over one read-only B-spline definition. */
function withPrivateCurve(curve, operation) {
    const entity = ownerEntity()
    return StepMeshingScope.withPrivateStepMeshingInputs(() =>
        StepGeometryScope.withScope(() => {
            StepGeometryScope.resolveDescriptor('curve', entity, () => curve)
            return operation(entity)
        })
    )
}

test('mutable foreign curve edits and projection points cannot reuse a stale geometry key', () => {
    const curve = geometry()
    const settings = { stepEdgeParameterCache: new Map() }
    const point = [1, 0, 0]
    assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings), 0.5)
    curve.controlPoints[1][0] = 4
    assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings), 0.25)
    point[0] = 2
    assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings), 0.5)
    assert.equal(settings.stepEdgeParameterCache.size, 3)
})

test('a descriptor reused by a new transfer owner gets its current geometry key', () => {
    const curve = geometry()
    const entity = ownerEntity()
    const settings = { stepEdgeParameterCache: new Map() }
    StepGeometryScope.withScope(() => {
        StepGeometryScope.resolveDescriptor('curve', entity, () => curve)
        assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, [1, 0, 0], settings), 0.5)
    })
    curve.controlPoints[1][0] = 4
    StepGeometryScope.withScope(() => {
        StepGeometryScope.resolveDescriptor('curve', entity, () => curve)
        assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, [1, 0, 0], settings), 0.25)
    })
    assert.equal(settings.stepEdgeParameterCache.size, 2)
})

test('owned curve keys retain reference parameters for varied degrees, working scales, precision and points', async () => {
    const referenceBuild = await referencePromise
    for (const degree of [1, 2, 3]) {
        const curve = geometry(degree)
        const settings = { stepEdgeParameterCache: new Map() }
        const entity = ownerEntity()
        StepGeometryScope.withScope(() => {
            StepGeometryScope.resolveDescriptor('curve', entity, () => curve)
            for (const lengthUnitScale of [1, 25.4, 1 / 304.8]) {
                for (const modelPrecision of [1e-7, 3e-6]) {
                    for (const point of [[0.7, 0.03, 0], [1.3, -0.02, 0]]) {
                        const expected = referenceBuild.TraceBSplineCurveProjection({
                            curve: {
                                ...curve,
                                controlPoints: curve.controlPoints.map((pole) => pole.map((v) => v * lengthUnitScale))
                            },
                            point: point.map((v) => v * lengthUnitScale),
                            precision: modelPrecision * lengthUnitScale
                        })
                        assert.equal(expected.success, true)
                        const options = { ...settings, lengthUnitScale, modelPrecision }
                        const first = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, options)
                        assert.equal(first, expected.parameter)
                        assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, options), first)
                    }
                }
            }
            assert.equal(settings.stepEdgeParameterCache.size, 12)
        })
    }
})

test('private STEP vertex parameters respect point edits, independent settings and caller cache entries', async () => {
    const referenceBuild = await referencePromise
    const curve = geometry(3)
    const point = [0.7, 0.03, -0]
    for (const offset of [0, 0.5]) {
        curve.controlPoints[1][1] += offset
        withPrivateCurve(curve, () => {
            for (const x of [0.7, 1.4, 2, 0.7]) {
                point[0] = x
                for (const lengthUnitScale of [1, 25.4]) {
                    const modelPrecision = 1e-6 / lengthUnitScale
                    const reference = referenceBuild.TraceBSplineCurveProjection({
                        curve: { ...curve, controlPoints: curve.controlPoints.map((pole) => pole.map((v) => v * lengthUnitScale)) },
                        point: point.map((v) => v * lengthUnitScale),
                        precision: modelPrecision * lengthUnitScale
                    })
                    assert.equal(reference.success, true)
                    const options = { lengthUnitScale, modelPrecision, stepEdgeParameterCache: new Map() }
                    const other = { ...options, stepEdgeParameterCache: new Map() }
                    assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, options), reference.parameter)
                    assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, [...point], other), reference.parameter)
                    assert.deepEqual([...options.stepEdgeParameterCache], [...other.stepEdgeParameterCache])
                    const [key] = options.stepEdgeParameterCache.keys()
                    options.stepEdgeParameterCache.set(key, -7)
                    assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, options), -7)
                    assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, other), reference.parameter)
                }
            }
        })
    }
})

test('shared repair curves evaluate independently for each working range and length scale', async () => {
    const referenceBuild = await referencePromise
    for (const weights of [null, [1, 0.7, 1.3, 1]]) {
        const curve = { ...geometry(3), weights }
        withPrivateCurve(curve, (entity) => {
            for (const lengthUnitScale of [1, 25.4, 1]) {
                const working = { ...curve, controlPoints: curve.controlPoints.map((pole) => pole.map((v) => v * lengthUnitScale)) }
                for (const [first, last] of [[0, 1], [0, 1], [0.2, 0.75], [0.4, 0.405], [0, 1]]) {
                    const parameters = [first, last, (last + first) / 2]
                    const reference = referenceBuild.TraceBSplineCurveProjection({ curve: working, point: [0, 0, 0], parameters, precision: 1e-7 })
                    assert.equal(reference.success, true)
                    const spans = [0, 1, 2].map((axis) => {
                        const values = reference.evaluations.map((evaluation) => evaluation.d0Point[axis])
                        return Math.max(...values) - Math.min(...values)
                    })
                    const expected = Math.sqrt(spans.reduce((sum, v) => sum + v * v, 0)) / 2 * 1.00001
                    const edge = {
                        curve: entity,
                        transferredParameterRange: [0, 1],
                        workingParameterRange: [first, last],
                        workingParameterScale: lengthUnitScale
                    }
                    const face = { bounds: [{ edges: [edge] }], representationPrecision: 100 / lengthUnitScale }
                    const result = resolveFaceRepairSettings(face, { lengthUnitScale })
                    assert.equal(result.workingRepairPrecision, expected)
                    assert.equal(result.repairPrecision, expected / lengthUnitScale)
                }
            }
        })
    }
})

test('a new geometry owner inside a private meshing operation sees current poles', () => {
    const curve = geometry()
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        for (const end of [2, 4]) {
            curve.controlPoints[1][0] = end
            withPrivateCurve(curve, () => {
                assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, [1, 0, 0]), 1 / end)
            })
        }
    })
})

test('an independent settings map still runs the curve evaluator while diagnostics are active', (context) => {
    const curve = geometry(3)
    const point = [1, 0.3, 0]
    const logger = context.mock.method(console, 'log', () => {})
    const previous = process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
    try {
        delete process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
        withPrivateCurve(curve, () => {
            StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, {})
            process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = '1'
            for (let i = 0; i < 2; i++) {
                logger.mock.resetCalls()
                StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, {})
                assert.ok(logger.mock.calls.some((call) => call.arguments[0] === 'CURVE_CACHE'))
            }
        })
    } finally {
        if (previous === undefined) delete process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
        else process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = previous
    }
})
