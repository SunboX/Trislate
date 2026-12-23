import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { RevolvedPatch } from '../helpers/revolved-patch.mjs'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'

const TAU = 2 * Math.PI
const GRID_STEPS = 200
const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
const relative = { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0015, angularDeflection: 0.35 }
const directions = [true, false]

/** @typedef {import('../helpers/generated-step-faces.mjs').DirectedEdge} DirectedEdge */

/**
 * Compares a file with the reference in two settings.
 * @param {GeneratedStepFaces} file Complete file.
 * @returns {Promise<void>} Resolves when every buffer is equal.
 */
async function compareExactly(file) {
    const bytes = file.bytes()
    await compareGeneratedSurface(bytes)
    await compareGeneratedSurface(bytes, { ...relative, linearUnit: 'inch' })
}

/**
 * Checks the shape of all faces together. The reference has other triangles for these files, or none at all.
 * @param {GeneratedStepFaces} file Complete file.
 * @param {{area: number, border: number, seam?: number}} expected Area and length of the open border in millimeters. A straight seam
 *     inside the face can have other nodes on both sides. It then counts as open, although no gap is visible.
 * @param {string} label Description of the case.
 * @returns {Promise<void>} Resolves when the mesh has this shape in two settings.
 */
async function checkShape(file, expected, label) {
    const bytes = file.bytes()
    for (const parameters of [fine, relative]) {
        const result = await ReadStepFile(bytes, parameters)
        assert.equal(result.success, true)
        const mesh = MeshMeasures.ofResult(result)
        const message = `${label}: ${JSON.stringify({ expected, mesh })}`
        assert.ok(Math.abs(mesh.area - expected.area) < 0.01 * expected.area, message)
        assert.ok(mesh.border >= 0.99 * expected.border, message)
        assert.ok(mesh.border <= 1.01 * expected.border + 2 * (expected.seam ?? 0), message)
        assert.ok(mesh.folded < 1e-6 * expected.area, message)
    }
}

/**
 * Measures the part of a surface between four parameter lines.
 * @param {(u: number, v: number) => number[]} evaluate Surface.
 * @param {number[]} us First and last U.
 * @param {number[]} vs First and last V.
 * @returns {{area: number, border: number}} Area and length of the border.
 */
function measurePatch(evaluate, us, vs) {
    const point = (row, column) => evaluate(us[0] + ((us[1] - us[0]) * row) / GRID_STEPS, vs[0] + ((vs[1] - vs[0]) * column) / GRID_STEPS)
    const subtract = (first, second) => first.map((value, axis) => value - second[axis])
    let area = 0
    for (let row = 0; row < GRID_STEPS; row += 1) {
        for (let column = 0; column < GRID_STEPS; column += 1) {
            const [a, b] = [
                subtract(point(row + 1, column + 1), point(row, column)),
                subtract(point(row, column + 1), point(row + 1, column))
            ]
            area += Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]) / 2
        }
    }
    const lines = [(step) => point(step, 0), (step) => point(step, GRID_STEPS), (step) => point(0, step), (step) => point(GRID_STEPS, step)]
    return { area, border: lines.reduce((sum, line) => sum + measureLength(line, GRID_STEPS), 0) }
}

/**
 * Measures a curve.
 * @param {(step: number) => number[]} evaluate Point after a number of equal steps.
 * @param {number} steps Number of steps.
 * @returns {number} Length.
 */
function measureLength(evaluate, steps) {
    let length = 0
    for (let step = 0; step < steps; step += 1) {
        const [start, end] = [evaluate(step), evaluate(step + 1)]
        length += Math.hypot(...start.map((value, axis) => value - end[axis]))
    }
    return length
}

/**
 * Starts a wire at another edge.
 * @param {DirectedEdge[]} wire Closed wire.
 * @param {number} count Number of edges to skip.
 * @returns {DirectedEdge[]} The same wire.
 */
function rotate(wire, count) {
    return [...wire.slice(count), ...wire.slice(0, count)]
}

/**
 * Writes a full cylinder as a rational spline surface around the Z axis from -1 to 5.
 * @param {GeneratedStepFaces} file File under construction.
 * @param {number} radius Cylinder radius.
 * @returns {string} Surface reference.
 */
