import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildBoxFixture } from '../test/helpers/box.mjs'
import { buildBsplineExtrusionWireFixture } from '../test/src/helpers/bspline-extrusion-wire-fixture.mjs'
import { buildCircularSphericalTrimFixture } from '../test/src/helpers/circular-spherical-trim-fixture.mjs'
import { buildConicalLatitudeFixture } from '../test/src/helpers/conical-latitude-fixture.mjs'
import { buildConicTrimmedBsplineFixture } from '../test/src/helpers/conic-trimmed-bspline-fixture.mjs'
import { buildExplicitConicalSeamFixture } from '../test/src/helpers/explicit-conical-seam-fixture.mjs'
import { GeneratedStepFaces } from '../test/src/helpers/generated-step-faces.mjs'
import { buildMultiwireBsplineFixture } from '../test/src/helpers/multiwire-bspline-fixture.mjs'
import { buildPeriodicNotchedTorusFixture } from '../test/src/helpers/periodic-notched-torus-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../test/src/helpers/repeated-step-instance-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../test/src/helpers/separate-circular-cylinder-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../test/src/helpers/shared-sphere-cylinder-fixture.mjs'
import { buildSphericalCircularWireFixture } from '../test/src/helpers/spherical-circular-wire-fixture.mjs'
import { buildSteppedSleeveFixture } from '../test/src/helpers/stepped-sleeve-fixture.mjs'
import { buildToroidalRectangleFixture } from '../test/src/helpers/toroidal-rectangle-fixture.mjs'

/**
 * Locates a point on a circle in the sketch plane.
 * @param {number} radius Distance to the center in millimetres.
 * @param {number} turns Polar angle in revolutions.
 * @param {number[]} [center=[0,0]] Center in the sketch plane.
 * @returns {number[]} XY coordinates rounded to a nanometre to keep vertices shared across turns.
 */
function radial(radius, turns, center = [0, 0]) {
    const angle = turns * 2 * Math.PI
    return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)].map((value) => Number(value.toFixed(6)))
}

/**
 * Draws a counterclockwise polygon.
 * @param {number} sides Number of equally spaced corners.
 * @param {number} radius Distance to the corners in millimetres.
 * @param {number[]} [center] Center in the sketch plane, defaulting to the origin.
 * @returns {number[][]} Ordered XY corners without a repeated endpoint.
 */
function polygon(sides, radius, center) {
    return Array.from({ length: sides }, (_, index) => radial(radius, index / sides, center))
}

/**
 * Extrudes a polygon and any polygonal holes along Z. Reversed occurrences of the same topological
 * edges connect each wall to both caps and to its neighbors.
 * @param {number[][]} outline Counterclockwise XY corners of the outer boundary.
 * @param {number} height Distance between caps in millimetres.
 * @param {number[][][]} [holes=[]] Counterclockwise internal profiles, reversed during construction.
 * @returns {Uint8Array} STEP shell with two perforated caps and one planar face per segment.
 */
function prism(outline, height, holes = []) {
    const step = new GeneratedStepFaces()
    const rings = [outline, ...holes.map((hole) => hole.toReversed())]
    const bottom = []
    const top = []
    for (const ring of rings) {
        const lower = ring.map(([x, y]) => [x, y, 0])
        const upper = ring.map(([x, y]) => [x, y, height])
        const rise = lower.map((point, index) => step.line(point, upper[index]))
        const lowerEdges = []
        const upperEdges = []
        for (let index = 0; index < ring.length; index += 1) {
            const next = (index + 1) % ring.length
            const first = lower[index]
            const last = lower[next]
            const base = step.line(first, last)
            const rim = step.line(upper[index], upper[next])
            lowerEdges.push(base)
            upperEdges.push(rim)
            // Looking down +Z, material lies left of every directed segment.
            const outside = [last[1] - first[1], first[0] - last[0], 0]
            const wall = step.plane(step.placement(first, outside, [0, 0, 1]))
            step.face(wall, [[base, rise[next], ...GeneratedStepFaces.reverse([rise[index], rim])]])
        }
        bottom.push(GeneratedStepFaces.reverse(lowerEdges))
        top.push(upperEdges)
    }
    step.face(step.plane(step.placement([0, 0, 0], [0, 0, -1])), bottom)
    step.face(step.plane(step.placement([0, 0, height])), top)
    // Every edge occurs in two faces with opposite senses, including those around the holes.
    const source = new TextDecoder().decode(step.bytes())
    return new TextEncoder().encode(source.replace('=OPEN_SHELL(', '=CLOSED_SHELL('))
}

/**
 * Makes a toothed wheel with a hexagonal shaft opening. The four corners of each tooth
 * give a flat tip, two sloping sides and a gap to the next tooth.
 * @param {number} teeth Number of teeth.
 * @param {number} radius Root radius in millimetres.
 * @returns {Uint8Array} STEP wheel with a nonconvex outline and a through hole.
 */
