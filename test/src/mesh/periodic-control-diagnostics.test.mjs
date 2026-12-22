import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { linkGeneratedStep } from './generated-trim-geometry.mjs'
import { StepMeshBuilder } from '../../../src/mesh/mesh-builder.mjs'
import { PeriodicExtrusionBands } from '../../../src/mesh/sampler/extrusion/boundaries/periodic-analytic-bands.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Captures genuine placed importer settings without tessellating unrelated faces. */
async function prepared(linearUnit) {
    const { linked, semantic } = linkGeneratedStep(buildPeriodicNotchedExtrusionFixture())
    const selected = []
    await StepMeshBuilder.buildAsync(
        linked,
        semantic,
        { linearUnit },
        {
            parallelMesh: {
                /** Captures prepared faces while retaining the public importer context. */
                async runMeshJobs(jobs) {
                    for (const job of jobs)
                        for (const face of job.faces) {
                            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                            if (
                                surface?.type === 'linear_extrusion' &&
                                ['circle', 'ellipse'].includes(surface.basisCurve?.type) &&
                                face.bounds.length === 2
                            )
                                selected.push({
                                    face,
                                    surface,
                                    settings: {
                                        ...job.options.meshingSettings,
                                        supportTransform: job.options.matrix,
                                        workingSurfaceTransform:
                                            job.options.meshingSettings.triangulationWorkingLocation ??
                                            job.options.meshingSettings.occurrenceWorkingSurfaceTransform
                                    }
                                })
                        }
                    return jobs.map((job) => ({ ...job, mesh: null }))
                }
            }
        }
    )
    assert.ok(selected.length > 0)
    return selected
}

test('periodic extrusion diagnostic snapshots remain opt-in and preserve every geometry buffer in three units', async () => {
    const previous = process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS
    const previousControl = process.env.DEBUG_CONTROL_REPLAY_UV
    const error = console.error
    try {
        delete process.env.DEBUG_CONTROL_REPLAY_UV
        for (const unit of ['millimeter', 'inch', 'foot']) {
            delete process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS
            delete globalThis.__periodicAnalyticExtrusionReplayDebugResult
            const candidates = await prepared(unit)
            const chosen = candidates.find((candidate) => {
                delete process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS
                candidate.sample = PeriodicExtrusionBands.sampleBandPatch(candidate.face, candidate.surface, candidate.settings)
                if (candidate.sample.indices.length === 0) return false
                // A valid reference mesh may need no control insertion. Select a
                // face with an actual iteration to exercise snapshot ownership.
                process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS = String(candidate.face.id)
                console.error = () => {}
                PeriodicExtrusionBands.sampleBandPatch(candidate.face, candidate.surface, candidate.settings)
                console.error = error
                return globalThis.__periodicAnalyticExtrusionReplayDebugResult?.triangulation?.controlIterationTriangulations.length > 0
            })
            assert.ok(chosen)
            const { face, surface, settings } = chosen
            delete process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS
            delete globalThis.__periodicAnalyticExtrusionReplayDebugResult
            const ordinary = PeriodicExtrusionBands.sampleBandPatch(face, surface, settings)
            assert.ok(ordinary.indices.length > 0)
            assert.equal(globalThis.__periodicAnalyticExtrusionReplayDebugResult, undefined)
            process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS = String(face.id)
            const messages = []
            console.error = (...values) => messages.push(values)
            const traced = PeriodicExtrusionBands.sampleBandPatch(face, surface, settings)
            console.error = error
            assert.deepEqual(traced, ordinary)
            const diagnostics = globalThis.__periodicAnalyticExtrusionReplayDebugResult.triangulation
            assert.ok(diagnostics.controlNodeDecisions.length > 0)
            assert.ok(diagnostics.controlIterationTriangulations.length > 0)
            assert.ok(messages.some((values) => values[0] === 'TRACE_PERIODIC_ANALYTIC_EXTRUSION'))
            const saved = structuredClone(ordinary.positions)
            diagnostics.controlIterationTriangulations[0].positions[0][0] = 123
            assert.deepEqual(ordinary.positions, saved)
        }
    } finally {
        console.error = error
        if (previous === undefined) delete process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS
        else process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS = previous
        if (previousControl === undefined) delete process.env.DEBUG_CONTROL_REPLAY_UV
        else process.env.DEBUG_CONTROL_REPLAY_UV = previousControl
        delete globalThis.__periodicAnalyticExtrusionReplayDebugResult
    }
})
