import test from 'node:test'
import assert from 'node:assert/strict'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { buildArcBsplineFixture } from '../helpers/reference-trim-variants-fixture.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildEccentricPeriodicBsplineBandFixture } from '../helpers/eccentric-periodic-bspline-band-fixture.mjs'
import { buildMultiFaceFixture } from '../helpers/multi-face-bspline-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildNaturalBsplineSurfaceFixture } from '../helpers/natural-bspline-surface-fixture.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { buildPeriodicBsplineAnnulusFixture } from '../helpers/periodic-bspline-annulus-fixture.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { buildSharedVertexFixture } from '../helpers/shared-vertex-bspline-fixture.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { buildTrimmedBsplineBoundaryFixture } from '../helpers/trimmed-bspline-boundary-fixture.mjs'

/**
 * Builds a ruled surface between quarter circles, collapsing one boundary to an apex for zero top radius.
 * @param {number} topRadius Radius in millimetres of the upper quarter circle.
 * @param {number} height Distance between the two profiles in millimetres.
 * @returns {Uint8Array} Rational tensor-product surface with two straight rulings and circular trims.
 */
function ruledQuarter(topRadius, height) {
    const model = new GeneratedStepFaces()
    const baseRadius = 3.2
    const profiles = [[baseRadius, 0], [topRadius, height]]
    // Quadratic rational control points intersect the two endpoint tangents at the middle pole.
    const rows = [[1, 0], [1, 1], [0, 1]].map(([x, y]) => profiles.map(([r, z]) => model.point([r * x, r * y, z])))
    const net = rows.map((row) => `(${row.join(',')})`).join(',')
    const w = Math.SQRT1_2
    const surface = model.add(
        `(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,1,(${net}),.UNSPECIFIED.,.F.,.F.,.F.)` +
        'B_SPLINE_SURFACE_WITH_KNOTS((3,3),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()' +
        `RATIONAL_B_SPLINE_SURFACE(((1.,1.),(${w},${w}),(1.,1.)))REPRESENTATION_ITEM('')SURFACE())`
    )
    const start = [baseRadius, 0, 0]
    const end = [0, baseRadius, 0]
    const topStart = [topRadius, 0, height]
    const topEnd = [0, topRadius, height]
    const boundary = [model.arc([0, 0, 0], baseRadius, start, end), model.line(end, topEnd)]
    if (topRadius > 0) {
        const [upper] = model.arc([0, 0, height], topRadius, topStart, topEnd)
        boundary.push([upper, false])
    }
    boundary.push(model.line(topStart, start))
    model.face(surface, [boundary])
    return model.bytes()
}

for (const topRadius of [0, 0.6, 3.2, 4.7]) {
    for (const height of [0.23, 2.9]) {
        test(`ruled rational patch retains projected arcs and control nodes at radius ${topRadius}, height ${height}`, async () => {
            await compareGeneratedSurface(ruledQuarter(topRadius, height))
        })
    }
}

for (const reversed of [false, true]) {
    for (const height of [1e-10, 0.17, 1.7]) {
        for (const vInteriorKnot of [null, 0.4]) {
            test(`bounded spline projections retain both holes at height ${height}, knot ${vInteriorKnot}, reversed ${reversed}`, async () => {
                const bytes = buildMultiwireBsplineFixture({
                    height, vInteriorKnot, reversed, reverseCurves: !reversed, rotate: reversed, outer: [0.09, 0.12, 0.89, 0.91]
                })
                await compareGeneratedSurface(bytes)
            })
        }
    }

    for (const gap of [1e-7, 0.0001, 0.003]) {
        test(`trimmed near-closed surface respects the bounded interval at gap ${gap}, transpose ${reversed}`, async () => {
            await compareGeneratedSurface(buildNearClosedSplineSupportFixture({ gap, transpose: reversed, trimRange: [0.09, 0.83] }))
        })
    }
    for (const closedAxis of [null, 0, 1]) {
        test(`natural spline controls preserve winding across axis ${closedAxis}, translation ${reversed}`, async () => {
            await compareGeneratedSurface(buildNaturalBsplineSurfaceFixture(1.7, reversed, closedAxis))
        })
    }
    for (const count of [2, 3, 5]) {
        test(`mixed arc and spline frontier uses all ${count} spans, reversed ${reversed}`, async () => {
            await compareGeneratedSurface(buildArcBsplineFixture({ count, reversed }))
        })
    }
    for (const hyperbola of [false, true]) {
        for (const swapped of [false, true]) {
            test(`spline support with hyperbola ${hyperbola}, swapped ${swapped}, reversed ${reversed}`, async () => {
                await compareGeneratedSurface(buildConicTrimmedBsplineFixture({ hyperbola, swapped, reverse: reversed, splineRails: !swapped }))
            })
        }
    }
}

