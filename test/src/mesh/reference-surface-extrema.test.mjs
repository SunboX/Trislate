import { BsplineCurveGrid } from '../../../src/brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/** Restores signed zeros in compiled-reference captures of independent synthetic supports. */
function readReferenceStates(name) {
    return JSON.parse(readFileSync(new URL(`../helpers/${name}.json`, import.meta.url), 'utf8'), (key, value) =>
        value === '__negative_zero__' ? -0 : value
    )
}

/** Finds surface distance extrema on splines, extrusions and surfaces of revolution for pcurve projection. */
function project(surface, point, bounds) {
    if (surface.type === 'bspline_surface') return BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(surface, point, { bounds })
    if (surface.type === 'linear_extrusion') return BsplineSurfaceExtrema.projectPointToLinearExtrusionExtrema(surface, point, { bounds })
    const curve = surface.basisCurve
    return BsplineSurfaceExtrema.projectPointToSurfaceExtrema(
        surface,
        point,
        bounds,
        BsplineSurfaceExtrema.buildExtremaAxisParameters([], 0, bounds[0], 32),
        BsplineSurfaceExtrema.buildExtremaAxisParameters(
            BsplineSurfaceExtrema.resolveExtremaAxisKnots(curve.knots, curve.knotVector, curve.degree, curve.periodic),
            curve.degree,
            bounds[1],
            32
        ),
        null
    )
}

test('global surface projection retains reference ordered function states, distances and periodic roots', () => {
    // These traces cover swept and tensor-product surfaces. The solver retains the last
    // point from derivative evaluation even on failure. Periodic duplicates are removed
    // before the final normalization of the surface parameters.
    for (const { surface, bounds, samples } of readReferenceStates('reference-surface-extrema-states')) {
        const before = structuredClone({ surface, bounds, samples })
        for (const { point, solutions } of samples) {
            const actual = project(surface, point, bounds)
            assert.deepEqual(actual?.solutions ?? [], solutions, JSON.stringify({ type: surface.type, point }))
            let minimum = solutions[0]
            for (const solution of solutions) if (solution.distance < minimum.distance) minimum = solution
            assert.deepEqual(actual?.uv, minimum?.uv)
            assert.equal(actual?.distance, minimum?.distance)
        }
        assert.deepEqual({ surface, bounds, samples }, before)
    }
})

test('compact and expanded periodic knots produce the same reference global projection states', () => {
    for (const { surface, bounds, samples } of readReferenceStates('reference-surface-extrema-states')) {
        if (surface.type === 'bspline_surface' && !surface.uPeriodic && !surface.vPeriodic) continue
        if (surface.type !== 'bspline_surface' && !surface.basisCurve.periodic) continue
        const flatOnly = structuredClone(surface)
        if (flatOnly.type === 'bspline_surface') {
            delete flatOnly.uKnots
            delete flatOnly.vKnots
        } else {
            delete flatOnly.basisCurve.knots
        }
        const { point, solutions } = samples[1]
        assert.deepEqual(project(flatOnly, point, bounds)?.solutions ?? [], solutions)
    }
})

test('revolution seed grids match reference meridian batching across knot and period boundaries', () => {
    // The surface grid evaluator samples the B-spline meridian in batches because
    // independent per-UV adaptor calls choose different caches at singleton spans.
    for (const { surface, us, vs, grid } of readReferenceStates('reference-revolution-grid-states')) {
        const before = structuredClone({ surface, us, vs })
        const actual = BsplineCurveGrid.evaluateBsplineRevolutionGrid(surface, us, vs)
        assert.deepEqual(actual, grid)
        actual[0][0].fill(999)
        assert.deepEqual(BsplineCurveGrid.evaluateBsplineRevolutionGrid(surface, us, vs), grid)
        assert.deepEqual({ surface, us, vs }, before)
    }
})
