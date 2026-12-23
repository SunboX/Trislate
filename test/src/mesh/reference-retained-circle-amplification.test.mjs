import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Retains an equivalent transferred range on every occurrence of the shared circular edge. */
function retainCircularRange(edge, settings) {
    const parameterBounds = CircularRailSampling.resolveTransferredEdgeRange(edge, AnalyticGeometry.describeCurve(edge.curve), settings)
    const range = [parameterBounds.startParameter, parameterBounds.endParameter].toSorted((first, last) => first - last)
    for (const owner of settings.edgeOwnerSamplingInputs.get(edge.id) ?? []) {
        owner.edge.transferredParameterRange = range
        for (const bound of owner.faceBoundEdges) {
            for (const member of bound) if (member.id === edge.id) member.transferredParameterRange = range
        }
    }
    edge.transferredParameterRange = range
}

for (const variation of [
    { radius: 8.3, gap: 0.018, phase: 0.13 },
    { radius: 5.7, gap: 0.011, phase: 0.41, rotated: true },
    { radius: 11.1, gap: 0.027, phase: 0.71 }
]) {
    test(`retained circular ranges use the reference healed edge polygon ${JSON.stringify(variation)}`, async () => {
        const bytes = buildNarrowPlanarAnnulusFixture(variation)
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: variation.radius * 0.02, angularDeflection: 1 }
        const source = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Makes explicit the same curve intervals that STEP transfer inferred from the vertices. */
                async runMeshJobs(jobs, runJob) {
                    for (const job of jobs) {
                        const settings = job.options.meshingSettings
                        for (const face of job.faces) {
                            for (const bound of face.bounds) {
                                for (const edge of bound.edges) {
                                    if (edge.curveType === 'CIRCLE') retainCircularRange(edge, settings)
                                }
                            }
                        }
                    }
                    return Promise.all(jobs.map(runJob))
                }
            }
        })
        const reference = (await referencePromise).ReadStepFile(bytes, parameters)
        const comparison = compareReferenceResults(source, reference, { strictRender: true, exactAttributes: true })
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    })
}
