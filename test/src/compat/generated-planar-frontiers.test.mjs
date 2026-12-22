import test from 'node:test'
import assert from 'node:assert/strict'
import { compareGeneratedSurface, FaceComparison } from './surface-mesh-comparison.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { buildCircularCapStep } from '../helpers/circular-cap-fixture.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { buildPairedArcHoleFixture } from '../helpers/paired-arc-hole-fixture.mjs'
import { buildPlanarArcFixture, buildPlanarSplineFixture } from '../helpers/reference-trim-variants-fixture.mjs'
import { buildSharedCirclePlanarCylinderFixture } from '../helpers/shared-circle-planar-cylinder-fixture.mjs'
import { buildSplitAnnulusOwnerFixture } from '../helpers/split-annulus-owner-fixture.mjs'
import { buildSplitEllipseOwnerFixture } from '../helpers/split-ellipse-owner-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

/**
 * Constructs a rectangular plate pierced by round-ended slots with clockwise inner loops.
 * @param {number} count Number of disjoint slots.
 * @param {number} radius End radius in millimetres.
 * @param {number} angle Slot rotation in radians.
 * @returns {Uint8Array} Plane with two semicircles and two straight segments per slot.
 */
function slottedPlate(count, radius, angle) {
    const model = new GeneratedStepFaces()
    const corners = [[0, 0, 0], [8, 0, 0], [8, 4 * count, 0], [0, 4 * count, 0]]
    const wires = [corners.map((start, index) => model.line(start, corners[(index + 1) % corners.length]))]
    for (let index = 0; index < count; index += 1) {
        const points = [[-2, 0], [2, 0], [-2, radius], [2, radius], [2, -radius], [-2, -radius]]
        const [left, right, a, b, c, d] = points.map(([x, y]) => [
            4 + x * Math.cos(angle) - y * Math.sin(angle), 2 + 4 * index + x * Math.sin(angle) + y * Math.cos(angle), 0
        ])
        const frame = { axis: [0, 0, -1] }
        wires.push([model.line(a, b), model.arc(right, radius, b, c, frame), model.line(c, d), model.arc(left, radius, d, a, frame)])
    }
    model.face(model.plane(), wires)
    return model.bytes()
}

for (const count of [1, 3, 8]) {
    for (const angle of [0, 0.21, -0.37]) {
        test(`planar diametric arcs remove ${count} round slots at angle ${angle} on the correct side`, async () => {
            const radius = 0.57
            const { actual } = await compareGeneratedSurface(slottedPlate(count, radius, angle))
            const [plate] = FaceComparison.buildFaceParityInput(actual)
            const area = count * (32 - (8 * radius + Math.PI * radius ** 2))
            assert.ok(Math.abs(plate.area - area) < 0.01 * count)
            assert.ok(Math.abs(plate.centroid[0] - 4) < 1e-8)
            assert.ok(Math.abs(plate.centroid[1] - 2 * count) < 1e-8)
        })
    }
}

for (const reverseWire of [false, true]) {
    for (const reversed of [false, true]) {
        for (const lineCount of [3, 6, 25]) {
            const description = `${lineCount} segments, reversed loop ${reverseWire}, reversed face ${reversed}`
            test(`planar half-round cap preserves diametric trim and line budget, ${description}`, async () => {
                await compareGeneratedSurface(buildPlanarArcFixture({ lineCount, reverseWire, reversed, reverseCircle: reversed }))
            })
            test(`planar spline chord and supporting lines preserve projected trim ties, ${description}`, async () => {
                await compareGeneratedSurface(buildPlanarSplineFixture({ lineCount, reverseWire, reversed, oneArc: lineCount === 6 }))
            })
        }
    }
}

for (const radius of [0.023, 1.9]) {
    for (const sweep of [0.21, Math.PI, 1.37 * Math.PI]) {
        test(`single planar chord retains circular sweep ${sweep}, radius ${radius}`, async () => {
            await compareGeneratedSurface(buildCircularCapStep({ radius, sweep }))
        })
    }
}

for (const rotated of [false, true]) {
    for (const gap of [0.004, 0.035]) {
        for (const reverse of [false, true]) {
            const options = { gap, rotated, reverse, phase: 0.45, upperPhase: 0.27 }
            const details = `gap ${gap}, rotated ${rotated}, reversed ${reverse}`
            test(`annular faces retain circular shared-owner boundaries at ${details}`, async () => {
                await compareGeneratedSurface(buildSplitAnnulusOwnerFixture(options))
            })
            test(`ellipse and cylinder projections retain owner order at ${details}`, async () => {
                await compareGeneratedSurface(buildSplitEllipseOwnerFixture({ ...options, reverseFace: !reverse, ratio: 0.64 }))
            })
            test(`narrow planar annulus keeps both rails at gap ${gap}, rotated ${rotated}, filled ${reverse}`, async () => {
                await compareGeneratedSurface(buildNarrowPlanarAnnulusFixture({ gap, rotated, fillHole: reverse }))
            })
        }
    }
    for (const clearance of [0, 1e-6, 0.1]) {
        test(`paired arc hole preserves the contact topology at clearance ${clearance}, rotated ${rotated}`, async () => {
            await compareGeneratedSurface(buildPairedArcHoleFixture({ rotated, clearance, phase: 0.19 }))
        })
    }
}

for (const scale of [0.37, 1.4, 25.4]) {
    test(`planar and cylindrical faces reuse their circular frontier at scale ${scale}`, async () => {
        await compareGeneratedSurface(buildSharedCirclePlanarCylinderFixture(scale))
    })
}

for (const companionFirst of [true, false]) {
    for (const reverseLineCurves of [false, true]) {
        for (const millimetersPerUnit of [1, 25.4]) {
            for (const lineParameterOffset of [0.003, 17531.5]) {
                const details = `companion first ${companionFirst}, reversed ${reverseLineCurves}, scale ${millimetersPerUnit}, offset ${lineParameterOffset}`
                test(`planar shared line keeps parameter precision with an internal loop, ${details}`, async () => {
                    const { bytes } = createPlanarWireFixture(
                        [[0, 0, 0], [7, 0, 0], [7, 3, 0], [0, 3, 0], [1, 1, 0], [2, 2, 0], [3, 1, 0]],
                        [[0, 1, 2, 3], [4, 5, 6]],
                        {
                            companionFirst, reverseLineCurves, millimetersPerUnit, lineParameterOffset, lineVectorMagnitude: 3.17,
                            sharedEdgeCompanion: { loopIndex: 0, edgeIndex: 1, offset: [0, 0, 1.5] }
                        }
                    )
                    const { actual } = await compareGeneratedSurface(bytes)
                    const faces = FaceComparison.buildFaceParityInput(actual)
                    assert.equal(faces.length, 2)
                    assert.ok(Math.abs(faces[Number(companionFirst)].area - 20 * millimetersPerUnit ** 2) < 1e-7)
                })
            }
        }
    }
}
