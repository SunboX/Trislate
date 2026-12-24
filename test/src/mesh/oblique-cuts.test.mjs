import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { buildColumn } from '../helpers/generated-columns.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'

const TAU = 2 * Math.PI
const settings = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
/** Start angle of the lower edge, angle from there to the start of the upper edge, and direction of the lower edge. */
const placements = [
    { start: 0, offset: 0, run: 1 },
    { start: 0, offset: 2, run: 1 },
    { start: 1.1, offset: 2, run: -1 },
    { start: 4, offset: -1.3, run: 1 }
]

test('the parts of an ellipse that a seam divides are refined between their own ends', () => {
    for (const placement of placements) {
        const { bytes } = buildColumn({ support: 'closed spline', slopes: [-0.3, 0.15], ...placement, hasSeam: false })
        const { face, surface, settings: meshing } = transferFaces(bytes, settings)[0]
        for (const { edges } of face.bounds) {
            const points = RuledEdgeSampling.sampleEdgePoints(edges[0], surface, meshing)
            const steps = points.map(([x, y], index) => {
                const [nextX, nextY] = points[(index + 1) % points.length]
                return Math.atan2(x * nextY - y * nextX, x * nextX + y * nextY)
            })
            const label = JSON.stringify(placement)
            const turn = steps.reduce((sum, step) => sum + step, 0)
            assert.ok(Math.abs(Math.abs(turn) - TAU) < 1e-9, `${label}: the edge runs through ${turn}`)
            assert.ok(
                steps.every((step) => step * turn > -1e-9 && Math.abs(step) < 2 * settings.angularDeflection),
                `${label}: ${steps}`
            )
        }
    }
})

for (const support of ['extrusion', 'closed spline', 'cylinder', 'turned line', 'turned line against the axis']) {
    test(`a column with oblique ends is closed, wherever its edges start: ${support}`, async () => {
        for (const slopes of [
            [0, 0],
            [0, 0.15],
            [-0.3, 0.15]
        ]) {
            for (const placement of placements) {
                const { bytes, area, volume } = buildColumn({ support, slopes, ...placement, hasSeam: false })
                const measures = MeshMeasures.ofResult(await ReadStepFile(bytes, settings))
                const label = JSON.stringify({ slopes, ...placement, measures })
                assert.equal(measures.borderSides, 0, label)
                assert.equal(measures.folded, 0, label)
                assert.ok(Math.abs(measures.area / area - 1) < 0.01, `${label}: area ${area}`)
                assert.ok(Math.abs(measures.volume / volume - 1) < 0.01, `${label}: volume ${volume}`)
            }
        }
    })
}
