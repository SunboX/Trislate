import { CylinderClassifierFace } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/constrained-cylinder-classifier-face.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('cylinder range steps compare converted radius and minimum size with working-unit precision', async () => {
    const referenceBuild = await require(referenceModulePath)({ print() {}, printErr() {} })
    const boundary = [[0, 0], [Math.PI, 0], [Math.PI, 1], [0, 1]]
    for (const scale of [0.001, 0.01, 1, 25.4]) {
        for (const [radius, minLength] of [[2e-5, 8e-6], [4e-5, 8e-8], [8e-6, 2e-5]]) {
            const surface = {
                type: 'cylinder', radius: radius / scale, origin: [0, 0, 0],
                xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1]
            }
            const settings = {
                lengthUnitScale: scale, linearDeflection: radius / scale,
                angularDeflection: 0.125, minimumCurveLength: minLength / scale
            }
            const reference = referenceBuild.TraceCircularCurveTessellation({
                radius: surface.radius * scale, first: 0, last: 1, linearDeflection: 2 * settings.linearDeflection * scale,
                angularDeflection: 2 * settings.angularDeflection, minimumLength: settings.minimumCurveLength * scale
            })
            assert.equal(reference.success, true)
            assert.equal(CylinderClassifierFace.buildCylinderRangeScale(boundary, surface, settings).angularStep, reference.angularStep)
        }
    }
})

/** Applies the documented 20-slab average over independently evaluated reference surface points. */
function averageReferenceAxisLength(points, transform) {
    let previous = points.slice(0, 3).map((point) => AffineTransform.point(point, transform))
    let accumulated = 0
    for (let slab = 0; slab < 20; slab += 1) {
        const current = points.slice(3 + slab * 3, 6 + slab * 3).map((point) => AffineTransform.point(point, transform))
        const distances = previous.map((point, index) => {
            const dx = point[0] - current[index][0]
            const dy = point[1] - current[index][1]
            const dz = point[2] - current[index][2]
            return Math.sqrt(dx * dx + dy * dy + dz * dz)
        })
        accumulated += distances[0] + distances[1] + distances[2]
        previous = current
    }
    return accumulated / 3
}

test('cylinder range lengths use reference surface evaluation for varied units and placements', async () => {
    const referenceBuild = await require(referenceModulePath)({ print() {}, printErr() {} })
    const transform = [
        [2 / 3, -2 / 3, 1 / 3, 137.25],
        [2 / 3, 1 / 3, -2 / 3, -81.125],
        [1 / 3, 2 / 3, 2 / 3, 459.875],
        [0, 0, 0, 1]
    ]
    const surface = {
        type: 'cylinder',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius: 1
    }
    let state = 1825
    /** Produces reproducible synthetic parameter ranges without fixture-specific geometry. */
    const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32)
    for (let index = 0; index < 192; index += 1) {
        if (index === 96) {
            Object.assign(surface, { origin: [-4.75, 19.375, 0.625], xAxis: [0, -1, 0], yAxis: [-1, 0, 0], zAxis: [0, 0, -1] })
        }
        const scale = [1, 25.4, 1000][index % 3]
        surface.radius = [0.7, 4, 9.5][Math.floor(index / 3) % 3]
        const firstU = random() * 12 - 6
        const lastU = firstU + 0.1 + random() * 1.5
        const firstV = random() * 2 - 0.5
        const lastV = firstV + 0.1 + random() * 2
        const boundary = [[firstU, firstV], [lastU, lastV]]
        const settings = {
            lengthUnitScale: scale,
            linearDeflection: 0.02,
            angularDeflection: 0.5,
            minimumCurveLength: 1e-7,
            workingSurfaceTransform: transform
        }
        const actual = CylinderClassifierFace.buildCylinderRangeScale(boundary, surface, settings)
        const parameters = [firstU, 0.5 * (firstU + lastU), lastU]
        const firstWorkingV = firstV * scale
        const lastWorkingV = lastV * scale
        const step = 0.05 * (lastWorkingV - firstWorkingV)
        const evaluationUvs = parameters.map((u) => [u, firstWorkingV])
        for (let slab = 0, v = firstWorkingV + step; slab < 20; slab += 1, v += step) {
            for (const u of parameters) evaluationUvs.push([u, v])
        }
        // The diagnostic samples positions on the cylinder. The range calculation
        // uses these samples to estimate the surface length along V.
        const reference = referenceBuild.TraceAnalyticSurfaceParameters({
            surface: {
                type: 'cylinder',
                origin: surface.origin.map((value) => value * scale),
                xAxis: surface.xAxis,
                zAxis: surface.zAxis,
                radius: surface.radius * scale
            },
            points: [[surface.radius * scale, 0, 0]],
            evaluationUvs
        })
        assert.equal(reference.success, true)
        assert.equal(actual.gridLengthV, averageReferenceAxisLength(reference.evaluations, transform), `synthetic case ${index}`)
    }
})
