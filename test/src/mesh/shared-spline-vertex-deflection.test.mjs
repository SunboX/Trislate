import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { DenseExtrusionStrips } from '../../../src/mesh/sampler/extrusion/dense-strips.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Three swept quadratics share their bottom edges with a planar cap whose closing edge is optional. */
function createSplineCapFixture(closed) {
    const sections = [[2, 0], [-2, 0], [-0.5, -1.078125]]
    const middle = [[0, 3], [-1.25, -0.8625], [0.75, -1.4375]]
    const records = []
    /** Adds one referenced STEP entity to the test geometry. */
    function add(body) {
        const id = records.length + 1
        records.push(`#${id}=${body};`)
        return `#${id}`
    }
    /** Emits a Cartesian point for one bottom or top section. */
    function point([x, y], height) {
        return add(`CARTESIAN_POINT('',(${x},${y},${height}))`)
    }
    /** Connects two shared vertices with the supplied physical curve. */
    function edge(start, end, curve) {
        return add(`EDGE_CURVE('',${start},${end},${curve},.T.)`)
    }
    /** Creates a wire in topological traversal order on its supporting surface. */
    function face(edges, surface) {
        const oriented = edges.map(([curve, sense]) => add(`ORIENTED_EDGE('',*,*,${curve},.${sense}.)`))
        const loop = add(`EDGE_LOOP('',(${oriented.join(',')}))`)
        const bound = add(`FACE_BOUND('',${loop},.T.)`)
        return Number(add(`ADVANCED_FACE('',(${bound}),${surface},.T.)`).slice(1))
    }
    const direction = add("DIRECTION('',(0.,0.,1.))")
    const vector = add(`VECTOR('',${direction},1.)`)
    const x = add("DIRECTION('',(1.,0.,0.))")
    const plane = add(`PLANE('',${add(`AXIS2_PLACEMENT_3D('',${point([0, 0], 0)},${direction},${x})`)})`)
    const points = [0, 2].map((z) => sections.map((coordinates) => point(coordinates, z)))
    const vertices = points.map((layer) => layer.map((p) => add(`VERTEX_POINT('',${p})`)))
    const corners = sections.map((_, i) => edge(vertices[0][i], vertices[1][i], add(`LINE('',${points[0][i]},${vector})`)))
    const lower = []
    const walls = []
    for (const [i, control] of middle.entries()) {
        const next = (i + 1) % sections.length
        const splines = [0, 2].map((z, layer) => {
            const poles = [points[layer][i], point(control, z), points[layer][next]]
            return add(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`)
        })
        const bottom = edge(vertices[0][i], vertices[0][next], splines[0])
        const top = edge(vertices[1][i], vertices[1][next], splines[1])
        lower.push(bottom)
        const support = add(`SURFACE_OF_LINEAR_EXTRUSION('',${splines[0]},${vector})`)
        walls.push(face([[bottom, 'T'], [corners[next], 'T'], [top, 'F'], [corners[i], 'F']], support))
    }
    const cap = face((closed ? lower : lower.slice(0, -1)).map((rail) => [rail, 'T']), plane)
    const faces = [cap, ...walls]
    return {
        bytes: buildStepFaceSubsetFixture(records.join('\n'), faces, {}, { lengthPrecision: 0.0003214567891 }),
        walls,
        lower: lower.map((id) => Number(id.slice(1)))
    }
}

const load = createRequire(import.meta.url)
const stock = load(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const diagnosticPath = REFERENCE_DIAGNOSTIC_MODULE
const diagnostic = load(diagnosticPath)({ print() {}, printErr() {} })

/** Captures the retained physical spline polygons of every swept side at its actual meshing settings. */
function captureWallPolygons(jobs, fixture) {
    const rows = []
    for (const { faces, options } of jobs) {
        for (const face of faces.filter((entry) => fixture.walls.includes(entry.id))) {
            const settings = resolveFaceRepairSettings(face, options.meshingSettings)
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const { healed } = DenseExtrusionStrips.prepareLinearExtrusionCheckerChains(face, surface, settings)
            const scale = settings.lengthUnitScale
            for (const chain of healed.filter((entry) => fixture.lower.includes(entry.edge.id))) {
                const edge = chain.edge
                const ascending = chain.samples[0].parameter <= chain.samples.at(-1).parameter ? chain.samples : chain.samples.toReversed()
                const positions = ascending.map(({ position }) =>
                    WorkingPoint.read(position, scale) ?? position.map((coordinate) => coordinate * scale)
                )
                rows.push({
                    faceId: face.id,
                    edgeId: edge.id,
                    parameters: ascending.map((node) => node.parameter),
                    positions,
                    vertexTolerance: settings.faceShapeToleranceById.get(face.id) * scale
                })
            }
        }
    }
    return rows
}

test('shared spline tessellation retains the physical endpoint deflection after reference wire closure', async () => {
    const [original, traced] = await Promise.all([stock, diagnostic])
    const parameters = [null, { linearUnit: 'foot', linearDeflection: 0.0021, angularDeflection: 0.73 }]
    for (const closed of [false, true]) {
        const fixture = createSplineCapFixture(closed)
        for (const request of parameters) {
            const { trace } = traced.ReadStepFileWithTrace(fixture.bytes, request, {
                traceOnly: true, traceFullShape: true, recordOriginalMeshingPass: true, faceIds: fixture.walls, edgeIds: fixture.lower
            })
            const expected = original.ReadStepFile(fixture.bytes, request)
            assert.equal(expected.success, true)
            const polygons = []
            const result = await ReadStepFile(fixture.bytes, request, {
                parallelMesh: {
                    /** Snapshots each physical polygon before passing independent job data to the mesher. */
                    async runMeshJobs(jobs, run) {
                        polygons.push(...captureWallPolygons(jobs, fixture))
                        return Promise.all(structuredClone(jobs).map(run))
                    }
                }
            })
            assert.deepStrictEqual(polygons.map((polygon) => polygon.edgeId).sort((a, b) => a - b), fixture.lower)
            for (const polygon of polygons) {
                const face = trace.faces.find((entry) => entry.faceId === polygon.faceId)
                const reference = face.edgePolygons.find((entry) => entry.edgeId === polygon.edgeId)
                assert.equal(polygon.vertexTolerance, face.maxVertexTolerance)
                assert.deepStrictEqual(polygon.parameters, reference.parameters)
                assert.deepStrictEqual(polygon.positions, reference.nodes.map((node) => face.points[node]))
            }
            assert.deepStrictEqual(result, expected)
        }
    }
})