function writeSplineCylinder(file, radius) {
    const corner = Math.SQRT1_2
    const circle = [
        [1, 0, 1],
        [1, 1, corner],
        [0, 1, 1],
        [-1, 1, corner],
        [-1, 0, 1],
        [-1, -1, corner],
        [0, -1, 1],
        [1, -1, corner],
        [1, 0, 1]
    ]
    const poles = circle.map(([x, y]) => `(${[-1, 5].map((z) => file.point([radius * x, radius * y, z])).join()})`).join()
    const weights = circle.map(([, , weight]) => `(${weight.toFixed(15)},${weight.toFixed(15)})`).join()
    return file.add(
        `(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,1,(${poles}),.UNSPECIFIED.,.F.,.F.,.F.)` +
            'B_SPLINE_SURFACE_WITH_KNOTS((3,2,2,2,3),(2,2),(0.,0.25,0.5,0.75,1.),(0.,1.),.UNSPECIFIED.)' +
            `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weights}))REPRESENTATION_ITEM('')SURFACE())`
    )
}

/**
 * Writes a cylinder as an extruded spline curve.
 * @param {GeneratedStepFaces} file File under construction.
 * @param {(parameter: number) => number[]} evaluate Closed curve with a period of one turn.
 * @param {number} spans Number of spline spans.
 * @returns {string} Surface reference.
 */
function writeExtrusion(file, evaluate, spans) {
    const vector = file.add(`VECTOR('',${file.direction([0, 0, 1])},1.)`)
    return file.add(`SURFACE_OF_LINEAR_EXTRUSION('',${file.interpolated(evaluate, 0, TAU, spans)},${vector})`)
}

test('an arc whose plane leans slightly against a cylinder keeps its parameters', async () => {
    const [radius, height] = [2.5, 3]
    for (const tilt of [1e-5, 1e-4, 1e-3]) {
        for (const [from, to] of [
            [0.4, 2.3],
            [0.2, 4.9]
        ]) {
            for (const sameSense of directions) {
                const file = new GeneratedStepFaces()
                const upperPoint = (angle) => {
                    const [x, y] = [radius * Math.cos(angle), radius * Math.sin(angle)]
                    return [x * Math.cos(tilt), y, height - x * Math.sin(tilt)]
                }
                const lowerPoint = (angle) => [...upperPoint(angle).slice(0, 2), 0]
                const upper = file.arc([0, 0, height], radius, upperPoint(from), upperPoint(to), {
                    axis: [Math.sin(tilt), 0, Math.cos(tilt)],
                    reference: [Math.cos(tilt), 0, -Math.sin(tilt)]
                })
                const wire = [
                    file.arc([0, 0, 0], radius, lowerPoint(from), lowerPoint(to)),
                    file.line(lowerPoint(to), upperPoint(to)),
                    ...GeneratedStepFaces.reverse([upper]),
                    file.line(upperPoint(from), lowerPoint(from))
                ]
                const surface = file.add(`CYLINDRICAL_SURFACE('',${file.placement()},${radius})`)
                file.face(surface, [sameSense ? wire : GeneratedStepFaces.reverse(wire)], { sameSense })
                await compareExactly(file)
            }
        }
    }
})

test('a corner arc in a plane that leans against the face follows its projection', async () => {
    for (const radius of [1e-4, 1e-3, 1e-2]) {
        // The phase turns the axes of the circle, so that their projections are not perpendicular or the first one is the shorter one.
        for (const phase of [0.5, Math.PI / 2, 2]) {
            for (const angle of [Math.PI / 4, 0.3]) {
                const file = new GeneratedStepFaces()
                const center = [4 - radius, 3 - radius, 0]
                const [x, y] = [
                    [1, 0, 0],
                    [0, Math.cos(angle), -Math.sin(angle)]
                ]
                const combine = (parameter) => x.map((value, axis) => Math.cos(parameter) * value + Math.sin(parameter) * y[axis])
                const [start, end] = [0, Math.PI / 2].map((parameter) => {
                    const [u, v] = combine(parameter).map((value, axis) => center[axis] + radius * value)
                    return [u, v, 0]
                })
                const arc = file.arc(center, radius, start, end, {
                    axis: [0, Math.sin(angle), Math.cos(angle)],
                    reference: combine(phase)
                })
                const [origin, right, top] = [
                    [0, 0, 0],
                    [4, 0, 0],
                    [0, 3, 0]
                ]
                file.face(file.plane(), [
                    [file.line(origin, right), file.line(right, start), arc, file.line(end, top), file.line(top, origin)]
                ])
                await compareExactly(file)
            }
        }
    }
})

