import { PolygonInterference } from '../../../src/brep/topology/faces/polygon-interference.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


/** Creates a code-owned polygon with reference segment-deflection metadata. */
function polygon(points, deflection = 0, closed = false) {
    return { points, parameters: points.map((_, index) => index), deflection, closed }
}

test('transverse polygon segments report reference segment indexes and local fractions', () => {
    const result = PolygonInterference.compute(
        polygon([
            [0, 0],
            [2, 0]
        ]),
        polygon([
            [1, -1],
            [1, 1]
        ])
    )
    assert.deepEqual(result, {
        sectionPoints: [
            {
                point: [1, 0],
                first: { dimension: 2, segmentIndex: 1, parameter: 0.5 },
                second: { dimension: 2, segmentIndex: 1, parameter: 0.5 },
                incidence: 1
            }
        ],
        tangentZones: []
    })
})

test('collinear overlap retains reference tangent-zone endpoint classifications', () => {
    const result = PolygonInterference.compute(
        polygon(
            [
                [0, 0],
                [3, 0]
            ],
            0.01
        ),
        polygon([
            [1, 0],
            [2, 0]
        ])
    )
    assert.equal(result.sectionPoints.length, 0)
    assert.deepEqual(result.tangentZones, [
        [
            {
                point: [1, 0],
                first: { dimension: 2, segmentIndex: 1, parameter: 1 / 3 },
                second: { dimension: 3, segmentIndex: 1, parameter: 0 },
                incidence: 0
            },
            {
                point: [2, 0],
                first: { dimension: 2, segmentIndex: 1, parameter: 2 / 3 },
                second: { dimension: 3, segmentIndex: 2, parameter: 0 },
                incidence: 0
            }
        ]
    ])
})

test('self interference skips adjacent segments and retains the interior crossing', () => {
    const result = PolygonInterference.compute(
        polygon([
            [0, 0],
            [2, 2],
            [0, 2],
            [2, 0]
        ])
    )
    assert.equal(result.sectionPoints.length, 1)
    assert.equal(result.tangentZones.length, 0)
    assert.deepEqual(result.sectionPoints[0].point, [1, 1])
    assert.equal(result.sectionPoints[0].first.segmentIndex, 1)
    assert.equal(result.sectionPoints[0].second.segmentIndex, 3)
})

test('zero-length and separated segments do not create interference', () => {
    const segment = polygon([
        [0, 0],
        [1, 0]
    ])
    assert.deepEqual(
        PolygonInterference.compute(
            segment,
            polygon([
                [1, 2],
                [1, 2]
            ])
        ),
        { sectionPoints: [], tangentZones: [] }
    )
    assert.deepEqual(
        PolygonInterference.compute(
            segment,
            polygon([
                [0, 1],
                [1, 1]
            ])
        ),
        { sectionPoints: [], tangentZones: [] }
    )
})

for (const axis of [0, 1]) {
    test(`long subdivided collinear overlaps retain complete tangent ranges on axis ${axis}`, () => {
        const count = 128
        const first = polygon(
            Array.from({ length: count + 1 }, (_, index) => (axis === 0 ? [index, 0] : [0, index])),
            0.01
        )
        const second = polygon(
            Array.from({ length: count + 1 }, (_, index) => (axis === 0 ? [index + 0.25, 0] : [0, index + 0.25])),
            0.02
        )
        const actual = PolygonInterference.compute(first, second)
        assert.deepEqual(actual.sectionPoints, [])
        assert.equal(actual.tangentZones.length, 1, 'The shared interval must form one continuous tangent zone')
        const zone = actual.tangentZones[0]
        assert.equal(Math.min(...zone.map((point) => point.point[axis])), 0.25)
        assert.equal(Math.max(...zone.map((point) => point.point[axis])), count)
        for (const point of zone) {
            assert.equal(point.first.segmentIndex - 1 + point.first.parameter, point.point[axis])
            assert.equal(point.second.segmentIndex - 1 + point.second.parameter + 0.25, point.point[axis])
        }
        assert.deepEqual(PolygonInterference.compute(first, second), actual, 'The preceding tangent zone must not affect a later operation')
    })
}
