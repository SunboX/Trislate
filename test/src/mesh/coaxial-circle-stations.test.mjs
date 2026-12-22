import assert from 'node:assert/strict'
import test from 'node:test'

import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { ReadStepFile } from '../../../src/index.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { CircularOwnerSplits } from '../../../src/mesh/sampler/pcurves/circular-owner-surface-splits.mjs'
import { CoaxialCircleStations } from '../../../src/mesh/sampler/pcurves/coaxial-circle-stations.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'

const CIRCLES = StepEntityLinker.link(
    parseStep(`ISO-10303-21; HEADER; ENDSEC; DATA;
#1=CARTESIAN_POINT('',(1.,2.,3.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=CIRCLE('',#4,5.);
#6=CIRCLE('',#4,5.);
ENDSEC; END-ISO-10303-21;`)
).entities
const EDGE = { id: 5, curve: CIRCLES.get(5) }
const CYLINDER = { type: 'cylinder', origin: [1, 2, -4], zAxis: [0, 0, 1], radius: 5 }
const CONE = { type: 'cone', origin: [1, 2, 0], zAxis: [0, 0, 1], radius: 5 - 3 * Math.tan(0.4), semiAngle: 0.4 }
const SETTINGS = { lengthUnitScale: 1, modelPrecision: 1e-7, repairPrecision: 1e-7 }
const DEFLECTION = 0.1
// The step whose sagitta on the radius 5 equals half the deflection.
const LIMIT = 2 * Math.acos(1 - DEFLECTION / 2 / 5)

/**
 * Asks whether one owner of the circle with radius 5 can be skipped.
 * @param {{surface?: object, edge?: object, step?: number, settings?: object, deflection?: number}} [changes={}] Differences to a cylinder
 *     through the circle and a step just below the limit.
 * @returns {boolean} Whether the current stations are sufficient.
 */
function areSufficient({ surface = CYLINDER, edge = EDGE, step = LIMIT * (1 - 1e-5), settings = SETTINGS, deflection = DEFLECTION } = {}) {
    // Only one evaluation scope gives the edge and the caller the same curve descriptor.
    return withMeshEvaluationScope(() =>
        CoaxialCircleStations.areSufficient({ edge, surface }, AnalyticGeometry.describeCurve(EDGE.curve), step, settings, deflection)
    )
}

test('a coaxial cylinder or cone adds no station while the sagitta stays below half the deflection', () => {
    for (const [reason, surface] of [
        ['cylinder', CYLINDER],
        ['cylinder with a reversed axis', { ...CYLINDER, zAxis: [0, 0, -1] }],
        ['cone', CONE],
        ['cone with a reversed axis', { ...CONE, origin: [1, 2, 6], zAxis: [0, 0, -1] }],
        ['cone beyond its apex', { ...CONE, origin: [1, 2, 3 + 6 / Math.tan(0.4)], radius: 1 }]
    ]) {
        assert.equal(areSufficient({ surface }), true, reason)
        assert.equal(areSufficient({ surface, step: LIMIT * (1 + 1e-6) }), false, reason)
    }
    // The deflection counts in working units and never falls below the linear tolerance.
    const inches = { ...SETTINGS, lengthUnitScale: 25.4 }
    assert.equal(areSufficient({ settings: inches, deflection: 25.4 * DEFLECTION }), true)
    assert.equal(areSufficient({ settings: inches }), false)
    const centimeters = { ...SETTINGS, lengthUnitScale: 0.1 }
    const smallest = 2 * Math.acos(1 - 1e-7 / 0.5)
    assert.equal(areSufficient({ settings: centimeters, step: smallest * 0.999, deflection: 0 }), true)
    assert.equal(areSufficient({ settings: centimeters, step: smallest * 1.001, deflection: 0 }), false)
})

