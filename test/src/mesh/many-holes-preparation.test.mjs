import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { PlainCoordinates } from '../../../src/brep/placement/transforms.mjs'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { ReplayPolygonPredicates } from '../../../src/mesh/sampler/bspline/polygons/polygon-predicates.mjs'
import { StoredPcurveOwner } from '../../../src/mesh/sampler/bspline/rails/rail-pcurves.mjs'
import {
    resolveCylinderFaceWireBoundingUvs,
    resolveCylinderWirePcurveBoundingUvs
} from '../../../src/mesh/sampler/cylinder/boundary-pcurves.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { resolveSphericalOwnerTolerance } from '../../../src/mesh/sampler/sphere/edge-amplification.mjs'
import { SphericalCircleTransfer } from '../../../src/mesh/sampler/sphere/patches/boundaries/circle-transfer.mjs'
import { SphericalCircleOwnerCuts } from '../../../src/mesh/sampler/sphere/patches/boundaries/periodic-seams.mjs'
import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { TorusMeridianPcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { PeriodicOrder } from '../../../src/runtime/data-utils.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { PerforatedTube } from '../helpers/perforated-tube.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

/** Basic operations that take part in the preparation of every face. */
const operations = [
    [Vector3, 'dot'],
    [PlainCoordinates, 'scale'],
    [BsplineCurve, 'evaluateCachedSpanPoint'],
    [BsplineCurve, 'evaluateParametricPosition'],
    [ReplayPolygonPredicates, 'boxesDisjoint']
]

/**
 * Counts the calls of static methods while an operation runs. A mock would keep the arguments of all calls.
 * @param {[object, string][]} methods Classes and names of their methods.
 * @param {() => Promise<void>|void} operation Operation.
 * @returns {Promise<number[]>} Number of calls of each method.
 */
async function countCalls(methods, operation) {
    const counts = methods.map(() => 0)
    const originals = methods.map(([owner, name]) => owner[name])
    methods.forEach(([owner, name], index) => {
        owner[name] = (...values) => {
            counts[index] += 1
            return originals[index].apply(owner, values)
        }
    })
    try {
        await operation()
    } finally {
        methods.forEach(([owner, name], index) => {
            owner[name] = originals[index]
        })
    }
    return counts
}

/**
 * Tests that each hole costs the same, however many holes a face has.
 * @param {string} name Name of the face.
 * @param {(count: number) => Uint8Array} build Writes the file for a number of holes.
 * @param {number[]} counts Smaller and larger number of holes.
 * @returns {Promise<void>}
 */
async function assertEvenWork(name, build, [few, many]) {
    const files = [few, few, many].map(build)
    const calls = []
    for (const bytes of files) {
        calls.push(
            await countCalls(operations, async () => {
                assert.equal((await ReadStepFile(bytes, null)).success, true)
            })
        )
    }
    // The first import also fills the tables of the importer.
    const [, small, large] = calls
    for (const [index, [, operation]] of operations.entries()) {
        const [before, after] = [small[index] / few, large[index] / many]
        // Neighboring holes share a part of the triangulation, which is small in both cases.
        assert.ok(after < 1.35 * before + 1500, `${name}, ${operation}: ${before} for each of ${few}, ${after} for each of ${many}`)
    }
}

/**
 * Transfers a perforated face within a private import, as the importer does.
 * @param {string} support Name of the surface.
 * @param {number} count Number of holes.
 * @param {(transferred: {face: object, surface: object, settings: object}) => void} operation Operation on the face.
 * @returns {void}
 */
function withPerforatedFace(support, count, operation) {
    const { bytes } = WireCombinations.perforate(support, false, { count, sides: 4 })
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => operation(transferFaces(bytes)[0])))
}

test('a tube with windows is closed and has the right area and volume', async () => {
    for (const [rows, columns] of [
        [1, 1],
        [2, 5],
        [5, 12]
    ]) {
        const { bytes, area, volume, faces } = PerforatedTube.build(rows, columns)
        for (const parameters of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.005, angularDeflection: 0.1 }]) {
            const result = await ReadStepFile(bytes, parameters)
            const mesh = MeshMeasures.ofResult(result)
            const message = `${rows} rows of ${columns}: ${JSON.stringify(mesh)}`
            assert.equal(result.meshes[0].brep_faces.length, faces, message)
            assert.ok(
                result.meshes[0].brep_faces.every(({ first, last }) => last > first),
                message
            )
            assert.ok(Math.abs(mesh.area - area) < 0.002 * area, message)
            assert.ok(Math.abs(mesh.volume - volume) < 0.004 * volume, message)
            assert.equal(mesh.border, 0, message)
            assert.equal(mesh.folded, 0, message)
        }
    }
})

test('each window of a tube costs the same, however many windows there are', async () => {
    await assertEvenWork('tube', (count) => PerforatedTube.build(3, count / 3).bytes, [18, 72])
})

