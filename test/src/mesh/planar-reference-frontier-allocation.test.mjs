import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarAnalyticWire } from '../../../src/mesh/sampler/planar/loops/analytic-wire.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { triangulatePlanarWire } from '../../../src/mesh/sampler/planar/loops/loop-triangulation.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('planar frontier UV allocation is independent of endpoint identity metadata', async () => {
    const reader = await require(REFERENCE_MODULE)({ print: () => {}, printErr: () => {} })
    const points = [
        [0, 0, 0],
        [3, 0, 0],
        [4, 1, 0],
        [2, 3, 0],
        [0, 2, 0]
    ]
    const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3, 4]])
    const expected = reader.ReadStepFile(bytes, null).meshes[0]
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const { faces } = getRootFaces(linked, semantic)
    const settings = buildMeshingSettings(faces, null, semantic.units.length)
    const face = faces[0]
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const working = PlanarAnalyticWire.samplePlanarAnalyticWire(face, surface, settings)
    for (const identityMode of ['source', 'missing', 'distinct', 'repeated']) {
        const changed = {
            ...face,
            bounds: face.bounds.map((bound) => ({
                ...bound,
                edges: bound.edges.map((edge, index) => ({
                    ...edge,
                    startVertexId:
                        identityMode === 'source'
                            ? edge.startVertexId
                            : identityMode === 'distinct'
                              ? index * 2
                              : identityMode === 'missing'
                                ? undefined
                                : 1,
                    endVertexId:
                        identityMode === 'source'
                            ? edge.endVertexId
                            : identityMode === 'distinct'
                              ? index * 2 + 1
                              : identityMode === 'missing'
                                ? undefined
                                : 1
                }))
            }))
        }
        // The mesher passes only the sampled UV and XYZ coordinates to the vertex index.
        // Altering external endpoint labels therefore cannot alter allocation.
        const sampled = triangulatePlanarWire(changed, surface, working.samples, settings, working)
        const actual = {
            attributes: { position: { array: sampled.positions.flat() } },
            index: { array: sampled.indices }
        }
        assert.equal(actual.attributes.position.array.length, expected.attributes.position.array.length, identityMode)
        assert.deepEqual(positionKeys(actual), positionKeys(expected), identityMode)
        assert.deepEqual(triangleKeys(actual), triangleKeys(expected), identityMode)
    }
})

test('reference planar allocation retains curve nodes without cardinality-based duplicate padding', async (context) => {
    const reader = await require(REFERENCE_MODULE)({ print: () => {}, printErr: () => {} })
    const rounded = roundedPolygon(),
        spline = splinePolygon()
    for (const shape of [
        rounded,
        removeStraightVertex(rounded, 1),
        splitStraightEdge(rounded, 0),
        spline,
        removeStraightVertex(spline, 13),
        splitStraightEdge(spline, 7)
    ]) {
        await context.test(`${shape.points.length} edge wire`, async () => {
            for (const { scale, translation, offset } of [
                { scale: 1, translation: [0, 0], offset: 0 },
                { scale: 0.37, translation: [3.1, -2.7], offset: 3 },
                { scale: 2.6, translation: [-11.3, 5.8], offset: 7 }
            ]) {
                const points = shape.points.map((point) => transform(point, scale, translation))
                const curves = shape.curves.map(
                    (curve) =>
                        curve &&
                        (curve.type === 'circle'
                            ? { ...curve, center: transform(curve.center, scale, translation), radius: curve.radius * scale }
                            : { ...curve, poles: curve.poles.map((point) => transform(point, scale, translation)) })
                )
                const order = points.map((unused, index) => (index + offset) % points.length)
                const { bytes } = createPlanarWireFixture(points, [order], { edgeCurves: curves })
                const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02 * scale, angularDeflection: 0.4 }
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reader.ReadStepFile(bytes, parameters)
                assert.equal(actual.success, true)
                assert.equal(expected.success, true)
                assert.equal(actual.meshes.length, 1)
                assert.equal(expected.meshes.length, 1)
                const source = actual.meshes[0],
                    reference = expected.meshes[0]
                const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
                const semantic = SemanticDocumentBuilder.build(linked)
                const { faces } = getRootFaces(linked, semantic)
                const settings = buildMeshingSettings(faces, parameters, semantic.units.length)
                const sampled = SurfaceSampler.sample(faces[0], settings)
                assert.equal(
                    sampled.positions.length * 3,
                    reference.attributes.position.array.length,
                    `${points.length} source edges: sampler emits only registered reference nodes`
                )
                assert.equal(
                    source.attributes.position.array.length,
                    reference.attributes.position.array.length,
                    `${points.length} source edges, scale ${scale}, cyclic offset ${offset}: every reference frontier node exactly once`
                )
                assert.equal(source.index.array.length, reference.index.array.length)
                assert.deepEqual(positionKeys(source), positionKeys(reference))
                assert.deepEqual(triangleKeys(source), triangleKeys(reference))
                assert.deepEqual(source.attributes.normal.array, reference.attributes.normal.array)
            }
        })
    }
})

