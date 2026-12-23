import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const variant of [
    { radius: 4.3, phase: 0.37, permutation: [0, 1, 2], sameSense: true },
    { radius: 2.7, phase: 1.19, permutation: [1, 2, 0], sameSense: false }
]) {
    test(`periodic compound rails retain reference seam allocation under ${JSON.stringify(variant)}`, async () => {
        const bytes = compoundCylinderFixture(variant)
        for (const parameters of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.041, angularDeflection: 0.39 }]) {
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            const report = compareReferenceResults(actual, expected)
            assert.equal(report.equal, true, JSON.stringify(report))
        }
    })
}

/**
 * Builds opposite-winding compound rails with varying heights and a noncanonical common seam.
 * @param {{radius:number, phase:number, permutation:number[], sameSense:boolean}} options Radius, seam angle, axes and face sense.
 * @returns {Uint8Array} Bounded cylinder with two compound rails.
 */
function compoundCylinderFixture({ radius, phase, permutation, sameSense }) {
    const rows = []
    /**
     * Appends a code-owned STEP entity and returns its reference.
     * @param {string} body Entity constructor without an identifier.
     * @returns {string} Reference to the new entity.
     */
    function add(body) {
        rows.push(`#${rows.length + 1}=${body};`)
        return `#${rows.length}`
    }
    /**
     * Encodes a Cartesian point or direction.
     * @param {string} type STEP entity name.
     * @param {number[]} coordinates Values in document axes.
     * @returns {string} Point or direction reference.
     */
    function vector(type, coordinates) {
        return add(`${type}('',(${coordinates.join(',')}))`)
    }
    const zAxis = vector('DIRECTION', [0, 0, 1])
    const xAxis = vector('DIRECTION', [1, 0, 0])
    /**
     * Encodes an analytic frame at a selected axial coordinate.
     * @param {number} height Distance along the cylinder axis.
     * @returns {string} Placement reference.
     */
    function frame(height) {
        return add(`AXIS2_PLACEMENT_3D('',${vector('CARTESIAN_POINT', [0, 0, height])},${zAxis},${xAxis})`)
    }
    const surface = add(`CYLINDRICAL_SURFACE('',${frame(0)},${radius})`)
    const angles = [phase, phase + 0.81, phase + 2.17, phase + 3.83, phase + 5.11, phase + Math.PI * 2]
    const bounds = []
    for (const [rail, heights] of [
        [0, [-4.7, -3.1, -5.3, -2.9, -4.7]],
        [1, [3.7, 5.1, 4.3, 6.7, 3.7]]
    ]) {
        const uv = heights.flatMap((height, index) => [
            [angles[index], height],
            [angles[index + 1], height]
        ])
        const points = uv.map(([u, v]) => [radius * Math.cos(u), radius * Math.sin(u), v])
        const vertices = points.map((point, index) =>
            index === points.length - 1 ? null : add(`VERTEX_POINT('',${vector('CARTESIAN_POINT', point)})`)
        )
        vertices[vertices.length - 1] = vertices[0]
        const oriented = []
        for (let index = 0; index + 1 < uv.length; index += 1) {
            const [u, v] = uv[index]
            const [nextU, nextV] = uv[index + 1]
            if (u === nextU && v === nextV) {
                continue
            }
            const circle = u !== nextU
            const curve = circle
                ? add(`CIRCLE('',${frame(v)},${radius})`)
                : add(`LINE('',${vector('CARTESIAN_POINT', points[index])},${add(`VECTOR('',${zAxis},1.)`)})`)
            const edge = add(`EDGE_CURVE('',${vertices[index]},${vertices[index + 1]},${curve},.${circle || nextV > v ? 'T' : 'F'}.)`)
            oriented.push(add(`ORIENTED_EDGE('',*,*,${edge},.${rail === 0 ? 'T' : 'F'}.)`))
        }
        if (rail === 1) {
            oriented.reverse()
        }
        const wire = add(`EDGE_LOOP('',(${oriented.join(',')}))`)
        bounds.push(add(`FACE_BOUND('',${wire},.T.)`))
    }
    const face = add(`ADVANCED_FACE('',(${bounds.join(',')}),${surface},.${sameSense ? 'T' : 'F'}.)`)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, Number(face.slice(1)), { permutation, translation: [17.3, -6.1, 4.7] })
}
