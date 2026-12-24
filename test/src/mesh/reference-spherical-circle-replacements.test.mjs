import { SphericalCircleOwnerCuts } from '../../../src/mesh/sampler/sphere/patches/boundaries/periodic-seams.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { SphericalCircleProjection } from '../../../src/mesh/sampler/sphere/patches/boundaries/circle-transfer.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { DrilledBlocks } from '../helpers/drilled-blocks.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const firstAxis = [0.93, 0.12, 0.32]
const secondAxis = [0.57, 0.13, 0.81]
const deflection = { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 1 }
const variants = [
    { axis: firstAxis, compareCache: true },
    { axis: secondAxis, compareCache: true },
    { axis: firstAxis, first: true },
    { axis: firstAxis, shape: { rotated: true }, parameters: { linearUnit: 'centimeter', linearDeflection: 0.003 } },
    { axis: secondAxis, shape: { radius: 3.15, height: 4.1, scale: 1.15 }, parameters: { angularDeflection: 0.73, linearDeflection: 0.045 } },
    {
        axis: [0.36, -0.42, 0.79],
        shape: { radius: 3.68, rotated: true, firstAngle: 0.22, secondAngle: 1.85 },
        parameters: { angularDeflection: 0.84, linearDeflection: 0.037 }
    },
    { axis: secondAxis, shape: { holes: [] } },
    { axis: firstAxis, xDirection: [Math.cos(2.1), Math.sin(2.1), 0] }
]

/** Builds a shared circular rail between a finite cylinder and an obliquely parameterized spherical cap. */
function fixture({ axis, xDirection, first, shape }) {
    return buildSeparateCircularCylinderFixture({
        faceSameSense: true,
        holes: [{ startAngle: 0.8, endAngle: 1.3, splineRails: true }],
        sphericalCap: { axis, xDirection, first },
        ...shape
    })
}

/** Gets the public worker job's exact transferred owner record, including ordered neighboring faces. */
async function sphereOwner(bytes, parameters) {
    let settings
    await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            async runMeshJobs(jobs) {
                settings = jobs[0].options.meshingSettings
                return jobs.map((job) => ({ ...job, mesh: null }))
            }
        }
    })
    return { settings, owner: settings.edgeOwnerSamplingInputs.get(31).find((entry) => entry.surface.type === 'sphere') }
}

/** Reads the original samples before shifting the fitted spline by a whole period. */
function projectedSamples(line) {
    return line.split('|samples=')[1].split(';').map((sample) => sample.split(',').map(Number))
}

test('circle segments project independently and retain their cached samples across later edge splits', async () => {
    const projected = []
    /** Keeps only the traced physical edge samples used to interpolate the pcurve. */
    function capture(line) {
        if (line.startsWith('TARGET_PROJECTED_INPUT|')) projected.push(line)
    }
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: capture,
        printErr: capture
    })
    for (const variant of variants) {
        const bytes = fixture(variant)
        const parameters = { ...deflection, ...variant.parameters }
        const { owner, settings } = await sphereOwner(bytes, parameters)
        const scale = settings.lengthUnitScale
        projected.length = 0
        const topology = reference.TraceStepTopology(bytes, {
            faceIds: [owner.faceId],
            linearUnit: parameters.linearUnit ?? 'millimeter',
            projectionPoints: [owner.edge.start.map((value) => value * scale)],
            projectionPointTolerance: 1e-6
        })
        const edges = topology.faces[0].wires.flatMap((wire) => wire.edges.filter((edge) => edge.sourceId === owner.edge.id))
        const pieces = SphericalCircleOwnerCuts.resolveOwnerPieces(owner, owner.edge.id, settings)
        assert.equal(pieces.length, edges.length)
        assert.ok(edges.length > 1)
        for (const { domain, pcurve } of pieces) {
            const match = edges.find((edge) => edge.firstParameter === domain[0] && edge.lastParameter === domain[1])
            assert.ok(match, 'each discrete edge must retain its exact copied 3D range')
            const surfacePcurve = match.pcurveBspline
            assert.equal(pcurve.degree, surfacePcurve.degree)
            assert.deepEqual(pcurve.controlPoints.map((point) => point.slice(0, 2)), surfacePcurve.controlPoints)
            assert.deepEqual(pcurve.knotVector, surfacePcurve.knots.flatMap((knot, index) => Array(surfacePcurve.multiplicities[index]).fill(knot)))
        }
        if (!variant.compareCache) continue
        const samples = projected.filter((line) => line.includes('|isoParam=0|')).map((line) => ({ line, samples: projectedSamples(line) }))
        const cached = samples.find((entry) => entry.line.includes('|isFromCacheLine=1|') && entry.line.includes('|isRecompute=0|'))
        assert.ok(cached, 'the second physical curve must keep the period-adjusted endpoint from line fitting')
        const curve = AnalyticGeometry.describeCurve(owner.edge.curve)
        const sphericalProjectionContext = { endpoints: [], evaluators: new WeakMap() }
        for (const projection of samples) {
            const first = projection.samples[0]
            const last = projection.samples.at(-1)
            SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, owner.surface, first[0], last[0], { ...settings, sphericalProjectionContext })
            const actual = sphericalProjectionContext.endpoints.map((entry) => entry.uv)
            assert.deepEqual(actual, [last.slice(4, 6), first.slice(4, 6)])
        }
    }
})

