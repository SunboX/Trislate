import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectionGeometry } from '../../../src/mesh/sampler/bspline/projected-pcurves/derivative-state.mjs'
import { buildInterpolatedProjectedLinearExtrusionCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/extrusion-projection.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { ClosedExtrusionShell } from '../../../src/mesh/sampler/ruled-surfaces/strips/closed-linear-extrusion-shell.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const TAU = 2 * Math.PI
const RADIUS = 2.5
const precision = { modelPrecision: 1e-6, lengthUnitScale: 1 }
const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
/** Angles at which the wires start. The profile starts at the angle 0. */
const starts = Array.from({ length: 10 }, (_, index) => 0.2 + 0.62 * index)

/**
 * Transfers a face on the extrusion of a closed spline around the Z axis.
 * @param {string} name Name of the wires.
 * @param {number} start Angle at which the wires start.
 * @param {string} [support='extruded spline'] Name of the surface.
 * @returns {{face: object, surface: object, settings: object, area: number, border: number}} Face with its inputs and its size.
 */
function transfer(name, start, support = 'extruded spline') {
    const { bytes, area, border } = WireCombinations.build(support, name, { start })
    return { ...transferFaces(bytes, fine)[0], area, border }
}

/**
 * Writes the extrusion of a profile along the Z axis.
 * @param {GeneratedStepFaces} file File under construction.
 * @param {string} profile Curve reference.
 * @returns {string} Surface reference.
 */
function writeExtrusion(file, profile) {
    return file.add(`SURFACE_OF_LINEAR_EXTRUSION('',${profile},${file.add(`VECTOR('',${file.direction([0, 0, 1])},1.)`)})`)
}

/**
 * Says in a file that its splines are closed. Without this mark, only their poles show it.
 * @param {Uint8Array} bytes STEP file with closed splines only.
 * @returns {Uint8Array} Changed copy.
 */
function markClosed(bytes) {
    return new TextEncoder().encode(new TextDecoder().decode(bytes).replaceAll('.UNSPECIFIED.,.F.,.F.', '.UNSPECIFIED.,.T.,.F.'))
}

/**
 * Returns the profile of an extrusion after the transfer.
 * @param {(file: GeneratedStepFaces) => string} writeProfile Writer that returns the curve reference.
 * @param {boolean} [isMarked=false] Whether the file says that the profile is closed.
 * @returns {object} Curve of the surface.
 */
function transferProfile(writeProfile, isMarked = false) {
    const file = new GeneratedStepFaces()
    const corners = [
        [RADIUS, 0, 0],
        [RADIUS, 0, 1]
    ]
    file.face(writeExtrusion(file, writeProfile(file)), [[file.line(...corners), file.line(...corners.toReversed())]])
    return transferFaces(isMarked ? markClosed(file.bytes()) : file.bytes(), fine)[0].surface.basisCurve
}

/**
 * Evaluates the circle on which the profiles lie.
 * @param {number} angle Angle around the axis.
 * @returns {number[]} XYZ position.
 */
function circle(angle) {
    return [RADIUS * Math.cos(angle), RADIUS * Math.sin(angle), 0]
}

/**
 * Writes the circle as a spline whose last poles repeat the first ones.
 * @param {GeneratedStepFaces} file File under construction.
 * @returns {string} Curve reference.
 */
function writeOverlappingCircle(file) {
    return file.overlappingCircle([0, 0, 0], RADIUS)
}

/**
 * Transfers a surface around the Z axis whose profile is a circle written as a spline.
 * @param {boolean} isMarked Whether the file says that the spline is closed.
 * @returns {object} Surface.
 */
function describeExtrusion(isMarked) {
    return transfer('patch', 0.4, isMarked ? 'extruded spline' : 'extruded unmarked spline').surface
}

/**
 * Tests a wall between two closed spline edges on the extrusion of a closed profile.
 * @param {(file: GeneratedStepFaces) => string} writeProfile Writer that returns the reference of the profile.
 * @param {{evaluate: (angle: number) => number[], start: number, spans: number}[]} edges Lower and upper edge of the wall, each with the
 *     angle at which it starts.
 * @param {number} area Area of the wall.
 * @param {string} message Name of the case.
 * @returns {Promise<void>} Resolves after the wall was tested with and without a mark at its closed splines.
 */
async function assertWall(writeProfile, edges, area, message) {
    const file = new GeneratedStepFaces()
    const [lower, upper] = edges.map(({ evaluate, start, spans }) => [
        file.edge(file.interpolated(evaluate, start, start + TAU, spans), evaluate(start), evaluate(start))
    ])
    file.face(writeExtrusion(file, writeProfile(file)), [lower, GeneratedStepFaces.reverse(upper)])
    const bytes = file.bytes()
    const border = edges.reduce((sum, { evaluate }) => sum + measureLength(evaluate), 0)
    for (const contents of [bytes, markClosed(bytes)]) {
        const mesh = MeshMeasures.ofResult(await ReadStepFile(contents, fine))
        const details = `${message}: ${JSON.stringify({ isMarked: contents !== bytes, area, border, mesh })}`
        assert.ok(Math.abs(mesh.area - area) < 0.01 * area, details)
        assert.ok(Math.abs(mesh.border - border) < 0.01 * border, details)
        assert.equal(mesh.folded, 0, details)
    }
}

/**
 * Measures a closed curve.
 * @param {(angle: number) => number[]} evaluate Curve around the axis.
 * @returns {number} Length of one turn.
 */
function measureLength(evaluate) {
    const count = 4000
    const points = Array.from({ length: count + 1 }, (unused, index) => evaluate((TAU * index) / count))
    return points.slice(1).reduce((sum, point, index) => sum + Math.hypot(...point.map((value, axis) => value - points[index][axis])), 0)
}

/**
 * Tests that a parameter curve runs along its edge without a jump.
 * @param {object} pcurve Parameter curve on an extrusion around the Z axis.
 * @param {number} period Length of the first parameter for one turn.
 * @param {number[]} range First and last curve parameter.
 * @param {(parameter: number) => number[]} evaluate Edge.
 * @param {string} message Name of the case.
 * @returns {void}
 */
function assertContinuous(pcurve, period, [first, last], evaluate, message) {
    const count = 200
    let previous = null
    for (let index = 0; index <= count; index += 1) {
        const parameter = first + ((last - first) * index) / count
        const [u, v] = ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
        const [x, y, z] = evaluate(parameter)
        // Both profiles consist of equal spans of a circle, along which the angle grows almost evenly.
        const difference = u / period - Math.atan2(y, x) / TAU
        assert.ok(Math.abs(difference - Math.round(difference)) < 0.02, `${message}: U ${u} at ${[x, y, z]}`)
        assert.ok(Math.abs(v - z) < 1e-3, `${message}: V ${v} at the height ${z}`)
        assert.ok(previous === null || Math.abs(u - previous) < 0.03 * period, `${message}: jump from ${previous} to ${u}`)
        previous = u
    }
}

test('a closed profile starts again after its parameter range, whether or not the file says that it is closed', () => {
    for (const isMarked of [true, false]) {
        const profile = transferProfile((file) => file.interpolated(circle, 0, TAU, 24), isMarked)
        assert.equal(profile.periodic, true)
        assert.equal(ProjectionGeometry.resolveProfilePeriod(profile), 24)
        assert.equal(ProjectionGeometry.resolveProfilePeriod(describeExtrusion(isMarked).basisCurve), 1)
        assert.equal(ProjectionGeometry.resolveProfilePeriod(transferProfile(writeOverlappingCircle, isMarked)), 64)
    }
    assert.equal(ProjectionGeometry.resolveProfilePeriod({ type: 'circle' }), TAU)
    assert.equal(ProjectionGeometry.resolveProfilePeriod({ type: 'ellipse', domain: [1, 1 + TAU] }), TAU)
})

test('a profile that does not close keeps its ends', () => {
    /** @type {Record<string, (file: GeneratedStepFaces) => string>} */
    const profiles = {
        'an arc': (file) => file.interpolated(circle, 0, 5, 24),
        'a gap of a hundredth': (file) => file.interpolated(circle, 0, TAU - 0.01 / RADIUS, 24),
        'a part of a closed spline': (file) => {
            const ends = [3, 20].map((parameter) => `(PARAMETER_VALUE(${parameter}.))`).join()
            return file.add(`TRIMMED_CURVE('',${file.interpolated(circle, 0, TAU, 24)},${ends},.T.,.PARAMETER.)`)
        },
        'a straight line': (file) => file.interpolated((height) => [RADIUS, height, 0], 0, 1, 2)
    }
    for (const [name, writeProfile] of Object.entries(profiles)) {
        const profile = transferProfile(writeProfile)
        assert.ok(!profile.periodic && !profile.parameterPeriodic, name)
        assert.equal(ProjectionGeometry.resolveProfilePeriod(profile), null, name)
    }
    // A part of an ellipse ends at two different places. Its length is no period.
    assert.equal(ProjectionGeometry.resolveProfilePeriod({ type: 'ellipse', domain: [0, 4] }), null)
    assert.equal(ProjectionGeometry.resolveProfilePeriod({ type: 'circle', domain: [5, 8] }), null)
    assert.equal(ProjectionGeometry.resolveProfilePeriod({ type: 'line' }), null)
    assert.equal(ProjectionGeometry.resolveProfilePeriod(undefined), null)
})

for (const isMarked of [true, false]) {
    const profile = isMarked ? 'a profile that is marked as closed' : 'a closed profile without a mark'

    test(`the parameter curve of an arc continues across the start of ${profile}`, () => {
        const surface = describeExtrusion(isMarked)
        const period = ProjectionGeometry.resolveProfilePeriod(surface.basisCurve)
        for (const start of starts) {
            const { face } = transfer('wide patch', start)
            for (const edge of face.bounds[0].edges) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                if (curve.type !== 'circle') {
                    continue
                }
                const range = [0, 1.5 * Math.PI]
                const pcurve = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, surface, ...range, precision)
                const evaluate = CurveGeometry.evaluatePoint.bind(null, curve)
                assertContinuous(pcurve, period, range, evaluate, `Start ${start}`)
            }
        }
    })

    test(`the parameter curve of a wave continues across the start of ${profile}`, () => {
        const surface = describeExtrusion(isMarked)
        const period = ProjectionGeometry.resolveProfilePeriod(surface.basisCurve)
        for (const start of starts) {
            for (const width of [1, 4]) {
                /**
                 * Evaluates the wave.
                 * @param {number} angle Angle around the axis.
                 * @returns {number[]} XYZ position.
                 */
                const wave = (angle) => [RADIUS * Math.cos(angle), RADIUS * Math.sin(angle), 1 + 0.3 * Math.sin(3 * angle)]
                const file = new GeneratedStepFaces()
                const [first, last] = [start, start + width]
                file.face(file.plane(), [[file.edge(file.interpolated(wave, first, last, 24), wave(first), wave(last))]])
                const curve = AnalyticGeometry.describeCurve(transferFaces(file.bytes(), fine)[0].face.bounds[0].edges[0].curve)
                const pcurve = buildInterpolatedProjectedLinearExtrusionCurveOnSurface(curve, surface, precision)
                const evaluate = CurveGeometry.evaluatePoint.bind(null, curve)
                assertContinuous(pcurve, period, curve.domain, evaluate, `Start ${start}, width ${width}`)
            }
        }
    })
}

