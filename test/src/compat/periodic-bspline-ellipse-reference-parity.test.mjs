import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { assertSharedRail, compareShellFaces, shellImportCases } from '../helpers/periodic-shell-comparisons.mjs'

/**
 * Compresses a rational circular band along its local Y axis. The affine map preserves the
 * weights and the two boundary isos, which the planar caps describe as analytic ellipses.
 * @param {number} ratio Minor radius divided by major radius.
 * @param {boolean} uvSwapped Whether the periodic parameter is U.
 * @param {number} scale Uniform size of the original band in millimetres.
 * @returns {Uint8Array} Generated STEP shell with two shared ellipse edges.
 */
function ellipticalBand(ratio, uvSwapped, scale) {
    const bytes = buildPeriodicBsplineCircleBandFixture({ planarCaps: true, uvSwapped, scale })
    const source = new TextDecoder().decode(bytes)
    const center = Number(source.match(/#2=CARTESIAN_POINT\('',\([^,]+,([^,]+),/)[1])
    const stretched = source
        .replace(/CARTESIAN_POINT\('',\(([^,]+),([^,]+),([^)]+)\)\)/g, (_, x, y, z) => {
            const ordinate = center + ratio * (Number(y) - center)
            return `CARTESIAN_POINT('',(${x},${ordinate},${z}))`
        })
        .replace(/CIRCLE\('',(#\d+),([^)]+)\)/g, (_, axis, radius) => `ELLIPSE('',${axis},${radius},${Number(radius) * ratio})`)
    assert.equal(stretched.match(/=ELLIPSE\(/g)?.length, 2)
    return new TextEncoder().encode(stretched)
}

for (const { ratio, uvSwapped, scale } of [
    { ratio: 0.7, uvSwapped: false, scale: 1 },
    { ratio: 0.54, uvSwapped: true, scale: 1.2 }
]) {
    test(`periodic B-spline boundary isos share both ellipse polygons with their caps at axis ratio ${ratio}`, async () => {
        const model = ellipticalBand(ratio, uvSwapped, scale)
        for (const variant of shellImportCases(model)) {
            const [side, ...caps] = await compareShellFaces(variant, 3)
            for (const cap of caps) {
                assertSharedRail(side, cap)
            }
        }
    })
}
