import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

/** Builds a closed polygon whose selected corners are circular fillets. */
function buildRoundedWire(mask, radius, angle) {
    const corners = [
        [0, 0], [4, 0], [4, 3], [0, 3]
    ]
    const records = []
    /** Applies the same planar placement to points and circle centers. */
    const rotate = (point) => [
        point[0] * Math.cos(angle) - point[1] * Math.sin(angle) + 2.7,
        point[0] * Math.sin(angle) + point[1] * Math.cos(angle) - 1.2,
        0
    ]
    for (let i = 0; i < corners.length; i += 1) {
        const previous = corners[(i + corners.length - 1) % corners.length]
        const corner = corners[i]
        const next = corners[(i + 1) % corners.length]
        const previousLength = Math.hypot(corner[0] - previous[0], corner[1] - previous[1])
        const nextLength = Math.hypot(next[0] - corner[0], next[1] - corner[1])
        const incoming = [(corner[0] - previous[0]) / previousLength, (corner[1] - previous[1]) / previousLength]
        const outgoing = [(next[0] - corner[0]) / nextLength, (next[1] - corner[1]) / nextLength]
        if (mask & (1 << i)) {
            const enter = [corner[0] - radius * incoming[0], corner[1] - radius * incoming[1]]
            const exit = [corner[0] + radius * outgoing[0], corner[1] + radius * outgoing[1]]
            const center = [enter[0] + radius * outgoing[0], enter[1] + radius * outgoing[1]]
            records.push(
                { point: enter, arc: { type: 'circle', center: rotate(center), radius, xAxis: [Math.cos(angle), Math.sin(angle), 0] } },
                { point: exit }
            )
        } else {
            records.push({ point: corner })
        }
    }
    const points = []
    const edgeCurves = {}
    const loop = []
    for (let i = 0; i < records.length; i += 1) {
        const current = records[i]
        const next = records[(i + 1) % records.length]
        loop.push(points.length)
        points.push(rotate(current.point))
        if (current.arc) edgeCurves[loop.at(-1)] = current.arc
        else {
            loop.push(points.length)
            points.push(rotate([(current.point[0] + next.point[0]) / 2, (current.point[1] + next.point[1]) / 2]))
        }
    }
    return createPlanarWireFixture(points, [loop], { edgeCurves }).bytes
}

test('rounded planar wires match reference complete mesh at varied curve budgets', async () => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    for (const [mask, radius, angle, parameters] of [
        [0, 0.1, 0, null],
        [1, 0.4, 0.27, null],
        [3, 0.1, 1.19, { angularDeflection: 0.37 }],
        [7, 0.8, 0, null],
        [10, 0.4, 0.27, { angularDeflection: 0.37 }],
        [15, 0.8, 1.19, null]
    ]) {
        const bytes = buildRoundedWire(mask, radius, angle)
        const expected = reference.ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(actual, expected, `mask ${mask}, radius ${radius}, angle ${angle}, parameters ${JSON.stringify(parameters)}`)
    }
})