test('the border of a closed extrusion does not cross itself, wherever its seam lies', () => {
    for (const support of ['extruded spline', 'extruded unmarked spline']) {
        for (const start of starts) {
            const { face, surface, settings, area, border } = transfer('band', start, support)
            const sample = ClosedExtrusionShell.sampleClosedLinearExtrusionBsplineShell(face, surface, settings)
            const mesh = MeshMeasures.ofSample(sample)
            const message = `${support}, start ${start}: ${JSON.stringify({ area, border, mesh })}`
            assert.ok(Math.abs(mesh.area - area) < 0.01 * area, message)
            assert.ok(Math.abs(mesh.border - border) < 0.005 * border, message)
            assert.equal(mesh.folded, 0, message)
        }
    }
})

test('the sampler of closed extrusions leaves out bands whose edges start at different places', () => {
    const { face, surface, settings } = transfer('band with shifted edges', 0.4)
    assert.equal(ClosedExtrusionShell.sampleClosedLinearExtrusionBsplineShell(face, surface, settings).indices.length, 0)
})

test('a wall covers its area when its spline edges start at different places', async () => {
    const [width, depth, height] = [3.1, RADIUS, 3]
    /**
     * Creates an oval.
     * @param {number} z Height of its plane.
     * @returns {(angle: number) => number[]} Function that evaluates the oval.
     */
    const oval = (z) => (angle) => [width * Math.cos(angle), depth * Math.sin(angle), z]
    const area = height * measureLength(oval(0))
    /** @type {((file: GeneratedStepFaces) => string)[]} */
    const profiles = [
        (file) => file.interpolated(oval(0), 0, TAU, 16),
        (file) => file.add(`ELLIPSE('',${file.placement()},${width},${depth})`)
    ]
    for (const [lower, upper] of [
        [0, 0],
        [0.9, 0.9],
        [0, 1],
        [2, 5],
        [5.5, 0.3],
        [3.1, 3.2]
    ]) {
        const edges = [
            { evaluate: oval(0), start: lower, spans: 16 },
            { evaluate: oval(height), start: upper, spans: 16 }
        ]
        for (const [index, writeProfile] of profiles.entries()) {
            await assertWall(writeProfile, edges, area, `Profile ${index}, edges from ${lower} and ${upper}`)
        }
    }
})

