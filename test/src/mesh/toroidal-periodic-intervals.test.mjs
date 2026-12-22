import assert from 'node:assert/strict'
import test from 'node:test'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'

/**
 * Computes the integrated triangle area of one sampled face.
 *
 * @param {{positions: number[][], indices: number[]}} sample Sampled face mesh.
 * @returns {number} Integrated area in document units.
 */
function computeSampleArea(sample) {
    let area = 0
    for (let index = 0; index < sample.indices.length; index += 3) {
        const first = sample.positions[sample.indices[index]]
        const second = sample.positions[sample.indices[index + 1]]
        const third = sample.positions[sample.indices[index + 2]]
        const firstToSecond = second.map((value, axis) => value - first[axis])
        const firstToThird = third.map((value, axis) => value - first[axis])
        const cross = [
            firstToSecond[1] * firstToThird[2] - firstToSecond[2] * firstToThird[1],
            firstToSecond[2] * firstToThird[0] - firstToSecond[0] * firstToThird[2],
            firstToSecond[0] * firstToThird[1] - firstToSecond[1] * firstToThird[0]
        ]
        area += Math.hypot(cross[0], cross[1], cross[2]) * 0.5
    }
    return area
}

const patches = [
    ['high aspect ratio', { major: 50, minor: 0.25, u1: 0.9 }],
    ['both periodic cuts', { u0: 5.7, u1: 6.7, v0: 5.9, v1: 7 }],
    ['upper half-band', { u0: 0, u1: Math.PI, v0: 0, v1: Math.PI }],
    ['complement of the lower half-band', { v0: Math.PI, v1: 2 * Math.PI, sameSense: false }]
]

for (const [label, options] of patches) {
    for (const linearUnit of ['millimeter', 'inch']) {
        test(`toroidal ${label} retains exact endpoints and the selected periodic interval in ${linearUnit}`, async () => {
            const dimensions = { major: 4, minor: 1, u0: 0.4, u1: 1.8, v0: -0.6, v1: 0.5, ...options }
            const { major, minor, u0, u1, v0, v1 } = dimensions
            const bytes = buildToroidalRectangleFixture(dimensions)
            const { faces, settings, traced } = await traceGeneratedMesh(bytes, { linearUnit })
            const [face] = faces
            const sample = SurfaceSampler.sample(face, settings)
            assert.equal(sample.positions.length, traced.points.length)
            assert.equal(sample.indices.length, traced.triangles.length)
            for (const edge of face.bounds[0].edges) {
                assert.ok(sample.positions.some((point) => point.every((value, axis) => value === edge.start[axis])))
            }

            // Integrate the torus area element r(R + r cos v) over this rectangle.
            const rectangle = (u1 - u0) * minor * (major * (v1 - v0) + minor * (Math.sin(v1) - Math.sin(v0)))
            // On a reversed support the same wire bounds the complement of the rectangle.
            const area = dimensions.sameSense === false ? 4 * Math.PI ** 2 * major * minor - rectangle : rectangle
            const measured = computeSampleArea(sample)
            assert.ok(Math.abs(measured - area) < 0.02 * area, `area ${measured}, expected ${area}`)
        })
    }
}
