import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadFile } from '../../../src/index.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { buildStoredPcurveEvaluation } from '../../../src/mesh/sampler/pcurves/stored/boundary.mjs'
import { StoredPcurveParameters } from '../../../src/mesh/sampler/pcurves/stored/geometry.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linker.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

/**
 * Writes a STEP entity whose arguments belong to a private import.
 * @param {string} name Entity name.
 * @param {...unknown} values Arguments after the label.
 * @returns {object} Linked entity.
 */
function entity(name, ...values) {
    return { name, linkedArgs: retainLinkedStepArguments(['', ...values]) }
}

/**
 * Writes a straight line.
 * @param {number[]} origin Point at parameter 0.
 * @param {number[]} direction Direction of the line.
 * @param {number} [magnitude=1] Length of the vector.
 * @returns {object} Linked LINE.
 */
function line(origin, direction, magnitude = 1) {
    return entity('LINE', entity('CARTESIAN_POINT', origin), entity('VECTOR', entity('DIRECTION', direction), magnitude))
}

/**
 * Writes a spline of degree one between two points.
 * @param {number[][]} points Both ends.
 * @param {number} [last=1] Parameter at the second end.
 * @returns {object} Linked B-spline.
 */
function segment(points, last = 1) {
    const poles = points.map((point) => entity('CARTESIAN_POINT', point))
    return entity('B_SPLINE_CURVE_WITH_KNOTS', 1, poles, '.UNSPECIFIED.', '.F.', '.F.', [2, 2], [0, last], '.UNSPECIFIED.')
}

/**
 * Builds a flat support of the size 1 in both directions.
 * @returns {object} Transfer-owned B-spline surface whose parameters are the X and Y coordinates.
 */
function makeSupport() {
    return StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [0, 1].map((x) => [0, 1].map((y) => [x, y, 0]))
    }))
}

/**
 * Builds an edge along X.
 * @param {object} pcurve Linked 2D curve.
 * @param {number} [y=0.5] Position on the support.
 * @returns {object} Oriented occurrence between X = 0 and X = 1.
 */
function makeEdge(pcurve, y = 0.5) {
    return {
        start: [0, y, 0],
        end: [1, y, 0],
        curve: line([0, y, 0], [1, 0, 0]),
        pcurve: { curve: pcurve },
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: [0, 1]
    }
}

/**
 * Evaluates supplied curves as during one private import.
 * @param {() => void} operation Synchronous checks.
 * @returns {void}
 */
function duringImport(operation) {
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(operation))
}

/**
 * Reads all values that a caller can use.
 * @param {object|null} evaluation Evaluation of a supplied curve.
 * @returns {object|null} Its numbers.
 */
function describe(evaluation) {
    const parameters = [0, 0.125, 0.3, 0.75, 1]
    return (
        evaluation && {
            pcurve: structuredClone(evaluation.pcurve),
            domain: evaluation.domain.slice(),
            points: parameters.map((parameter) => evaluation.evaluatePoint(parameter)),
            uvs: parameters.map((parameter) => evaluation.evaluateUv(parameter))
        }
    )
}

/**
 * Writes an edge with a supplied parameter curve.
 * @param {GeneratedStepFaces} file File that receives the edge.
 * @param {string} surface Reference of the support.
 * @param {string} curve Reference of the 3D curve.
 * @param {string} flat Reference of the parameter curve on the support.
 * @param {number[][]} ends First and last vertex.
 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Forward edge.
 */
function writeSuppliedEdge(file, surface, curve, flat, ends) {
    const context = file.add(
        "(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('2D SPACE',''))"
    )
    const pcurve = file.add(`PCURVE('',${surface},${file.add(`DEFINITIONAL_REPRESENTATION('',(${flat}),${context})`)})`)
    return file.edge(file.add(`SURFACE_CURVE('',${curve},(${pcurve}),.PCURVE_S1.)`), ...ends)
}

/**
 * Writes a face between two heights of a ruled spline surface that is 10 mm high.
 * @param {number[][]} profile Two or four control points of the outline at the height 0.
 * @param {number[]} heights Lower and upper end of the face.
 * @param {boolean[]} supplied Whether the first and the last straight edge have a parameter curve, which covers the full height.
 * @returns {Uint8Array} STEP bytes.
 */
