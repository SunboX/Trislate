import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


/**
 * Builds a nonretained B-spline representation of a straight cylindrical generator.
 * @param {number} degree Curve degree.
 * @param {number} poleCount Number of collinear control points.
 * @param {number} angle Cylinder parameter locating the generator.
 * @param {number} height Generator length.
 * @returns {{edge: object, surface: object}} Edge without a transferred interval and its support.
 */
function buildGeneratorRail(degree, poleCount, angle, height) {
    const radius = 3.7
    const positions = Array.from({ length: poleCount }, (unused, index) => [
        radius * Math.cos(angle),
        radius * Math.sin(angle),
        height * index / (poleCount - 1)
    ])
    const spanCount = poleCount - degree
    const knots = Array.from({ length: spanCount + 1 }, (unused, index) => index / spanCount)
    const multiplicities = knots.map((unused, index) => index === 0 || index === knots.length - 1 ? degree + 1 : 1)
    const curve = {
        name: 'B_SPLINE_CURVE_WITH_KNOTS',
        linkedArgs: [
            '',
            degree,
            positions.map((point) => ({ name: 'CARTESIAN_POINT', linkedArgs: ['', point] })),
            '.UNSPECIFIED.',
            '.F.',
            '.F.',
            multiplicities,
            knots,
            '.UNSPECIFIED.'
        ]
    }
    return {
        edge: {
            id: 1,
            curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
            curve,
            start: positions[0],
            end: positions.at(-1),
            sameSense: true,
            curveMatchesEdgeOrientation: true
        },
        surface: {
            type: 'cylinder',
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            radius
        }
    }
}

test('nonretained cylindrical B-spline rails follow the reference curve walk independent of wire subdivision', () => {
    for (const [degree, poleCount, angle, height] of [
        [1, 14, 0.31, 2.4],
        [2, 15, 1.17, 7.3],
        [3, 19, 2.43, 0.8]
    ]) {
        const { edge, surface } = buildGeneratorRail(degree, poleCount, angle, height)
        for (const linearDeflection of [0.003, 0.04]) {
            const settings = { linearDeflection, angularDeflection: 0.5, minimumCurveLength: linearDeflection * 0.1 }
            // Curve tessellator delegates B-splines to tangential deflection sampling:
            // its straight-curve detection depends on geometry and degree, never the host wire size.
            const expected = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, settings)
            const fourEdgeWire = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings, false, false, false, 4, 2)
            const subdividedWire = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings, false, false, false, 6, 4)
            assert.deepEqual(fourEdgeWire, expected, `degree ${degree}, ${poleCount} poles, deflection ${linearDeflection}`)
            assert.deepEqual(fourEdgeWire, subdividedWire, 'splitting unrelated connectors must preserve the shared rail polygon')
        }
    }
})
