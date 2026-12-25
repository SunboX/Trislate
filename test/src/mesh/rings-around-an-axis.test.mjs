import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { RevolutionPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/revolution-interpolation.mjs'
import { PeriodicUv } from '../../../src/mesh/sampler/periodic/wire-domain.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { RevolvedPatch } from '../helpers/revolved-patch.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'

const TAU = 2 * Math.PI
const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
/** Radius at the profile parameter 0, and its growth and that of the height along the straight profile. */
const cone = { radius: 1, slope: Math.sin(0.6), rise: Math.cos(0.6) }
const starts = [0.4, -0.6, 2, 3, -3]

/**
 * Prepares wires on a cone that is written as a line around the Z axis.
 * @param {GeneratedStepFaces} file File under construction.
 * @param {number} radius Radius at the profile parameter 0, which is 0 for a cone with its tip there.
 * @returns {RevolvedPatch} Patch writer.
 */
function prepare(file, radius) {
    return RevolvedPatch.straight(file, [radius, 0], [radius + cone.slope, cone.rise])
}

/**
 * Writes a closed edge around the axis as one spline.
 * @param {GeneratedStepFaces} file File under construction.
 * @param {(angle: number) => number[]} evaluate Point of the edge at an angle around the axis.
 * @param {number} start Angle at which the edge starts.
 * @param {1|-1} direction Direction of the edge around the axis.
 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Edge.
 */
function writeRing(file, evaluate, start, direction) {
    /**
     * Evaluates the edge.
     * @param {number} parameter Angle from its start.
     * @returns {number[]} XYZ position.
     */
    const place = (parameter) => evaluate(start + direction * parameter)
    return file.edge(file.interpolated(place, 0, TAU, 64), place(0), place(0))
}

/**
 * Measures a closed curve.
 * @param {(angle: number) => number[]} evaluate Curve with the period of a full turn.
 * @returns {number} Length of one turn.
 */
function measureLength(evaluate) {
    const count = 4000
    const points = Array.from({ length: count + 1 }, (unused, index) => evaluate((TAU * index) / count))
    return points.slice(1).reduce((sum, point, index) => sum + Math.hypot(...point.map((value, axis) => value - points[index][axis])), 0)
}

/**
 * Imports a face and compares it with its measures.
 * @param {Uint8Array} bytes STEP file.
 * @param {{area: number, border: number}} expected Size of the face.
 * @param {string} name Name of the case.
 * @returns {Promise<void>} Resolves after the comparison with the default and with fine settings.
 */
async function assertFace(bytes, { area, border }, name) {
    for (const parameters of [null, fine]) {
        const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, parameters))
        const message = `${name}: ${JSON.stringify({ parameters, area, border, mesh })}`
        assert.ok(Math.abs(mesh.area - area) < 0.01 * area, message)
        assert.ok(Math.abs(mesh.border - border) < 0.01 * border, message)
        assert.ok(mesh.folded < 1e-3 * area, message)
    }
}

test('parameters around an axis stay continuous, however far they run', () => {
    const count = 40
    for (const turns of [1, -1, 2.3, 0.999]) {
        for (const start of [0, 0.4, 3, 5.9]) {
            const angles = Array.from({ length: count + 1 }, (unused, index) => start + (turns * TAU * index) / count)
            // A projection returns angles in one period.
            const samples = angles.map((angle) => ({ uv: [angle - TAU * Math.floor(angle / TAU + 0.5), 0] }))
            const unwrapped = PeriodicUv.unwrapCoordinates(samples, [true, false]).map(([u]) => u)
            const shift = unwrapped[0] - angles[0]
            assert.ok(Math.abs(shift / TAU - Math.round(shift / TAU)) < 1e-9, `${turns} turns from ${start}`)
            for (const [index, u] of unwrapped.entries()) {
                assert.ok(Math.abs(u - angles[index] - shift) < 1e-9, `${turns} turns from ${start}: ${u} at ${index}`)
            }
        }
    }
})

test('parameters along an arc move into one period together', () => {
    // The arc crosses both the start of the period and the half turn at which projections change their sign.
    const angles = Array.from({ length: 21 }, (unused, index) => 2.9 + 0.2 * index)
    const samples = angles.map((angle) => ({ uv: [angle > Math.PI ? angle - TAU : angle, 1] }))
    const unwrapped = PeriodicUv.unwrapCoordinates(samples, [true, false])
    for (const [index, [u, v]] of unwrapped.entries()) {
        assert.ok(Math.abs(u - angles[index]) < 1e-9, `${u} at ${index}`)
        assert.equal(v, 1)
    }
})

test('the parameter curve of a wave around a revolved line follows its edge', () => {
    for (const start of starts) {
        for (const direction of [1, -1]) {
            const file = new GeneratedStepFaces()
            const patch = prepare(file, cone.radius)
            /**
             * Evaluates a wave around the surface.
             * @param {number} angle Angle around the axis.
             * @returns {number[]} XYZ position.
             */
            const wave = (angle) => patch.point(angle, 3 + 0.4 * Math.sin(3 * angle))
            file.face(patch.revolution(), [[writeRing(file, wave, start, direction)]])
            const [{ face, surface, settings }] = transferFaces(file.bytes(), fine)
            // The importer recognizes the cone. The parameter curve belongs to the revolved line that the file describes.
            const source = surface.sourceSurfaceOfRevolution ?? surface
            const curve = AnalyticGeometry.describeCurve(face.bounds[0].edges[0].curve)
            const pcurve = RevolutionPcurveInterpolation.buildInterpolatedProjectedSurfaceOfRevolutionCurveOnSurface(
                curve,
                source,
                settings
            )
            const [first, last] = curve.domain
            for (let index = 0; index <= 100; index += 1) {
                const parameter = first + ((last - first) * index) / 100
                const uv = ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
                const { position } = AnalyticGeometry.evaluateSurface(source, uv)
                const gap = Math.hypot(...CurveGeometry.evaluatePoint(curve, parameter).map((value, axis) => value - position[axis]))
                assert.ok(gap < 1e-3, `Start ${start}, direction ${direction}: ${gap} at ${parameter}`)
            }
        }
    }
})

