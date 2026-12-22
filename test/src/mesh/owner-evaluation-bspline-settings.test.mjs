import test from 'node:test'
import assert from 'node:assert/strict'

import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/eligibility.mjs'
import { AnalyticCurveProjection } from '../../../src/mesh/sampler/pcurves/analytic-pcurve-projection.mjs'
import { RetainedOwnerPcurve } from '../../../src/brep/pcurves/retained-owner-pcurve.mjs'

const CURVE = Object.freeze({ type: 'bspline_curve', degree: 3 })
const SURFACE = Object.freeze({ type: 'bspline_surface' })
const TRIMMED_DOMAIN = [0.25, 1.5]
const PROJECTION = Object.freeze({
    endpointProjectionSeeds: Object.freeze([Object.freeze([0.5, -0]), null]),
    endpointProjectionCache: Object.freeze([]),
    reverseProjectionWalk: true
})

/**
 * Runs one operation with the projection builder, curve projection, the endpoint-line gate and the
 * retained owner pcurve replaced by recorders, so each call reaches the generated projection.
 * @param {() => void} run Operation under observation.
 * @returns {{projections: {options: object, ownerProjection: boolean}[], retained: object[]}} Recorded calls.
 */
function capture(run) {
    const saved = {
        buildEvaluation: ProjectedCurveOnSurface.buildEvaluation,
        shouldUseEvaluation: ProjectedCurveOnSurface.shouldUseEvaluation,
        curveProjection: AnalyticCurveProjection.build,
        endpointLine: PcurveEvaluation.shouldUseEndpointLinePcurve,
        retained: RetainedOwnerPcurve.resolveOwnerPcurve
    }
    const projections = []
    const retained = []
    ProjectedCurveOnSurface.buildEvaluation = (curve, surface, options, ownerProjection) => {
        projections.push({ options, ownerProjection })
        return { pcurve: { type: 'bspline_curve', degree: 3 } }
    }
    ProjectedCurveOnSurface.shouldUseEvaluation = () => true
    AnalyticCurveProjection.build = () => null
    PcurveEvaluation.shouldUseEndpointLinePcurve = () => false
    RetainedOwnerPcurve.resolveOwnerPcurve = (edge, settings) => {
        // The retained owner pcurve reads exactly these three settings.
        retained.push({
            transferredPcurveContextInvalidated: settings?.transferredPcurveContextInvalidated,
            lengthUnitScale: settings?.lengthUnitScale,
            workingLengthScale: settings?.workingLengthScale
        })
        return null
    }
    try {
        run()
    } finally {
        ProjectedCurveOnSurface.buildEvaluation = saved.buildEvaluation
        ProjectedCurveOnSurface.shouldUseEvaluation = saved.shouldUseEvaluation
        AnalyticCurveProjection.build = saved.curveProjection
        PcurveEvaluation.shouldUseEndpointLinePcurve = saved.endpointLine
        RetainedOwnerPcurve.resolveOwnerPcurve = saved.retained
    }
    return { projections, retained }
}

/**
 * Builds a B-spline edge whose transferred range supplies the trimmed domain.
 * @param {boolean} reversed Whether the curve runs against the edge orientation.
 * @param {object|undefined} pcurve Supplied PCURVE record, or undefined without one.
 * @returns {object} Frozen edge descriptor.
 */
function buildEdge(reversed, pcurve) {
    return Object.freeze({
        id: 7,
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        curve: CURVE,
        startVertexId: 11,
        endVertexId: 12,
        vertexTolerances: [2e-4, -0],
        transferredVertexTolerances: [1e-5, 4e-5],
        transferredParameterRange: TRIMMED_DOMAIN.slice(),
        ...(reversed ? { curveMatchesEdgeOrientation: false } : {}),
        ...(pcurve ? { pcurve } : {})
    })
}

/**
 * Reference: the copies the owner evaluation made before the tolerance copy was deferred,
 * namely the tolerance copy, the endpoint-cache copy and the trimmed-domain copy.
 * @param {object} edge Edge descriptor.
 * @param {object} settings Owner meshing settings.
 * @param {object|null} projection Endpoint cache of the working wire, or null.
 * @returns {object} Options before the topology-repair projection precision is applied.
 */
function referenceOptions(edge, settings, projection) {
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
    return { ...copy, trimmedDomain: TRIMMED_DOMAIN.slice() }
}

const SETTINGS_VARIANTS = {
    'unit scale': { linearDeflection: 0.1, modelPrecision: 1e-7, lengthUnitScale: 1 },
    'inch transfer with vertex tolerances': {
        linearDeflection: 0.1,
        repairPrecision: 0.01,
        lengthUnitScale: 25.4,
        vertexToleranceById: new Map([
            [11, 5e-5],
            [12, 9e-3]
        ])
    },
    'existing derived keys and retained-owner flags': {
        trimmedDomain: [9, 10],
        computedProjectionEndpointTolerances: [1, 2],
        endpointProjectionSeeds: 'stale',
        transferredPcurveContextInvalidated: true,
        workingLengthScale: 0.001,
        modelPrecision: 1e-3
    },
    'empty settings': {}
}

for (const [name, variant] of Object.entries(SETTINGS_VARIANTS)) {
    for (const reversed of [false, true]) {
        for (const withProjection of [false, true]) {
            test(`B-spline owner evaluation without a supplied PCURVE: ${name}, reversed ${reversed}, projection ${withProjection}`, () => {
                const settings = Object.freeze({ ...variant })
                let projectionReads = 0
                const resolveProjection = withProjection
                    ? () => {
                          projectionReads += 1
                          return PROJECTION
                      }
                    : undefined
                const reference = referenceOptions(buildEdge(reversed), settings, withProjection ? PROJECTION : null)
                const { projections: expected } = capture(() => {
                    PcurveEvaluation.resolveBsplineEvaluation(CURVE, SURFACE, reference, true)
                })
                // The deferred path (no PCURVE) and the stored-PCURVE path that still copies first
                // must hand the same options to the projection and the same flags to the retained pcurve.
                for (const pcurve of [undefined, null, { curve: null }, { curve: { name: 'UNSUPPORTED_CURVE', linkedArgs: [] } }]) {
                    const edge = buildEdge(reversed, pcurve)
                    const { projections, retained } = capture(() => {
                        PcurveEvaluation.resolveOwnerEvaluation(edge, CURVE, SURFACE, settings, resolveProjection)
                    })
                    assert.equal(projections.length, 1)
                    assert.equal(projections[0].ownerProjection, expected[0].ownerProjection)
                    assert.deepEqual(Object.keys(projections[0].options), Object.keys(expected[0].options))
                    assert.deepStrictEqual(projections[0].options, expected[0].options)
                    assert.notEqual(projections[0].options, settings)
                    assert.deepStrictEqual(retained, [
                        {
                            transferredPcurveContextInvalidated: settings.transferredPcurveContextInvalidated,
                            lengthUnitScale: settings.lengthUnitScale,
                            workingLengthScale: settings.workingLengthScale
                        }
                    ])
                }
                assert.equal(projectionReads, withProjection ? 4 : 0)
                assert.deepStrictEqual(settings, variant)
            })
        }
    }
}
