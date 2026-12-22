import { LiftedBsplinePcurve } from '../../../src/brep/pcurves/lifted-bspline-pcurve.mjs'
import { LiftedRuledPcurve } from '../../../src/brep/pcurves/lifted-ruled-pcurve-projection.mjs'
import { RuledPcurveAdaptor } from '../../../src/brep/pcurves/ruled-pcurve-adaptor.mjs'
import { CurveExtremaRoots } from '../../../src/brep/curves/curve-extrema-roots.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Creates a cubic pcurve with one interior C1 knot.
 * @param {number[]|null} weights Rational weights, or null for a polynomial curve.
 * @returns {object} Fresh pcurve with the domain [-1, 3].
 */
function ruledCurve(weights) {
    return {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: [
            [0.2, 1, 0],
            [1.3, -0.3, 0],
            [2.4, 0, 0],
            [8.2, 2, 0],
            [11.4, 1.4, 0],
            [14, 3, 0]
        ],
        weights,
        knotVector: [-1, -1, -1, -1, 0.7, 0.7, 3, 3, 3, 3],
        domain: [-1, 3]
    }
}

/**
 * Creates a ruled support in a tilted or an axis-parallel frame.
 * @param {'cylinder'|'cone'} type Support type.
 * @param {boolean} tilted Whether the frame is turned about two axes.
 * @returns {object} Surface descriptor in working units.
 */
function ruledSurface(type, tilted) {
    return {
        type,
        origin: tilted ? [4.25, -8, 2.5] : [0, 0, 0],
        xAxis: tilted ? [0.6, 0.8, 0] : [1, 0, 0],
        yAxis: tilted ? [0, 0, 1] : [0, 1, 0],
        zAxis: tilted ? [0.8, -0.6, 0] : [0, 0, 1],
        radius: 2.8,
        semiAngle: 0.375
    }
}

/**
 * Measures curve orthogonality residual from an allocated curve-on-surface state.
 * @param {{point: number[], d1: number[]}} state Position and first derivative.
 * @param {number[]} target Projected point.
 * @returns {number} Normalized distance derivative.
 */
function distanceDerivative({ point, d1 }, target) {
    const offset = (point[0] - target[0]) * d1[0] + (point[1] - target[1]) * d1[1] + (point[2] - target[2]) * d1[2]
    return offset / Math.sqrt(d1[0] * d1[0] + d1[1] * d1[1] + d1[2] * d1[2])
}

test('the packed ruled adaptor returns the bits of the ordinary lifted evaluator', () => {
    const targets = [
        [-2, 0.4, 1],
        [3, 7, -1]
    ]
    for (const type of ['cylinder', 'cone']) {
        for (const tilted of [false, true]) {
            const curve = ruledCurve(null)
            const surface = ruledSurface(type, tilted)
            const adaptor = RuledPcurveAdaptor.create(curve, surface)
            // Walk both spans forward and backward, so that the retained span changes in each direction.
            for (const parameter of [-0.99, -0.31, 0.69, 0.7, 0.71, 2.5, 2.999, 1.3, 0.2, -0.7]) {
                assert.deepEqual(adaptor.point(parameter), LiftedRuledPcurve.evaluateSurfaceCurve(curve, surface, parameter, 0).point)
                assert.equal(adaptor.moveTo(parameter), true)
                const state = LiftedRuledPcurve.evaluateSurfaceCurve(curve, surface, parameter, 1)
                for (const target of targets) {
                    assert.equal(adaptor.distanceDerivative(target), distanceDerivative(state, target))
                }
            }
        }
    }
})

test('the packed ruled adaptor leaves trim limits, invalid parameters and rational spans to the ordinary evaluator', () => {
    const surface = ruledSurface('cylinder', true)
    const polynomial = RuledPcurveAdaptor.create(ruledCurve(null), surface)
    for (const parameter of [-1, 3, -1.5, 3.5, NaN]) {
        assert.equal(polynomial.point(parameter), null)
        assert.equal(polynomial.moveTo(parameter), false)
    }
    const rational = RuledPcurveAdaptor.create(ruledCurve([1, 1.2, 0.75, 1.1, 0.9, 1]), surface)
    assert.equal(rational.point(0.1), null)
    assert.equal(rational.moveTo(0.1), false)
    assert.equal(RuledPcurveAdaptor.create({ ...ruledCurve(null), periodic: true }, surface), null)
})

test('packed and allocating queries of one ruled adaptor share the retained curve span', () => {
    const surface = { ...ruledSurface('cylinder', false), radius: 1 }
    // The support's axis is Z, so the lifted Z coordinate is the pcurve's V coordinate.
    const knot = 0.7
    const below = knot - 2 ** -53
    for (const sequence of [
        [0.1, below, knot, below, 2.1, below],
        [2.1, knot, below, 0.1, knot, below]
    ]) {
        const packed = RuledPcurveAdaptor.create(ruledCurve(null), surface)
        const allocating = RuledPcurveAdaptor.create(ruledCurve(null), surface)
        const mixed = RuledPcurveAdaptor.create(ruledCurve(null), surface)
        for (const [index, parameter] of sequence.entries()) {
            const expected = allocating.read(parameter, 1)[0][1]
            assert.equal(packed.point(parameter)[2], expected)
            assert.equal(index % 2 === 0 ? mixed.point(parameter)[2] : mixed.read(parameter, 0)[0][1], expected)
        }
    }
})

