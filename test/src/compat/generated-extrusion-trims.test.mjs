import test from 'node:test'
import assert from 'node:assert/strict'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'

for (const degree of [2, 3]) {
    for (const rational of [false, true]) {
        for (const faceSense of [false, true]) {
            for (const returnSegments of [0, 1, 3]) {
                const details = `degree ${degree}, rational ${rational}, face sense ${faceSense}, return segments ${returnSegments}`
                test(`extrusion pcurves retain independent rail parameters and projected extrema, ${details}`, async () => {
                    const { bytes } = buildBsplineExtrusionWireFixture({
                        degree, rational, faceSense, reverseLoop: !faceSense, boundSense: faceSense,
                        cap: returnSegments ? { returnSegments } : null,
                        perturb: returnSegments ? 0 : 1e-8
                    })
                    const { actual } = await compareGeneratedSurface(bytes)
                    assert.equal(actual.meshes.flatMap((mesh) => mesh.brep_faces).length, returnSegments ? 2 : 1)
                })
            }
        }
    }
}

/**
 * Evaluates the source profiles in their original units independently of the STEP reader.
 * @param {string} basis Curve family used by the finite extrusion generator.
 * @param {number} t Curve parameter in the closed interval [0,1].
 * @returns {number[]} Point on the lower rail.
 */
function lowerRail(basis, t) {
    if (basis === 'circle' || basis === 'ellipse') {
        return [Math.cos(t), Math.sin(t) * (basis === 'circle' ? 1 : 0.6), 0]
    }
    if (basis === 'line') {
        return [t, 0, 0]
    }
    const u = 1 - t
    if (basis === 'bspline') {
        return [0.75 * u * u * t + 2.25 * u * t * t + t ** 3, 0.9 * u * u * t - 0.6 * u * t * t, 0]
    }
    // A double middle knot splits this quadratic into two rational Bézier segments.
    const s = t < 0.5 ? 2 * t : 2 * t - 1
    const poles = [[0, 0, 0, 1], [0.25, 0.3, 0, 1.3], [0.75, -0.2, 0, 0.75], [1, 0, 0, 1.25], [1.2, -0.2, 0.1, 1]]
    const segment = t < 0.5 ? poles.slice(0, 3) : poles.slice(2)
    const weights = [(1 - s) ** 2, 2 * s * (1 - s), s ** 2].map((w, index) => w * segment[index][3])
    const sum = weights.reduce((total, w) => total + w, 0)
    return [0, 1, 2].map((axis) => weights.reduce((value, w, index) => value + w * segment[index][axis], 0) / sum)
}

for (const inches of [false, true]) {
    for (const basis of ['circle', 'ellipse', 'line', 'bspline', 'rational-bspline']) {
        const sourceUnit = inches ? 'inch' : 'millimeter'
        test(`finite ${basis} extrusion retains trim and deflection parameters in ${sourceUnit}`, async () => {
            await compareGeneratedSurface(buildFiniteExtrusionFixture(inches, basis), { linearUnit: sourceUnit })
        })
        const linearUnit = inches ? 'millimeter' : 'inch'
        test(`finite ${basis} extrusion preserves the physical surface from ${sourceUnit} to ${linearUnit}`, async () => {
            const actual = await ReadStepFile(buildFiniteExtrusionFixture(inches, basis), { linearUnit })
            assert.equal(actual.success, true)
            assert.equal(actual.meshes.length, 1)
            const [mesh] = actual.meshes
            assert.equal(mesh.brep_faces.length, 1)
            const [face] = mesh.brep_faces
            assert.equal(face.first, 0)
            assert.equal(face.last + 1, mesh.index.array.length / 3)
            assert.ok(face.last >= 1)
            const coordinates = mesh.attributes.position.array
            const scale = inches ? 25.4 : 1 / 25.4
            const increasing = lowerRail(basis, 1)[0] > lowerRail(basis, 0)[0]
            const corners = new Set()
            for (let offset = 0; offset < coordinates.length; offset += 3) {
                const [x, y, z] = coordinates.slice(offset, offset + 3).map((value) => value / scale)
                // Each profile is monotone in X. Invert it to check every generated point against the swept profile.
                let lo = 0
                let hi = 1
                for (let i = 0; i < 55; i++) {
                    const mid = (lo + hi) / 2
                    if ((lowerRail(basis, mid)[0] < x) === increasing) {
                        lo = mid
                    } else {
                        hi = mid
                    }
                }
                const [px, py, pz] = lowerRail(basis, lo)
                assert.ok(Math.hypot(x - px, y - py) < 1e-7)
                const height = z - pz
                assert.ok(height >= -1e-7 && height <= 0.6 + 1e-7)
                if ((lo < 1e-7 || lo > 1 - 1e-7) && (height < 1e-7 || height > 0.6 - 1e-7)) {
                    corners.add(`${Math.round(lo)},${Math.round(height / 0.6)}`)
                }
            }
            assert.equal(corners.size, 4)
        })
    }
}

for (const circle of [false, true]) {
    for (const curvedTrim of [false, true]) {
        for (const closedCompanion of [false, true]) {
            for (const height of [0.09, 2.81]) {
                const geometry = `circle ${circle}, curved trim ${curvedTrim}, closed companion ${closedCompanion}, height ${height}`
                test(`notched periodic extrusion keeps seam and interior samples, ${geometry}`, async () => {
                    const bytes = buildPeriodicNotchedExtrusionFixture({
                        circle, curvedTrim, closedCompanion, height, faceSameSense: !closedCompanion,
                        axis: circle ? [1, 0, 0] : [0, 0, 1], seam: 0.43
                    })
                    await compareGeneratedSurface(bytes)
                })
            }
        }
    }
}
