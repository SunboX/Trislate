import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { transferParametricEdge } from '../../../src/brep/transfer/parametric-edge-transfer.mjs'
import { SharedBsplineWireHealing } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { sampleGeneratedCylinderEndpointPcurveSamples } from '../../../src/mesh/sampler/cylinder/analytic-cylinder-edge-samples.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE, REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildSplitEllipseOwnerFixture } from '../helpers/split-ellipse-owner-fixture.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

import { buildDegenerateSharedConeFixture } from '../helpers/degenerate-shared-cone-fixture.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'

const require = createRequire(import.meta.url)
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const published = require(REFERENCE_MODULE)({ print() {}, printErr() {} })

const units = ['millimeter', 'centimeter', 'meter', 'inch', 'foot']

/**
 * Records the complete input topology of each worker before any mesher can reorder its edges.
 * @param {Uint8Array} bytes Generated shell to transfer.
 * @param {string} linearUnit Output length unit.
 * @returns {Promise<{jobs:import('../../../src/mesh/jobs/types.mjs').MeshJob[], faces:object[]}>} Job snapshots and independently transferred faces.
 */
async function topology(bytes, linearUnit) {
    const jobs = []
    const parallelMesh = {
        /**
         * Saves an independent copy and runs each job with the supplied implementation.
         * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} inputs Source topology and tolerances.
         * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Executes one meshing request.
         * @returns {Promise<object[]>} Results in transfer order.
         */
        async runMeshJobs(inputs, run) {
            jobs.push(...structuredClone(inputs))
            return Promise.all(inputs.map((job) => run(job)))
        }
    }
    const actual = await ReadStepFile(bytes, { linearUnit }, { parallelMesh })
    const expected = (await published).ReadStepFile(bytes, { linearUnit })
    assert.equal(expected.success, true)
    assert.ok(expected.meshes.every((mesh) => mesh.index.array.length > 0))
    assert.deepEqual(actual, expected)
    assert.ok(jobs.length > 0)
    const faceIds = Array.from(new Set(jobs.flatMap((job) => job.faces.map((face) => face.id))))
    const trace = (await diagnostic).TraceStepTopology(bytes, { linearUnit, faceIds })
    assert.equal(trace.success, true)
    // A crossing can split an input face into two shells. Keep each occurrence in transfer order.
    assert.deepEqual(
        jobs.map((job) => job.faces.map((face) => face.id)),
        trace.shells.map((shell) => shell.faceIds)
    )
    const faces = jobs.flatMap((job) => job.faces)
    assert.equal(faces.length, trace.faces.length)
    for (const [index, face] of faces.entries()) {
        assert.equal(face.id, trace.faces[index].sourceId)
        assert.equal(face.sameSense, trace.faces[index].orientation === 0)
    }
    return { jobs, faces: trace.faces }
}

/**
 * Collects every repaired occurrence of a source edge, including splits at a periodic seam.
 * @param {{wires:{edges:object[]}[]}} face Diagnostic face record.
 * @param {number} id Source edge identifier.
 * @returns {object[]} Trim records in wire order.
 */
function tracesFor(face, id) {
    return face.wires.flatMap((wire) => wire.edges).filter((entry) => entry.sourceId === id)
}