function wheel(teeth, radius) {
    const outline = []
    for (let tooth = 0; tooth < teeth; tooth += 1) {
        for (const [phase, factor] of [
            [0, 1],
            [0.2, 1.18],
            [0.55, 1.18],
            [0.75, 1]
        ]) {
            outline.push(radial(radius * factor, (tooth + phase) / teeth))
        }
    }
    return prism(outline, radius / 3, [polygon(6, radius / 3)])
}

/**
 * Instances one shared shape at a set of independently translated and rotated placements.
 * @param {Uint8Array} shape STEP surface product.
 * @param {number[][]} placements Each row gives X, Y, Z in millimetres and an optional rotation in turns about Z.
 * @returns {Uint8Array} Assembly with one child occurrence per placement.
 */
function assembly(shape, placements) {
    return buildRepeatedStepInstanceFixture(
        shape,
        placements.map(([x, y, z, turns = 0]) => ({
            origin: [x, y, z],
            xAxis: [...radial(1, turns), 0],
            zAxis: [0, 0, 1]
        }))
    )
}

/**
 * Builds the STEP benchmark and gallery models in memory. Geometry comes from sketches,
 * parametric surface builders and part placements, with no external input files.
 * @returns {Map<string, Uint8Array>} File names and complete STEP documents.
 */
