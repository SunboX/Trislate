import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { ProjectionCurveSamples } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-curve-samples.mjs'
import { checkProjectedEndpointLine } from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/line-check.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { PcurveProjectionWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/interpolation-band-matrix.mjs'

/**
 * Builds a biquadratic single-span patch, optionally with a central bump.
 * @param {boolean} bump Whether to raise the middle pole out of the plane.
 * @returns {object} B-spline surface descriptor.
 */
function buildSurface(bump) {
    const controlPoints = []
    for (let uIndex = 0; uIndex < 3; uIndex += 1) {
        const row = []
        for (let vIndex = 0; vIndex < 3; vIndex += 1) {
            row.push([uIndex * 2, vIndex * 3, bump && uIndex === 1 && vIndex === 1 ? 1.5 : 0.1 * uIndex - 0.2 * vIndex])
        }
        controlPoints.push(row)
    }
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [3, 3],
        vMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints
    }
}

/**
 * Builds a two-span cubic curve; optional weights make it rational.
 * @param {number[][]} controlPoints Five Cartesian poles.
 * @param {number[]} domain Trimmed parameter interval.
 * @param {boolean} [rational=false] Whether to assign nonuniform weights.
 * @returns {object} B-spline curve descriptor.
 */
function buildCurve(controlPoints, domain, rational = false) {
    return {
        type: 'bspline_curve',
        degree: 3,
        domain,
        knots: [0, 0.5, 1],
        multiplicities: [4, 1, 4],
        knotVector: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
        controlPoints,
        weights: rational ? [1, 1.2, 0.9, 1.1, 1] : null
    }
}

const OBLIQUE = [
    [0.6, 0.9, 0.2],
    [1.4, 1.8, 0.6],
    [2.4, 2.9, 0.9],
    [3.0, 4.1, 0.5],
    [3.3, 5.1, 0.1]
]

test('consumers share a clamped point lattice only when all clamps agree', () => {
    for (const rational of [false, true]) {
        for (const domain of [
            [-0, 1],
            [0.2, 0.8],
            [0.5, 1]
        ]) {
            const curve = buildCurve(OBLIQUE, domain, rational)
            const lattice = ProjectionCurveSamples.sampleSharedBoundary(curve)
            assert.deepStrictEqual(lattice, ProjectionCurveSamples.sampleBoundary(curve, domain[0], domain[1]))
            assert.equal(lattice.length, ProjectionCurveSamples.resolveOrderedSampleCount(curve))
            assert.ok(Object.is(lattice[0].parameter, domain[0]))
            assert.ok(Object.is(lattice.at(-1).parameter, domain[1]))
            for (const { parameter, point } of lattice) {
                const expected = BsplineCurve.evaluateParametricPosition(curve, parameter)
                assert.ok(point.every((value, axis) => Object.is(value, expected[axis])))
            }
        }
    }
    const curve = buildCurve(OBLIQUE, [0, 1])
    assert.equal(ProjectionCurveSamples.sampleSharedBoundary({ ...curve, periodic: true }), null)
    assert.equal(ProjectionCurveSamples.sampleSharedBoundary({ ...curve, parameterPeriodic: true }), null)
    assert.equal(ProjectionCurveSamples.sampleSharedBoundary({ ...curve, domain: [0.3, 0.3] }), null)
    assert.equal(ProjectionCurveSamples.sampleSharedBoundary({ ...curve, domain: [0.6, 0.2] }), null)
    assert.equal(ProjectionCurveSamples.sampleSharedBoundary({ ...curve, type: 'line' }), null)
})

test('line fitting reads a supplied working lattice exactly like its own scaled evaluation', () => {
    const surface = buildSurface(false)
    for (const lengthUnitScale of [1, 25.4]) {
        for (const [controlPoints, uvs] of [
            // A chord that lies in the planar patch and one that leaves it.
            [
                Array.from({ length: 5 }, (_, i) => [0.4 + 0.6 * i, 0.6 + 1.2 * i, 0.02 + 0.01 * i - 0.08 * i]),
                [
                    [0.2, 0.2],
                    [0.8, 0.6]
                ]
            ],
            [
                OBLIQUE,
                [
                    [0.3, 0.3],
                    [0.85, 0.95]
                ]
            ]
        ]) {
            const curve = buildCurve(controlPoints, [0, 1])
            const options = { lengthUnitScale, modelPrecision: 1e-7 }
            const working = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, surface, options)
            const lattice = ProjectionCurveSamples.sampleSharedBoundary(working.curve)
            const expected = checkProjectedEndpointLine(curve, surface, uvs[0], uvs[1], 0, 1, options)
            assert.deepStrictEqual(checkProjectedEndpointLine(curve, surface, uvs[0], uvs[1], 0, 1, options, lattice), expected)
        }
    }
})

