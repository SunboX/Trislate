import test from 'node:test'
import assert from 'node:assert/strict'

import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/eligibility.mjs'
import { AnalyticCurveProjection } from '../../../src/mesh/sampler/pcurves/analytic-pcurve-projection.mjs'

const CURVE = Object.freeze({ type: 'bspline_curve', degree: 3 })
const TRIMMED_DOMAIN = [0.25, 1.5]

/**
 * Runs one operation while recording the options handed to the projected-pcurve builder.
 * Curve projection is disabled so every call reaches the generated curve-on-surface projection.
 * @param {() => void} run Operation under observation.
 * @returns {{options: object, ownerProjection: boolean}[]} Recorded builder calls in call order.
 */
function captureProjectionOptions(run) {
    const originalBuildEvaluation = ProjectedCurveOnSurface.buildEvaluation
    const originalProjectionBuild = AnalyticCurveProjection.build
    const calls = []
    ProjectedCurveOnSurface.buildEvaluation = (curve, surface, options, ownerProjection) => {
        calls.push({ options, ownerProjection })
        return { pcurve: { type: 'bspline_curve', degree: 3 } }
    }
    AnalyticCurveProjection.build = () => null
    try {
        run()
    } finally {
        ProjectedCurveOnSurface.buildEvaluation = originalBuildEvaluation
        AnalyticCurveProjection.build = originalProjectionBuild
    }
    return calls
}

/**
 * Builds a B-spline edge whose transferred range supplies the trimmed domain.
 * @param {boolean} reversed Whether the curve runs against the edge orientation.
 * @returns {object} Frozen edge descriptor.
 */
function buildEdge(reversed) {
    return Object.freeze({
        id: 7,
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        curve: CURVE,
        startVertexId: 11,
        endVertexId: 12,
        vertexTolerances: [2e-4, 3e-6],
        transferredVertexTolerances: [1e-5, 4e-5],
        transferredParameterRange: TRIMMED_DOMAIN.slice(),
        ...(reversed ? { curveMatchesEdgeOrientation: false } : {})
    })
}

/**
 * Reference: the successive copies made for one owner projection, ending with the options
 * record that the public evaluator receives.
 * @param {object} edge Edge descriptor.
 * @param {object} settings Owner meshing settings.
 * @param {object|null} projection Endpoint cache of the working wire, or null without one.
 * @param {boolean} forceProjected Whether the linear-extrusion branch forces a projected curve.
 * @returns {object} Options before the topology-repair projection precision is applied.
 */
function referenceEvaluationOptions(edge, settings, projection, forceProjected) {
    const scale = Number(settings.lengthUnitScale) || 1
    const vertexIds =
        edge.curveMatchesEdgeOrientation === false ? [edge.endVertexId, edge.startVertexId] : [edge.startVertexId, edge.endVertexId]
    let copy = {
        ...settings,
        computedProjectionEndpointTolerances: vertexIds.map((id, endpoint) => {
            const sourceEndpoint = edge.curveMatchesEdgeOrientation === false ? 1 - endpoint : endpoint
            return Math.max(
                1e-7,
                Math.max(
                    settings.vertexToleranceById?.get(id) ?? 0,
                    edge.vertexTolerances?.[sourceEndpoint] ?? 0,
                    edge.transferredVertexTolerances?.[sourceEndpoint] ?? 0
                ) * scale
            )
        })
    }
    if (projection) {
        copy = { ...copy, ...projection }
    }
    return forceProjected
        ? { ...copy, forceProjectedCurveOnSurface: true, trimmedDomain: TRIMMED_DOMAIN.slice() }
        : { ...copy, trimmedDomain: TRIMMED_DOMAIN.slice() }
}

