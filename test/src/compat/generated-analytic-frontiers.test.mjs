import test from 'node:test'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'
import { buildCircularRevolutionTrimFixture } from '../helpers/circular-revolution-trim-fixture.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { buildClosedSphericalSplineFixture } from '../helpers/closed-spherical-spline-fixture.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { buildCurveBoundedAnalyticFixture } from '../helpers/curve-bounded-analytic-fixture.mjs'
import { buildDegeneratePeriodicSurfaceFixture } from '../helpers/degenerate-periodic-surface-fixture.mjs'
import { buildDegenerateSharedConeFixture } from '../helpers/degenerate-shared-cone-fixture.mjs'
import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { buildPeriodicLatitudeBandFixture, buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildPolarSphericalTrimFixture } from '../helpers/polar-spherical-trim-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'

const rails = [
    ['cylinder with straight sides', { directCylinder: true, taper: 0, lineMeridians: true }],
    ['cylinder with split rail', { directCylinder: true, taper: 0, splitRail: true }],
    ['cylinder with lower spline', { directCylinder: true, taper: 0, splineLowerRail: true }],
    ['cylinder with upper spline', { directCylinder: true, taper: 0, splineUpperRail: true }],
    ['cylinder with extended trims', { directCylinder: true, taper: 0, splineRails: true, splineRailExtension: 0.001 }],
    ['expanding cone', { directCone: true, taper: 0.23, splitRail: true }],
    ['contracting cone', { directCone: true, taper: -0.41, lineMeridians: true }],
    ['spline-trimmed cone', { directCone: true, taper: 0.31, splineRails: true }],
    ['revolved line', { taper: 0.29, splitRail: true }],
    ['revolved spline', { taper: -0.17, splineBasis: true }]
]
for (const [description, options] of rails) {
    // A single rational quadratic cannot span a half circle with finite tangent intersection.
    const widestArc = options.splineRailExtension ? 2.91 : Math.PI
    for (const [angle, startAngle, rotated] of [[widestArc, 0, false], [1.73, -0.76, true], [0.39, 6.08, false]]) {
        test(`${description} retains classifier, winding and diagonals over ${angle} radians`, async () => {
            const source = buildLineRevolutionTrimFixture({ ...options, angle, startAngle, rotated })
            await compareGeneratedSurface(new TextEncoder().encode(source))
        })
    }
}

for (const faceSameSense of [false, true]) {
    for (const rotated of [false, true]) {
        const placement = `face sense ${faceSameSense}, rotated ${rotated}`
        const phase = rotated ? -0.41 : 0.23
        const options = { rotated, faceSameSense, phase }
        for (const upperFirst of [true, false]) {
            test(`closed cone latitudes align separated seams, upper first ${upperFirst}, ${placement}`, async () => {
                await compareGeneratedSurface(buildConicalLatitudeFixture({ ...options, upperFirst, upperPhase: phase + 1.14 }))
            })
            test(`explicit conical seam preserves slant ranges with reversed edge first ${upperFirst}, ${placement}`, async () => {
                await compareGeneratedSurface(buildExplicitConicalSeamFixture({ ...options, reversedFirst: upperFirst, upperPhase: 0 }))
            })
        }
        const pcurveDirection = faceSameSense ? 1 : -1
        test(`singular torus trims preserve collapsed nodes, pcurve direction ${pcurveDirection}, rotated ${rotated}`, async () => {
            await compareGeneratedSurface(buildDegeneratePeriodicSurfaceFixture({ type: 'torus', rotated, latitude: 0.32, pcurveDirection }))
        })
        const radius = faceSameSense ? 2.3 : 1.73
        test(`conical retracing spur preserves collapsed nodes, radius ${radius}, rotated ${rotated}`, async () => {
            await compareGeneratedSurface(buildDegeneratePeriodicSurfaceFixture({ type: 'cone', rotated, radius }))
        })
        for (const angle of [0, 0.32]) {
            test(`composite curves on a bounded strip with inner wire ${angle === 0}, angle ${angle}, ${placement}`, async () => {
                await compareGeneratedSurface(buildCurveBoundedAnalyticFixture({
                    angle, phase, reverse: !faceSameSense, permutation: rotated ? [1, 2, 0] : [0, 1, 2],
                    holes: angle === 0 ? [{ u0: 0.61, u1: 1.15, v0: 0.83, v1: 2.71 }] : []
                }))
            })
        }
        for (const [name, rails] of [
            ['separate shifted circles', { secondRailPhase: 0.83 }],
            ['tilted ellipse', { secondRailTilt: 0.19 }],
            ['upper rational spline', { secondRailSpline: true, secondRailSplineKnotOrigin: -1.73 }],
            ['cone continuation', { coneContinuation: true }],
            ['apex predecessor', { apexPredecessor: true }],
            ['two offset windows', { holes: [
                { startAngle: 0.8, endAngle: 1.2, splineRails: true },
                { startAngle: 2.4, endAngle: 3.6, lower: 0.9, upper: 3.2 }
            ] }]
        ]) {
            test(`cylinder with ${name} retains projected wire topology and edge ownership, ${placement}`, async () => {
                await compareGeneratedSurface(buildSeparateCircularCylinderFixture({ ...rails, rotated, faceSameSense, firstAngle: 0.3 }))
            })
        }
        test(`revolved circular profile retains meridian and parallel orientation, ${placement}`, async () => {
            await compareGeneratedSurface(buildCircularRevolutionTrimFixture({ ...options, boundSameSense: faceSameSense }))
        })
    }
}

