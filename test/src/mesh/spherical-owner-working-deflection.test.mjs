import { CircularOwnerSplits } from '../../../src/mesh/sampler/pcurves/circular-owner-surface-splits.mjs'
import { SphericalWirePcurves } from '../../../src/mesh/sampler/sphere/patches/wire-pcurves.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { ReadStepFile } from '../../../src/index.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const diagnostic = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/** Reads the sphere's retained wire pcurves and complete owner settings from a structured-cloned mesh job. */
async function readSphericalWire(bytes, parameters) {
    let captured
    await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /** Runs the ordinary job after reading its independent geometry and working units. */
            async runMeshJobs(jobs, run) {
                const job = structuredClone(jobs[0])
                const settings = job.options.meshingSettings
                const owner = [...settings.edgeOwnerSamplingInputs.values()].flat().find((item) => item.surface.type === 'sphere')
                const bound = { sameSense: owner.faceBoundSameSenses[0], edges: owner.boundEdges }
                const face = { id: owner.faceId, sameSense: owner.faceSameSense, bounds: [bound] }
                const projection = {
                    ...resolveFaceRepairSettings(owner, settings),
                    sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() }
                }
                const chains = SphericalWirePcurves.buildWirePcurves(face, bound, owner.surface, projection)
                const edges = bound.edges.map((edge, i) => ({
                    id: edge.id,
                    circle: AnalyticGeometry.describeCurve(edge.curve),
                    pcurve: chains[i][0].projectedUvEvaluator
                }))
                captured = { id: owner.faceId, surface: owner.surface, settings, edges }
                return [await run(job)]
            }
        }
    })
    return captured
}

/** Compares the first predicate for this exact original interval even when reference recursively splits it. */
function checkSplitAttempt(reference, record, wire, edge) {
    const interval = [reference.firstParameter, reference.lastParameter]
    const samples = []
    const parameters = CircularOwnerSplits.splitSphericalOwnerCircleParameters(interval, edge.circle, wire.surface, wire.settings, edge.pcurve, 2, (sample) => {
        if (sample.firstParameter === interval[0] && sample.lastParameter === interval[1]) samples.push(sample)
    })
    const endpoints = samples.find((sample) => sample.stage === 'endpoints')
    const mid = samples.find((sample) => sample.stage === 'midpoint')
    assert.deepStrictEqual(mid.firstUv, reference.firstUv)
    assert.deepStrictEqual(mid.lastUv, reference.lastUv)
    assert.deepStrictEqual(mid.midpointUv, reference.middleUv)
    assert.equal(endpoints.squareEndpointDistance, reference.squareChordLength)
    assert.equal(endpoints.squareMinSize, reference.squareMinimumSize)
    assert.equal(mid.squareMidpointDeflection, reference.squareDeflection)
    assert.equal(mid.squareEdgeDeflection, reference.squareEdgeDeflection)
    assert.equal(parameters.includes(0.5 * (interval[0] + interval[1])), reference.outcome === 'split')
    assert.equal(wire.settings.workingLinearDeflection, record.edgeDeflection)
}

test('shared spherical circle predicates use raw stored pcurves and transferred working coordinates', async () => {
    const fixtures = [
        { geometry: { radius: 2.73, firstAngle: 0.31, lengthPrecision: 0.13 }, linearUnit: 'foot', linearDeflection: 0.00007 },
        {
            geometry: {
                radius: 1.51,
                firstAngle: 0.63,
                lengthPrecision: 0.06,
                placement: { permutation: [2, 0, 1], translation: [-7.46, 4.71, 8.23] }
            },
            linearUnit: 'inch',
            linearDeflection: 0.00084
        }
    ]
    const decisions = new Set()
    for (const { geometry, linearUnit, linearDeflection } of fixtures) {
        const bytes = buildSharedSphereCylinderFixture({ ...geometry, splitArc: true })
        const parameters = { linearUnit, linearDeflection, linearDeflectionType: 'absolute_value', angularDeflection: 0.47 }
        const wire = await readSphericalWire(bytes, parameters)
        const edges = wire.edges.filter((edge) => edge.pcurve.surfacePcurve.controlPoints?.length === 2)
        assert.ok(edges.length > 0)
        const { trace } = (await diagnostic).ReadStepFileWithTrace(bytes, parameters, {
            traceOnly: true,
            faceIds: [wire.id],
            edgeIds: edges.map((edge) => edge.id),
            recordOriginalMeshingPass: true
        })
        for (const edge of edges) {
            const referenceEdge = trace.edges.find((item) => item.edgeId === edge.id)
            const attempts = referenceEdge.splitAttempts.filter((attempt) => attempt.faceId === wire.id)
            assert.ok(attempts.length > 0)
            for (const attempt of attempts) {
                checkSplitAttempt(attempt, referenceEdge, wire, edge)
                decisions.add(attempt.outcome)
            }
        }
    }
    assert.ok(decisions.has('split'))
    assert.ok(decisions.has('deflection_below_threshold'))
})
