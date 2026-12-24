import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { PlainCoordinates } from '../../../src/brep/placement/transforms.mjs'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { ReplayPolygonPredicates } from '../../../src/mesh/sampler/bspline/polygons/polygon-predicates.mjs'
import {
    resolveCylinderFaceWireBoundingUvs,
    resolveCylinderWirePcurveBoundingUvs
} from '../../../src/mesh/sampler/cylinder/boundary-pcurves.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { resolveSphericalOwnerTolerance } from '../../../src/mesh/sampler/sphere/edge-amplification.mjs'
import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { PerforatedTube } from '../helpers/perforated-tube.mjs'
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

test('the parameter curves of a torus are kept for its other edges only after the repair', (t) => {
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
        const early = edges.map((edge) => resolve(edge))
        assert.ok(early.every(Boolean))
        assert.equal(passes.mock.callCount(), edges.length)
        StepMeshingScope.completeTopology()
        assert.deepEqual(
            edges.map((edge) => resolve(edge)),
            early
        )
        assert.equal(passes.mock.callCount(), edges.length + 1)
        // Another precision can give other curves. They replace the stored ones.
        const other = edges.map((edge) => resolve(edge, { modelPrecision: 1e-5 }))
        assert.ok(other.every(Boolean))
        assert.equal(passes.mock.callCount(), edges.length + 2)
        assert.deepEqual(resolve(edges[0]), early[0])
        assert.equal(passes.mock.callCount(), edges.length + 3)
    })
})