for (const rotated of [false, true]) {
    for (const tiny of [0.000003, 0.00003]) {
        test(`shared cylinder and degenerate cone retain small edge length ${tiny}, rotated ${rotated}`, async () => {
            await compareGeneratedSurface(buildDegenerateSharedConeFixture({ rotated, tiny }))
        })
    }
}
for (const sameSense of [false, true]) {
    for (const seam of [0.13, 2.34, 4.2]) {
        const orientation = `sense ${sameSense}, seam ${seam}`
        test(`notched toroidal strip preserves circular wire order, ${orientation}`, async () => {
            await compareGeneratedSurface(buildPeriodicNotchedTorusFixture({ sameSense, seam, lowerFirst: sameSense }))
        })
        test(`toroidal latitude band separates upper and lower seams, ${orientation}`, async () => {
            await compareGeneratedSurface(buildPeriodicLatitudeBandFixture({ sameSense, seam, lowerSeam: seam - 0.28 }))
        })
        test(`toroidal patch preserves triangle order across periodic coordinates, ${orientation}`, async () => {
            await compareGeneratedSurface(buildToroidalRectangleFixture({ sameSense, u0: seam, u1: seam + 1.41, phase: seam - 0.41 }))
        })
        test(`split torus meridians align shared frontier polygons, ${orientation}`, async () => {
            await compareGeneratedSurface(buildSplitMeridianTorusFixture({
                reversed: !sameSense, firstMeridianPhase: seam, splitWireFirst: sameSense
            }))
        })
        test(`spline-bounded spherical cap retains winding at the pole, ${orientation}`, async () => {
            await compareGeneratedSurface(buildClosedSphericalSplineFixture({ sameSense, phase: seam, latitude: 0.42 }))
        })
        test(`closed spherical circle retains split latitude normals, ${orientation}`, async () => {
            await compareGeneratedSurface(buildClosedSphericalCircleFixture({ sameSense, phase: seam, latitude: -0.36 }))
        })
    }
    for (const splitArc of [false, true]) {
        for (const splineArcs of [false, true]) {
            test(`spherical trims retain oblique projections, split ${splitArc}, splines ${splineArcs}, same sense ${sameSense}`, async () => {
                await compareGeneratedSurface(buildCircularSphericalTrimFixture({ sameSense, splitArc, splineArcs, firstAngle: 0.21 }))
            })
        }
    }
    test(`spherical mixed-curve wire, reversed circle ${sameSense}`, async () => {
        await compareGeneratedSurface(buildMixedSphericalTrimStep(sameSense, { radius: 3.13 }))
    })
}

for (const latitude of [-1.23, -0.84, 0.93]) {
    for (const wireRotation of [0, 1, 2]) {
        test(`polar spherical frontier at latitude ${latitude} retains winding after wire shift ${wireRotation}`, async () => {
            await compareGeneratedSurface(buildPolarSphericalTrimFixture({ latitude, wireRotation }))
        })
    }
}
