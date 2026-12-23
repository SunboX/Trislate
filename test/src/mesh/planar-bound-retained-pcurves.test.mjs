import { sharedArcCap } from './reference-meshing-trace-parity.helpers.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { samplePlanarBoundWire } from '../helpers/planar-wire-samples.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const reference = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const shipping = require(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Builds a planar capsule with independently subdivided lines and arcs and rotated curve frames.
 * @param {number} linePieces Number of segments on each straight side.
 * @param {number} arcPieces Number of arcs on each rounded end.
 * @param {number} phase Rotation in radians about the plane normal.
 * @param {boolean} faceSameSense Face orientation relative to its plane.
 * @param {boolean} boundSameSense Wire orientation relative to the face.
 * @returns {{bytes:Uint8Array,faceId:number}} Generated STEP and planar face identifier.
 */
function buildRoundedWire(linePieces, arcPieces, phase, faceSameSense, boundSameSense) {
    const points = []
    const edgeCurves = []
    const radius = 0.86
    const halfLength = 1.73
    const xAxis = [Math.cos(phase + 0.42), Math.sin(phase + 0.42), 0]
    /**
     * Transforms local planar coordinates to the STEP frame.
     * @param {number} x Local coordinate along the capsule.
     * @param {number} y Local coordinate across it.
     * @returns {number[]} Placed XYZ in millimetres.
     */
    function placed(x, y) {
        return [1.37 + Math.cos(phase) * x - Math.sin(phase) * y, -0.43 + Math.sin(phase) * x + Math.cos(phase) * y, 0.73]
    }
    for (const side of [1, -1]) {
        for (let index = 0; index < linePieces; index += 1) {
            points.push(placed(side * (-halfLength + (2 * halfLength * index) / linePieces), -side * radius))
        }
        for (let index = 0; index < arcPieces; index += 1) {
            const angle = -Math.PI / 2 + (Math.PI * index) / arcPieces + (side < 0 ? Math.PI : 0)
            edgeCurves[points.length] = { type: 'circle', center: placed(side * halfLength, 0), radius, xAxis }
            points.push(placed(side * halfLength + radius * Math.cos(angle), radius * Math.sin(angle)))
        }
    }
    return createPlanarWireFixture(points, [points.map((unused, index) => index)], {
        edgeCurves,
        faceSameSense,
        boundSameSense,
        lineParameterOffset: 0.17,
        reverseLineCurves: phase > 0.5
    })
}

/**
 * Compares the supplied classifier ring and each stored edge polygon from the original meshing pass.
 * @param {Uint8Array} bytes Generated STEP document.
 * @param {object|null} parameters Public import settings, or null for defaults.
 * @param {number[]} faceIds Planar faces whose sampled rings will be compared.
 * @param {number[]} [companionIds=[]] Other owners of those edges.
 * @returns {Promise<void>} Resolves after checking the cloned jobs and completed mesh.
 */
async function checkBound(bytes, parameters, faceIds, companionIds = []) {
    const result = (await reference).ReadStepFileWithTrace(bytes, parameters, {
        faceIds: [...faceIds, ...companionIds],
        traceOnly: true,
        recordOriginalMeshingPass: true
    })
    assert.equal(result.success, true)
    const expected = (await shipping).ReadStepFile(bytes, parameters)
    assert.equal(expected.success, true)
    const visited = new Set()
    const sharedOwners = new Set()
    const actual = await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /**
             * Also exercises the shared occurrence identities across a serialized job graph.
             * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs in document order.
             * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Production per-job dispatcher.
             * @returns {Promise<object[]>} Completed jobs from the independent geometry copy.
             */
            async runMeshJobs(jobs, run) {
                const cloned = structuredClone(jobs)
                for (const job of cloned) {
                    for (const face of job.faces) {
                        if (!faceIds.includes(face.id)) {
                            continue
                        }
                        const original = result.trace.faces.find((record) => record.faceId === face.id)
                        if (!original) {
                            continue
                        }
                        const settings = job.options.meshingSettings
                        const scale = settings.lengthUnitScale || 1
                        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                        const bound = face.bounds[0]
                        const samples = samplePlanarBoundWire(face, bound, surface, settings)
                        assert.deepEqual(
                            samples.map((sample) => sample.uv),
                            original.classifierWires.at(-1)
                        )
                        for (const [index, edge] of bound.edges.entries()) {
                            const polygon = original.edgePolygons.find((record) => record.edgeId === edge.id)
                            const chain = samples.edgeSampleChains[index]
                            const physical = edge.curveMatchesEdgeOrientation === false ? chain.toReversed() : chain
                            const parameters = physical.map((sample) => sample.parameter)
                            const positions = physical.map(
                                ({ position }) => WorkingPoint.read(position, scale) ?? position.map((v) => v * scale)
                            )
                            assert.deepEqual(parameters, polygon.parameters)
                            assert.deepEqual(
                                positions,
                                polygon.nodes.map((node) => original.points[node])
                            )
                            for (const companion of result.trace.faces.filter((record) => companionIds.includes(record.faceId))) {
                                const shared = companion.edgePolygons.find((record) => record.edgeId === edge.id)
                                if (!shared) {
                                    continue
                                }
                                assert.deepEqual(parameters, shared.parameters)
                                assert.deepEqual(
                                    positions,
                                    shared.nodes.map((node) => companion.points[node])
                                )
                                sharedOwners.add(companion.faceId)
                            }
                        }
                        visited.add(face.id)
                    }
                }
                return Promise.all(cloned.map(run))
            }
        }
    })
    assert.deepEqual(visited, new Set(faceIds))
    assert.deepEqual(sharedOwners, new Set(companionIds))
    assert.deepEqual(actual, expected)
}

test('direct planar bounds retain the oriented reference pcurve rings across arc and line subdivisions', async () => {
    for (const [lines, arcs, phase, faceSense, boundSense, linearUnit] of [
        [1, 1, 0.34, true, true, 'millimeter'],
        [2, 1, 0.66, true, false, 'inch'],
        [3, 1, 0.97, false, true, 'foot'],
        [5, 2, -0.37, false, false, 'centimeter']
    ]) {
        const { bytes, faceId } = buildRoundedWire(lines, arcs, phase, faceSense, boundSense)
        await checkBound(bytes, { linearUnit }, [faceId])
    }
})

test('planar and cylindrical owners retain the physical circular polygons on mixed wires', async () => {
    for (const count of [3, 5, 7]) {
        const { bytes, faceId, capId } = sharedArcCap(count, count * 0.43)
        await checkBound(bytes, null, [capId], [faceId])
    }
})
