import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../../src/mesh/sampler/periodic/wire-domain.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const stockPromise = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const rotated of [false, true]) {
    for (const secondRailTilt of [0.31, 0.73]) {
        test(`periodic ellipse vertices retain reference topology and direct pcurve lifts: ${rotated}, ${secondRailTilt}`, async () => {
            const referenceBuild = await referencePromise
            const bytes = buildSeparateCircularCylinderFixture({ rotated, secondRailTilt, firstAngle: 0.37, secondAngle: 2.17 })
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const expected = referenceBuild.TraceStepTopology(bytes, { linearUnit, faceIds: [12] })
                assert.equal(expected.success, true)
                const referenceEdges = expected.faces.flatMap((face) => face.wires.flatMap((wire) => wire.edges))
                let jobs = []
                const actual = await ReadStepFile(
                    bytes,
                    { linearUnit },
                    {
                        parallelMesh: {
                            /** Captures the transferred topology before the shared-edge sampling stage. */
                            async runMeshJobs(inputs, run) {
                                jobs = inputs
                                return Promise.all(inputs.map(run))
                            }
                        }
                    }
                )
                assert.equal(actual.success, true)
                assert.deepStrictEqual(actual, (await stockPromise).ReadStepFile(bytes, { linearUnit }))
                const children = jobs.flatMap((job) =>
                    job.faces.flatMap((face) =>
                        face.bounds.flatMap((bound) =>
                            bound.edges
                                .filter((edge) => edge.curveType === 'ELLIPSE')
                                .map((edge) => ({
                                    edge,
                                    settings: job.options.meshingSettings
                                }))
                        )
                    )
                )
                const references = referenceEdges.filter((edge) => edge.sourceId === 31)
                assert.equal(children.length, references.length)
                assert.ok(children.length > 1)
                const vertices = new Map()
                for (const { edge, settings } of children) {
                    // The replacement segment retains the copied interval of the 3D curve and exact endpoint
                    // lifts. Querying its original owner for an additional split would repeat the cut.
                    const domain = resolvePeriodicAnalyticEdgeDomain(edge, AnalyticGeometry.describeCurve(edge.curve), settings)
                    const reference = references.find((item) => item.firstParameter === domain[0] && item.lastParameter === domain[1])
                    assert.ok(reference, `Reference copied ellipse interval ${domain}`)
                    assert.equal(edge.sourceEdgeId, reference.sourceId)
                    assert.deepStrictEqual(domain, edge.workingParameterRange)
                    const referenceVertices = reference.reversed ? reference.vertices.toReversed() : reference.vertices
                    const points = [edge.start, edge.end]
                    const ids = [edge.startVertexId, edge.endVertexId]
                    const stored = edge.storedWorkingVertices.points
                    for (let index = 0; index < 2; index++) {
                        const evaluatedPosition = referenceVertices[edge.curveMatchesEdgeOrientation === false ? 1 - index : index]
                        assert.equal(stored[index][0], points[index])
                        assert.deepStrictEqual(WorkingPoint.read(points[index], settings.lengthUnitScale), evaluatedPosition)
                        assert.deepStrictEqual(stored[index][1], evaluatedPosition)
                        if (vertices.has(ids[index])) assert.deepStrictEqual(vertices.get(ids[index]), evaluatedPosition)
                        vertices.set(ids[index], evaluatedPosition)
                    }
                }
                const generated = [...vertices.keys()].filter((id) => id < 0)
                assert.ok(generated.length > 0, `Missing retained ellipse cut: ${linearUnit}`)
                for (const vertex of generated) {
                    assert.equal(children.filter(({ edge }) => edge.startVertexId === vertex || edge.endVertexId === vertex).length, 2)
                }
            }
        })
    }
}
