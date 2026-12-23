import { CircularCurveParameters } from '../../../src/brep/curves/curve-projection.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linker.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { AnalyticPcurveProjection } from '../../../src/mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../../src/mesh/sampler/periodic/wire-domain.mjs'
import { resolveProjectedAnalyticBoundaryIsoEndpoints } from '../../../src/mesh/sampler/sampling/edge-sample-parameters.mjs'
import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import {
    unwrapProjectedPeriodicAnalyticPcurveUvs,
    normalizeClosedProjectionWalk
} from '../../../src/mesh/sampler/bspline/projected-pcurves/extrusion-projection.mjs'

/**
 * Stores one raw projected walk on a U-closed support whose midpoints project onto the shorter branch.
 *
 * @param {{uDomain: number[], vDomain: number[], uPeriodic: boolean, vPeriodic: boolean}} surface Support parameter domain.
 * @param {{parameter: number, uv: number[]}[]} rawSamples Raw samples at consecutive integer parameters.
 * @returns {{parameter: number, uv: number[]}[]} Stored interpolation samples.
 */
function storeClosedWalk(surface, rawSamples) {
    const [lower, upper] = surface.uDomain
    const period = upper - lower
    return normalizeClosedProjectionWalk(surface, rawSamples, {
        closedAxes: [true, false],
        evaluatePoint: (parameter) => parameter,
        projectPoint(parameter) {
            const first = rawSamples[Math.floor(parameter)].uv
            const next = rawSamples[Math.ceil(parameter)].uv
            const step = next[0] - first[0]
            const u = first[0] + 0.5 * (step - period * Math.round(step / period))
            return [u < lower ? u + period : u, 0.5 * (first[1] + next[1])]
        }
    })
}

test('closed analytic edge ranges replay reference periodic parameter adjustment at the seam', () => {
    const seamPoint = [1, -1e-16, 0]
    const edge = {
        start: seamPoint,
        end: seamPoint,
        curveMatchesEdgeOrientation: true
    }
    const curve = {
        type: 'circle',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius: 1
    }

    assert.deepEqual(resolvePeriodicAnalyticEdgeDomain(edge, curve, { lengthUnitScale: 1 }), [0, Math.PI * 2])
})

test('circular edge extrema use a radius-scaled tolerance in working units', () => {
    const angle = 8e-7
    const radius = 0.04
    const curve = {
        type: 'circle',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius
    }
    const edge = {
        start: [radius * Math.cos(angle), radius * Math.sin(angle), 0],
        end: [0, radius, 0],
        curveMatchesEdgeOrientation: true
    }

    // For circular projections, the angular tolerance is the linear tolerance divided by the transferred radius.
    assert.deepEqual(resolvePeriodicAnalyticEdgeDomain(edge, curve, { lengthUnitScale: 1 }), [0, Math.PI / 2])
    const enlargedRange = resolvePeriodicAnalyticEdgeDomain(edge, curve, { lengthUnitScale: 100 })
    assert.ok(Math.abs(enlargedRange[0] - angle) <= 1e-20)
    assert.equal(enlargedRange[1], Math.PI / 2)
})

test('private periodic edge intervals follow the physical vertices, working units and transfer precision', (context) => {
    const radius = 0.04
    const angle = 8e-7
    const curve = { type: 'circle', origin: [0, 0, 0], radius, xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    const start = [radius * Math.cos(angle), radius * Math.sin(angle), 0]
    const end = [0, radius, 0]
    const edge = { start, end, curveMatchesEdgeOrientation: true }
    const settings = { lengthUnitScale: 1 }
    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    const project = context.mock.method(CircularCurveParameters, 'projectTransferParameter')

    StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => {
        StepGeometryScope.resolveDescriptor('curve', entity, () => curve)
        const first = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        assert.deepEqual(first, [0, Math.PI / 2])
        first[0] = 9
        const reversed = { start: end.slice(), end: start.slice(), curveMatchesEdgeOrientation: false }
        assert.deepEqual(resolvePeriodicAnalyticEdgeDomain(reversed, curve, settings), [0, Math.PI / 2])
        assert.equal(project.mock.callCount(), 2)

        const precise = resolvePeriodicAnalyticEdgeDomain(edge, curve, { lengthUnitScale: 1, modelPrecision: 1e-12 })
        assert.ok(Math.abs(precise[0] - angle) < 1e-20)
        assert.deepEqual(resolvePeriodicAnalyticEdgeDomain({ ...edge, transferredParameterRange: [-1, 1] }, curve, settings), [-1, 1])
        assert.equal(resolvePeriodicAnalyticEdgeDomain({ ...edge, end: new Float64Array(end) }, curve, settings), null)
        assert.ok(Math.abs(resolvePeriodicAnalyticEdgeDomain(edge, curve, { lengthUnitScale: 100 })[0] - angle) < 1e-20)

        start.splice(0, 3, -radius, 0, 0)
        assert.deepEqual(resolvePeriodicAnalyticEdgeDomain(edge, curve, settings), [Math.PI, 2.5 * Math.PI])
        assert.deepEqual(resolvePeriodicAnalyticEdgeDomain({ ...edge, curveMatchesEdgeOrientation: false }, curve, settings), [Math.PI / 2, Math.PI])
    }))
})

