import assert from 'node:assert/strict'
import test from 'node:test'

import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/eligibility.mjs'
import { AnalyticCurveProjection } from '../../../src/mesh/sampler/pcurves/analytic-pcurve-projection.mjs'
import { RetainedOwnerPcurve } from '../../../src/brep/pcurves/retained-owner-pcurve.mjs'
import { CylinderStoredPcurve } from '../../../src/mesh/sampler/cylinder/stored-pcurve.mjs'

const CURVE = Object.freeze({ type: 'bspline_curve', degree: 3 })
const TRIMMED_DOMAIN = [0.25, 1.5]
const RETAINED = Object.freeze({ type: 'line', origin: [0, 0], direction: [1, 0] })

/**
 * Runs one owner evaluation while recording every settings record its collaborators receive.
 * The retained owner pcurve reads only three scalar fields, so only those are recorded for it.
 * @param {() => unknown} run Owner evaluation under observation.
 * @param {{retained?: boolean}} [behavior={}] Whether the retained owner pcurve resolves.
 * @returns {{result: unknown, calls: {name: string, keys?: string[], value: unknown}[]}} Result and calls in order.
 */
function observe(run, behavior = {}) {
    const originals = {
        buildEvaluation: ProjectedCurveOnSurface.buildEvaluation,
        buildEvaluationFromPcurve: ProjectedCurveOnSurface.buildEvaluationFromPcurve,
        curveProjection: AnalyticCurveProjection.build,
        retained: RetainedOwnerPcurve.resolveOwnerPcurve,
        composed: CylinderStoredPcurve.resolveComposedPcurveEvaluation
    }
    const calls = []
    const record = (name, settings) => calls.push({ name, keys: Object.keys(settings), value: settings })
    ProjectedCurveOnSurface.buildEvaluation = (curve, surface, options, ownerProjection) => {
        record('buildEvaluation:' + ownerProjection, options)
        return { pcurve: { type: 'bspline_curve', degree: 3 } }
    }
    ProjectedCurveOnSurface.buildEvaluationFromPcurve = (pcurve, surface) => ({ pcurve, surface })
    AnalyticCurveProjection.build = (curve, surface, domain, settings) => {
        record('curveProjection', settings)
        calls.push({ name: 'curveProjectionDomain', value: domain })
        return null
    }
    RetainedOwnerPcurve.resolveOwnerPcurve = (edge, settings) => {
        calls.push({
            name: 'retained',
            value: [settings?.transferredPcurveContextInvalidated, settings?.lengthUnitScale, settings?.workingLengthScale]
        })
        return behavior.retained ? RETAINED : null
    }
    CylinderStoredPcurve.resolveComposedPcurveEvaluation = (edge, surface, settings, domain) => {
        record('composed', settings)
        calls.push({ name: 'composedDomain', value: domain })
        return null
    }
    try {
        return { result: run(), calls }
    } finally {
        ProjectedCurveOnSurface.buildEvaluation = originals.buildEvaluation
        ProjectedCurveOnSurface.buildEvaluationFromPcurve = originals.buildEvaluationFromPcurve
        AnalyticCurveProjection.build = originals.curveProjection
        RetainedOwnerPcurve.resolveOwnerPcurve = originals.retained
        CylinderStoredPcurve.resolveComposedPcurveEvaluation = originals.composed
    }
}

/**
 * Builds a B-spline edge whose transferred range supplies the trimmed domain.
 * @param {{reversed?: boolean, composed?: boolean, storedPcurve?: boolean}} variant Orientation, composed-cylinder flag and
 * whether the edge carries a supplied PCURVE entity that the stored-pcurve replay rejects.
 * @returns {object} Frozen edge descriptor.
 */
function buildEdge(variant) {
    return Object.freeze({
        id: 7,
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        curve: CURVE,
        startVertexId: 11,
        endVertexId: 12,
        vertexTolerances: [2e-4, 3e-6],
        transferredVertexTolerances: [1e-5, 4e-5],
        transferredParameterRange: TRIMMED_DOMAIN.slice(),
        ...(variant.reversed ? { curveMatchesEdgeOrientation: false } : {}),
        ...(variant.composed ? { composedCylinderPcurve: true } : {}),
        ...(variant.storedPcurve ? { pcurve: Object.freeze({ curve: Object.freeze({ name: 'POLYLINE', linkedArgs: [] }) }) } : {})
    })
}

