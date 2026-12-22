import { TorusIsoCircle } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/iso-circle.mjs'
import { TorusSeamCurve } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/seam-curve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'

import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE
const band = new TextDecoder().decode(buildPeriodicNotchedTorusFixture({ seam: 0.73, lower: -0.65, upper: 0.83 }))
const bandFace = Number(band.match(/#(\d+)=ADVANCED_FACE/)[1])

for (const placement of [{}, { permutation: [2, 0, 1] }, { permutation: [1, 2, 0], translation: [2, -4, 1] }]) {
    test(`vertical torus seam retains the reference adaptor and C1 coefficients ${JSON.stringify(placement)}`, async () => {
        const logs = []
        const reference = await require(referenceModulePath)({ print: (line) => logs.push(line), printErr: () => {} })
        const result = reference.TraceStepTopology(buildStepFaceSubsetFixture(band, bandFace, placement), {
            faceIds: [bandFace],
            traceHealing: true
        })
        assert.equal(result.success, true)
        const line = logs.find((entry) => entry.startsWith('TRACE_BUILD_CURVE_CIRCLE '))
        assert.ok(line)
        const [origin, xAxis, yAxis, zAxis] = line
            .match(/frame=([^ ]+)/)[1]
            .split(';')
            .map((part) => part.split(',').map(Number))
        const [pcurveOrigin] = line
            .match(/pcurve=([^ ]+)/)[1]
            .split(';')
            .map((part) => part.split(',').map(Number))
        const surface = result.faces[0].localTorus
        assert.deepEqual(TorusIsoCircle.buildUIsoCircle(surface, pcurveOrigin), {
            origin,
            xAxis,
            yAxis,
            zAxis,
            radius: Number(line.match(/radius=([^ ]+)/)[1])
        })
        const expected = result.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.localBspline)?.localBspline
        assert.ok(expected)
        const actual = TorusSeamCurve.approximateSeamCurve(surface, pcurveOrigin[0], expected.knots[0], expected.knots.at(-1), {
            lengthUnitScale: 1
        })
        assert.deepEqual(actual.controlPoints, expected.controlPoints)
        assert.equal(actual.degree, expected.degree)
    })
}

for (const seam of [0.73, Math.PI, 4]) {
    test(`inserted torus seam chooses the reference isoline conversion or C1 fallback at phase ${seam}`, async () => {
        const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
        const topology = reference.TraceStepTopology(buildPeriodicNotchedTorusFixture({ seam }), { faceIds: [55] })
        assert.equal(topology.success, true)
        const face = topology.faces[0]
        const edge = face.wires.flatMap((wire) => wire.edges).find((entry) => entry.sourceId === 0 && entry.localBspline)
        assert.ok(edge)
        const expected = edge.localBspline
        const actual = TorusSeamCurve.buildMissingSeamCurve(
            { type: 'torus', ...face.localTorus },
            edge.uvEndpoints[0][0],
            edge.firstParameter,
            edge.lastParameter,
            false,
            { lengthUnitScale: 1 }
        )
        assert.ok(actual)
        assert.equal(actual.degree, expected.degree)
        assert.equal(actual.controlPoints.length, expected.controlPoints.length)
        for (let index = 0; index < expected.controlPoints.length; index += 1) {
            assert.ok(Math.hypot(...actual.controlPoints[index].map((value, axis) => value - expected.controlPoints[index][axis])) < 1e-12)
        }
    })
}
