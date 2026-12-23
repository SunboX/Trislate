import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

/** Builds an annular trim whose two wires each contain one topologically closed circle. */
function buildClosedAnalyticTrim({ degree, outerRadius, innerRadius, holeOffset, placement, vertexOffset = 0, holes = null }) {
    const rows = []
    /** Adds one anonymous synthetic STEP entity. */
    function add(value) {
        const reference = `#${rows.length + 1}`
        rows.push(`${reference}=${value};`)
        return reference
    }
    /** Adds one geometric point. */
    function point(values) {
        return add(`CARTESIAN_POINT('',(${values.join(',')}))`)
    }
    /** Adds one circle axis placement. */
    function axis(values) {
        return add(`AXIS2_PLACEMENT_3D('',${point(values)},${add("DIRECTION('',(0.,0.,1.))")},${add("DIRECTION('',(1.,0.,0.))")})`)
    }
    const poles = Array.from({ length: degree + 1 }, (_, u) =>
        `(${Array.from({ length: degree + 1 }, (_, v) => point([-5 + 10 * u / degree, -5 + 10 * v / degree, 0])).join(',')})`
    )
    const surface = add(`B_SPLINE_SURFACE_WITH_KNOTS('',${degree},${degree},(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(${degree + 1},${degree + 1}),(${degree + 1},${degree + 1}),(0.,1.),(0.,1.),.UNSPECIFIED.)`)
    /** Adds a complete periodic edge, with both parameter endpoints at one vertex. */
    function bound(radius, center, outer) {
        const circle = add(`CIRCLE('',${axis(center)},${radius})`)
        const vertex = add(`VERTEX_POINT('',${point([center[0] + radius + vertexOffset, center[1], center[2]])})`)
        const edge = add(`EDGE_CURVE('',${vertex},${vertex},${circle},.T.)`)
        const oriented = add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
        const loop = add(`EDGE_LOOP('',(${oriented}))`)
        return add(`${outer ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',${loop},.${outer ? 'T' : 'F'}.)`)
    }
    const outer = bound(outerRadius, [0, 0, 0], true)
    const bounds = [outer]
    const innerWires = holes ?? (innerRadius === null ? [] : [{ radius: innerRadius, center: holeOffset }])
    for (const hole of innerWires) bounds.push(bound(hole.radius, hole.center, false))
    const face = add(`ADVANCED_FACE('',(${bounds.join(',')}),${surface},.T.)`)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, Number(face.slice(1)), placement)
}

test('single closed analytic B-spline wires retain reference edge polygons and annular connectivity', async () => {
    const referenceBuild = await require(REFERENCE_MODULE)()
    for (const shape of [
        { degree: 1, outerRadius: 3, innerRadius: 1, holeOffset: [0, 0, 0], placement: {} },
        { degree: 2, outerRadius: 3.4, innerRadius: 0.73, holeOffset: [0.41, -0.23, 0],
            placement: { permutation: [2, 0, 1], translation: [1.7, -2.3, 4.1] } },
        { degree: 1, outerRadius: 2.1, innerRadius: null, holeOffset: [0, 0, 0], placement: { translation: [-0.7, 0.9, 1.3] } },
        { degree: 1, outerRadius: 1.9, innerRadius: 0.61, holeOffset: [0.13, -0.17, 0], vertexOffset: 2e-8, placement: {} },
        { degree: 2, outerRadius: 3.4, holes: [{ radius: 0.61, center: [-1.1, 0.23, 0] }, { radius: 0.4, center: [0.9, -0.34, 0] }],
            placement: { translation: [0.31, -0.73, 0.19] } }
    ]) {
        const bytes = buildClosedAnalyticTrim(shape)
        for (const parameters of [
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.5 },
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.023, angularDeflection: 0.31 }
        ]) {
            const expected = referenceBuild.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            assert.equal(actual.meshes.length, expected.meshes.length)
            const comparison = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
            assert.equal(comparison.equal, true, JSON.stringify({ shape, parameters, comparison }))
        }
    }
})
