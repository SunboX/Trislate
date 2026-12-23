import { TorusBsplineOwners } from '../../../src/mesh/sampler/torus/trimmed-faces/periodic-latitude-band.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const load = createRequire(import.meta.url)
const silent = { print() {}, printErr() {} }
const reference = load(path.resolve(REFERENCE_MODULE))({ ...silent })
const diagnostic = load(REFERENCE_DIAGNOSTIC_MODULE)({ ...silent })

/** Runs ordinary jobs in reverse order, with structured-cloned topology, incidence and mesh results. */
function clonedRunner(observe) {
    return {
        parallelMesh: {
            /** Captures a complete physical face before running its unmodified mesh task. */
            async runMeshJobs(jobs, run) {
                return Promise.all(jobs.toReversed().map(async (source) => {
                    const job = structuredClone(source)
                    observe?.(job.options.meshingSettings)
                    return structuredClone(await run(job))
                }))
            }
        }
    }
}

/** Compares the first reference recursion for the interval, including near-threshold accepted and rejected midpoints. */
function checkAttempt(attempt, owner, settings, evaluation) {
    const pair = [attempt.firstParameter, attempt.lastParameter]
    const events = []
    const parameters = TorusBsplineOwners.splitBsplineOwnerParameters(pair, AnalyticGeometry.describeCurve(owner.edge.curve), owner.surface, settings, evaluation, 2, (e) => {
        if (e.firstParameter === pair[0] && e.lastParameter === pair[1]) events.push(e)
    })
    const ends = events.find((e) => e.stage === 'endpoints')
    const mid = events.find((e) => e.stage === 'midpoint')
    assert.deepEqual(mid.firstUv, attempt.firstUv)
    assert.deepEqual(mid.lastUv, attempt.lastUv)
    assert.deepEqual(mid.midpointUv, attempt.middleUv)
    assert.equal(ends.squareEndpointDistance, attempt.squareChordLength)
    assert.equal(ends.squareMinSize, attempt.squareMinimumSize)
    assert.equal(mid.squareMidpointDeflection, attempt.squareDeflection)
    assert.equal(mid.squareEdgeDeflection, attempt.squareEdgeDeflection)
    assert.equal(parameters.includes((pair[0] + pair[1]) * 0.5), attempt.outcome === 'split')
}

test('shared toroidal splines keep wire placement, raw curve values and working midpoint predicates through cloned jobs', async () => {
    const variants = [
        { segments: 3, geometry: { u0: 0.143, u1: 2.89, v0: 0, v1: 0.56, lengthPrecision: 0.005 }, unit: 'foot', budget: 0.00019 },
        { segments: 4, geometry: {
            major: 7.3, minor: 1.35, u0: 0.359, u1: 2.47, v0: 0.14, v1: 0.52, permutation: [2, 0, 1],
            translation: [3.3, -6.34, 7.06], lengthPrecision: 0.009
        }, unit: 'inch', budget: 0.0014 },
        { segments: 2, geometry: {
            major: 3.1, minor: 0.61, u0: -0.25, u1: 1.85, v0: -0.09, v1: 0.39, permutation: [1, 2, 0], lengthPrecision: 0.0035
        }, unit: 'millimeter', budget: 0.024 }
    ]
    const outcomes = new Set()
    const degrees = new Set()
    for (const { segments, geometry, unit, budget } of variants) {
        const bytes = buildToroidalRectangleFixture({ ...geometry, sharedSplineSegments: segments })
        const params = { linearUnit: unit, linearDeflectionType: 'absolute_value', linearDeflection: budget, angularDeflection: 0.64 }
        let owner
        let settings
        const actual = await ReadStepFile(bytes, params, clonedRunner((current) => {
            settings = current
            owner = [...current.edgeOwnerSamplingInputs.values()].flat().find((o) => o.surface.type === 'torus' && o.edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
        }))
        assert.deepEqual(actual, (await reference).ReadStepFile(bytes, params))
        assert.ok(owner.edge.transferredOwnerPcurve)
        const evaluation = TorusBsplineOwners.resolveBsplineOwnerEvaluation(owner, settings)
        const topology = (await diagnostic).TraceStepTopology(bytes, { faceIds: [owner.faceId], linearUnit: unit, traceSurfaceGeometry: true })
        const originalEdge = topology.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.sourceId === owner.edge.id)
        const original = originalEdge.pcurveBspline
        assert.equal(evaluation.pcurve.degree, original.degree)
        assert.deepEqual(evaluation.pcurve.controlPoints.map(([u, v]) => [u, v]), original.controlPoints)
        assert.deepEqual(evaluation.pcurve.knotVector, original.knots.flatMap((knot, i) => Array(original.multiplicities[i]).fill(knot)))
        degrees.add(original.degree)

        const traced = (await diagnostic).ReadStepFileWithTrace(bytes, params, {
            traceOnly: true, recordOriginalMeshingPass: true, faceIds: [owner.faceId], edgeIds: [owner.edge.id]
        })
        const edge = traced.trace.edges.find((e) => e.edgeId === owner.edge.id)
        const attempts = edge.splitAttempts.filter((a) => a.faceId === owner.faceId)
        assert.ok(attempts.length > 0)
        for (const attempt of attempts) {
            checkAttempt(attempt, owner, settings, evaluation)
            outcomes.add(attempt.outcome)
        }
        // A returned adaptor owns its coefficients, including after worker serialization.
        evaluation.pcurve.controlPoints[0][0] += 1
        const independent = TorusBsplineOwners.resolveBsplineOwnerEvaluation(owner, settings)
        assert.deepEqual(independent.pcurve.controlPoints.map(([u, v]) => [u, v]), original.controlPoints)
    }
    assert.ok(degrees.has(1) && [...degrees].some((degree) => degree > 1))
    assert.ok(outcomes.has('split') && outcomes.has('deflection_below_threshold'))
})

test('a shared toroidal spline retains the adjacent cylinder polygon in output feet', async () => {
    const bytes = buildToroidalRectangleFixture({ sharedSplineSegments: 5, v0: 0.12, v1: 0.61, lengthPrecision: 0.001 })
    const params = { linearUnit: 'foot', linearDeflectionType: 'absolute_value', linearDeflection: 0.00019, angularDeflection: 0.8 }
    const expected = (await reference).ReadStepFile(bytes, params)
    assert.equal(expected.success, true)
    assert.deepEqual(await ReadStepFile(bytes, params), expected)
})
