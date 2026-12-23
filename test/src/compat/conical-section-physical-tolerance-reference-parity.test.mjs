import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceBuild = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Intersects a 45-degree cone with two parallel planes and joins the resulting trims by straight generators.
 * x = d yields a hyperbola. z + radius = x + d yields a parabola centered at its axial vertex.
 * @param {'hyperbola'|'parabola'} kind Section of the cone.
 * @param {object} options Face sense, placement, intervals, scale and projection precision.
 * @returns {Uint8Array} Self-contained surface model containing the two independent physical edges.
 */
function buildConicalSection(kind, { limits = [0.36, 0.53], distances = [1.9, 3.6], precision = 0.03, reversed = false } = {}) {
    const radius = 2.2
    const records = []

    /** Adds a geometry entity and returns its STEP reference. */
    function add(expression) {
        const reference = '#' + (100 + records.length)
        records.push(reference + '=' + expression + ';')
        return reference
    }

    /** Writes a point or direction with three original Cartesian components. */
    function coordinates(entity, values) {
        return add(entity + "('',(" + values.join(',') + '))')
    }

    /** Creates the local coordinate system used by the two analytic conics and their cone. */
    function placement(origin, normal, xDirection) {
        return add("AXIS2_PLACEMENT_3D(''," + [
            coordinates('CARTESIAN_POINT', origin),
            coordinates('DIRECTION', normal),
            coordinates('DIRECTION', xDirection)
        ].join(',') + ')')
    }

    /** Evaluates the intersection in the chosen plane; equal parameters on the two planes share a cone generator. */
    function sectionPoint(distance, parameter) {
        if (kind === 'hyperbola') {
            return [distance, distance * Math.sinh(parameter), distance * Math.cosh(parameter) - radius]
        }
        const squared = parameter * parameter
        return [0.5 * distance * (squared - 1), distance * parameter, 0.5 * distance * (squared + 1) - radius]
    }

    /** Declares a canonical analytic curve in its plane of intersection. */
    function sectionCurve(distance) {
        if (kind === 'hyperbola') {
            const frame = placement([distance, 0, -radius], [-1, 0, 0], [0, 0, 1])
            return add("HYPERBOLA(''," + [frame, distance, distance].join(',') + ')')
        }
        const frame = placement([-distance / 2, 0, distance / 2 - radius], [-1, 0, 1], [1, 0, 1])
        return add("PARABOLA(''," + frame + ',' + distance / (2 * Math.sqrt(2)) + ')')
    }

    const cone = add("CONICAL_SURFACE(''," + placement([0, 0, 0], [0, 0, 1], [1, 0, 0]) + ',' + radius + ',' + Math.PI / 4 + ')')
    const [inner, outer] = distances
    const [first, last] = limits
    const points = [sectionPoint(inner, first), sectionPoint(inner, last), sectionPoint(outer, last), sectionPoint(outer, first)]
    const vertices = points.map((point) => add("VERTEX_POINT(''," + coordinates('CARTESIAN_POINT', point) + ')'))

    /** Emits a straight generator between two points of the cone. */
    function generator(start, end) {
        const point = coordinates('CARTESIAN_POINT', points[start])
        const direction = coordinates('DIRECTION', points[end].map((value, axis) => value - points[start][axis]))
        return add("LINE(''," + point + ',' + add("VECTOR(''," + direction + ',1.)') + ')')
    }

    /** Assigns one unchanged supporting curve to an oriented source-edge occurrence. */
    function edge(start, end, curve, sense) {
        const geometry = add("EDGE_CURVE(''," + [vertices[start], vertices[end], curve].join(',') + ',.T.)')
        return add("ORIENTED_EDGE('',*,*," + geometry + ',' + (sense ? '.T.' : '.F.') + ')')
    }

    const wire = [
        edge(0, 1, sectionCurve(inner), true),
        edge(1, 2, generator(1, 2), true),
        edge(3, 2, sectionCurve(outer), false),
        edge(3, 0, generator(3, 0), true)
    ]
    const loop = add("EDGE_LOOP('',(" + wire.join(',') + '))')
    const bound = add("FACE_OUTER_BOUND(''," + loop + ',.T.)')
    const face = add("ADVANCED_FACE('',(" + bound + '),' + cone + ',' + (reversed ? '.F.' : '.T.') + ')')
    const transform = reversed ? { permutation: [1, 2, 0], translation: [3, -1, 4] } : {}
    return buildStepFaceSubsetFixture(records.join('\n'), Number(face.slice(1)), transform, { lengthPrecision: precision })
}

test('generated conical pcurve errors raise the physical edge deflection before relative meshing', async (context) => {
    for (const kind of ['hyperbola', 'parabola']) {
        for (const shape of [{}, { reversed: true }, { limits: [-0.27, 0.11], distances: [0.68, 1.37], precision: 0.014 }]) {
            const bytes = buildConicalSection(kind, shape)
            await context.test(kind + ' ' + JSON.stringify(shape), async () => {
                for (const linearUnit of ['millimeter', 'centimeter']) {
                    const expected = (await referenceBuild).ReadStepFile(bytes, { linearUnit })
                    assert.equal(expected.success, true)
                    assert.deepEqual(await ReadStepFile(bytes, { linearUnit }), expected)
                }
            })
        }
    }
})