/** Builds a rounded rectangle with split straight sides: six lines and four circles. */
function roundedPolygon() {
    const points = [
        [1, 0],
        [2.5, 0],
        [4, 0],
        [5, 1],
        [5, 3],
        [4, 4],
        [2.5, 4],
        [1, 4],
        [0, 3],
        [0, 1]
    ].map(([x, y]) => [x, y, 0])
    const curves = Array(points.length).fill(null)
    for (const [index, center] of [
        [2, [4, 1, 0]],
        [4, [4, 3, 0]],
        [7, [1, 3, 0]],
        [9, [1, 1, 0]]
    ]) {
        curves[index] = { type: 'circle', center, radius: 1 }
    }
    return { points, curves }
}

/** Builds an irregular convex fourteen-sided wire with eight lines and six quadratic curves. */
function splinePolygon() {
    const points = Array.from({ length: 14 }, (unused, index) => {
        const angle = (index * 2 * Math.PI) / 14
        return [3 * Math.cos(angle), 2 * Math.sin(angle), 0]
    })
    const curves = points.map((first, index) => {
        if (index >= 6) return null
        const last = points[(index + 1) % points.length]
        const middle = first.map((coordinate, axis) => (coordinate + last[axis]) * (axis < 2 ? 0.51 : 0.5))
        return { type: 'bspline', poles: [first, middle, last] }
    })
    return { points, curves }
}

/** Splits one straight side without changing its geometry or the other curve descriptors. */
function splitStraightEdge(shape, index) {
    const first = shape.points[index],
        last = shape.points[(index + 1) % shape.points.length]
    const middle = first.map((coordinate, axis) => (coordinate + last[axis]) / 2)
    const points = shape.points.slice(),
        curves = shape.curves.slice()
    points.splice(index + 1, 0, middle)
    curves.splice(index + 1, 0, null)
    return { points, curves }
}

/** Removes a corner between straight sides to exercise a neighboring wire cardinality. */
function removeStraightVertex(shape, index) {
    const points = shape.points.slice(),
        curves = shape.curves.slice()
    points.splice(index, 1)
    curves.splice(index, 1)
    return { points, curves }
}

/** Applies a uniform size change and planar translation to a code-owned point. */
function transform(point, scale, translation) {
    return [point[0] * scale + translation[0], point[1] * scale + translation[1], 0]
}

/** Returns the retained vertex multiset, preserving any duplicate allocation. */
function positionKeys(mesh) {
    const values = mesh.attributes.position.array
    return Array.from({ length: values.length / 3 }, (unused, index) =>
        values
            .slice(index * 3, index * 3 + 3)
            .map((coordinate) => Math.round(coordinate * 1e8))
            .join(',')
    ).sort()
}

/** Returns complete oriented triangle-coordinate keys independently of node numbering. */
function triangleKeys(mesh) {
    const positions = mesh.attributes.position.array
    return Array.from({ length: mesh.index.array.length / 3 }, (unused, index) => {
        const [first, second, third] = mesh.index.array.slice(index * 3, index * 3 + 3).map((node) =>
            positions
                .slice(node * 3, node * 3 + 3)
                .map((coordinate) => Math.round(coordinate * 1e8))
                .join(',')
        )
        return [`${first}|${second}|${third}`, `${second}|${third}|${first}`, `${third}|${first}|${second}`].sort()[0]
    }).sort()
}