for (const degree of [2, 3, 4]) {
    for (const rational of [false, true]) {
        for (const offset of [1e-11, 1e-9]) {
            test(`degree ${degree} boundary clamps at ${offset} beyond both endpoints, rational ${rational}`, async () => {
                await compareGeneratedSurface(buildTrimmedBsplineBoundaryFixture({ degree, rational, first: -offset, last: 1 + offset }))
            })
        }
    }
}

for (const reverseFace of [false, true]) {
    for (const uvSwapped of [false, true]) {
        const orientation = `reversed ${reverseFace}, UV transposed ${uvSwapped}`
        for (const splineRails of [true, false]) {
            for (const planarCaps of [true, false]) {
                test(`periodic spline retains shared circle polygons with spline rails ${splineRails}, caps ${planarCaps}, ${orientation}`, async () => {
                    const bytes = buildPeriodicBsplineCircleBandFixture({
                        reverseFace, uvSwapped, splineRails, planarCaps, railQuarterTurns: splineRails ? [0, 1] : [0, 0], reverseBounds: !reverseFace,
                        parameterOffset: 3.2, permutation: [2, 0, 1]
                    })
                    const { actual } = await compareGeneratedSurface(bytes)
                    assert.equal(actual.meshes.flatMap((mesh) => mesh.brep_faces).length, planarCaps ? 3 : 1)
                })
            }
        }
        for (const storedPcurves of [false, true]) {
            test(`split rational rails preserve seam nodes, stored pcurves ${storedPcurves}, ${orientation}`, async () => {
                await compareGeneratedSurface(buildSplitPeriodicBsplineBandFixture({
                    railSplits: [[1, 2], [3]], quarterTurns: [1, 0], reverseFace, uvSwapped, storedPcurves
                }))
            })
        }
        test(`inner wires on closed spline supports keep control links, ${orientation}`, async () => {
            await compareGeneratedSurface(buildPeriodicBsplineInnerWiresFixture({ reverseFace, uvSwapped }))
        })
        test(`stored 2D trim curves preserve the original surface evaluation, ${orientation}`, async () => {
            await compareGeneratedSurface(buildPeriodicBsplineStoredPcurvesFixture({ reverseFace, uvSwapped, reversed: !reverseFace }))
        })
    }
}

for (const gap of [0.012, 0.048]) {
    for (const seamQuarterTurns of [0, 1, 2, 3]) {
        test(`closed rational annular trims preserve the owner seam at quarter ${seamQuarterTurns}, gap ${gap}`, async () => {
            await compareGeneratedSurface(buildPeriodicBsplineAnnulusFixture({
                radius: 5.2, gap, phase: 0.51, rotated: seamQuarterTurns % 2 === 0, seamQuarterTurns
            }))
        })
    }
    for (const angle of [0.29, 1.35]) {
        test(`eccentric rational rails retain separate projections, angle ${angle}, gap ${gap}`, async () => {
            await compareGeneratedSurface(buildEccentricPeriodicBsplineBandFixture({ angle, gap, offset: gap / 3, quarterTurns: [0, 0] }))
        })
    }
}

for (const count of [2, 5, 12]) {
    for (const [kind, generate] of [['shared corner', buildSharedVertexFixture], ['independent', buildMultiFaceFixture]]) {
        test(`${count} ${kind} spline patches retain face order and cached frontier points`, async () => {
            const { actual } = await compareGeneratedSurface(generate(count))
            assert.equal(actual.meshes.flatMap((mesh) => mesh.brep_faces).length, count)
        })
    }
}
