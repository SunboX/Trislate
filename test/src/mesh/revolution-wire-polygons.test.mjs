import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AnalyticWireReplay } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { RevolvedPatch } from '../helpers/revolved-patch.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'

const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.1 }
const supports = {
    circle: { build: (file) => RevolvedPatch.circular(file, 4, 1.5), limits: [-0.8, 1.7] },
    spline: {
        build: (file) =>
            RevolvedPatch.cubic(file, [
                [2, 0],
                [3.5, 1],
                [1, 2],
                [2.5, 3.5]
            ]),
        limits: [0, 1]
    }
}

/**
 * Transfers one face on a surface of revolution.
 * @param {string} support Name of the meridian curve.
 * @param {boolean} sameSense Whether the face has the direction of its surface.
 * @param {boolean} isDivided Whether a vertex divides one parallel and one meridian.
 * @returns {{face: object, surface: object, settings: object}} Face with its inputs.
 */
function transfer(support, sameSense, isDivided) {
    const file = new GeneratedStepFaces()
    const { build, limits } = supports[support]
    const patch = build(file)
    const [low, high] = limits
    const middle = low + 0.4 * (high - low)
    const wire = isDivided
        ? [
              patch.parallel(low, 0.3, 1.1),
              patch.parallel(low, 1.1, 2.4),
              patch.meridian(2.4, low, high),
              patch.parallel(high, 2.4, 0.3),
              patch.meridian(0.3, high, middle),
              patch.meridian(0.3, middle, low)
          ]
        : patch.rectangle([0.3, 2.4], limits)
    file.face(patch.revolution(), [sameSense ? wire : GeneratedStepFaces.reverse(wire)], { sameSense })
    return transferFaces(file.bytes(), parameters)[0]
}

for (const support of Object.keys(supports)) {
    test(`the shared polygons around a face with a revolved ${support} need only the ends of the edges on the surface`, (t) => {
        const projection = t.mock.method(AnalyticGeometry, 'projectToSurface')
        for (const sameSense of [true, false]) {
            for (const isDivided of [false, true]) {
                const { face, surface, settings } = transfer(support, sameSense, isDivided)
                assert.equal(surface.type, 'surface_of_revolution')
                /**
                 * Replays the wire of the face.
                 * @param {object} [options] Options of the replay.
                 * @returns {{replay: object, projections: number}} Replay and the number of projections that it needed.
                 */
                const replay = (options) => {
                    projection.mock.resetCalls()
                    const result = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, sameSense, options)
                    return { replay: result, projections: projection.mock.callCount() }
                }
                const full = replay()
                const polygons = replay({ polygonsOnly: true })
                const message = JSON.stringify({ sameSense, isDivided, full: full.projections, polygons: polygons.projections })
                for (const field of ['edgePolygons', 'edgeSourceIndexes', 'edgeParameters']) {
                    assert.deepEqual(polygons.replay[field], full.replay[field], message)
                }
                assert.deepEqual(
                    polygons.replay.frontierLoop.map(({ position }) => position),
                    full.replay.frontierLoop.map(({ position }) => position),
                    message
                )
                assert.equal(polygons.replay.edgePolygons.length, isDivided ? 6 : 4)
                assert.ok(polygons.projections <= 2 * polygons.replay.edgePolygons.length, message)
                assert.ok(full.projections > 5 * polygons.projections, message)
            }
        }
    })
}

test('a face on another surface keeps its parameters when only its polygons are requested', () => {
    const file = new GeneratedStepFaces()
    const patch = RevolvedPatch.straight(file, [2, 0], [2, 1])
    file.face(file.add(`CYLINDRICAL_SURFACE('',${file.placement()},2.)`), [patch.rectangle([0.3, 2.4], [0, 3])])
    const [{ face, surface, settings }] = transferFaces(file.bytes(), parameters)
    assert.deepEqual(
        AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, true, { polygonsOnly: true }),
        AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, true)
    )
})
