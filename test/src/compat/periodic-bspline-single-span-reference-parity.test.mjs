import assert from 'node:assert/strict'
import test from 'node:test'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { boundaryLinks, compareShellFaces, shellImportCases } from '../helpers/periodic-shell-comparisons.mjs'

/**
 * Evaluates the cubic Bézier blossom with two equal arguments. The four combinations
 * (a,a,a), (a,a,b), (b,b,a), (b,b,b) give the exact control polygon on [a,b].
 * @param {number[][]} points Four cubic control points.
 * @param {number} u Repeated argument.
 * @param {number} v Third argument.
 * @returns {number[]} One control point of the trimmed segment.
 */
function blossom(points, u, v) {
    const a = 1 - u
    const b = 1 - v
    const weights = [a * a * b, a * a * v + 2 * a * u * b, 2 * a * u * v + u * u * b, u * u * v]
    return [0, 1, 2].map((axis) => points.reduce((sum, point, index) => sum + point[axis] * weights[index], 0))
}

/**
 * Builds a periodic cubic cross-section with no interior knots and a bowed quadratic profile.
 * The two planar segments share their curved edges with the side so the comparison also
 * exercises edge ownership at both ends of the axial domain.
 * @param {boolean} transpose Whether the closed cubic runs along U.
 * @param {number} start First parameter on the cubic, optionally at the seam.
 * @param {number} end Last parameter on the cubic.
 * @returns {Uint8Array} Generated single-span side and its planar caps.
 */
function singleSpanShell(transpose, start, end) {
    const step = new GeneratedStepFaces()
    const section = [
        [1, 0],
        [-1, 3],
        [-1, -3],
        [1, 0]
    ]
    const rows = [1.6, 2.4, 1.9].map((radius, row) => section.map(([x, y]) => [radius * x, radius * y, 2 * row - 2]))
    const net = transpose ? section.map((_, column) => rows.map((row) => row[column])) : rows
    const poles = net.map((row) => `(${row.map((point) => step.point(point)).join(',')})`)
    const degrees = transpose ? '3,2' : '2,3'
    const closure = transpose ? '.T.,.F.' : '.F.,.T.'
    const multiplicities = transpose ? '(4,4),(3,3)' : '(3,3),(4,4)'
    const surface = step.add(
        `B_SPLINE_SURFACE_WITH_KNOTS('',${degrees},(${poles.join(',')}),.UNSPECIFIED.,${closure},.F.,` +
            `${multiplicities},(0.,1.),(0.,1.),.UNSPECIFIED.)`
    )

    const trimmed = rows.map((row) => [
        blossom(row, start, start),
        blossom(row, start, end),
        blossom(row, end, start),
        blossom(row, end, end)
    ])
    const polygon = [trimmed[0], trimmed.map((row) => row[3]), trimmed[2].toReversed(), trimmed.map((row) => row[0]).reverse()]
    const edges = polygon.map((points) => {
        if (points.length === 4) {
            return step.edge(step.cubic(points), points[0], points.at(-1))
        }
        const controls = points.map((point) => step.point(point)).join(',')
        const curve = step.add(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${controls}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`)
        return step.edge(curve, points[0], points.at(-1))
    })
    step.face(surface, [edges])
    for (const index of [0, 2]) {
        const points = polygon[index]
        const chord = step.line(points[0], points.at(-1))
        const plane = step.plane(step.placement(points[0]))
        step.face(plane, [[...GeneratedStepFaces.reverse([edges[index]]), chord]])
    }
    return step.bytes()
}

for (const { transpose, start, end } of [
    { transpose: false, start: 0.125, end: 0.875 },
    { transpose: true, start: 0, end: 0.7 }
]) {
    test(`single-span periodic B-spline retains interior nodes and both caps with cubic ${transpose ? 'U' : 'V'}`, async () => {
        const model = singleSpanShell(transpose, start, end)
        for (const variant of shellImportCases(model)) {
            const [side] = await compareShellFaces(variant, 3)
            const boundary = new Set(boundaryLinks(side.indices).flat())
            assert.ok(boundary.size > 0)
            assert.ok(side.positions.length > boundary.size, 'The curved support must insert vertices inside the trim')
        }
    })
}
