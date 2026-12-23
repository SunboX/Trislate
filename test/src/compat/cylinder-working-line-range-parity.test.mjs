import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Builds a partial cylindrical band with independently parameterized axial lines.
 * @param {{phase:number, upper:number, lower:number, radius:number, lineOrigin:number, rotated:boolean,
 *   span?:number, opposedUpperFrame?:boolean, boundSameSense?:boolean}} options Axial limits, radius, line offset, rotation and start angle.
 *   The default angular span is 2.13 radians with aligned frames and a forward bound.
 * @returns {Uint8Array} STEP band with two bounded line edges.
 */
function partialCylinderFixture({
    phase,
    upper,
    lower,
    radius,
    lineOrigin,
    rotated,
    span = 2.13,
    opposedUpperFrame = false,
    boundSameSense = true
}) {
    const rows = []
    /**
     * Emits a generic source entity.
     * @param {string} body STEP entity constructor.
     * @returns {string} Reference to the appended record.
     */
    function add(body) {
        rows.push(`#${rows.length + 1}=${body};`)
        return `#${rows.length}`
    }
    /**
     * Applies a proper cyclic rotation to geometry.
     * @param {number[]} values Coordinates in the local frame.
     * @returns {number[]} Rotated or original coordinates.
     */
    function place(values) {
        return rotated ? [values[2], values[0], values[1]] : values
    }
    /**
     * Emits a point or direction.
     * @param {string} kind STEP entity type.
     * @param {number[]} values Coordinates in the local frame.
     * @returns {string} Point or direction reference.
     */
    function vector(kind, values) {
        return add(`${kind}('',(${place(values).join(',')}))`)
    }
    const axis = vector('DIRECTION', [0, 0, 1])
    const opposedAxis = vector('DIRECTION', [0, 0, -1])
    const xAxis = vector('DIRECTION', [1, 0, 0])
    const center = [1.13, -4.27]
    /**
     * Emits a coaxial conic/surface frame at a selected height.
     * @param {number} z Height along the cylinder axis.
     * @param {boolean} [opposed=false] Whether the normal points opposite the cylinder axis.
     * @returns {string} Axis placement reference.
     */
    function frame(z, opposed = false) {
        return add(`AXIS2_PLACEMENT_3D('',${vector('CARTESIAN_POINT', [...center, z])},${opposed ? opposedAxis : axis},${xAxis})`)
    }
    const surface = add(`CYLINDRICAL_SURFACE('',${frame(-290.31)},${radius})`)
    const angles = [phase, phase + span]
    const xyz = [
        [angles[0], lower],
        [angles[1], lower],
        [angles[1], upper],
        [angles[0], upper]
    ].map(([u, z]) => [center[0] + radius * Math.cos(u), center[1] + radius * Math.sin(u), z])
    const vertices = xyz.map((p) => add(`VERTEX_POINT('',${vector('CARTESIAN_POINT', p)})`))
    const lowerCircle = add(`CIRCLE('',${frame(lower)},${radius})`)
    const upperCircle = add(`CIRCLE('',${frame(upper, opposedUpperFrame)},${radius})`)
    /**
     * Emits an axial line with its own source origin.
     * @param {number} index Lower rail vertex identifying the meridian.
     * @returns {string} Axial line reference.
     */
    function line(index) {
        const origin = vector('CARTESIAN_POINT', [...xyz[index].slice(0, 2), lineOrigin])
        const velocity = add(`VECTOR('',${axis},1.)`)
        return add(`LINE('',${origin},${velocity})`)
    }
    const curves = [lowerCircle, line(1), upperCircle, line(0)]
    const edges = curves.map((curve, index) => {
        const edge = add(
            `EDGE_CURVE('',${vertices[index]},${vertices[(index + 1) % 4]},${curve},.${index < 2 || (index === 2 && opposedUpperFrame) ? 'T' : 'F'}.)`
        )
        return add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
    })
    const wire = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${wire},.${boundSameSense ? 'T' : 'F'}.)`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.T.)`)
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`, Number(face.slice(1)))
}

for (const variant of [
    { phase: 0.23, lower: -21.37, upper: 6.13, radius: 3.71, lineOrigin: -281.337, rotated: false },
    { phase: 1.17, lower: 13.71, upper: 42.37, radius: 5.13, lineOrigin: -193.71, rotated: true },
    { phase: 0.73, lower: -11.71, upper: 3.37, radius: 2.13, lineOrigin: -317.13, rotated: true, boundSameSense: false },
    {
        phase: 0.23,
        span: Math.PI * 2 - 0.43,
        lower: -1.37,
        upper: 0.13,
        radius: 3.71,
        lineOrigin: -281.337,
        rotated: false,
        opposedUpperFrame: true
    },
    {
        phase: 1.17,
        span: Math.PI * 2 - 0.27,
        lower: 2.71,
        upper: 4.37,
        radius: 5.13,
        lineOrigin: -193.71,
        rotated: true,
        opposedUpperFrame: true
    }
]) {
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        test(`independent cylinder line intervals preserve reference output in ${linearUnit}: ${JSON.stringify(variant)}`, async () => {
            const bytes = partialCylinderFixture(variant)
            const params = { linearUnit }
            const reference = (await referencePromise).ReadStepFile(bytes, params)
            const actual = await ReadStepFile(bytes, params)
            assert.equal(reference.success, true)
            assert.equal(actual.success, true)
            const report = compareReferenceMesh(actual.meshes[0], reference.meshes[0])
            assert.equal(report.equal, true, JSON.stringify(report))
        })
    }
}