test('projected analytic pcurves follow the reference reversed wire-healing walk', () => {
    assert.deepEqual(
        Array.from({ length: 5 }, (_, walkIndex) => AnalyticPcurveProjection.resolveWalkSampleIndex(walkIndex, 5, true)),
        [4, 3, 2, 1, 0]
    )
    assert.deepEqual(
        Array.from({ length: 5 }, (_, walkIndex) => AnalyticPcurveProjection.resolveWalkSampleIndex(walkIndex, 5, false)),
        [0, 1, 2, 3, 4]
    )
})

test('projected analytic pcurves multiply one reference interval step for interior source parameters', () => {
    const domain = [0, 6.283185307179586]
    const sampleCount = 23
    const parameterStep = (domain[1] - domain[0]) / (sampleCount - 1)

    assert.equal(AnalyticPcurveProjection.resolveSampleParameter(domain, 5, sampleCount, parameterStep), 1.4279966607226333)
    assert.equal(AnalyticPcurveProjection.resolveSampleParameter(domain, 9, sampleCount, parameterStep), 2.5703939893007397)
    assert.equal(AnalyticPcurveProjection.resolveSampleParameter(domain, 0, sampleCount, parameterStep), domain[0])
    assert.equal(AnalyticPcurveProjection.resolveSampleParameter(domain, sampleCount - 1, sampleCount, parameterStep), domain[1])
})

test('projected analytic pcurves keep raw seam roots for continuation before reference storage unwrapping', () => {
    const surface = {
        uDomain: [0, Math.PI * 2],
        vDomain: [0, 1],
        uPeriodic: true,
        vPeriodic: false
    }
    const rawSamples = [
        { parameter: 0, uv: [0, 1.0000000000000002] },
        { parameter: 1, uv: [5.99751625576252, 1.0000000000000004] },
        { parameter: 2, uv: [5.712072233470625, 1] },
        { parameter: 3, uv: [0, 1.0000000000000002] }
    ]

    assert.deepEqual(AnalyticPcurveProjection.resolveContinuationSeed(null, rawSamples[0].uv), rawSamples[0].uv)
    assert.deepEqual(AnalyticPcurveProjection.resolveContinuationSeed(rawSamples[0].uv, rawSamples[1].uv), [
        11.99503251152504,
        1.0000000000000007
    ])

    assert.deepEqual(
        storeClosedWalk(surface, rawSamples).map((sample) => sample.uv),
        [
            [Math.PI * 2, 1.0000000000000002],
            [5.99751625576252, 1.0000000000000004],
            [5.712072233470625, 1],
            [Math.PI * 2, 1.0000000000000002]
        ]
    )
})

test('projected analytic pcurves retain exact reference boundary-iso endpoint parameters', () => {
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uPeriodic: false,
        vPeriodic: false,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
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

    assert.deepEqual(resolveProjectedAnalyticBoundaryIsoEndpoints(surface, [[0, 1, 0], [1, 1, 0]], 1e-7), [
        [0, 1],
        [1, 1]
    ])
})

test('projected analytic pcurves wrap parameters consistently at the closing seam', () => {
    const upper = 6.2831853071796004
    const surface = {
        uDomain: [0, upper],
        vDomain: [0, 1],
        uPeriodic: true,
        vPeriodic: false
    }
    const rawSamples = [0, 5.9975162557625197, 4.5, 3, 1.5, 0.28566905141706922, upper].map((u, parameter) => ({
        parameter,
        uv: [u, 1]
    }))

    assert.deepEqual(
        storeClosedWalk(surface, rawSamples).map((sample) => sample.uv[0]),
        [upper, 5.99751625576252, 4.5, 3, 1.5, 0.2856690514170692, 1.7763568394002505e-15]
    )
})