test('a lattice is skipped only when the root search would neither evaluate the function nor return a root', () => {
    const count = 20
    const samples = [-1, -1e-11, -0, 0, 1e-11, 1, NaN]
    const backgrounds = [1, -1]
    /**
     * Rejects any evaluation, because the search of a skipped lattice must not need one.
     * @returns {never} Never returns.
     */
    const unexpected = () => assert.fail('the skipped search evaluates its function')
    let skipped = 0
    let searched = 0
    for (const background of backgrounds) {
        for (const first of samples) {
            for (const second of samples) {
                for (const position of [0, 7, count - 1]) {
                    const lattice = new Array(count + 1).fill(background)
                    lattice[position] = first
                    lattice[position + 1] = second
                    if (CurveExtremaRoots.mayContainRoot(lattice)) {
                        searched += 1
                    } else {
                        skipped += 1
                        assert.deepEqual(CurveExtremaRoots.findRoots(unexpected, -2, 5, count / 2, 1e-9, unexpected, lattice), [])
                    }
                }
            }
        }
    }
    assert.ok(skipped > 0 && searched > 0)
    const crossing = Array.from({ length: count + 1 }, (_, index) => index - 7.5)
    assert.equal(CurveExtremaRoots.mayContainRoot(crossing), true)
    assert.equal(CurveExtremaRoots.mayContainRoot(crossing.toReversed()), true)
})

/**
 * Creates a biquadratic support with reduced-continuity knots in both directions.
 * @param {number} bulge Height of the alternating poles.
 * @returns {object} B-spline surface over the unit square.
 */
function splineSurface(bulge) {
    const knots = [0, 0, 0, 0.35, 0.6, 1, 1, 1]
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        controlPoints: Array.from({ length: 5 }, (_, u) => Array.from({ length: 5 }, (__, v) => [u * 2, v * 3, ((u + v) % 2) * bulge])),
        uKnotVector: knots,
        vKnotVector: knots.slice(),
        uDomain: [0, 1],
        vDomain: [0, 1]
    }
}

/**
 * Creates a cubic pcurve that crosses every interior knot of {@link splineSurface}.
 * @returns {object} Pcurve over [0, 2].
 */
function splineCurve() {
    return {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: [
            [0.05, 0.1, 0],
            [0.5, 0.15, 0],
            [0.45, 0.8, 0],
            [0.95, 0.9, 0]
        ],
        knotVector: [0, 0, 0, 0, 2, 2, 2, 2],
        domain: [0, 2]
    }
}

test('both endpoints of one lifted spline projector match independent projections in either order', () => {
    for (const bulge of [0, 1.5]) {
        const targets = [
            [0.2, 1.4, 0.5],
            [7.5, 9, -0.25],
            [3, 4, 1]
        ]
        const expected = targets.map((target) => LiftedBsplinePcurve.projectPcurve(splineCurve(), splineSurface(bulge), target, 1e-7))
        for (const order of [
            [0, 1, 2],
            [2, 1, 0]
        ]) {
            const project = LiftedBsplinePcurve.createPcurveProjector(splineCurve(), splineSurface(bulge), 1e-7)
            for (const index of order) {
                assert.deepEqual(project(targets[index]), expected[index])
            }
        }
        for (const { parameter } of expected) {
            assert.ok(parameter >= 0 && parameter <= 2)
        }
    }
    assert.equal(LiftedBsplinePcurve.createPcurveProjector({ type: 'line' }, splineSurface(0)), null)
    assert.equal(LiftedBsplinePcurve.createPcurveProjector(splineCurve(), { type: 'plane' }), null)
    assert.equal(LiftedBsplinePcurve.projectPcurve(splineCurve(), { type: 'plane' }, [0, 0, 0]), null)
})

test('an endpoint on the lifted spline needs neither the surface resolution nor the continuity intervals', () => {
    const curve = splineCurve()
    const surface = splineSurface(1.5)
    const corner = LiftedBsplinePcurve.projectPcurve(curve, surface, [-50, -50, 0], 1e-7).point
    let reads = 0
    const observed = { ...surface }
    Object.defineProperty(observed, 'uKnotVector', {
        enumerable: true,
        /**
         * Counts the reads of the support's U knots.
         * @returns {number[]} Flat U knots.
         */
        get() {
            reads += 1
            return surface.uKnotVector
        }
    })
    const project = LiftedBsplinePcurve.createPcurveProjector(curve, observed, 1e-7)
    assert.equal(project(corner).parameter, 0)
    const atEndpoint = reads
    project([3, 4, 1])
    const firstSearch = reads - atEndpoint
    reads = 0
    project([3, 4, 1])
    assert.ok(reads < firstSearch, `${reads} reads must not repeat the ${firstSearch} reads that include the preparation`)
})