test('both owners consume every transferred circular child in reference mesh order', async () => {
    const reference = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const variant of variants) {
        const bytes = fixture(variant)
        const parameters = { ...deflection, ...variant.parameters }
        const output = reference.ReadStepFile(bytes, parameters)
        assert.equal(output.success, true)
        assert.deepEqual(await ReadStepFile(bytes, parameters), output)
    }
})

test('physical circular tolerances reach their two owners and only the original vertices incident to each child', async () => {
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
    const baseline = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const first of [false, true]) {
        const bytes = fixture({ axis: firstAxis, first })
        for (const [linearUnit, linearDeflection, angularDeflection] of [
            ['millimeter', 0.0188, 0.84],
            ['centimeter', 0.00125, 0.53],
            ['inch', 0.00044, 0.71]
        ]) {
            const parameters = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection }
            const { owner, settings } = await sphereOwner(bytes, parameters)
            const topology = reference.TraceStepTopology(bytes, { linearUnit, faceIds: [owner.faceId] })
            const edges = topology.faces[0].wires.flatMap((wire) => wire.edges.filter((edge) => edge.sourceId === owner.edge.id))
            assert.ok(edges.length > 1)
            const scale = settings.lengthUnitScale
            const maximum = Math.max(...edges.map((edge) => edge.tolerance)) / scale
            assert.equal(settings.edgeToleranceById.get(owner.edge.id), maximum)
            for (const edge of edges) {
                for (const [index, vertex] of edge.vertexSourceIds.entries()) {
                    if (vertex) assert.equal(settings.vertexToleranceById.get(vertex), edge.vertexTolerances[index] / scale)
                }
            }
            const expected = baseline.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
        }
    }
})

test('the parts of a ring use the curve of the whole ring only on a ball before the dividing wall', async () => {
    const reference = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const counts = []
    for (const order of [
        ['ball 0', 'wall 0'],
        ['wall 0', 'ball 0']
    ]) {
        const { bytes } = DrilledBlocks.build({
            rings: [
                { radius: 0.8, height: 4, count: 3, start: 1.5 * Math.PI },
                { radius: 0.8, height: 6, start: Math.PI }
            ],
            walls: [{ seam: Math.PI / 2 }],
            ball: { radius: 0.88, faces: [{ pole: { ring: 6.2 } }] },
            order
        })
        const [actual, expected] = [await ReadStepFile(bytes, null), reference.ReadStepFile(bytes, null)].map(({ meshes: [mesh] }) => ({
            position: Array.from(mesh.attributes.position.array),
            index: Array.from(mesh.index.array)
        }))
        assert.deepEqual(actual, expected, order.join())
        counts.push(actual.index.length)
    }
    // The curves differ enough to need different points.
    assert.notEqual(counts[0], counts[1])
})
