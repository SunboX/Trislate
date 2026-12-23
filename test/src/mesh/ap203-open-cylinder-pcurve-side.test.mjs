import { linkCurveEntities } from '../helpers/curve-entities.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { sampleCylinderFaceFrontier } from '../../../src/mesh/sampler/cylinder/multiwire-frontier.mjs'

test('samples long diametric cylinder rails over the stored basis-curve range', () => {
    const surface = {
        type: 'cylinder',
        origin: [0, 0, 0],
        xAxis: [0, 0, -1],
        yAxis: [-1, 0, 0],
        zAxis: [0, 1, 0],
        radius: 0.15
    }
    const firstCircle = {
        type: 'circle',
        origin: [0, -0.01, 0],
        xAxis: [0, 0, -1],
        yAxis: [1, 0, 0],
        zAxis: [0, -1, 0],
        radius: 0.15
    }
    const secondCircle = {
        type: 'circle',
        origin: [0, -0.21, 0],
        xAxis: [0, 0, 1],
        yAxis: [1, 0, 0],
        zAxis: [0, 1, 0],
        radius: 0.15
    }
    const [firstCurve, secondCurve, firstLine, secondLine] = linkCurveEntities([
        firstCircle,
        secondCircle,
        { type: 'line', origin: [0, -0.01, -0.15], direction: [0, -1, 0] },
        { type: 'line', origin: [0, -0.01, 0.15], direction: [0, -1, 0] }
    ])
    const firstEdge = {
        id: 1,
        curveType: 'CIRCLE',
        curve: firstCurve,
        sameSense: true,
        curveMatchesEdgeOrientation: false,
        start: [0, -0.01, 0.15],
        end: [0, -0.01, -0.15]
    }
    const secondEdge = {
        id: 2,
        curveType: 'CIRCLE',
        curve: secondCurve,
        sameSense: false,
        curveMatchesEdgeOrientation: false,
        start: [0, -0.21, -0.15],
        end: [0, -0.21, 0.15]
    }
    const face = {
        sameSense: false,
        bounds: [
            {
                type: 'outer',
                sameSense: true,
                edges: [
                    firstEdge,
                    { id: 3, curveType: 'LINE', curve: firstLine, sameSense: true, start: firstEdge.end, end: secondEdge.start },
                    secondEdge,
                    {
                        id: 4,
                        curveType: 'LINE',
                        curve: secondLine,
                        curveMatchesEdgeOrientation: false,
                        sameSense: false,
                        start: secondEdge.end,
                        end: firstEdge.start
                    }
                ]
            }
        ]
    }
    const sample = sampleCylinderFaceFrontier(face, surface, {
        linearDeflection: 0.009,
        angularDeflection: 0.5,
        minimumCurveLength: 0.0009,
        averageBoundingBoxSize: 1,
        maxBoundingBoxSize: 1,
        boundingBoxGap: 1e-7,
        edgeSegmentOverrides: new Map(),
        edgeOwnerSurfaceTypes: new Map()
    })

    assert.equal(sample.positions.length, 28)
    assert.equal(sample.indices.length / 3, 26)
    assert.ok(sample.positions.every((position) => position[0] >= -1e-12))
    assert.ok(Math.max(...sample.positions.map((position) => position[0])) > 0.14)
})