test('every other owner walks over the stations of the circle', () => {
    assert.equal(areSufficient(), true)
    for (const [reason, changes] of [
        ['sphere', { surface: { type: 'sphere', origin: [1, 2, 3], zAxis: [0, 0, 1], radius: 5 } }],
        ['B-spline surface', { surface: { type: 'bspline_surface' } }],
        ['tilted axis', { surface: { ...CYLINDER, origin: [1, 2, 3], zAxis: [1e-7, 0, 1] } }],
        ['shifted axis', { surface: { ...CYLINDER, origin: [1 + 1e-7, 2, -4] } }],
        ['other radius', { surface: { ...CYLINDER, radius: 5 + 1e-7 } }],
        ['parallel at another height', { surface: { ...CONE, origin: [1, 2, 1e-7] } }],
        ['far origin', { surface: { ...CYLINDER, origin: [1, 2, 6e6] } }],
        ['supplied pcurve', { edge: { ...EDGE, pcurve: {} } }],
        ['replaced pcurve', { edge: { ...EDGE, transferredOwnerPcurve: {} } }],
        ['composed pcurve', { edge: { ...EDGE, composedCylinderPcurve: {} } }],
        ['pcurve with its own range', { edge: { ...EDGE, pcurveProjectionWorkingRange: [0, 1] } }],
        ['other curve of the owner', { edge: { ...EDGE, curve: CIRCLES.get(6) } }],
        ['radius of a few precisions', { settings: { ...SETTINGS, modelPrecision: 1, repairPrecision: 1 } }],
        ['half a turn or more', { step: 2 * Math.PI, deflection: 1e3 }],
        ['invalid step', { step: NaN }],
        ['invalid deflection', { deflection: NaN }],
        ['invalid axis', { surface: { ...CYLINDER, zAxis: [NaN, 0, 1] } }]
    ]) {
        assert.equal(areSufficient(changes), false, reason)
    }
})

/**
 * Creates a reproducible source of random numbers.
 * @param {number} seed Positive integer that selects the sequence.
 * @returns {function(number, number): number} Function that returns the next number between its two arguments.
 */
function createRandom(seed) {
    let state = seed
    return (low, high) => {
        state = (state * 48271) % 0x7fffffff
        return low + ((high - low) * state) / 0x7fffffff
    }
}

/**
 * Writes a shell of coaxial cylinders and cones, whose neighbours share a circle or an arc.
 * @param {function(number, number): number} random Source of random numbers.
 * @returns {Uint8Array} STEP file.
 */
function createShell(random) {
    const step = new GeneratedStepFaces()
    const [a, b] = [random(0, 6), random(0, 6)]
    const axis = [Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)]
    const reference = [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), -Math.sin(a)]
    const side = [-Math.sin(b), Math.cos(b), 0]
    const center = [random(-50, 50), random(-50, 50), random(-50, 50)]
    const first = random(0, 6)
    const turn = random(0, 1) < 0.5 ? 2 * Math.PI : random(0.2, 5)
    /**
     * Places a point of the shell in space.
     * @param {number} height Distance along the axis.
     * @param {number} radius Distance from the axis.
     * @param {number} angle Angle around the axis.
     * @returns {number[]} XYZ point.
     */
    const place = (height, radius, angle) =>
        center.map(
            (value, index) => value + height * axis[index] + radius * (Math.cos(angle) * reference[index] + Math.sin(angle) * side[index])
        )
    const radii = [random(0.5, 30)]
    const heights = [0]
    for (let index = 0; index < 3; index += 1) {
        radii.push(random(0, 1) < 0.4 ? radii.at(-1) : random(0.5, 30))
        heights.push(heights.at(-1) + random(0.5, 20))
    }
    const rings = radii.map((radius, index) => {
        const start = place(heights[index], radius, first)
        const end = turn === 2 * Math.PI ? start : place(heights[index], radius, first + turn)
        return { start, end, arc: step.arc(place(heights[index], 0, 0), radius, start, end, { axis, reference }) }
    })
    for (let index = 0; index < 3; index += 1) {
        const [lower, upper] = [rings[index], rings[index + 1]]
        const growth = radii[index + 1] - radii[index]
        // A conical surface opens along its axis, which therefore points to the larger circle.
        const wide = growth < 0 ? index : index + 1
        const direction = growth < 0 ? axis.map((value) => -value) : axis
        const placement = step.placement(place(heights[wide], 0, 0), direction, reference)
        const slope = Math.atan(Math.abs(growth) / (heights[index + 1] - heights[index]))
        const surface =
            growth === 0
                ? step.add(`CYLINDRICAL_SURFACE('',${placement},${radii[wide]}E0)`)
                : step.add(`CONICAL_SURFACE('',${placement},${radii[wide]}E0,${slope}E0)`)
        const last = step.line(lower.end, upper.end)
        const [firstSide] = turn === 2 * Math.PI ? [last] : [step.line(lower.start, upper.start)]
        step.face(surface, [[lower.arc, last, ...GeneratedStepFaces.reverse([upper.arc]), ...GeneratedStepFaces.reverse([firstSide])]])
    }
    return step.bytes()
}