const SETTINGS_VARIANTS = {
    plain: { linearDeflection: 0.1, modelPrecision: 1e-7, lengthUnitScale: 1 },
    'scaled with vertex tolerances': {
        linearDeflection: 0.1,
        repairPrecision: 0.01,
        lengthUnitScale: 25.4,
        workingLengthScale: 25.4,
        vertexToleranceById: new Map([
            [11, 5e-5],
            [12, 9e-3]
        ])
    },
    'projection keys already present keep their positions': {
        trimmedDomain: [9, 10],
        endpointProjectionSeeds: 'stale',
        computedProjectionEndpointTolerances: [1, 2],
        debugEdgeId: -1,
        repairPrecision: 1e-3,
        modelPrecision: 1e-3,
        lengthUnitScale: 0.001
    },
    'invalidated retained context': { transferredPcurveContextInvalidated: true, lengthUnitScale: -0 },
    empty: {}
}
const FIELD_VARIANTS = {
    'all walk fields': {
        debugEdgeId: 7,
        trimmedDomain: [0.25, 1.5],
        reverseProjectionWalk: true,
        endpointProjectionSeeds: Object.freeze([Object.freeze([0.5, -0]), null]),
        endpointProjectionCache: Object.freeze([])
    },
    'undefined and special values': {
        debugEdgeId: null,
        trimmedDomain: null,
        reverseProjectionWalk: false,
        endpointProjectionSeeds: undefined,
        endpointProjectionCache: Number.NaN
    },
    'debug id only': { debugEdgeId: -0 }
}
const RESOLVED_PROJECTION = Object.freeze({ endpointProjectionCache: Object.freeze(['wire']), reverseProjectionWalk: false })

for (const surfaceType of ['cylinder', 'linear_extrusion', 'cone', 'bspline_surface']) {
    for (const [settingsName, variant] of Object.entries(SETTINGS_VARIANTS)) {
        for (const [fieldsName, fields] of Object.entries(FIELD_VARIANTS)) {
            for (const edgeVariant of [{}, { reversed: true }, { composed: true }]) {
                for (const withProjection of [false, true]) {
                    // On a B-spline support the stand-in projection cannot continue past the owner pcurve,
                    // so these cases stop at a retained pcurve after the endpoint-tolerance copy.
                    for (const retained of surfaceType === 'bspline_surface' ? [true] : [false, true]) {
                        const name = `${surfaceType}: ${settingsName}, ${fieldsName}, edge ${JSON.stringify(edgeVariant)}, projection ${withProjection}, retained ${retained}`
                        test(name, () => {
                            const surface = Object.freeze({ type: surfaceType })
                            const edge = buildEdge({ ...edgeVariant, storedPcurve: surfaceType === 'bspline_surface' })
                            const settings = Object.freeze({ ...variant })
                            const frozenFields = Object.freeze({ ...fields })
                            const resolveProjection = withProjection ? () => RESOLVED_PROJECTION : undefined
                            // Former call: the caller copied the fields into a full settings record.
                            const expected = observe(
                                () =>
                                    PcurveEvaluation.resolveOwnerEvaluation(
                                        edge,
                                        CURVE,
                                        surface,
                                        { ...settings, ...frozenFields },
                                        resolveProjection
                                    ),
                                { retained }
                            )
                            const actual = observe(
                                () =>
                                    PcurveEvaluation.resolveOwnerEvaluation(
                                        edge,
                                        CURVE,
                                        surface,
                                        settings,
                                        resolveProjection,
                                        frozenFields
                                    ),
                                { retained }
                            )
                            assert.deepStrictEqual(actual.result, expected.result)
                            assert.equal(actual.calls.length, expected.calls.length)
                            for (let index = 0; index < expected.calls.length; index += 1) {
                                assert.equal(actual.calls[index].name, expected.calls[index].name)
                                assert.deepEqual(actual.calls[index].keys, expected.calls[index].keys)
                                assert.deepStrictEqual(actual.calls[index].value, expected.calls[index].value)
                                if (actual.calls[index].keys) {
                                    // Every settings record handed on is a new copy; the caller's records stay untouched.
                                    assert.notEqual(actual.calls[index].value, settings)
                                    assert.notEqual(actual.calls[index].value, frozenFields)
                                }
                            }
                            assert.deepStrictEqual(settings, variant)
                        })
                    }
                }
            }
        }
    }
}

test('without projection fields the owner evaluation keeps its former records', () => {
    const surface = Object.freeze({ type: 'cone' })
    const edge = buildEdge({})
    const settings = Object.freeze({ lengthUnitScale: 2, vertexToleranceById: new Map([[11, 0.5]]) })
    const first = observe(() => PcurveEvaluation.resolveOwnerEvaluation(edge, CURVE, surface, settings))
    const second = observe(() => PcurveEvaluation.resolveOwnerEvaluation(edge, CURVE, surface, settings, undefined, null))
    assert.deepStrictEqual(second, first)
    const curveProjection = first.calls.find((call) => call.name === 'curveProjection')
    assert.deepEqual(curveProjection.keys, ['lengthUnitScale', 'vertexToleranceById', 'computedProjectionEndpointTolerances'])
    assert.deepEqual(curveProjection.value.computedProjectionEndpointTolerances, [1, Math.max(1e-7, 4e-5 * 2)])
})
