import { AdjacentPlanarWireHealing } from '../../../src/brep/planar/healing/adjacent-wire-healing.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)

/** Builds a generated quadratic spatial curve, with the same parameterization on its plane. */
function makeCurve(height) {
    return {
        type: 'bspline_curve',
        degree: 2,
        knots: [0, 1],
        multiplicities: [3, 3],
        knotVector: [0, 0, 0, 1, 1, 1],
        controlPoints: [[0, 0, height], [0.2, 0.12, height], [0.4, 0, height]],
        domain: [0, 1]
    }
}

/** Supplies the retained forward 2D curve, including the second derivative used by polygon/root refinement. */
function adapt(curve) {
    return {
        ...curve,
        /** Evaluates the reference 2D curve adaptor in its natural domain. */
        value(parameter) {
            return BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain).slice(0, 2)
        },
        /** Evaluates the tangent and curvature for the reference transition classification. */
        derivatives(parameter) {
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                adaptorBounds: curve.domain,
                clampParameter: false
            })
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}

/**
 * Runs the shared-vertex repair on two ordered physical edge occurrences.
 * @param {[number, number, boolean?]} first Start, end and optional reversed flag on the first curve.
 * @param {[number, number, boolean?]} second Trim and orientation on the second curve.
 * @param {number} sharedParameter First curve parameter of the shared vertex.
 * @param {number} height Offset of the second curve in working units.
 * @returns {{parameters: number[], tolerances: number[], gapChecks: number}} Selected crossing, repaired tolerances and UV gap tests.
 */
function repair(first, second, sharedParameter, height) {
    const flat = makeCurve(0)
    const lifted = makeCurve(height)
    const pcurve = adapt(flat)
    const observed = []
    /** Samples positions on the 3D B-spline in working coordinates. */
    const point = (curve, parameter) => BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false })
    const shared = { id: 2, point: point(flat, sharedParameter), tolerance: 0.02 }
    /** Builds an occurrence whose first and last vertices follow its wire orientation. */
    function edge(id, spatial, trim, isFirst) {
        const [start, end, reversed = false] = trim
        const outer = {
            id: isFirst ? 1 : 3,
            point: point(spatial, isFirst === reversed ? end : start),
            tolerance: 1e-7
        }
        return {
            id, curve: pcurve, pcurve, range: [start, end], reversed, vertices: isFirst ? [outer, shared] : [shared, outer],
            value2d: pcurve.value,
            /** Records the 3D curve parameter selected by wire analysis before local deviation checks. */
            value3d(parameter) {
                observed.push(parameter)
                return point(spatial, parameter)
            }
        }
    }
    const state = { scale: 1, edgeToleranceById: new Map([[1, 1e-7], [2, 1e-7]]), vertexToleranceById: new Map() }
    let gapChecks = 0
    AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances(
        [[edge(1, flat, first, true), edge(2, lifted, second, false)]],
        { modelPrecision: 1e-3 },
        state,
        (tolerance) => {
            gapChecks += 1
            return 2 * tolerance
        }
    )
    return { gapChecks, parameters: observed.slice(0, 2), tolerances: [shared.tolerance, ...state.edgeToleranceById.values()] }
}

test('adjacent B-spline overlap repair reads the ordered reference segment endpoint and both physical curves', async () => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const curve = makeCurve(0)
    const descriptor = { ...curve, controlPoints: curve.controlPoints.map((point) => point.slice(0, 2)) }
    // Each tolerance triplet is from intersecting edge repair on the generated boundary representation.
    const cases = [
        [[0, 0.75], [0.25, 1], 0.58, 0, [0.029664143698299828, 1e-7, 0.029664143698299828]],
        [[0.25, 1, true], [0, 0.75, true], 0.55, 0.006, [0.02981185505741911, 0.02981185505741911, 0.005997964906782231]],
        [[0, 1, true], [0.25, 0.75], 0.5, 0.006, [0.07125696194989257, 0.07125696194989257, 0.025917372028639918]],
        [[0, 1], [0, 1, true], 1, 0, null],
        [[0, 0.5], [0.5, 1], 0.5, 0.006, null],
        [[0, 0.3], [0.6, 1], 0.45, 0, null]
    ]
    for (const [first, second, vertexParameter, height, tolerances] of cases) {
        const intersection = reference.TracePlanarCurveIntersection({
            firstCurve: descriptor,
            secondCurve: descriptor,
            firstRange: first.slice(0, 2),
            secondRange: second.slice(0, 2)
        })
        assert.equal(intersection.success, true)
        const actual = repair(first, second, vertexParameter, height)
        // Wire analysis checks for a gap only at an accepted interior transition, once for this pair.
        assert.equal(actual.gapChecks, tolerances ? 1 : 0)
        if (tolerances) {
            assert.equal(intersection.segments.length, 1)
            const [overlap] = intersection.segments
            assert.deepEqual(actual.parameters, [overlap[1], overlap[3]])
        } else {
            assert.deepEqual(actual.parameters, [])
        }
        assert.deepEqual(actual.tolerances, tolerances ?? [0.02, 1e-7, 1e-7])
    }
})