/**
 * Builds one projected pcurve, optionally forcing every consumer to evaluate its own points.
 * @param {import('node:test').TestContext} context Test context owning the temporary mock.
 * @param {object} curve Source curve.
 * @param {object} surface Support surface.
 * @param {object} options Projection options.
 * @param {boolean} share Whether the shared lattice is allowed.
 * @returns {{pcurve: object|null, shared: number}} Generated pcurve and the number of lattices handed out.
 */
function project(context, curve, surface, options, share) {
    const original = ProjectionCurveSamples.sampleSharedBoundary
    let shared = 0
    const mock = context.mock.method(ProjectionCurveSamples, 'sampleSharedBoundary', (working) => {
        const lattice = share ? original.call(ProjectionCurveSamples, working) : null
        shared += lattice ? 1 : 0
        return lattice
    })
    try {
        return { pcurve: BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, options), shared }
    } finally {
        mock.mock.restore()
    }
}

test('sharing the lattice leaves every projected pcurve and its retained endpoint state unchanged', (context) => {
    const bump = buildSurface(true)
    const plane = buildSurface(false)
    const cases = [
        // General walk over the bump.
        [buildCurve(OBLIQUE, [0, 1]), bump],
        [buildCurve(OBLIQUE, [0.1, 0.9], true), bump],
        // On the v = 0 boundary iso of the plane S(u, v) = (4u, 6v, 0.2u - 0.4v): isocurve detection samples.
        [
            buildCurve(
                Array.from({ length: 5 }, (_, i) => [0.1 + 0.45 * i, 0, 0.05 * (0.1 + 0.45 * i)]),
                [0, 1]
            ),
            plane
        ],
        // Near that iso but off it: the walk after a rejected iso.
        [
            buildCurve(
                Array.from({ length: 5 }, (_, i) => [0.1 + 0.45 * i, 0, 0.01 * (0.1 + 0.45 * i)]),
                [0, 1]
            ),
            plane
        ],
        // The image of the linear UV chord (0.1, 0.1)-(0.7, 0.8), accepted by line fitting.
        [
            {
                type: 'bspline_curve',
                degree: 1,
                domain: [0, 1],
                knots: [0, 1],
                multiplicities: [2, 2],
                knotVector: [0, 0, 1, 1],
                controlPoints: [
                    [0.4, 0.6, -0.02],
                    [2.8, 4.8, -0.18]
                ],
                weights: null
            },
            plane
        ]
    ]
    let sharedRuns = 0
    const kinds = new Set()
    for (const [curve, surface] of cases) {
        for (const lengthUnitScale of [1, 25.4]) {
            for (const reverseProjectionWalk of [false, true]) {
                const options = { modelPrecision: 1e-7, lengthUnitScale, reverseProjectionWalk }
                const ordinary = project(context, curve, surface, options, false)
                const shared = project(context, curve, surface, options, true)
                assert.equal(ordinary.shared, 0)
                sharedRuns += shared.shared
                assert.ok(ordinary.pcurve)
                kinds.add(
                    ordinary.pcurve.degree === 1 ? 'line' : ordinary.pcurve.controlPoints.every((pole) => pole[1] === 0) ? 'iso' : 'walk'
                )
                assert.deepStrictEqual(shared.pcurve, ordinary.pcurve)
                assert.deepStrictEqual(shared.pcurve.endpointLineProjectionState, ordinary.pcurve.endpointLineProjectionState)
            }
        }
    }
    assert.equal(sharedRuns, cases.length * 4)
    assert.deepStrictEqual([...kinds].sort(), ['iso', 'line', 'walk'], 'line fitting, isocurve detection and the walk all read the lattice')
})

test('the dense walk shares one options record whose precision is set for each sample before its projection', (context) => {
    const original = PcurveProjectionWalk.resolveWalkUv
    const seen = []
    context.mock.method(PcurveProjectionWalk, 'resolveWalkUv', function (...args) {
        const options = args[5]
        if (typeof options?.onProjectionResult === 'function') {
            seen.push({ options, maxPrecision: options.maxPrecision, parameter: args[2] })
        }
        return original.apply(this, args)
    })
    const curve = buildCurve(OBLIQUE, [0, 1])
    const options = { modelPrecision: 1e-7 }
    const samples = BsplinePcurveWalk.sampleExactProjectedPcurveUvs(curve, buildSurface(true), options)
    assert.ok(seen.length >= samples.length - 2)
    assert.ok(
        seen.every((call) => call.options === seen[0].options),
        'one record serves the whole walk'
    )
    assert.equal(options.maxPrecision, undefined, 'the caller options are not modified')
    // Interior stations receive linear tolerance + 1000 * gap of the preceding projection.
    for (const call of seen) {
        assert.ok(Number.isFinite(call.maxPrecision) && call.maxPrecision >= 1e-7)
    }
    assert.ok(new Set(seen.map((call) => call.maxPrecision)).size > 1, 'each sample carries its own precision')
})