/**
 * Imports a shell and collects the circular edges of its mesh job together with all their owners.
 * @param {Uint8Array} bytes STEP file.
 * @param {string} linearUnit Output unit.
 * @returns {Promise<{settings: object, edges: object[]}>} Meshing settings and one occurrence of each circular edge.
 */
async function collectCircles(bytes, linearUnit) {
    const circles = []
    const parameters = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 1, angularDeflection: 1 }
    const result = await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /**
             * Runs the jobs after reading the inputs of their edges.
             * @param {object[]} jobs Mesh jobs.
             * @param {function(object): object} run Ordinary execution of one job.
             * @returns {Promise<object[]>} Mesh results.
             */
            async runMeshJobs(jobs, run) {
                for (const job of jobs) {
                    const settings = job.options.meshingSettings
                    const edges = [...settings.edgeOwnerSamplingInputs.values()].map(([owner]) => owner.edge)
                    circles.push({ settings, edges: edges.filter((edge) => edge.curveType === 'CIRCLE') })
                }
                return Promise.all(jobs.map((job) => run(job)))
            }
        }
    })
    assert.equal(result.success, true)
    assert.equal(circles.length, 1)
    return circles[0]
}

test('an owner that is skipped would not have added a station', async (t) => {
    const random = createRandom(5)
    const isSufficient = CoaxialCircleStations.areSufficient
    const answers = { skipped: 0, walked: 0, extended: 0 }
    let isTested = true
    t.mock.method(CoaxialCircleStations, 'areSufficient', (...inputs) => {
        const answer = isTested && isSufficient(...inputs)
        answers.skipped += answer ? 1 : 0
        answers.walked += isTested && !answer ? 1 : 0
        return answer
    })
    for (let shell = 0; shell < 12; shell += 1) {
        const linearUnit = ['millimeter', 'inch', 'meter'][shell % 3]
        const { settings, edges } = await collectCircles(createShell(random), linearUnit)
        assert.equal(edges.length, 4)
        withMeshEvaluationScope(() => {
            for (const edge of edges) {
                const circle = AnalyticGeometry.describeCurve(edge.curve)
                for (const ratio of [0.3, 0.99, 1 - 1e-5, 1 - 1e-9, 1 + 1e-9, 1 + 1e-5, 1.01, 1.7, 5]) {
                    const count = Math.floor(random(3, 40))
                    const first = random(-7, 7)
                    const step = (random(0, 1) < 0.5 ? -1 : 1) * random(0.001, 2 / count) * Math.PI
                    const stations = Array.from({ length: count }, (_, index) => ({ parameter: first + index * step }))
                    // The midpoint test permits half the deflection. At a ratio above one it splits every interval.
                    const linearDeflection = (2 * circle.radius * (1 - Math.cos(step / 2))) / ratio
                    const deflections = {
                        linearDeflection,
                        minimumCurveLength: 0,
                        workingLinearDeflection: undefined,
                        workingDeflectionSource: undefined,
                        workingMinimumCurveLength: undefined
                    }
                    const results = [true, false].map((value) => {
                        isTested = value
                        return CircularOwnerSplits.refinePhysicalCirclePolygons(edge, circle, { ...settings, ...deflections }, [
                            stations
                        ])[0]
                    })
                    const [actual, expected] = results.map((chain) => chain.map(({ parameter }) => parameter))
                    assert.deepEqual(actual, expected, JSON.stringify({ shell, ratio, count, step }))
                    answers.extended += expected.length > count ? 1 : 0
                }
            }
        }, settings.lengthUnitScale)
    }
    assert.ok(
        Object.values(answers).every((count) => count > 150),
        JSON.stringify(answers)
    )
})