const VERTEX_TOLERANCES = new Map([
    [11, 5e-5],
    [12, 9e-3]
])
const SETTINGS_VARIANTS = {
    'precision already current': { linearDeflection: 0.1, modelPrecision: 1e-7, lengthUnitScale: 1 },
    'topology-repair precision appended': {
        linearDeflection: 0.1,
        repairPrecision: 0.01,
        lengthUnitScale: 25.4,
        vertexToleranceById: VERTEX_TOLERANCES
    },
    'precision keys keep their positions': {
        modelPrecision: 1e-6,
        workingModelPrecision: 123,
        linearDeflection: 0.1,
        repairPrecision: 0.002,
        workingRepairPrecision: 0.0508,
        lengthUnitScale: 25.4,
        angularDeflection: 0.5
    },
    'model precision replaced without working precision': { modelPrecision: 0, linearDeflection: 0.1, angularDeflection: 0.5 },
    'existing derived keys': {
        trimmedDomain: [9, 10],
        computedProjectionEndpointTolerances: [1, 2],
        endpointProjectionSeeds: 'stale',
        repairPrecision: 1e-3,
        modelPrecision: 1e-3,
        lengthUnitScale: 0.001
    },
    'empty settings': {}
}
const PROJECTION = Object.freeze({
    endpointProjectionSeeds: Object.freeze([Object.freeze([0.5, 0.25]), null]),
    endpointProjectionCache: Object.freeze([]),
    reverseProjectionWalk: true
})

for (const [surfaceType, forceProjected, ownerProjection] of [
    ['cylinder', false, true],
    ['linear_extrusion', true, false]
]) {
    for (const [name, variant] of Object.entries(SETTINGS_VARIANTS)) {
        for (const reversed of [false, true]) {
            for (const withProjection of [false, true]) {
                test(`${surfaceType}: ${name}, reversed ${reversed}, projection ${withProjection}`, () => {
                    const surface = Object.freeze({ type: surfaceType })
                    const edge = buildEdge(reversed)
                    // A frozen record throws on any write, so the owner's settings are proven untouched.
                    const settings = Object.freeze({ ...variant })
                    let projectionReads = 0
                    const resolveProjection = withProjection
                        ? () => {
                              projectionReads += 1
                              return PROJECTION
                          }
                        : undefined

                    const reference = referenceEvaluationOptions(edge, settings, withProjection ? PROJECTION : null, forceProjected)
                    const [expected] = captureProjectionOptions(() => {
                        PcurveEvaluation.resolveBsplineEvaluation(CURVE, surface, reference, ownerProjection)
                    })
                    const calls = captureProjectionOptions(() => {
                        PcurveEvaluation.resolveOwnerEvaluation(edge, CURVE, surface, settings, resolveProjection)
                        PcurveEvaluation.resolveOwnerEvaluation(edge, CURVE, surface, settings, resolveProjection)
                    })

                    assert.equal(calls.length, 2)
                    assert.equal(projectionReads, withProjection ? 2 : 0)
                    for (const actual of calls) {
                        assert.equal(actual.ownerProjection, expected.ownerProjection)
                        assert.deepEqual(Object.keys(actual.options), Object.keys(expected.options))
                        assert.deepStrictEqual(actual.options, expected.options)
                        assert.notEqual(actual.options, settings)
                    }
                    // Each owner operation writes into its own record.
                    assert.notEqual(calls[0].options, calls[1].options)
                    assert.deepStrictEqual(settings, variant)
                    assert.deepEqual(Object.keys(settings), Object.keys(variant))
                })
            }
        }
    }
}

test('the public evaluator still copies shared options', () => {
    const surface = Object.freeze({ type: 'cylinder' })
    const options = Object.freeze({ repairPrecision: 0.01, lengthUnitScale: 25.4, trimmedDomain: TRIMMED_DOMAIN })
    const [call] = captureProjectionOptions(() => {
        PcurveEvaluation.resolveBsplineEvaluation(CURVE, surface, options, false)
    })
    assert.notEqual(call.options, options)
    assert.deepEqual(Object.keys(call.options), [
        'repairPrecision',
        'lengthUnitScale',
        'trimmedDomain',
        'modelPrecision',
        'workingModelPrecision'
    ])
    assert.equal(call.options.modelPrecision, 0.01)
    assert.equal(call.options.workingModelPrecision, Number((0.01 * 25.4).toPrecision(6)))
    assert.deepEqual(Object.keys(options), ['repairPrecision', 'lengthUnitScale', 'trimmedDomain'])
})