test('a patch of a revolved circle keeps its direction beside a plane that shares an arc', async () => {
    for (const sameSense of directions) {
        for (const planeSense of directions) {
            for (const isPatchFirst of directions) {
                const file = new GeneratedStepFaces()
                const patch = RevolvedPatch.circular(file, 5, 1.2)
                const surface = patch.revolution()
                const [us, vs] = [
                    [0.4, 2.1],
                    [-0.4, 0.9]
                ]
                const wire = patch.rectangle(us, vs)
                const [start, end] = us.map((angle) => patch.point(angle, vs[1]))
                const writePatch = () => file.face(surface, [sameSense ? wire : GeneratedStepFaces.reverse(wire)], { sameSense })
                // The upper arc runs from the last to the first angle in the patch.
                const writePlane = () =>
                    file.face(
                        file.plane(file.placement([0, 0, start[2]], [0, 0, planeSense ? 1 : -1])),
                        [[...GeneratedStepFaces.reverse([wire[2]]), file.line(end, start)]],
                        { sameSense: planeSense }
                    )
                for (const write of isPatchFirst ? [writePatch, writePlane] : [writePlane, writePatch]) {
                    write()
                }
                await compareExactly(file)
            }
        }
    }
})

test('a revolved circle whose plane misses the axis covers its patches, bands and holes', async () => {
    const [major, minor] = [5, 1.2]
    for (const [shift, tilt] of [
        [1e-5, 0],
        [1e-3, 0],
        [1e-3, 0.02],
        [0.4, 0],
        [0.4, 0.5]
    ]) {
        const center = [major, shift, 0]
        const reference = [Math.cos(tilt), Math.sin(tilt), 0]
        const turn = (angle, [x, y, z]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle), z]
        const evaluate = (u, v) =>
            turn(
                u,
                center.map((value, axis) => value + minor * (Math.cos(v) * reference[axis] + (axis === 2 ? Math.sin(v) : 0)))
            )
        for (const variant of ['patch', 'band', 'hole']) {
            const file = new GeneratedStepFaces()
            const writeCircle = (angle) => {
                const normal = [Math.sin(tilt), -Math.cos(tilt), 0]
                return file.add(
                    `CIRCLE('',${file.placement(...[center, normal, reference].map((vector) => turn(angle, vector)))},${minor})`
                )
            }
            const parallel = (v, from, to) => {
                const start = evaluate(from, v)
                const isClosed = Math.abs(to - from) > TAU - 1e-9
                return file.arc([0, 0, start[2]], Math.hypot(start[0], start[1]), start, isClosed ? start : evaluate(to, v), {
                    axis: [0, 0, to > from ? 1 : -1],
                    reference: [start[0], start[1], 0]
                })
            }
            const meridian = (u, from, to) => {
                const [edge] = file.edge(writeCircle(u), evaluate(u, Math.min(from, to)), evaluate(u, Math.max(from, to)))
                return [edge, to > from]
            }
            const rectangle = ([left, right], [low, high]) => [
                parallel(low, left, right),
                meridian(right, low, high),
                parallel(high, right, left),
                meridian(left, high, low)
            ]
            const axis = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)
            const surface = file.add(`SURFACE_OF_REVOLUTION('',${writeCircle(0)},${axis})`)
            const [vs, holeUs, holeVs] = [
                [-0.6, 0.9],
                [0.9, 1.4],
                [-0.2, 0.4]
            ]
            const us = variant === 'band' ? [0.4, 0.4 + TAU] : [0.4, 2.3]
            const expected = measurePatch(evaluate, us, vs)
            const wires = variant === 'band' ? [[parallel(vs[0], ...us)], [parallel(vs[1], us[1], us[0])]] : [rectangle(us, vs)]
            if (variant === 'band') {
                expected.border -= 2 * measureLength((step) => evaluate(us[0], vs[0] + ((vs[1] - vs[0]) * step) / GRID_STEPS), GRID_STEPS)
            }
            if (variant === 'hole') {
                const hole = measurePatch(evaluate, holeUs, holeVs)
                expected.area -= hole.area
                expected.border += hole.border
                wires.push(GeneratedStepFaces.reverse(rectangle(holeUs, holeVs)))
            }
            file.face(surface, wires)
            await checkShape(file, expected, `${variant}, shift ${shift}, tilt ${tilt}`)
        }
    }
})