for (const [support, isWhole] of [
    ['cylinder', false],
    ['torus', false],
    ['torus', true],
    ['extruded circle', false],
    ['extruded spline', false],
    ['spline cone', false],
    ['spline torus', false]
]) {
    test(`each hole of a face costs the same, however many holes there are: ${isWhole ? 'whole ' : ''}${support}`, async () => {
        await assertEvenWork(support, (count) => WireCombinations.perforate(support, isWhole, { count, sides: 4 }).bytes, [13, 34])
    })
}

for (const [support, name] of [
    ['cone', 'band with steps'],
    ['sphere', 'band with steps'],
    ['sphere', 'cap with steps'],
    ['torus', 'band with steps'],
    ['extruded circle', 'band with steps']
]) {
    test(`each tooth of a border costs the same, however many teeth there are: ${support}, ${name}`, async () => {
        await assertEvenWork(support, (count) => WireCombinations.step(support, name, { teeth: count }).bytes, [20, 80])
    })
}

test('the wire of a sphere is projected once for all of its edges', (t) => {
    const { bytes } = WireCombinations.step('sphere', 'cap with steps', { teeth: 5 })
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => {
            const [{ face, surface, settings }] = transferFaces(bytes)
            const wires = face.bounds.map(({ edges }) => edges)
            const senses = face.bounds.map(({ sameSense }) => sameSense)
            const owner = { surface, faceBoundEdges: wires, faceId: face.id, faceSameSense: face.sameSense, faceBoundSameSenses: senses }
            const { mock } = t.mock.method(SphericalCircleTransfer, 'buildProjectedSphericalCircleWire')
            const { edges } = SphericalCircleOwnerCuts.resolveOwnerTransfer(owner, settings)
            assert.equal(edges.size, wires.flat().length)
            for (const { id } of wires.flat()) {
                assert.ok(SphericalCircleOwnerCuts.resolveOwnerPieces(owner, id, settings).length > 0)
                SphericalCircleOwnerCuts.resolveOwnerCuts(owner, id, [-10, 10], settings)
            }
            assert.equal(mock.callCount(), 1)
        })
    )
})

test('the seam between two toothed borders is searched among the closest nodes', async (t) => {
    const { listClosest } = PeriodicOrder.prototype
    let visited = 0
    t.mock.method(PeriodicOrder.prototype, 'listClosest', function* (value) {
        for (const closest of listClosest.call(this, value)) {
            visited += 1
            yield closest
        }
    })
    for (const support of ['sphere', 'torus', 'extruded circle']) {
        const visits = []
        for (const teeth of [10, 40]) {
            visited = 0
            const { bytes } = WireCombinations.step(support, 'band with steps', { teeth })
            assert.equal((await ReadStepFile(bytes, null)).success, true)
            visits.push(visited / teeth)
        }
        assert.ok(visits[0] > 0 && visits[1] < 1.5 * visits[0], `${support}: ${visits} visits for each tooth`)
    }
})

test('the face of an edge is found without a search through the whole border', () => {
    const count = 500
    let reads = 0
    const edges = Array.from({ length: count }, (unused, index) => ({
        /**
         * Counts how often an edge is examined.
         * @returns {number} Identity of the edge.
         */
        get id() {
            reads += 1
            return index + 1
        }
    }))
    const [face, neighbor] = [edges.slice(0, 5), edges].map((wire) => ({ surface: { type: 'sphere' }, faceBoundEdges: [wire, null] }))
    const owners = new Map(edges.map((unused, index) => [index + 1, index < 5 ? [face, neighbor] : [neighbor]]))
    edges.forEach((edge, index) => {
        assert.equal(StoredPcurveOwner.findProjectionOwner(edge, owners), index < 5 ? face : neighbor)
    })
    assert.ok(reads < 10 * count, `${reads} reads for ${count} edges`)
    // A copy of an edge belongs to the face with the same occurrence on the same surface.
    const occurrence = { id: 7, startVertexId: 1, endVertexId: 2, start: [0, 0, 0], end: [1, 0, 0] }
    const copy = structuredClone(occurrence)
    const [first, second] = [1, 2].map((radius) => ({
        surface: { type: 'sphere', radius, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] },
        faceBoundEdges: [[{ id: 7, startVertexId: 2, endVertexId: 1 }, { ...occurrence }]]
    }))
    const copies = new Map([[7, [first, second]]])
    assert.equal(StoredPcurveOwner.findProjectionOwner(copy, copies, structuredClone(second.surface)), second)
    assert.equal(StoredPcurveOwner.findProjectionOwner({ ...copy, end: [2, 0, 0] }, copies), null)
    assert.equal(StoredPcurveOwner.findProjectionOwner({ ...copy, id: 8 }, copies), null)
})

test('all wires of a cylinder are bounded with one pass over its edges', (t) => {
    withPerforatedFace('cylinder', 13, ({ face, surface, settings }) => {
        assert.ok(face.bounds.length > 8)
        const passes = t.mock.method(CylinderWirePcurveContext, 'buildContext')
        const bounds = resolveCylinderFaceWireBoundingUvs(face, surface, settings)
        assert.equal(passes.mock.callCount(), 1)
        const options = { ...settings, computedFace: face, computedFaceSameSense: face.sameSense }
        assert.deepEqual(
            bounds,
            face.bounds.map((bound) => resolveCylinderWirePcurveBoundingUvs(bound, surface, options))
        )
        assert.equal(passes.mock.callCount(), 1 + face.bounds.length)
        assert.ok(bounds.every((points) => points?.length >= 4))
    })
})

