import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { TorusBsplineOwners } from '../../../src/mesh/sampler/torus/trimmed-faces/periodic-latitude-band.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const firstU = 0.25
const lastU = 1.5
const bottom = -0.38
const top = 0.73

/**
 * Evaluates the trim's parabolic path in the torus parameter plane.
 * @param {number} t Normalized position along the retained arc. The spline extends beyond both ends.
 * @param {number} bow Signed latitude excursion in radians at the midpoint.
 * @returns {number[]} Longitude and latitude in radians.
 */
function trimParameters(t, bow) {
    return [firstU + t * (lastU - firstU), bottom + bow * (4 * t * (1 - t))]
}

/**
 * Builds a torus patch with an overshooting cubic rail and three analytic sides.
 * @param {number} bow Signed latitude change in radians.
 * @param {number} spans Number of cubic spans inside the two meridians.
 * @returns {Uint8Array} STEP source with an edge trimmed one span inside each end of its support.
 */
function buildTrimmedPatch(bow, spans) {
    const model = new GeneratedStepFaces()
    const major = 4.4
    const minor = 0.85
    const torus = model.add(`TOROIDAL_SURFACE('',${model.placement()},${major},${minor})`)

    /**
     * Maps angular parameters onto the torus.
     * @param {number} u Longitude in radians.
     * @param {number} v Latitude in radians.
     * @returns {number[]} Position in millimetres.
     */
    function position(u, v) {
        const radius = major + minor * Math.cos(v)
        return [radius * Math.cos(u), radius * Math.sin(u), minor * Math.sin(v)]
    }

    /**
     * Builds one upward side of the patch.
     * @param {number} u Longitude in radians.
     * @returns {ReturnType<GeneratedStepFaces['arc']>} Directed minor circle.
     */
    function meridian(u) {
        const radial = [Math.cos(u), Math.sin(u), 0]
        return model.arc(
            radial.map((x) => major * x),
            minor,
            position(u, bottom),
            position(u, top),
            {
                axis: [Math.sin(u), -Math.cos(u), 0],
                reference: radial
            }
        )
    }

    const spline = model.interpolated((t) => position(...trimParameters(t, bow)), -1 / spans, 1 + 1 / spans, spans + 2)
    const lower = model.edge(spline, position(firstU, bottom), position(lastU, bottom))
    const upper = model.arc([0, 0, minor * Math.sin(top)], major + minor * Math.cos(top), position(firstU, top), position(lastU, top))
    model.face(torus, [[lower, meridian(lastU), [upper[0], false], [meridian(firstU)[0], false]]])
    return model.bytes()
}

for (const { bow, spans } of [
    { bow: 0.13, spans: 20 },
    { bow: -0.17, spans: 30 }
]) {
    test(`toroidal projection uses only the trimmed interval of a ${spans + 2}-span cubic and preserves the complete mesh`, async () => {
        const source = new TextDecoder().decode(buildTrimmedPatch(bow, spans))
        const faceId = Number(/#(\d+)=ADVANCED_FACE/.exec(source)[1])
        const reference = await referencePromise
        for (const placement of [{}, { permutation: [1, 2, 0], translation: [3.7, -2.1, 0.9] }]) {
            const bytes = buildStepFaceSubsetFixture(source, faceId, placement, { lengthPrecision: 1e-6 })
            for (const parameters of [
                null,
                { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
                { linearUnit: 'inch' }
            ]) {
                const expected = reference.ReadStepFile(bytes, parameters)
                let projected
                const actual = await ReadStepFile(bytes, parameters, {
                    parallelMesh: {
                        /**
                         * Reads the spline projection from the torus owner while preserving the original mesh job.
                         * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs for this patch.
                         * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Normal mesh builder.
                         * @returns {Promise<object[]>} Completed jobs in input order.
                         */
                        async runMeshJobs(jobs, run) {
                            const settings = structuredClone(jobs[0].options.meshingSettings)
                            const owners = [...settings.edgeOwnerSamplingInputs.values()].flat()
                            const spline = owners.find(
                                (owner) => owner.surface.type === 'torus' && owner.edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS'
                            )
                            assert.ok(spline)
                            projected = TorusBsplineOwners.resolveBsplineOwnerEvaluation(spline, settings)
                            return Promise.all(jobs.map((job) => run(job)))
                        }
                    }
                })

                assert.ok(actual.success && expected.success)
                assert.ok(actual.meshes[0].index.array.length > 0)
                assert.ok(projected)
                assert.equal(projected.pcurve.degree, 3)
                assert.equal(projected.pcurve.knotVector[0], 1)
                assert.equal(projected.pcurve.knotVector.at(-1), spans + 1)
                // At each original Hermite station the 3D curve passes through the analytic point.
                // Its projection must recover both angles, independently of placement and length unit.
                for (let i = 0; i <= spans; i++) {
                    const [u, v] = projected.evaluateUv(i + 1)
                    const [expectedU, expectedV] = trimParameters(i / spans, bow)
                    assert.ok(Math.hypot(u - expectedU, v - expectedV) < 1e-7, `Incorrect angular projection at station ${i}`)
                }
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ placement, parameters, comparison }))
            }
        }
    })
}
