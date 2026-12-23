import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildPeriodicBsplineChains } from '../../../src/mesh/sampler/periodic/seam-cuts.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const stockPromise = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Selects stored projection data independently of diagnostic functions and sampled polygon size. */
function projectionGeometry(chains) {
    return chains.map((chain) => ({
        domain: chain.domain,
        pcurve: JSON.parse(JSON.stringify(chain.samples[0].pcurve))
    }))
}

for (const rotated of [false, true]) {
    for (const secondRailTilt of [0.31, 0.73]) {
        test(`periodic B-spline support uses the reference projection without tessellating it: ${rotated}, ${secondRailTilt}`, async () => {
            const bytes = buildSeparateCircularCylinderFixture({
                rotated,
                secondRailSpline: true,
                secondRailTilt,
                secondAngle: 0.83,
                secondRailPhase: 0.17
            })
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const semantic = SemanticDocumentBuilder.build(linked)
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                let job
                const actual = await ReadStepFile(
                    bytes,
                    { linearUnit },
                    {
                        parallelMesh: {
                            /** Captures the ordinary import's transfer and reference working budget. */
                            async runMeshJobs(jobs, run) {
                                job = jobs[0]
                                return Promise.all(jobs.map(run))
                            }
                        }
                    }
                )
                assert.deepStrictEqual(actual, (await stockPromise).ReadStepFile(bytes, { linearUnit }))
                const settings = {
                    ...job.options.meshingSettings,
                    supportTransform: job.options.matrix,
                    workingSurfaceTransform: job.options.meshingSettings.occurrenceWorkingSurfaceTransform
                }
                // Approximate the source 2D curve before shell assembly trims its intervals, using the actual
                // job's working units and reference shape-wide deflection for the later sampling comparison.
                const face = PlanarTopology.build(linked, semantic.roots[0].representation, {
                    fixPlanarIntersections: false,
                    lengthUnitScale: settings.lengthUnitScale
                }).faces[0]
                const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.id === 31)
                const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                const projected = buildPeriodicBsplineChains(edge, surface, settings, face.id, true, { samplePolygon: false })
                const sampled = buildPeriodicBsplineChains(edge, surface, settings, face.id, true)
                assert.deepEqual(projectionGeometry(projected), projectionGeometry(sampled))
                const reference = (await referencePromise).ReadStepFileWithTrace(
                    bytes,
                    { linearUnit },
                    {
                        faceIds: [12],
                        recordOriginalMeshingPass: true,
                        traceOnly: true
                    }
                )
                assert.equal(reference.success, true)
                assert.equal(settings.workingLinearDeflection, reference.trace.meshingSettings.linearDeflection, linearUnit)
            }
        })
    }
}
