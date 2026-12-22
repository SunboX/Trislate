import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { BsplineWireOrientation } from '../../../src/mesh/sampler/bspline/face-orientation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pcurveWireArea } from '../../../src/brep/topology/wires/wire-area.mjs'
import { createPlanarWireClassifier } from '../../../src/brep/planar/wires/wire-classifier.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Creates independently varied compact bases and expanded periodic evaluation knots. */
function createCurve(degree, periodic, rational, shift, scale, manyKnots = false) {
    const knots = manyKnots
        ? Array.from({ length: 110 }, (_, index) => shift + index * 0.37)
        : periodic
          ? Array.from({ length: degree + 3 }, (_, index) => shift + index * 0.65)
          : [shift, shift + 0.37, shift + 1]
    const multiplicities = knots.map((_, index) =>
        periodic ? (index > 0 && index < knots.length - 1 && index % 2 ? 2 : 1) : index === 0 || index === knots.length - 1 ? degree + 1 : 1
    )
    const knotVector = periodic
        ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree)
        : knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
    const count = periodic ? multiplicities.slice(0, -1).reduce((sum, value) => sum + value, 0) : knotVector.length - degree - 1
    return {
        type: 'bspline_curve',
        degree,
        periodic,
        knots,
        multiplicities,
        knotVector,
        domain: [knots[0], knots.at(-1)],
        controlPoints: Array.from({ length: count }, (_, index) =>
            [0.2 + index * 0.37, Math.sin(index * 0.23), 0].map((value) => value * scale)
        ),
        ...(rational ? { weights: Array.from({ length: count }, (_, index) => 0.7 + index * 0.013) } : {})
    }
}

/** Accumulates sampled positions in the order used to calculate the signed wire area. */
function referenceArea(points) {
    let first = points[0],
        previous = first,
        area = 0
    for (const point of points) {
        area += ((previous[0] - point[0]) * (previous[1] + point[1])) / 2
        previous = point
    }
    return area + ((previous[0] - first[0]) * (previous[1] + first[1])) / 2
}

test('planar wire classifier samples the reference compact adaptor in both traversal directions', async () => {
    const referenceBuild = await referencePromise
    for (const curve of [createCurve(2, true, false, 0, 1), createCurve(3, true, true, -2, 1 / 25.4), createCurve(5, false, true, 0, 1)]) {
        const first = curve.domain[0] + 0.07
        const last = curve.domain[1] - 0.13
        const descriptor = { ...curve, domain: [first, last], controlPoints: curve.controlPoints.map((point) => point.slice(0, 2)) }
        const query = { curve: descriptor, point: [0.19, 0.29], lower: first, upper: last }
        const reference = referenceBuild.TracePlanarCurveProjection({ ...query, sampleParameters: [first] })
        assert.equal(reference.success, true)
        const count = reference.sampleCount * 4
        for (const reversed of [false, true]) {
            // The face classifier advances along the oriented edge before storing each sampled point.
            let parameter = reversed ? last : first
            const increment = (reversed ? first - last : last - first) / (count - 1)
            const parameters = []
            for (let i = 0; i < count; i += 1) {
                parameters.push(parameter)
                parameter += increment
            }
            const trace = referenceBuild.TracePlanarCurveProjection({ ...query, sampleParameters: parameters })
            assert.equal(trace.success, true)
            const expected = trace.evaluations.map((sample) => sample.d0Point)
            let index = 0
            const edge = {
                curve, curveType: 'bspline_curve', range: [first, last], reversed,
                /** Supplies the reference point evaluation at each corresponding adaptor parameter. */
                value2d(parameter) {
                    assert.equal(parameter, parameters[index])
                    return expected[index++].slice()
                }
            }
            const classifier = createPlanarWireClassifier([edge], { traversalEdges: [edge], retainPolygon: true })
            assert.deepEqual(classifier.points, expected)
        }
    }
})

test('wire area calculations preserve compact periodic knot counts, exact parameters and sampled positions', async () => {
    const referenceBuild = await referencePromise
    {
        const curves = []
        for (const degree of [2, 3, 5, 7])
            for (const periodic of [false, true])
                for (const rational of [false, true])
                    for (const shift of [-2, 0, 1000])
                        for (const scale of [1, 1 / 25.4]) curves.push(createCurve(degree, periodic, rational, shift, scale))
        curves.push(createCurve(3, false, false, 0, 1, true))
        for (const curve of curves) {
            const span = curve.domain[1] - curve.domain[0]
            for (const range of [
                curve.domain,
                [curve.domain[0] + span * 0.07, curve.domain[1] - span * 0.13],
                [curve.domain[0] - span * 0.2, curve.domain[1] + span * 0.3]
            ]) {
                const descriptor = { ...curve, domain: range, controlPoints: curve.controlPoints.map((point) => point.slice(0, 2)) }
                const query = { curve: descriptor, point: [0.19, 0.29], lower: range[0], upper: range[1] }
                const countReference = referenceBuild.TracePlanarCurveProjection({ ...query, sampleParameters: [range[0]] })
                assert.equal(countReference.success, true)
                const count = countReference.sampleCount > 2 ? countReference.sampleCount * 4 : countReference.sampleCount
                const step = (range[1] - range[0]) / (count - 1)
                const parameters = Array.from({ length: count }, (_, index) => (index === count - 1 ? range[1] : range[0] + step * index))
                const reference = referenceBuild.TracePlanarCurveProjection({ ...query, sampleParameters: parameters })
                assert.equal(reference.success, true)
                const points = reference.evaluations.map((sample) => sample.d0Point)
                for (const reversed of [false, true]) {
                    let queried = 0
                    const edge = {
                        curve,
                        curveType: 'bspline_curve',
                        range,
                        reversed,
                        /** Checks every sample parameter against the actual reference count. */
                        value2d(parameter) {
                            assert.equal(parameter, parameters[queried])
                            return points[queried++].slice()
                        }
                    }
                    const ordered = reversed ? points.toReversed() : points
                    const area = referenceArea(ordered)
                    assert.deepEqual(pcurveWireArea([edge]), area)
                    assert.equal(queried, count)
                    const bounds = reversed ? range.toReversed() : range
                    const wire = {
                        owner: { faceSameSense: true, faceBoundSameSenses: [true] },
                        boundIndex: 0,
                        chains: [
                            [
                                { pcurve: curve, parameter: bounds[0] },
                                { pcurve: curve, parameter: bounds[1] }
                            ]
                        ]
                    }
                    assert.deepEqual(BsplineWireOrientation.resolveMultiwireOrientations([wire]), [area < 0])
                }
            }
        }
    }
})

test('wire area retains reference point values when an adaptor reuses its output buffer', () => {
    const vertices = [[0, 0], [4, 1], [2, 3]]
    const scratch = new Float64Array(2)
    for (const reversed of [false, true]) {
        const edges = vertices.map((from, index) => {
            const to = vertices[(index + 1) % vertices.length]
            return {
                curveType: 'line',
                range: [0, 1],
                reversed,
                /**
                 * Supplies the basis-ordered endpoints through one reusable 2D buffer.
                 * @param {number} parameter Endpoint parameter, either zero or one.
                 * @returns {Float64Array} Borrowed coordinates valid until the next call.
                 */
                value2d(parameter) {
                    scratch.set((parameter === 0) !== reversed ? from : to)
                    return scratch
                }
            }
        })
        assert.equal(pcurveWireArea(edges), referenceArea(vertices))
    }
})