function writeRuledFace(profile, heights, supplied) {
    const file = new GeneratedStepFaces()
    const degree = profile.length - 1
    /**
     * Lifts the outline.
     * @param {number} height Z of all control points.
     * @returns {number[][]} Control points of a horizontal section.
     */
    const section = (height) => profile.map(([x, y]) => [x, y, height])
    const [bottom, top] = [section(0), section(10)]
    const rows = bottom.map((point, index) => `(${file.point(point)},${file.point(top[index])})`)
    const ends = `(${degree + 1},${degree + 1}),(2,2),(0.,1.),(0.,10.)`
    const surface = file.add(`B_SPLINE_SURFACE_WITH_KNOTS('',${degree},1,(${rows.join()}),.UNSPECIFIED.,.F.,.F.,.F.,${ends},.UNSPECIFIED.)`)
    const [first, last] = heights.map((height) => {
        const poles = section(height)
        return degree === 1 ? file.line(...poles) : file.edge(file.cubic(poles), poles[0], poles[degree])
    })
    const [left, right] = supplied.map((isSupplied, u) => {
        const origin = bottom[u * degree]
        const vertices = heights.map((height) => [origin[0], origin[1], height])
        if (!isSupplied) {
            return file.line(...vertices)
        }
        const curve = file.add(`LINE('',${file.point(origin)},${file.add(`VECTOR('',${file.direction([0, 0, 1])},1.)`)})`)
        const poles = [0, 10].map((v) => file.point([u, v])).join()
        const flat = file.add(`B_SPLINE_CURVE_WITH_KNOTS('',1,(${poles}),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,10.),.UNSPECIFIED.)`)
        return writeSuppliedEdge(file, surface, curve, flat, vertices)
    })
    file.face(surface, [[first, right, ...GeneratedStepFaces.reverse([last]), ...GeneratedStepFaces.reverse([left])]])
    return file.bytes()
}

const suppliedCurves = {
    line: () => line([0, 0.5], [1, 0]),
    'reversed line': () => line([1, 0.5], [-1, 0]),
    spline: () =>
        segment([
            [0, 0.5],
            [1, 0.5]
        ]),
    'spline with other parameters': () =>
        segment(
            [
                [0, 0.5],
                [1, 0.5]
            ],
            3
        )
}

for (const [name, makeCurve] of Object.entries(suppliedCurves)) {
    test(`a straight edge aligns its supplied ${name} once and gives every caller a copy`, (t) => {
        const alignment = t.mock.method(StoredPcurveParameters, 'resolvePcurveDomainInEdgeOrder')
        const separate = describe(buildStoredPcurveEvaluation(makeEdge(makeCurve()), makeSupport()))
        duringImport(() => {
            const [edge, surface] = [makeEdge(makeCurve()), makeSupport()]
            alignment.mock.resetCalls()
            const first = buildStoredPcurveEvaluation(edge, surface)
            const expected = describe(first)
            assert.deepEqual(expected, separate)
            for (const values of [
                first.pcurve.origin,
                first.pcurve.direction,
                first.pcurve.controlPoints?.[0],
                first.pcurve.domain,
                first.domain
            ]) {
                values?.fill(-7)
            }
            assert.deepEqual(describe(buildStoredPcurveEvaluation(edge, StepGeometryScope.copyForIndependentEvaluation(surface))), expected)
            assert.equal(alignment.mock.callCount(), 1)
        })
    })
}

test('a supplied line beside its edge is refused without another alignment', (t) => {
    const alignment = t.mock.method(StoredPcurveParameters, 'resolvePcurveDomainInEdgeOrder')
    duringImport(() => {
        const [edge, surface] = [makeEdge(line([0, 0.25], [1, 0])), makeSupport()]
        assert.equal(buildStoredPcurveEvaluation(edge, surface), null)
        assert.equal(buildStoredPcurveEvaluation(edge, surface), null)
        assert.equal(alignment.mock.callCount(), 1)
        edge.start[1] = 0.25
        edge.end[1] = 0.25
        edge.curve = line([0, 0.25, 0], [1, 0, 0])
        assert.ok(buildStoredPcurveEvaluation(edge, surface))
    })
})

test('the pieces of a divided edge keep their own alignment of the shared line', (t) => {
    const alignment = t.mock.method(StoredPcurveParameters, 'resolvePcurveDomainInEdgeOrder')
    duringImport(() => {
        const [record, surface] = [line([0, 0.5], [1, 0]), makeSupport()]
        const pieces = [0, 0.4, 0.75].map((from, index, limits) => {
            const to = limits[index + 1] ?? 1
            return { ...makeEdge(record), start: [from, 0.5, 0], end: [to, 0.5, 0], transferredParameterRange: [from, to] }
        })
        for (let visit = 0; visit < 3; visit += 1) {
            for (const piece of pieces) {
                const { pcurve, evaluateUv } = buildStoredPcurveEvaluation(piece, surface)
                assert.deepEqual(pcurve.domain, piece.transferredParameterRange)
                assert.deepEqual(evaluateUv(pcurve.domain[1]), piece.end.slice(0, 2))
            }
            assert.equal(alignment.mock.callCount(), pieces.length)
        }
    })
})