for (const rotated of [false, true]) {
    const orientation = rotated ? 'rotated' : 'axial'
    test(`${orientation} cylinder rebuilds endpoint projections in reverse request order across worker boundaries`, async () => {
        const bytes = buildSeparateCircularCylinderFixture({
            rotated,
            includeCircularBounds: false,
            holes: [{ startAngle: 0.2, endAngle: 1.6 }]
        })
        for (const unit of units) {
            const { jobs, faces } = await topology(bytes, unit)
            assert.equal(jobs.length, 1)
            for (const job of [jobs[0], structuredClone(jobs[0])]) {
                const face = job.faces[0]
                const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                const edges = face.bounds[0].edges.toReversed()
                assert.deepEqual(edges.map((edge) => edge.curveType).sort(), ['CIRCLE', 'CIRCLE', 'LINE', 'LINE'])
                for (const edge of edges) {
                    const [reference] = tracesFor(faces[0], edge.id)
                    const samples = sampleGeneratedCylinderEndpointPcurveSamples(
                        edge,
                        AnalyticGeometry.describeCurve(edge.curve),
                        surface,
                        [edge.start, edge.end],
                        job.options.meshingSettings
                    )
                    assert.ok(samples)
                    assert.equal(samples.length, 2)
                    const [first, last] = samples.toSorted((a, b) => a.parameter - b.parameter)
                    // UV values on the exposed curve use document lengths. The diagnostic
                    // trace records the corresponding working-unit projection before conversion.
                    const projection = first.pcurve.workingUnitPcurve ?? first.pcurve
                    assert.deepEqual(projection.domain, [reference.firstParameter, reference.lastParameter])
                    for (const [index, endpoint] of [first, last].entries()) {
                        if (unit === 'millimeter') {
                            assert.equal(endpoint.parameter, projection.domain[index])
                        }
                        const uv = first.pcurve.workingUnitPcurve
                            ? StraightPcurve.evaluateSurfaceCurve(projection, projection.domain[index])
                            : endpoint.uv
                        assert.deepEqual(Array.from(uv), reference.uvEndpoints[index])
                    }
                    assert.equal(first.pcurve.type, 'line')
                    assert.ok(reference.pcurveSamples.length > 0)
                    for (const sample of reference.pcurveSamples) {
                        assert.deepEqual(Array.from(StraightPcurve.evaluateSurfaceCurve(projection, sample.parameter)), sample.uv)
                    }
                }
            }
        }
    })

    test(`${orientation} shared ellipse copies uncut incident ranges and preserves both seam fragments`, async () => {
        const bytes = buildSplitEllipseOwnerFixture({ radius: 4.1, phase: 0.37, ratio: 0.71, upperPhase: 0.19, rotated })
        for (const unit of units) {
            const { jobs, faces } = await topology(bytes, unit)
            const [job] = jobs
            const intervals = []
            for (const [index, face] of job.faces.entries()) {
                const edges = face.bounds.flatMap((bound) => bound.edges)
                assert.equal(edges.length, 2)
                for (const edge of edges) {
                    const pieces = tracesFor(faces[index], edge.id)
                    const range = transferParametricEdge(edge, job.options.meshingSettings).range
                    if (pieces.length === 1) {
                        assert.deepEqual(range, [pieces[0].firstParameter, pieces[0].lastParameter])
                    } else {
                        assert.equal(pieces.length, 2)
                        const spans = pieces.map((piece) => [piece.firstParameter, piece.lastParameter])
                        assert.ok(spans.some(([start]) => start === range[0]))
                        const length = spans.reduce((sum, [start, end]) => sum + end - start, 0)
                        assert.ok(Math.abs(range[1] - range[0] - length) < 1e-12)
                        intervals.push(spans)
                    }
                }
            }
            assert.equal(intervals.length, 2)
            assert.deepEqual(intervals[0], intervals[1])
        }
    })

    test(`${orientation} cone and closed spline isos retain transfer order and orientation through seam creation`, async () => {
        const cone = buildConicalLatitudeFixture({ radius: 2.45, phase: 0.37, upperPhase: 1.72, rotated, upperFirst: rotated })
        const band = buildSplitPeriodicBsplineBandFixture({
            railSplits: [[1, 2], []],
            quarterTurns: [1, 0],
            uvSwapped: rotated,
            reverseFace: rotated
        })
        for (const unit of units) {
            const coneTrace = await topology(cone, unit)
            const seam = coneTrace.faces[0].wires.flatMap((wire) => wire.edges).filter((edge) => edge.sourceId === 0)
            assert.equal(seam.length, 2, 'A joined seam must be traversed in both directions')
            assert.equal((await topology(band, unit)).faces.length, 3)
        }
    })

    test(`${orientation} cut through a planar wire retains both triangular fragments`, async () => {
        const { bytes } = createPlanarWireFixture(
            [
                [0, 0, 0],
                [4, 4, 0],
                [0, 4, 0],
                [4, 0, 0]
            ],
            [[0, 1, 2, 3]],
            { faceSameSense: !rotated }
        )
        for (const unit of units) {
            const { jobs, faces } = await topology(bytes, unit)
            assert.equal(jobs.length, 2)
            assert.equal(faces[0].sourceId, faces[1].sourceId)
            for (const [index, job] of jobs.entries()) {
                assert.equal(job.faces[0].bounds[0].edges.length, 3)
                assert.equal(faces[index].wires[0].edges.length, 3)
            }
        }
    })
}

/**
 * Closes the bottom of the cubic strip with the original cubic in reverse and a degree-one chord.
 * @param {boolean} transpose Exchanges the support axes while keeping the lower trim.
 * @returns {Uint8Array} Two neighboring STEP faces sharing the complete cubic.
 */
function cappedStrip(transpose) {
    const strip = buildNearClosedSplineSupportFixture({ gap: 0, transpose, trimRange: [0.1, 0.81] })
    const source = new TextDecoder().decode(strip)
    // The generator assigns #10 and #12 to the lower points and #23 to their cubic edge.
    const bottom = `#101=DIRECTION('',(0.,0.,1.));
#102=DIRECTION('',(1.,0.,0.));
#103=AXIS2_PLACEMENT_3D('',#10,#101,#102);
#104=PLANE('',#103);
#105=B_SPLINE_CURVE_WITH_KNOTS('',1,(#10,#12),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);
#106=EDGE_CURVE('',#11,#13,#105,.T.);
#107=ORIENTED_EDGE('',*,*,#23,.F.);
#108=ORIENTED_EDGE('',*,*,#106,.T.);
#109=EDGE_LOOP('',(#107,#108));
#110=FACE_OUTER_BOUND('',#109,.T.);
#111=ADVANCED_FACE('',(#110),#104,.F.);`
    return new TextEncoder().encode(source.replace("OPEN_SHELL('',(#44));", `OPEN_SHELL('',(#44,#111));\n${bottom}`))
}

