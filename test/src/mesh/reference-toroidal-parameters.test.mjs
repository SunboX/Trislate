import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

for (const descriptor of [
    { origin: [3, -4, 2], xAxis: [1, 0, 0], zAxis: [0, 0, 1], majorRadius: 4, minorRadius: 1 },
    { origin: [-2, 5, 3], xAxis: [2, -1, 1], zAxis: [3, 4, 5], majorRadius: 2.3, minorRadius: 0.7 },
    { origin: [7, -3, -5], xAxis: [1, 3, -2], zAxis: [-2, 1, 3], majorRadius: 0.4, minorRadius: 1.3 }
]) {
    test(`torus projection preserves analytic surface arithmetic for radii ${descriptor.majorRadius}/${descriptor.minorRadius}`, async () => {
        const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
        const points = Array.from({ length: 80 }, (_, index) => descriptor.origin.map((coordinate, axis) =>
            coordinate + (((index + 1) * [37, 17, 29][axis]) % 89 - 44) * [0.071, 0.053, 0.031][axis]
        ))
        const result = reference.TraceAnalyticSurfaceParameters({ surface: { type: 'torus', ...descriptor }, points })
        assert.equal(result.success, true)
        for (let index = 0; index < points.length; index += 1) {
            assert.deepEqual(AnalyticGeometry.projectToSurface(result.surface, points[index]), result.samples[index].rawUv, `Point ${index}`)
        }
    })
}

for (const [origin, cyclic] of [
    [[0, 0, 0], false],
    [[2, -4, 1], false],
    [[-8.3, 2.7, -1.4], false],
    [[2, -4, 1], true]
]) {
    test(`torus inverse angles retain reference branch arithmetic around quadrants at ${JSON.stringify(origin)}${cyclic ? ' with cyclic axes' : ''}`, async () => {
        const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
        const descriptor = {
            type: 'torus', origin, xAxis: cyclic ? [0, 1, 0] : [1, 0, 0], zAxis: cyclic ? [1, 0, 0] : [0, 0, 1],
            majorRadius: 2.3, minorRadius: 0.7
        }
        const points = []
        for (const u of [0, 0.37, Math.PI / 2, Math.PI, Math.PI * 2 - 1e-14]) {
            for (const v of [-Math.PI, -Math.PI / 2, -Math.PI / 4, -1e-14, 0, 1e-14, Math.PI / 4, Math.PI / 2, Math.PI]) {
                const radial = descriptor.majorRadius + descriptor.minorRadius * Math.cos(v)
                const localPoint = [radial * Math.cos(u), radial * Math.sin(u), descriptor.minorRadius * Math.sin(v)]
                points.push(origin.map((coordinate, axis) => coordinate + localPoint[cyclic ? [2, 0, 1][axis] : axis]))
            }
        }
        const result = reference.TraceAnalyticSurfaceParameters({ surface: descriptor, points })
        assert.equal(result.success, true)
        for (const [index, point] of points.entries()) {
            assert.deepEqual(AnalyticGeometry.projectToSurface(result.surface, point), result.samples[index].rawUv, `Quadrant sample ${index}`)
        }
    })
}
