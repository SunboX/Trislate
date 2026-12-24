import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { ExtrusionPolygonBoundary } from '../../../src/mesh/sampler/extrusion/boundaries/complex-polygon.mjs'
import { DenseExtrusionStrips, sampleAnalyticExtrusionEdge } from '../../../src/mesh/sampler/extrusion/dense-strips.mjs'
import { buildColumn } from '../helpers/generated-columns.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'

const TAU = 2 * Math.PI
const HEIGHT = 5.65
const RADIUS = 2.6
const settings = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }

/** @type {[string, {minor?: number, slopes: number[]}][]} Columns by the name of their profile and ends. */
const columns = [
    ['circle cut at a right angle', { slopes: [0, 0] }],
    ['circle with an oblique end', { slopes: [0, 0.15] }],
    ['circle with two oblique ends', { slopes: [-0.3, 0.15] }],
    ['ellipse cut at a right angle', { minor: 1.9, slopes: [0, 0] }],
    ['narrow ellipse with an oblique end', { minor: 0.7, slopes: [0, 0.15] }]
]
/** Seam positions and edge directions. */
const placements = [0, 1.1, 4].flatMap((start) => [1, -1].map((run) => ({ start, run })))

for (const [name, shape] of columns) {
    test(`a column with the profile ${name} is closed, wherever its seam lies`, async () => {
        for (const placement of placements) {
            const label = `seam at ${placement.start}, direction ${placement.run}`
            const { bytes, area, volume } = buildColumn({ ...shape, ...placement })
            const result = await ReadStepFile(bytes, settings)
            const measures = MeshMeasures.ofResult(result)
            assert.equal(measures.borderSides, 0, label)
            assert.equal(measures.folded, 0, label)
            assert.ok(Math.abs(measures.area / area - 1) < 0.01, `${label}: area ${measures.area} instead of ${area}`)
            assert.ok(Math.abs(measures.volume / volume - 1) < 0.01, `${label}: volume ${measures.volume} instead of ${volume}`)
        }
    })

    test(`a seam does not add triangles to a wall with the profile ${name}`, async () => {
        for (const placement of placements) {
            /** @type {(hasSeam: boolean) => Promise<number>} Counts the triangles of the wall. */
            const count = async (hasSeam) => {
                const { bytes } = buildColumn({ ...shape, ...placement, hasSeam, hasCaps: false })
                const { meshes } = await ReadStepFile(bytes, settings)
                return meshes[0].index.array.length / 3
            }
            const [withSeam, withoutSeam] = [await count(true), await count(false)]
            assert.ok(withSeam <= 1.1 * withoutSeam, `seam at ${placement.start}: ${withSeam} triangles instead of ${withoutSeam}`)
        }
    })
}

test('a closed edge of an extruded face ends at its first vertex, one turn further', () => {
    for (const [name, shape] of columns) {
        for (const placement of placements) {
            const { bytes } = buildColumn({ ...shape, ...placement, hasCaps: false })
            const { face, surface, settings: meshing } = transferFaces(bytes, settings)[0]
            for (const edge of face.bounds[0].edges.filter((candidate) => candidate.curveType !== 'LINE')) {
                const samples = sampleAnalyticExtrusionEdge(edge, surface, meshing)
                const [first, last] = [samples[0], samples.at(-1)]
                assert.ok(samples.length > 10, name)
                assert.ok(Math.hypot(...first.position.map((value, axis) => value - last.position[axis])) < 1e-6, name)
                assert.ok(Math.abs(Math.abs(first.parameter - last.parameter) - TAU) < 1e-9, name)
                assert.ok(Math.abs(Math.abs(first.uv[0] - last.uv[0]) - TAU) < 1e-9, name)
                // The parameter curve is a spline through some projected points. Between them it only has to be much more exact
                // than the mesh.
                for (const { position, uv } of samples) {
                    const point = AnalyticGeometry.evaluateSurface(surface, uv).position
                    assert.ok(Math.hypot(...point.map((value, axis) => value - position[axis])) < settings.linearDeflection / 20, name)
                }
            }
        }
    }
})

test('an ordinary import keeps no log while it refines an extruded wall', () => {
    const { bytes } = buildColumn({ minor: 1.9, slopes: [0, 0.15], start: 1.1, run: 1, hasCaps: false })
    const { face, surface, settings: meshing } = transferFaces(bytes, settings)[0]
    const { triangulation } = DenseExtrusionStrips.buildLinearExtrusionStripTriangulation(face, surface, meshing)
    assert.ok(triangulation.interiorUvs.length > 0)
    assert.equal(triangulation.controlNodeDecisions, null)
    assert.deepEqual(triangulation.controlIterationTriangulations, [])
    assert.equal(triangulation.preControlPositions, undefined)
})

test('the grid of an extruded wall evaluates each profile point once, however high the wall is divided', () => {
    /** @type {(rows: number) => {evaluations: number, columns: number}} Chooses the grid of a wall with a number of rows. */
    const chooseGrid = (rows) => {
        let evaluations = 0
        const frame = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
        const basisCurve = {
            type: 'circle',
            ...frame,
            /** @returns {number} Radius, read twice for each point. */
            get radius() {
                evaluations += 0.5
                return RADIUS
            }
        }
        const surface = { type: 'linear_extrusion', basisCurve, extrusionVector: [0, 0, 1] }
        const boundary = [
            [0, 0],
            [TAU, 0],
            [TAU, HEIGHT],
            [0, HEIGHT]
        ]
        const uParams = Array.from({ length: 9 }, (unused, index) => (index * TAU) / 8)
        const vParams = Array.from({ length: rows }, (unused, index) => (index * HEIGHT) / (rows - 1))
        const nodes = ExtrusionPolygonBoundary.resolveAcceptedSurfaceNodeUvs(surface, boundary, uParams, vParams, {
            linearDeflection: 0.01,
            angularDeflection: 0.2
        })
        return { evaluations, columns: new Set(nodes.map(([u]) => u)).size }
    }
    const [low, high] = [chooseGrid(5), chooseGrid(50)]
    assert.ok(low.columns > 8)
    assert.equal(high.columns, low.columns)
    assert.equal(high.evaluations, low.evaluations)
})