test('projected periodic analytic pcurves preserve the directed full-period branch through a pole', () => {
    const samples = [
        { uv: [Math.PI * 2, 0.67] },
        { uv: [6.1, 0.8] },
        { uv: [5, 1] },
        { uv: [4, 1.1] },
        { uv: [3, 1.2] },
        { uv: [2, 1.25] },
        { uv: [1.67, 1.26] },
        { uv: [Math.PI / 2, 1.27] },
        { uv: [1.47, 1.26] },
        { uv: [0.1, 0.8] },
        { uv: [Math.PI * 2, 0.67] }
    ]

    const unwrapped = unwrapProjectedPeriodicAnalyticPcurveUvs(samples, [true, false])

    assert.deepStrictEqual(
        unwrapped.map((uv) => uv[0]),
        [Math.PI * 2, 6.1, 5, 4, 3, 2, 1.67, Math.PI / 2, 1.47, 0.1, 0]
    )
    assert.ok(unwrapped.every((uv, index) => index === 0 || uv[0] <= unwrapped[index - 1][0]))
})

test('orthogonal analytic linear extrusions project across the periodic basis seam from a local seed', () => {
    const parameter = 5.8
    const surface = {
        type: 'linear_extrusion',
        basisCurve: {
            type: 'ellipse',
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            majorRadius: 2,
            minorRadius: 1,
            domain: [0, Math.PI * 2]
        },
        extrusionVector: [0, 0, 1]
    }
    const point = [2 * Math.cos(parameter), Math.sin(parameter), 3]

    const uv = BsplineSurfaceProjection.projectPointToLinearExtrusion(surface, point, 0)

    const continuedParameter = parameter - Math.PI * 2
    assert.ok(Math.abs(uv[0] - continuedParameter) <= 1e-12, `expected U=${continuedParameter}, got ${uv[0]}`)
    assert.ok(Math.abs(uv[1] - 3) <= 1e-12, `expected V=3, got ${uv[1]}`)
})

test('orthogonal ellipse extrusions use the closest ellipse parameter for off-surface points', () => {
    const surface = {
        type: 'linear_extrusion',
        basisCurve: {
            type: 'ellipse',
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            majorRadius: 2,
            minorRadius: 1,
            domain: [0, Math.PI * 2]
        },
        extrusionVector: [0, 0, 1]
    }
    const point = [1.7, 0.65, 3]

    const uv = BsplineSurfaceProjection.projectPointToLinearExtrusion(surface, point)
    const ellipsePoint = [2 * Math.cos(uv[0]), Math.sin(uv[0])]
    const ellipseTangent = [-2 * Math.sin(uv[0]), Math.cos(uv[0])]
    const residual = [ellipsePoint[0] - point[0], ellipsePoint[1] - point[1]]
    const tangentResidual = residual[0] * ellipseTangent[0] + residual[1] * ellipseTangent[1]

    assert.ok(Math.abs(tangentResidual) <= 1e-12, `expected closest-point orthogonality, got ${tangentResidual}`)
})

test('closed analytic linear extrusions use the reference dense single-pcurve interpolation contract', () => {
    const controlPointCount = 34
    const degree = 3
    const internalKnotCount = controlPointCount - degree - 1
    const knotVector = [0, 0, 0, 0]
    for (let knotIndex = 1; knotIndex <= internalKnotCount; knotIndex += 1) {
        knotVector.push(knotIndex / (internalKnotCount + 1))
    }
    knotVector.push(1, 1, 1, 1)

    const curve = {
        type: 'bspline_curve',
        degree,
        controlPoints: Array.from({ length: controlPointCount }, (_, pointIndex) => {
            const parameter = (Math.PI * 2 * pointIndex) / (controlPointCount - 1)
            return [2 * Math.cos(parameter), Math.sin(parameter), 0.5 * Math.sin(parameter * 2)]
        }),
        knotVector,
        weights: null,
        domain: [0, 1]
    }
    const surface = {
        type: 'linear_extrusion',
        basisCurve: {
            type: 'ellipse',
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            majorRadius: 2,
            minorRadius: 1,
            domain: [0, Math.PI * 2]
        },
        extrusionVector: [0, 0, 1]
    }

    const evaluation = ProjectedCurveOnSurface.buildEvaluation(curve, surface)

    assert.equal(evaluation?.pcurve?.type, 'bspline_curve')
    assert.equal(evaluation.pcurve.degree, 3)
    assert.equal(evaluation.pcurve.controlPoints.length, 135)
    assert.ok(Math.abs(evaluation.evaluateUv(0)[0]) <= 1e-12)
    assert.ok(Math.abs(evaluation.evaluateUv(1)[0] - Math.PI * 2) <= 1e-12)
})