test('a supplied line is aligned again after a change of the edge, its support or the precision', (t) => {
    const alignment = t.mock.method(StoredPcurveParameters, 'resolvePcurveDomainInEdgeOrder')
    const random = createRandom(7)
    const cases = Object.values(suppliedCurves).map((makeCurve) => [makeCurve, line([0, 0.5, 0], [1, 0, 0])])
    // The parameters of a spline do not depend on the unit of length.
    const spline = segment([
        [0, 0.5, 0],
        [1, 0.5, 0]
    ])
    cases.push([suppliedCurves.line, spline])
    for (const [makeCurve, curve] of cases) {
        duringImport(() => {
            const edge = { ...makeEdge(makeCurve()), curve }
            const settings = { modelPrecision: 1e-3, lengthUnitScale: 1 }
            let surface = makeSupport()
            const changes = [
                () => (edge.start[0] = 0.25 * random()),
                () => (edge.end = [1 - 0.25 * random(), 0.5, 0]),
                () => (edge.transferredParameterRange = [edge.start[0], edge.end[0]]),
                () => (settings.modelPrecision = 0.5),
                () => (settings.lengthUnitScale = 25.4),
                () => (surface = makeSupport())
            ]
            buildStoredPcurveEvaluation(edge, surface, settings)
            for (const [index, change] of changes.entries()) {
                change()
                alignment.mock.resetCalls()
                const result = describe(buildStoredPcurveEvaluation(edge, surface, settings))
                assert.equal(alignment.mock.callCount(), 1, `Change ${index}`)
                const copy = { ...edge, start: edge.start.slice(), pcurve: { curve: makeCurve() } }
                assert.deepEqual(result, describe(buildStoredPcurveEvaluation(copy, makeSupport(), { ...settings })), `Change ${index}`)
            }
        })
    }
})

for (const [name, profile] of Object.entries({
    'flat spline surface': [
        [0, 0],
        [1, 0]
    ],
    'ruled spline surface': [
        [0, 0],
        [1, 1.2],
        [2, 1.4],
        [3, 0]
    ]
})) {
    test(`a straight edge of a ${name} keeps its ends when its supplied curve is longer`, async () => {
        for (const heights of [
            [0, 10],
            [0, 1],
            [4, 5],
            [4, 9.5],
            [9, 10],
            [2, 2.05]
        ]) {
            let expected = null
            for (const supplied of [
                [false, false],
                [true, false],
                [false, true],
                [true, true]
            ]) {
                const result = await ReadFile('step', writeRuledFace(profile, heights, supplied))
                const label = `${heights} ${supplied}`
                assert.equal(result.success, true, label)
                const positions = result.meshes[0].attributes.position.array
                const levels = Array.from(positions).filter((_, index) => index % 3 === 2)
                assert.deepEqual([Math.min(...levels), Math.max(...levels)], heights, label)
                const { area } = MeshMeasures.ofResult(result)
                expected ??= area
                assert.ok(Math.abs(area - expected) < 1e-3 * expected, `${label}: ${area} instead of ${expected}`)
            }
        }
    })
}

test('a face shorter than the precision of its file is imported when a supplied curve has no length', async () => {
    const size = 0.9
    const file = new GeneratedStepFaces()
    const poles = [0, 1, 2, 3].map((row) =>
        [0, 1, 2, 3].map((column) => [(size * row) / 3, (size * column) / 3, row % 3 && column % 3 ? 0.2 : 0])
    )
    const rows = poles.map((row) => `(${row.map((pole) => file.point(pole)).join()})`)
    const surface = file.add(
        `B_SPLINE_SURFACE_WITH_KNOTS('',3,3,(${rows.join()}),.UNSPECIFIED.,.F.,.F.,.F.,(4,4),(4,4),(0.,1.),(0.,1.),.UNSPECIFIED.)`
    )
    /**
     * Writes a border with its supplied line.
     * @param {number[][]} border Control points of the 3D curve.
     * @param {string} origin Coordinates of the line at parameter 0.
     * @param {string} direction Direction of the line.
     * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Forward edge.
     */
    const writeEdge = (border, origin, direction) => {
        const vector = file.add(`VECTOR('',${file.add(`DIRECTION('',(${direction}))`)},1.)`)
        const curve = file.add(`LINE('',${file.add(`CARTESIAN_POINT('',(${origin}))`)},${vector})`)
        return writeSuppliedEdge(file, surface, file.cubic(border), curve, [border[0], border[3]])
    }
    /**
     * Reads the control points of a border along U.
     * @param {number} index Column of the control points.
     * @returns {number[][]} Four points in ascending U.
     */
    const column = (index) => poles.map((row) => row[index])
    // Clipping the last line at the border along which it runs leaves nothing, because its direction has a rounding error.
    const [bottom, top] = [writeEdge(column(0), '0.,0.', '1.,0.'), writeEdge(column(3), '-1.E-14,1.', '1.,2.E-13')]
    const [left, right] = [writeEdge(poles[0], '0.,0.', '0.,1.'), writeEdge(poles[3], '1.,0.', '0.,1.')]
    file.face(surface, [[bottom, right, ...GeneratedStepFaces.reverse([top]), ...GeneratedStepFaces.reverse([left])]])
    const text = new TextDecoder().decode(file.bytes()).replace('LENGTH_MEASURE(1.E-7)', 'LENGTH_MEASURE(1.)')
    const result = await ReadFile('step', new TextEncoder().encode(text))
    assert.equal(result.success, true)
    const { area } = MeshMeasures.ofResult(result)
    assert.ok(area > size * size && area < 1.2 * size * size, String(area))
})