for (const transpose of [false, true]) {
    test(`shared cubic keeps its projected poles, trim domain and directed endpoints with transposed axes ${transpose}`, async () => {
        const bytes = cappedStrip(transpose)
        for (const linearUnit of units) {
            const { jobs, faces } = await topology(bytes, linearUnit)
            const [job] = jobs
            const [face, neighbor] = job.faces
            const [source] = face.bounds[0].edges
            assert.ok(neighbor.bounds[0].edges.some((edge) => edge.id === source.id))
            const settings = job.options.meshingSettings
            const prepared = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(
                face.bounds[0].edges,
                settings,
                BsplineSurfaceWire.sampleRawPcurveChains
            )
            assert.ok(prepared)
            const pieces = prepared.edges.flatMap((edge, index) =>
                (edge.sourceEdgeId ?? edge.id) === source.id ? [{ edge, pcurve: prepared.chains[index][0].pcurve }] : []
            )
            assert.equal(pieces.length, 1)
            const [{ edge, pcurve }] = pieces
            const original = tracesFor(faces[0], source.id)
            assert.equal(original.length, 1)
            const expected = (await diagnostic).ReadStepFileWithTrace(
                bytes,
                { linearUnit },
                {
                    faceIds: [face.id],
                    edgeIds: [source.id],
                    recordOriginalMeshingPass: true,
                    recordShapeHealing: true
                }
            )
            assert.equal(expected.success, true)
            const reference = expected.trace.edges.find((candidate) => candidate.faceId === face.id && candidate.edgeId === source.id)
            assert.ok(reference)
            const domain = [reference.pcurveKnots[0], reference.pcurveKnots.at(-1)]
            assert.deepEqual(domain, [original[0].firstParameter, original[0].lastParameter])
            assert.deepEqual(transferParametricEdge(edge, settings).range, domain)
            assert.deepEqual(pcurve.domain, domain)
            assert.equal(pcurve.degree, reference.pcurveDegree)
            assert.deepEqual(
                pcurve.controlPoints.map((point) => point.slice(0, 2)),
                reference.pcurvePoles
            )
            const surface = settings.edgeOwnerSamplingInputs.get(edge.id).find((owner) => owner.faceId === face.id).surface
            const [endpoints] = BsplineSurfaceWire.sampleRawPcurveChains(
                [edge],
                surface,
                { ...settings, skipEdgeAmplification: true },
                {
                    repairOnly: true,
                    retainedPcurves: new Map([[edge, pcurve]])
                }
            )
            assert.deepEqual(
                [endpoints[0].uv, endpoints.at(-1).uv],
                edge.curveMatchesEdgeOrientation === false ? original[0].uvEndpoints.toReversed() : original[0].uvEndpoints
            )
            const computed = expected.trace.faces.find((candidate) => candidate.faceId === face.id)
            const polygons = computed.edgePolygons.filter((candidate) => candidate.edgeId === source.id)
            assert.equal(polygons.length, 1)
            const parameters = polygons[0].parameters
            assert.deepEqual(
                [parameters[0], parameters.at(-1)].sort((a, b) => a - b),
                domain
            )
        }
    })
}

test('collapsing a shared latitude preserves the empty cap and both participating faces', async () => {
    const bytes = buildDegenerateSharedConeFixture({ tiny: 0.00001 })
    for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
        const expected = (await published).ReadStepFile(bytes, { linearUnit })
        assert.equal(expected.success, true)
        const faces = expected.meshes.flatMap((mesh) => mesh.brep_faces)
        assert.equal(faces.length, 3)
        assert.equal(faces.filter((face) => face.last < face.first).length, linearUnit === 'millimeter' ? 0 : 1)
        assert.deepEqual(await ReadStepFile(bytes, { linearUnit }), expected)
    }
})

test('refining a split cone strip increases both its retained nodes and oriented triangles', async () => {
    const bytes = new TextEncoder().encode(
        buildLineRevolutionTrimFixture({ directCone: true, radius: 8.1, taper: -0.23, splitRail: true, angle: 2.4 })
    )
    let previousNodes = 0
    let previousTriangles = 0
    for (const linearDeflection of [0.2, 0.04, 0.008, 0.0016]) {
        const settings = { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection: 1 }
        const expected = (await published).ReadStepFile(bytes, settings)
        assert.equal(expected.success, true)
        assert.equal(expected.meshes.length, 1)
        const mesh = expected.meshes[0]
        const nodes = mesh.attributes.position.array.length / 3
        const triangles = mesh.index.array.length / 3
        assert.ok(nodes > previousNodes)
        assert.ok(triangles > previousTriangles)
        assert.deepEqual(await ReadStepFile(bytes, settings), expected)
        previousNodes = nodes
        previousTriangles = triangles
    }
})