test('the wires of a sphere are read once for the tolerances of all its edges', () => {
    withPerforatedFace('sphere', 13, ({ face, surface, settings }) => {
        let reads = 0
        const bounds = face.bounds.map((bound) => ({
            ...bound,
            /**
             * Counts how often the wire is read.
             * @returns {object[]} Edges of the wire.
             */
            get edges() {
                reads += 1
                return bound.edges
            }
        }))
        const options = { ...settings, owningFace: { ...face, bounds } }
        // The two circles of the sphere need no measurement of a spline.
        const edges = face.bounds.flatMap((bound) => bound.edges).filter((edge) => edge.curveType !== 'CIRCLE')
        assert.equal(edges.length, 4 * 13)
        const [first, ...others] = edges.map((edge) => {
            const tolerance = resolveSphericalOwnerTolerance(edge, surface, options)
            assert.ok(tolerance > 0 && tolerance < 1e-3, `${tolerance}`)
            return reads
        })
        assert.ok(first <= 4 * face.bounds.length, `${first} reads for ${face.bounds.length} wires`)
        assert.ok(others.every((count) => count === first))
    })
})

test('the parameter curves of a torus are derived once for all its edges', (t) => {
    withPerforatedFace('torus', 13, ({ face, surface, settings }) => {
        const passes = t.mock.method(TorusFacePcurveContext, 'buildFacePcurveContext')
        const faceBoundEdges = face.bounds.map((bound) => bound.edges)
        const edges = faceBoundEdges.flat()
        const options = { ...settings, workingUnitScale: 1 }
        /**
         * Finds the curve of an edge.
         * @param {object} edge Edge of the face.
         * @param {object} [changes={}] Other settings.
         * @returns {object} Parameter curve.
         */
        const resolve = (edge, changes = {}) => {
            const owner = {
                edge,
                surface,
                faceBoundEdges,
                faceId: face.id,
                faceSameSense: face.sameSense,
                faceBoundSameSenses: face.bounds.map((bound) => bound.sameSense)
            }
            return TorusFacePcurveContext.resolveOwnerPcurve(owner, { ...options, ...changes })
        }
        const first = edges.map((edge) => resolve(edge))
        assert.ok(first.every(Boolean))
        assert.equal(passes.mock.callCount(), 1)
        // The repair of the topology can move a vertex of any edge. Then the curves are derived again.
        edges[0].start = edges[0].start.slice()
        assert.deepEqual(
            edges.map((edge) => resolve(edge)),
            first
        )
        assert.equal(passes.mock.callCount(), 2)
        StepMeshingScope.completeTopology()
        assert.deepEqual(
            edges.map((edge) => resolve(edge)),
            first
        )
        assert.equal(passes.mock.callCount(), 2)
        // Another precision can give other curves.
        const other = edges.map((edge) => resolve(edge, { modelPrecision: 1e-5 }))
        assert.ok(other.every(Boolean))
        assert.equal(passes.mock.callCount(), 3)
        assert.deepEqual(resolve(edges[0]), first[0])
    })
})

test('the seam between two circles around a bent pipe is derived once for all their edges', (t) => {
    const bytes = buildSplitMeridianTorusFixture({ scale: 1 })
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => {
            const { face, surface, settings } = transferFaces(bytes).find((transferred) => transferred.surface.type === 'torus')
            const passes = t.mock.method(TorusMeridianPcurveContext, 'buildToroidalMeridianPcurveContext')
            const faceBoundEdges = face.bounds.map((bound) => bound.edges)
            const owner = { surface, faceBoundEdges, faceId: face.id, faceSameSense: face.sameSense }
            const options = { ...settings, workingUnitScale: 1 }
            const walk = new WeakMap()
            for (const edge of faceBoundEdges.flat()) {
                const ends = TorusMeridianPcurveContext.listPartEnds(owner, edge.id, options, walk)
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                assert.ok(ends.length >= 2 && ends.length % 2 === 0)
                for (const { parameter, vertex } of ends) {
                    const point = CurveGeometry.evaluatePoint(curve, parameter)
                    assert.ok(Math.hypot(...point.map((value, axis) => value - vertex[axis])) < 1e-6)
                }
            }
            assert.equal(passes.mock.callCount(), 1)
            assert.deepEqual(TorusMeridianPcurveContext.listPartEnds(owner, -1, options, walk), [])
            // A pipe with a hole has no such seam.
            const pierced = { ...owner, faceBoundEdges: [...faceBoundEdges, faceBoundEdges[0]] }
            assert.deepEqual(TorusMeridianPcurveContext.listPartEnds(pierced, faceBoundEdges[0][0].id, options, walk), [])
            assert.equal(passes.mock.callCount(), 1)
        })
    )
})