test('a hole of a torus band is cut out wherever its parameters lie', async () => {
    for (const isTorus of directions) {
        for (const start of [6.2, -0.1, 0.1]) {
            for (const [turn, us] of [
                [0, [-0.6, 0.12]],
                [1, [0.4, 1.1]],
                [2, [5.1, 5.9]],
                [3, [-0.6, 0.12]]
            ]) {
                const file = new GeneratedStepFaces()
                const patch = RevolvedPatch.circular(file, 5, 1.2)
                const surface = isTorus ? file.add(`TOROIDAL_SURFACE('',${file.placement()},5.,1.2)`) : patch.revolution()
                const [vs, holeVs] = [
                    [-0.7, 1.4],
                    [-0.1, 0.6]
                ]
                file.face(surface, [
                    [patch.parallel(vs[0], start, start + TAU)],
                    [patch.parallel(vs[1], start + TAU, start)],
                    rotate(GeneratedStepFaces.reverse(patch.rectangle(us, holeVs)), turn)
                ])
                const [band, hole] = [patch.measure([start, start + TAU], vs), patch.measure(us, holeVs)]
                const expected = {
                    area: band.area - hole.area,
                    border: band.parallels[0] + band.parallels[1] + hole.parallels[0] + hole.parallels[1] + 2 * hole.meridian
                }
                await checkShape(file, expected, `torus ${isTorus}, start ${start}, hole ${us[0]}, first edge ${turn}`)
            }
        }
    }
})

test('a body whose wall and caps share closed spline edges is closed', async () => {
    const [radius, height, spans] = [2.5, 3, 16]
    const supports = {
        'extruded circle': [0, writeExtrusion],
        'extruded oval': [0.6, writeExtrusion],
        'analytic cylinder': [0, (file) => file.add(`CYLINDRICAL_SURFACE('',${file.placement()},${radius})`)],
        'spline cylinder': [0, (file) => writeSplineCylinder(file, radius)]
    }
    for (const [name, [oval, writeSurface]] of Object.entries(supports)) {
        for (const phase of [0, 0.9, 3.7]) {
            for (const isWallFirst of directions) {
                const file = new GeneratedStepFaces()
                const ring = (z) => (angle) => [(radius + oval) * Math.cos(angle), radius * Math.sin(angle), z]
                const [lower, upper] = [0, height].map((z) => {
                    const evaluate = ring(z)
                    return file.edge(file.interpolated(evaluate, phase, phase + TAU, spans), evaluate(phase), evaluate(phase))
                })
                const writeWall = () => file.face(writeSurface(file, ring(0), spans), [[lower], GeneratedStepFaces.reverse([upper])])
                const writeCaps = () => {
                    file.face(file.plane(file.placement([0, 0, height])), [[upper]])
                    file.face(file.plane(file.placement([0, 0, 0], [0, 0, -1])), [GeneratedStepFaces.reverse([lower])])
                }
                for (const write of isWallFirst ? [writeWall, writeCaps] : [writeCaps, writeWall]) {
                    write()
                }
                const perimeter = measureLength((step) => ring(0)((TAU * step) / 2000), 2000)
                const area = perimeter * height + TAU * radius * (radius + oval)
                await checkShape(file, { area, border: 0 }, `${name}, phase ${phase}, wall first ${isWallFirst}`)
            }
        }
    }
})

test('a ring that turns back at the start of the surface parameters bounds its whole band', async () => {
    const radius = 2.5
    for (const amplitude of [0.45, 0.6]) {
        for (const first of [2, 0.4]) {
            for (const shift of [0, 0.15]) {
                for (const isSpline of directions) {
                    const file = new GeneratedStepFaces()
                    const circle = (parameter) => [radius * Math.cos(parameter), radius * Math.sin(parameter), 0]
                    const wave = (parameter) => {
                        const angle = parameter - amplitude * Math.sin(3 * parameter) + shift
                        return [radius * Math.cos(angle), radius * Math.sin(angle), 3 + 0.6 * Math.sin(parameter)]
                    }
                    const surface = isSpline ? writeSplineCylinder(file, radius) : writeExtrusion(file, circle, 64)
                    const [lower, upper] = [
                        [circle, 64],
                        [wave, 96]
                    ].map(([evaluate, spans]) =>
                        file.edge(file.interpolated(evaluate, first, first + TAU, spans), evaluate(first), evaluate(first))
                    )
                    file.face(surface, [[lower], GeneratedStepFaces.reverse([upper])])
                    // The parts in which the ring turns back cancel out, so the mean height of 3 remains.
                    const expected = {
                        area: 3 * TAU * radius,
                        border: TAU * radius + measureLength((step) => wave((TAU * step) / 4000), 4000),
                        seam: 3.6
                    }
                    await checkShape(file, expected, `amplitude ${amplitude}, start ${first}, shift ${shift}, spline ${isSpline}`)
                }
            }
        }
    }
})