export function buildStepScenes() {
    const scenes = new Map()
    const gear = wheel(16, 10)
    const cell = prism(polygon(6, 3), 4, [polygon(6, 2.5)])
    const sleeve = buildSteppedSleeveFixture({
        sections: [
            [6, 2],
            [4, 4],
            [3, 1.5]
        ],
        bore: 2
    })
    const panel = buildMultiwireBsplineFixture({ height: 2.5 })
    const mountHoles = polygon(6, 9).map((center) => polygon(8, 1.2, center))

    scenes.set('box.step', buildBoxFixture())
    scenes.set('plate.step', buildBoxFixture({ size: [80, 52, 1.5], origin: [-40, -26, 0], product: 'Plate' }))
    scenes.set('tiny-block.step', buildBoxFixture({ size: [0.24, 0.18, 0.12], product: 'Spacer block', color: [0.93, 0.6, 0.12] }))
    scenes.set('inch-bar.step', buildBoxFixture({ size: [4, 0.5, 0.25], product: 'Bar', unit: 'inch' }))
    scenes.set('blue-block.step', buildBoxFixture({ color: [0.08, 0.36, 0.75], faceColors: { 3: [0.72, 0.86, 0.96] } }))

    scenes.set('triangular-prism.step', prism(polygon(3, 6), 13))
    scenes.set('hexagonal-prism.step', prism(polygon(6, 4), 9))
    scenes.set('pentagonal-socket.step', prism(polygon(12, 9), 5, [polygon(5, 5)]))
    scenes.set('gear.step', gear)
    scenes.set('pinion.step', wheel(8, 5))
    scenes.set('flange.step', prism(polygon(32, 12), 2.5, [polygon(16, 5), ...mountHoles]))
    scenes.set(
        'slotted-plate.step',
        prism(
            [
                [-8, -5],
                [8, -5],
                [8, 5],
                [-8, 5]
            ],
            1,
            [
                [
                    [-6, -3],
                    [6, -3],
                    [6, -1],
                    [-6, -1]
                ],
                [
                    [-6, 1],
                    [6, 1],
                    [6, 3],
                    [-6, 3]
                ]
            ]
        )
    )
    scenes.set(
        'angle-section.step',
        prism(
            [
                [0, 0],
                [7, 0],
                [7, 1],
                [1, 1],
                [1, 5],
                [0, 5]
            ],
            18
        )
    )
    scenes.set(
        'channel.step',
        prism(
            [
                [0, 0],
                [8, 0],
                [8, 5],
                [7, 5],
                [7, 1],
                [1, 1],
                [1, 5],
                [0, 5]
            ],
            24
        )
    )
    scenes.set(
        'i-beam.step',
        prism(
            [
                [-3, -4],
                [3, -4],
                [3, -3],
                [0.5, -3],
                [0.5, 3],
                [3, 3],
                [3, 4],
                [-3, 4],
                [-3, 3],
                [-0.5, 3],
                [-0.5, -3],
                [-3, -3]
            ],
            32
        )
    )
    scenes.set(
        'star.step',
        prism(
            Array.from({ length: 10 }, (_, index) => radial(index % 2 ? 3 : 7, index / 10)),
            2
        )
    )
    scenes.set('frame.step', cell)

    scenes.set('washer.step', buildSteppedSleeveFixture({ sections: [[5, 0.6]], bore: 2.5 }))
    scenes.set('spacer.step', buildSteppedSleeveFixture({ sections: [[0.45, 1.2]], bore: 0.3 }))
    scenes.set('stepped-sleeve.step', sleeve)
    scenes.set(
        'pulley.step',
        buildSteppedSleeveFixture({
            sections: [
                [12, 1],
                [9, 5],
                [12, 1],
                [5, 3]
            ],
            bore: 2.5,
            phase: 0.32
        })
    )
    scenes.set(
        'precision bushing.step',
        buildSteppedSleeveFixture({
            sections: [
                [1.3, 0.2],
                [1, 2]
            ],
            bore: 0.83,
            phase: 0.85
        })
    )

    scenes.set('cylinder.step', buildSeparateCircularCylinderFixture({ radius: 2, height: 7 }))
    scenes.set(
        'cylinder-window.step',
        buildSeparateCircularCylinderFixture({
            radius: 3.2,
            height: 6,
            holes: [{ startAngle: 0.71, endAngle: 1.93, lower: 1, upper: 5 }]
        })
    )
    scenes.set(
        'cylinder-elbow.step',
        buildSeparateCircularCylinderFixture({
            radius: 2.3,
            height: 4.7,
            secondRailTilt: 0.42,
            secondRailPhase: 0.15,
            intersectingCylinder: { length: 6.7, meridian: 0.8, vertexAngle: 2.9 }
        })
    )
    scenes.set('beveled-cylinder.step', buildSeparateCircularCylinderFixture({ secondRailTilt: 0.37, rotated: true }))
    scenes.set('taper-neck.step', buildSeparateCircularCylinderFixture({ coneContinuation: true, height: 9 }))
    scenes.set('cone.step', buildConicalLatitudeFixture({ radius: 1, height: 7, angle: 0.41 }))
    scenes.set('shallow-cone.step', buildConicalLatitudeFixture({ radius: 6, height: 1.3, angle: 1.1, rotated: true }))
    scenes.set('seamed-cone.step', buildExplicitConicalSeamFixture({ radius: 0.43, height: 0.75, angle: 0.32 }))

    scenes.set('spherical-cap.step', buildCircularSphericalTrimFixture({ radius: 4.25 }))
    scenes.set('spherical-window.step', buildSphericalCircularWireFixture({ radius: 1.2, axisAngle: 0.3 }))
    scenes.set('dome.step', buildSeparateCircularCylinderFixture({ radius: 2.8, sphericalCap: { axis: [0, 0, 1] } }))
    scenes.set('sphere-cylinder.step', buildSharedSphereCylinderFixture({ radius: 6, splitArc: true }))
    scenes.set('torus-patch.step', buildToroidalRectangleFixture({ major: 2.3, minor: 0.4 }))
    scenes.set('torus-elbow.step', buildToroidalRectangleFixture({ major: 7, minor: 2, u0: 0.2, u1: 2.3, v0: -1.5, v1: 1.5 }))
    scenes.set('notched-torus.step', buildPeriodicNotchedTorusFixture({ major: 5, minor: 1.4 }))

    scenes.set('spline-panel.step', buildMultiwireBsplineFixture({ height: 0.6, holes: [] }))
    scenes.set('spline-ribbon.step', buildBsplineExtrusionWireFixture({ degree: 3 }).bytes)
    scenes.set('spline-canopy.step', buildMultiwireBsplineFixture({ height: 6, holes: [[0.35, 0.3, 0.65, 0.7]] }))
    scenes.set('rational-extrusion.step', buildBsplineExtrusionWireFixture({ degree: 4, rational: true }).bytes)
    scenes.set('parabolic-patch.step', buildConicTrimmedBsplineFixture({ curvature: 0.8 }))
    scenes.set('hyperbolic-trim.step', buildConicTrimmedBsplineFixture({ hyperbola: true }))

    scenes.set(
        'gear-array.step',
        assembly(gear, [
            [-50, 0, 0],
            [-25, 0, 0, 1 / 32],
            [0, 0, 0],
            [25, 0, 0, 1 / 32],
            [50, 0, 0]
        ])
    )
    scenes.set(
        'sleeve-array.step',
        assembly(sleeve, [
            [-15, 0, 0],
            [15, 0, 0, 0.25],
            [0, 0, 0]
        ])
    )
    scenes.set('honeycomb.step', assembly(cell, [[0, 0, 0], ...polygon(6, 6.2).map(([x, y]) => [x, y, 0])]))
    scenes.set(
        'rotor.step',
        assembly(
            prism(
                [
                    [2, -0.5],
                    [13, -2],
                    [14, 1],
                    [3, 1]
                ],
                1
            ),
            Array.from({ length: 8 }, (_, index) => [0, 0, 0, index / 8])
        )
    )
    scenes.set(
        'panel-grid.step',
        assembly(
            panel,
            Array.from({ length: 9 }, (_, index) => [(index % 3) * 13, Math.floor(index / 3) * 9, 0])
        )
    )
    return scenes
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const directory = fileURLToPath(new URL('../test/testfiles/step-scenes/', import.meta.url))
    await mkdir(directory, { recursive: true })
    for (const [file, bytes] of buildStepScenes()) {
        await writeFile(path.join(directory, file), bytes)
    }
}
