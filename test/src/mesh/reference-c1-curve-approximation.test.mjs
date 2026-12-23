import { C1CurveApproximation } from '../../../src/mesh/sampler/pcurves/ellipse-pcurves.mjs'
import { TorusIsoCircle } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/periodic-pcurve-wire.mjs'
import { Trigonometry } from '../../../src/brep/surfaces/analytic/numeric/elementary-functions.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

/** Reads the coordinate frame supplied to the curve approximation callback. */
function readCircleEvaluator(line) {
    const radius = Number(line.match(/radius=([^ ]+)/)[1])
    const [origin, xAxis, yAxis] = line.match(/frame=([^ ]+)/)[1].split(';').map((part) => part.split(',').map(Number))
    return (parameter, derivative) => {
        const cosine = radius * Trigonometry.cos(parameter)
        const sine = radius * Trigonometry.sin(parameter)
        return origin.map((value, axis) => derivative === 1
            ? -sine * xAxis[axis] + cosine * yAxis[axis]
            : cosine * xAxis[axis] + sine * yAxis[axis] + value)
    }
}

for (const options of [{}, { scale: 0.07 }, { scale: 0.7, rotated: true }, { scale: 2.4, reverseSurfaceReference: true }]) {
    test(`C1 Jacobi approximation retains reference connector coefficients ${JSON.stringify(options)}`, async () => {
        const logs = []
        const importer = await require(referenceModulePath)({ print: (line) => logs.push(line), printErr: () => {} })
        const result = importer.TraceStepTopology(buildSplitMeridianTorusFixture(options), { faceIds: [12], traceHealing: true })
        assert.equal(result.success, true)
        const circles = logs.filter((line) => line.startsWith('TRACE_BUILD_CURVE_CIRCLE '))
        assert.equal(circles.length, 1)
        const [origin, xAxis, yAxis, zAxis] = circles[0].match(/frame=([^ ]+)/)[1].split(';').map((part) => part.split(',').map(Number))
        const [pcurveOrigin] = circles[0].match(/pcurve=([^ ]+)/)[1].split(';').map((part) => part.split(',').map(Number))
        assert.deepEqual(TorusIsoCircle.buildVIsoCircle(result.faces[0].localTorus, pcurveOrigin), {
            origin, xAxis, yAxis, zAxis, radius: Number(circles[0].match(/radius=([^ ]+)/)[1])
        })
        const reference = result.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.localBspline)?.localBspline
        assert.ok(reference)
        const approximation = C1CurveApproximation.approximateC1Curve(reference.knots[0], reference.knots.at(-1), readCircleEvaluator(circles[0]))
        assert.equal(approximation.degree, reference.degree)
        assert.deepEqual(approximation.controlPoints, reference.controlPoints)
        assert.deepEqual(approximation.knots, reference.knots)
        assert.deepEqual(approximation.multiplicities, reference.multiplicities)
        assert.ok(approximation.maximumError <= 1e-5)
        const constructionError = Number(logs.find((line) => line.startsWith('TRACE_BUILD_CURVE_APPROX ')).match(/maximum-error=([^ ]+)/)[1])
        assert.equal(approximation.maximumError, constructionError)
    })
}