test('a wall covers its area when an edge turns back at the seam', async () => {
    /** @type {((file: GeneratedStepFaces) => string)[]} */
    const profiles = [
        (file) => file.interpolated(circle, 0, TAU, 64),
        (file) => file.add(`CIRCLE('',${file.placement()},${RADIUS})`),
        writeOverlappingCircle
    ]
    for (const start of [2, 0.4]) {
        for (const shift of [0, 0.15]) {
            /**
             * Evaluates an edge that runs back and forth three times on its way around the axis.
             * @param {number} parameter Parameter from 0 to a full turn.
             * @returns {number[]} XYZ position.
             */
            const wave = (parameter) => {
                const [x, y] = circle(parameter - 0.6 * Math.sin(3 * parameter) + shift)
                return [x, y, 3 + 0.6 * Math.sin(parameter)]
            }
            const edges = [
                { evaluate: circle, start, spans: 64 },
                { evaluate: wave, start, spans: 96 }
            ]
            // The height of the wave is symmetrical, so that the wall has the area of an even one.
            for (const [index, writeProfile] of profiles.entries()) {
                await assertWall(writeProfile, edges, 3 * TAU * RADIUS, `Profile ${index}, start ${start}, shift ${shift}`)
            }
        }
    }
})

test('a face on a closed extrusion has the same fineness, wherever its wires start', async () => {
    for (const name of ['patch', 'wide patch', 'patch with a hole']) {
        const counts = []
        for (const start of starts) {
            const { bytes, area } = WireCombinations.build('extruded spline', name, { start })
            const result = await ReadStepFile(bytes, null)
            const mesh = MeshMeasures.ofResult(result)
            assert.ok(Math.abs(mesh.area - area) < 0.002 * area, `${name}, ${start}: ${mesh.area} instead of ${area}`)
            counts.push(result.meshes[0].index.array.length / 3)
        }
        assert.ok(Math.max(...counts) < 3 * Math.min(...counts), `${name}: ${counts}`)
    }
})
