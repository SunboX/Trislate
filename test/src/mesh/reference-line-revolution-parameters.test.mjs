import { RevolutionPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/revolution-interpolation.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { LineRevolutionGeometry } from '../../../src/brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveTransferredLineDirection } from '../../../src/brep/transfer/line-direction.mjs'

const line = { origin: [5.4, -2.3, 3.7], stepDirection: [-0.35, 0, 1], vectorMagnitude: 1, type: 'line' }
line.direction = resolveTransferredLineDirection(line)
const surface = { type: 'surface_of_revolution', origin: [1.1, -2.3, 3.7], zAxis: [0, 0, 1], basisCurve: line }

// Values captured independently from mesh output, point projection and Newton traces for this synthetic fixture.
// The diagnostic mesh's referenced geometry was checked against checked-in dist before use.
const referencePoints = [
    { uv: [0.26928571428571424, 0.7416367035145983], point: [5.008862556290172, -1.2211957934672923, 4.4] },
    { uv: [0.2430952380952381, 0.7416367035145983], point: [5.03577317414584, -1.3239290386073446, 4.4] },
    { uv: [0.2561904761904762, 1.4832734070291966], point: [4.785650431214249, -1.334556630925344, 5.1000000000000005] }
]

test('exact revolution meridians retain the reference degree-one pcurve', () => {
    const angle = 0.4
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        domain: [0, 1],
        knotVector: [0, 0, 0, 1, 1, 1],
        weights: null,
        controlPoints: [0, 1.4, 2.8].map((height) => [
            1.1 + (4.3 - 0.35 * height) * Math.cos(angle),
            -2.3 + (4.3 - 0.35 * height) * Math.sin(angle),
            3.7 + height
        ])
    }
    const pcurve = RevolutionPcurveInterpolation.buildInterpolatedProjectedSurfaceOfRevolutionCurveOnSurface(curve, surface)
    // The line fit accepts this exact meridian before polynomial approximation.
    assert.equal(pcurve.degree, 1)
    assert.equal(pcurve.controlPoints.length, 2)
    assert.deepEqual(pcurve.knotVector, [0, 0, 1, 1])
})

test('curved revolution pcurve interpolation retains the reference generated parameter lattice', () => {
    const angle = 0.4
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        domain: [0, 1],
        knotVector: [0, 0, 0, 1, 1, 1],
        weights: null,
        controlPoints: [0, 1.4, 2.8].map((height, index) => [
            1.1 + (4.3 - 0.35 * height + (index === 1 ? 0.05 : 0)) * Math.cos(angle),
            -2.3 + (4.3 - 0.35 * height + (index === 1 ? 0.05 : 0)) * Math.sin(angle),
            3.7 + height
        ])
    }
    const pcurve = RevolutionPcurveInterpolation.buildInterpolatedProjectedSurfaceOfRevolutionCurveOnSurface(curve, surface)
    // The topology trace for the synthetic meridian confirms degree 3,
    // 25 poles and these knots; the unperturbed control above instead has degree 1.
    assert.equal(pcurve.degree, 3)
    assert.equal(pcurve.controlPoints.length, 25)
    // Knot values captured independently after sampling and interpolation.
    // Dividing i by 22 first produces the adjacent binary64 values at these samples.
    assert.equal(pcurve.knotVector[8], 0.2272727272727273)
    assert.equal(pcurve.knotVector[18], 0.6818181818181819)
})

test('rotating a line around different axes preserves the reference position arithmetic', () => {
    for (let rotation = 0; rotation < 3; rotation += 1) {
        /** Applies a proper cyclic rotation to source and reference coordinates. */
        const rotate = (point) => point.map((unused, axis) => point[(axis + rotation) % 3])
        const rotated = {
            ...surface,
            origin: rotate(surface.origin),
            zAxis: rotate(surface.zAxis),
            basisCurve: { ...line, origin: rotate(line.origin), direction: rotate(line.direction) }
        }
        for (const { uv, point } of referencePoints) assert.deepEqual(AnalyticGeometry.evaluateSurface(rotated, uv).position, rotate(point))
    }
})

test('cached revolution endpoints retain Newton refinement after the extrema search', () => {
    const point = [1.8917404973999608, 0.924212614697868, 6.5]
    const seed = LineRevolutionGeometry.projectLineRevolutionParameters(surface, point)
    assert.deepEqual(seed, [1.33, 2.966546814058393])
    assert.deepEqual(LineRevolutionGeometry.refineLineRevolutionParameters(surface, point, seed), [1.33, 2.9665468140583933])
})

test('backward wire endpoints use the preceding analytic rail projection as a Newton seed', () => {
    const source = {
        type: 'surface_of_revolution',
        origin: [0, 48.26, 0],
        zAxis: [0, 1, 0],
        basisCurve: {
            type: 'line',
            origin: [101.30027564786239, 7.739889740855039, 0],
            direction: [-0.9284766908852662, 0.37139067635408646, 0]
        }
    }
    // Captures projections seeded with the previous UV during reversed-wire transfer.
    for (const { point, seed, uv } of [
        {
            point: [-18.907298126796242, 7.837146804760639, 99.27264580597499],
            seed: [4.524184751206055, 0.26187265889483796],
            uv: [4.524184751206027, 0.2618726588952414]
        },
        {
            point: [-52.794675076631194, 12.7, 71.5257455994292],
            seed: [4.076533697472782, 13.35550560352711],
            uv: [4.076533697472844, 13.355505603520195]
        }
    ]) {
        assert.deepEqual(LineRevolutionGeometry.refineLineRevolutionParameters(source, point, seed), uv)
    }
})

test('line-revolution projection retains the reference libm inverse-angle arithmetic', () => {
    const source = {
        type: 'surface_of_revolution',
        origin: [0, 48.26, 0],
        zAxis: [0, 1, 0],
        basisCurve: {
            type: 'line',
            origin: [101.30027564786239, 7.739889740855039, 0],
            direction: [-0.9284766908852662, 0.37139067635408646, 0]
        }
    }
    // Independent reference point projection extremum before any cached endpoint correction.
    assert.deepEqual(
        LineRevolutionGeometry.projectLineRevolutionParameters(source, [71.52574559942319, 12.7, -52.79467507662676]),
        [0.6358552829118457, 13.35550560352711]
    )
})

test('rotating meridian poles preserves reference translated points and independent storage', () => {
    for (const { uv, point } of referencePoints) {
        const basisPoint = line.origin.map((coordinate, axis) => line.direction[axis] * uv[1] + coordinate)
        const poles = [basisPoint, basisPoint]
        const rotated = LineRevolutionGeometry.rotateRevolutionMeridian(surface, poles, uv[0])
        assert.deepEqual(rotated, [point, point])
        rotated[0][0] = Infinity
        assert.deepEqual(rotated[1], point)
        assert.deepEqual(LineRevolutionGeometry.rotateRevolutionPoint(surface, basisPoint, uv[0]), point)
    }
})