test('a band between two waves around a revolved line covers its area', async () => {
    const [low, high, amplitude] = [1, 4, 0.4]
    // The squares of both waves have the same mean, so the band has the area of an even one.
    const area = TAU * (cone.radius * (high - low) + (cone.slope * (high ** 2 - low ** 2)) / 2)
    for (const start of starts) {
        for (const hasSeam of [true, false]) {
            const file = new GeneratedStepFaces()
            const patch = prepare(file, cone.radius)
            const heights = [(angle) => low + amplitude * Math.sin(3 * angle), (angle) => high + amplitude * Math.sin(2 * angle + 1)]
            const waves = heights.map((height) => (angle) => patch.point(angle, height(angle)))
            const border = waves.reduce((sum, wave) => sum + measureLength(wave), 0)
            const [lower, upper] = waves.map((wave, index) => writeRing(file, wave, start, index === 0 ? 1 : -1))
            const seam = patch.meridian(start, ...heights.map((height) => height(start)))
            const wires = hasSeam ? [[lower, seam, upper, ...GeneratedStepFaces.reverse([seam])]] : [[lower], [upper]]
            file.face(patch.revolution(), wires)
            await assertFace(file.bytes(), { area, border }, `Start ${start}, ${hasSeam ? 'with' : 'without'} a seam`)
        }
    }
})

test('a pierced cone below a wave ends at its tip', async () => {
    const [height, amplitude] = [4, 1.2]
    const hole = { angle: 1.2, height: 0.4 * height, width: 0.5, size: 0.12 * height }
    for (const start of starts) {
        const file = new GeneratedStepFaces()
        const patch = prepare(file, 0)
        /**
         * Evaluates a wave around the surface.
         * @param {number} angle Angle around the axis.
         * @returns {number[]} XYZ position.
         */
        const wave = (angle) => patch.point(angle, height + amplitude * Math.sin(3 * angle))
        /**
         * Evaluates the border of the hole.
         * @param {number} parameter Angle around its center.
         * @returns {number[]} XYZ position.
         */
        const loop = (parameter) =>
            patch.point(hole.angle + hole.width * Math.cos(parameter), hole.height + hole.size * Math.sin(parameter))
        file.face(patch.revolution(), [[writeRing(file, wave, start, -1)], [writeRing(file, loop, 0, -1)]])
        const area = cone.slope * Math.PI * (height ** 2 + amplitude ** 2 / 2 - hole.width * hole.size * hole.height)
        await assertFace(file.bytes(), { area, border: measureLength(wave) + measureLength(loop) }, `Start ${start}`)
    }
})

test('a handle is closed when its turned circle lies slightly beside a plane through the axis', async () => {
    const [major, minor] = [1.45, 0.3]
    for (const tilt of [0, 4.5e-7, 2e-5, 1e-3]) {
        for (const angle of [1.2, Math.PI, 5]) {
            const file = new GeneratedStepFaces()
            /** @type {(point: number[], turn: number) => number[]} Turns a point around the Z axis. */
            const turn = ([x, y, z], by) => [x * Math.cos(by) - y * Math.sin(by), x * Math.sin(by) + y * Math.cos(by), z]
            // The circle starts next to the axis. Its plane is turned around the direction of the axis through its center.
            const reference = [-Math.cos(tilt), Math.sin(tilt), 0]
            const normal = [Math.sin(tilt), Math.cos(tilt), 0]
            const center = [major, 0, 1]
            const start = center.map((value, axis) => value + minor * reference[axis])
            /** @type {(by: number) => string} Writes the plane of the turned circle. */
            const place = (by) => file.placement(turn(center, by), turn(normal, by), turn(reference, by))
            /** @type {(by: number) => string} Writes the turned circle. */
            const circle = (by) => file.add(`CIRCLE('',${place(by)},${minor.toFixed(12)})`)
            const ends = [0, angle].map((by) => file.edge(circle(by), turn(start, by), turn(start, by)))
            const seam = file.arc([0, 0, 1], Math.hypot(start[0], start[1]), start, turn(start, angle))
            const axis = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)
            const surface = file.add(`SURFACE_OF_REVOLUTION('',${circle(0)},${axis})`)
            // The normal of the surface looks into the handle.
            file.face(surface, [[ends[0], seam, ...GeneratedStepFaces.reverse([seam, ends[1]])]], { sameSense: false })
            file.face(file.plane(place(angle)), [[ends[1]]])
            file.face(file.plane(place(0)), [GeneratedStepFaces.reverse([ends[0]])], { sameSense: false })
            const mesh = MeshMeasures.ofResult(await ReadStepFile(file.bytes(), fine))
            const volume = Math.PI * minor ** 2 * major * angle
            const message = JSON.stringify({ tilt, angle, volume, mesh })
            assert.equal(mesh.borderSides, 0, message)
            assert.ok(Math.abs(mesh.volume / volume - 1) < 0.05, message)
        }
    }
})
