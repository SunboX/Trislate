import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const load = createRequire(import.meta.url)
const settings = [
    null,
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.4 },
    { linearUnit: 'inch', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.65 }
]

/**
 * Builds a cylinder closed by a flat base and an oblique plane, whose section curve is an ellipse.
 * @param {object} shape Cylinder description; every angle is measured about the cylinder axis in radians.
 * @param {number} shape.reference Angle of the cylinder's U origin.
 * @param {number} shape.base Angle of the base circle's vertex.
 * @param {number} shape.section Angle of the first ellipse vertex, which lies on the major axis.
 * @param {number} shape.tilt Angle between the section plane and the base.
 * @param {number} shape.radius Cylinder radius in millimetres.
 * @param {string} [shape.wrapper] Entity that carries the ellipse together with its two surfaces, or none for the bare curve.
 * @param {number} [shape.split] Ellipse parameter of a second section vertex, or none for one closed edge.
 * @returns {Uint8Array} STEP bytes.
 */
function buildObliqueCylinder({ reference, base, section, tilt, radius, wrapper, split }) {
    const step = new GeneratedStepFaces()
    const [cosine, sine] = [Math.cos(tilt), Math.sin(tilt)]
    const normal = [-sine * Math.cos(section), -sine * Math.sin(section), cosine]
    const major = [cosine * Math.cos(section), cosine * Math.sin(section), sine]
    const minor = [-Math.sin(section), Math.cos(section), 0]
    const center = [0, 0, 2 * radius * Math.tan(tilt) + 1]
    /**
     * Evaluates the section ellipse.
     * @param {number} angle Ellipse parameter.
     * @returns {number[]} Point on the section curve.
     */
    const evaluate = (angle) =>
        center.map((value, axis) => value + (radius / cosine) * Math.cos(angle) * major[axis] + radius * Math.sin(angle) * minor[axis])
    const cylinder = step.add(
        `CYLINDRICAL_SURFACE('',${step.placement([0, 0, 0], [0, 0, 1], [Math.cos(reference), Math.sin(reference), 0])},${radius.toFixed(6)})`
    )
    const plane = step.plane(step.placement(center, normal, major))
    let curve = step.add(`ELLIPSE('',${step.placement(center, normal, major)},${(radius / cosine).toPrecision(15)},${radius.toFixed(6)})`)
    if (wrapper) {
        curve = step.add(`${wrapper}('',${curve},(${cylinder},${plane}),.CURVE_3D.)`)
    }
    const ends = split ? [evaluate(0), evaluate(split)] : [evaluate(0)]
    const top = ends.map((point, index) => step.edge(curve, point, ends[(index + 1) % ends.length]))
    const start = [radius * Math.cos(base), radius * Math.sin(base), 0]
    const bottom = [step.arc([0, 0, 0], radius, start, start, { reference: [Math.cos(base), Math.sin(base), 0] })]
    step.face(cylinder, [bottom, GeneratedStepFaces.reverse(top)])
    step.face(plane, [top])
    step.face(step.plane(step.placement([0, 0, 0], [0, 0, -1])), [GeneratedStepFaces.reverse(bottom)])
    return step.bytes()
}

/**
 * Compares the public result with the shipped reference build in all parameter sets.
 * @param {object} shape Argument of buildObliqueCylinder.
 * @returns {Promise<void>} Completion after all comparisons.
 */
async function assertReferenceResult(shape) {
    const reference = await load(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const bytes = buildObliqueCylinder(shape)
    for (const parameters of settings) {
        const actual = await ReadStepFile(bytes, parameters)
        const label = `${JSON.stringify(shape)} ${JSON.stringify(parameters)}`
        assert.ok(actual.meshes[0].index.array.length > 0, label)
        assert.deepStrictEqual(actual, reference.ReadStepFile(bytes, parameters), label)
    }
}

test('the missing seam decides whether a closed section ellipse is split and measured again', async () => {
    // The seam runs through the vertex nearest to U=0. It cuts the ellipse only when that vertex belongs to the circle.
    for (const [reference, base, section] of [
        [0, 0, 0],
        [0, 0, 1.6],
        [0, 1.6, 0],
        [0, 0.8, 3.5],
        [0, 3.5, 0.8],
        [1.6, 0, 2.4],
        [4.1, 5.3, 0.2]
    ]) {
        for (const [tilt, radius] of [
            [0.26, 2.73],
            [0.8, 1.1]
        ]) {
            await assertReferenceResult({ reference, base, section, tilt, radius })
        }
    }
})

test('the entity that carries the section curve has no influence on the split tolerance', async () => {
    for (const wrapper of ['SURFACE_CURVE', 'INTERSECTION_CURVE']) {
        for (const [base, section] of [
            [0, 1.6],
            [0.8, 3.5],
            [3.5, 0.8]
        ]) {
            await assertReferenceResult({ reference: 0, base, section, tilt: 0.4, radius: 1.9, wrapper })
        }
    }
})

test('a section ellipse stored in two arcs is measured on the pieces of the cut arc', async () => {
    for (const [base, section, split] of [
        [0.2, 1.6, 2],
        [0.8, 3.5, 4.2],
        [5.9, 2.2, 1.1],
        [1.4, 0.3, 3]
    ]) {
        await assertReferenceResult({ reference: 0, base, section, tilt: 0.5, radius: 2.2, split })
    }
})
