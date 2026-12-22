import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CircleSampleParameters } from '../../../src/mesh/sampler/sampling/circular-sample-parameters.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import { RuledBoundarySampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/loop-and-edge-sampling.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/**
 * Creates the stored interval for a circular arc joining the two shared vertices of a lens.
 * @param {number} offset Signed Y coordinate of the circle center in model units.
 * @param {number} side Starting X coordinate, either -1 or 1.
 * @param {number} id Topological edge identifier.
 * @returns {object} Oriented STEP edge with its transferred basis-curve range.
 */
function lensArc(offset, side, id) {
    const origin = [0, offset, 0]
    const placement = {
        name: 'AXIS2_PLACEMENT_3D',
        linkedArgs: [
            '',
            { name: 'CARTESIAN_POINT', linkedArgs: ['', origin] },
            { name: 'DIRECTION', linkedArgs: ['', [0, 0, 1]] },
            { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }
        ]
    }
    const first = Math.atan2(-offset, side)
    let last = Math.atan2(-offset, -side)
    if (last < first) {
        last += 2 * Math.PI
    }
    return {
        id,
        curve: { name: 'CIRCLE', linkedArgs: ['', placement, Math.hypot(1, offset)] },
        curveType: 'CIRCLE',
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: [first, last],
        // A healed physical vertex can differ slightly from the retained curve point evaluation.
        start: [side, 2e-8, 0],
        end: [-side, 2e-8, 0]
    }
}

test('planar arc wires retain the reference parameter interval, vertex coordinates and interior polygon in either traversal', () => {
    const surface = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    for (const [upper, lower] of [[0.3, -0.75], [0.7, -0.7], [0.9, -1.3]]) {
        for (const reversed of [false, true]) {
            for (const linearDeflection of [0.001, 0.02]) {
                const settings = { linearDeflection, angularDeflection: 0.5, minimumCurveLength: 0.0001, lengthUnitScale: 1 }
                let edges = [lensArc(upper, 1, 1), lensArc(lower, -1, 2)]
                if (reversed) {
                    edges = edges.toReversed().map((edge) => ({ ...edge, start: edge.end, end: edge.start, curveMatchesEdgeOrientation: false }))
                }
                const expected = []
                for (const edge of edges) {
                    const [first, last] = edge.transferredParameterRange
                    const trace = reference.TraceCircularCurveTessellation({
                        frame: { ...surface, origin: [0, edge.id === 1 ? upper : lower, 0] },
                        radius: edge.curve.linkedArgs[2],
                        first,
                        last,
                        linearDeflection,
                        angularDeflection: settings.angularDeflection,
                        minimumLength: settings.minimumCurveLength
                    })
                    assert.equal(trace.success, true)
                    const samples = reversed ? trace.points.toReversed() : trace.points
                    expected.push(edge.start, ...samples.slice(1, -1))
                }
                assert.deepEqual(RuledBoundarySampling.sampleLoopPoints({ edges }, surface, settings), expected)
            }
        }
    }
})

test('a circular edge on a cylinder keeps reference stations when minimum mesh size limits the lifted midpoint split', () => {
    const frame = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    for (const radius of [1, 2.4]) {
        for (const minimumLength of [0.001, 0.35, 0.8, 1.3]) {
            const linearDeflection = 0.005
            const trace = reference.TraceCircularCurveTessellation({
                frame, radius, first: 0, last: Math.PI, linearDeflection, angularDeflection: 0.5, minimumLength
            })
            assert.equal(trace.success, true)
            // The pcurve is U=t, V=0 on the cylinder containing the circle. Edge sampling
            // preserves this parameter sequence at every tested minimum mesh size.
            const evaluation = {
                /**
                 * Reads the stored horizontal 2D line on the cylinder.
                 * @param {number} t Curve parameter in radians.
                 * @returns {number[]} Angular and axial coordinates.
                 */
                evaluateUv(t) {
                    return [t, 0]
                }
            }
            for (const scale of [1, 25.4, 1000]) {
                const settings = { linearDeflection: linearDeflection / scale, minimumCurveLength: minimumLength / scale, lengthUnitScale: scale }
                const surface = { ...frame, type: 'cylinder', radius: radius / scale }
                assert.deepEqual(TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(trace.parameters, {}, surface, settings, { evaluation }), trace.parameters)
                const original = {
                    ...settings,
                    workingMinimumCurveLength: minimumLength,
                    workingMinimumCurveLengthSource: settings.minimumCurveLength
                }
                const working = TangentialDeflection.workingSplitSettings(original, scale, linearDeflection)
                assert.equal(working.minimumCurveLength, minimumLength)
                const changed = TangentialDeflection.workingSplitSettings({ ...original, minimumCurveLength: 2 * minimumLength }, scale, linearDeflection)
                assert.equal(changed.minimumCurveLength, 2 * minimumLength * scale)
            }
        }
    }
})

test('analytic edge sampling publishes the reference working polygon at its own length scale', () => {
    const frame = { origin: [0, 0.3, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    for (const scale of [1, 25.4]) {
        for (const closed of [false, true]) {
            const edge = lensArc(0.3, 1, 1)
            const radius = edge.curve.linkedArgs[2]
            // This walk starts from an ordinary transferred circle with no separately stored cut.
            delete edge.transferredParameterRange
            edge.start = [0, 0.3 + radius, 0]
            edge.end = closed ? edge.start.slice() : [-radius, 0.3, 0]
            const settings = { linearDeflection: 0.004, angularDeflection: 0.4, minimumCurveLength: 0.0001, lengthUnitScale: scale }
            const points = RuledEdgeSampling.sampleAnalyticEdgePoints(edge, { ...frame, type: 'plane' }, settings)
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            const parameters = points.map((point) => CircleSampleParameters.getRetainedParameter(point, circle))
            const trace = reference.TraceCircularCurveTessellation({
                frame: { ...frame, origin: frame.origin.map((value) => value * scale) },
                radius: radius * scale,
                first: Math.PI / 2,
                last: closed ? 5 * Math.PI / 2 : Math.PI,
                linearDeflection: settings.linearDeflection * scale,
                angularDeflection: settings.angularDeflection,
                minimumLength: settings.minimumCurveLength * scale
            })
            assert.equal(trace.success, true)
            assert.deepEqual(parameters, trace.parameters)
            assert.deepEqual(points.slice(1, -1).map((point) => WorkingPoint.read(point, scale)), trace.points.slice(1, -1))
            assert.deepEqual(WorkingPoint.read(points[0], scale), edge.start.map((value) => value * scale))
            assert.deepEqual(WorkingPoint.read(points.at(-1), scale), edge.end.map((value) => value * scale))
        }
    }
})
