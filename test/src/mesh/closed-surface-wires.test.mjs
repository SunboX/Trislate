import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { RevolvedPatch } from '../helpers/revolved-patch.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

/**
 * Selects a mesh fineness that keeps all measures within one percent.
 * @param {number} [linearDeflection=0.02] Largest distance from the surface in millimetres.
 * @returns {object} Import settings.
 */
function fine(linearDeflection = 0.02) {
    return { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection: 0.2 }
}

/**
 * Imports a generated face and compares it with its measures.
 * @param {{bytes: Uint8Array, area: number, border: number}} face STEP file with one face and its expected size.
 * @param {string} name Name of the case.
 * @param {object} [parameters=fine()] Import settings.
 * @returns {Promise<number>} Number of triangles.
 */
async function assertFace({ bytes, area, border }, name, parameters = fine()) {
    const result = await ReadStepFile(bytes, parameters)
    assert.equal(result.success, true, name)
    const mesh = MeshMeasures.ofResult(result)
    const message = `${name}: ${JSON.stringify({ expected: { area, border }, mesh })}`
    assert.ok(Math.abs(mesh.area - area) < 0.01 * area, message)
    assert.ok(Math.abs(mesh.border - border) < 0.005 * border, message)
    assert.equal(mesh.folded, 0, message)
    return result.meshes.reduce((sum, { index }) => sum + index.array.length / 3, 0)
}

for (const [support, isWhole] of WireCombinations.listPerforated()) {
    test(`staggered holes leave no straight way between the borders: ${support}, ${isWhole ? 'whole surface' : 'band'}`, async () => {
        for (const sides of [1, 4]) {
            await assertFace(WireCombinations.perforate(support, isWhole, { count: 13, sides }), `Holes with ${sides} edges`)
        }
    })
}

test('the triangles beside a seam do not cross it on the flat side of a ring', async () => {
    // The outline of the unrolled ring runs along its flat sides, where all normals are the same.
    for (const [support, count] of [
        ['torus', 8],
        ['revolved circle', 13],
        ['spline torus', 8]
    ]) {
        const face = WireCombinations.perforate(support, true, { count })
        for (const deflection of [0.05, 0.03, 0.017, 0.011, 0.008]) {
            const tolerance = { ...fine(deflection), angularDeflection: deflection > 0.02 ? 0.35 : 0.2 }
            await assertFace(face, `${support} with the deflection ${deflection}`, tolerance)
        }
    }
})

test('holes that are spread evenly over a closed surface are not filled instead of it', async () => {
    // All integrals over the holes vanish, so that they do not tell the holes from the rest of the surface.
    for (const [support, holes] of [
        ['spline torus', { count: 21, sides: 2 }],
        ['torus', { count: 21, sides: 2 }]
    ]) {
        const face = WireCombinations.perforate(support, true, holes)
        await assertFace(face, support)
        await assertFace(face, `${support} with the default settings`, null)
    }
})

test('a coarse mesh follows a hole instead of leaving out whole triangles', async () => {
    for (const support of ['revolved line', 'cone', 'revolved spline', 'spline cone']) {
        for (const linearDeflection of [0.3, 0.1]) {
            const { bytes, border } = WireCombinations.build(support, 'band with a seam and a hole')
            const result = await ReadStepFile(bytes, { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection: 0.5 })
            const mesh = MeshMeasures.ofResult(result)
            assert.ok(
                Math.abs(mesh.border - border) < 0.02 * border,
                `${support}, ${linearDeflection}: ${mesh.border} instead of ${border}`
            )
        }
    }
})

for (const support of WireCombinations.listClosed()) {
    test(`a slot can wind around a closed surface several times: ${support}`, async () => {
        await assertFace(WireCombinations.wind(support), 'Face beside the slot')
        await assertFace(WireCombinations.wind(support, { turns: 2.3 }), 'Face beside a longer slot')
        await assertFace(WireCombinations.wind(support, { isInside: true }), 'Strip')
    })
}

test('a single wire on a circle around its diameter bounds the part inside', async () => {
    // A face that covers the rest of the ball would have a seam. Without it, the wire tells which side of the surface the face shows.
    for (const turns of [0.3, 1.4, 2.3]) {
        const strip = WireCombinations.wind('revolved diameter circle', { turns, isInside: true })
        const { bytes } = WireCombinations.wind('revolved diameter circle', { turns })
        const [front, back] = await Promise.all(
            [strip.bytes, bytes].map(async (file) => {
                await assertFace({ ...strip, bytes: file }, `Strip with ${turns} turns`)
                return MeshMeasures.ofResult(await ReadStepFile(file, fine())).vector
            })
        )
        assert.ok(Math.hypot(...front.map((value, axis) => value + back[axis])) < 0.01 * strip.area, `${front} and ${back}`)
    }
})

for (const [support, name] of WireCombinations.list().filter(([, wires]) => wires.startsWith('band with a seam'))) {
    test(`a wire with a seam encloses its face even if the file states the wrong direction: ${support}, ${name}`, async () => {
        for (const start of [0.4, -0.6]) {
            await assertFace(WireCombinations.build(support, name, { start, isMisdirected: true }), `Start at ${start}`)
        }
    })
}

test('a slot around a closed surface can have many turns', async () => {
    for (const support of ['sphere', 'torus']) {
        // The strip between two turns is much longer than wide. Its triangles must not reach over several turns.
        const triangles = await assertFace(WireCombinations.wind(support, { turns: 60 }), support, fine(0.005))
        assert.ok(triangles < 50_000, `${support}: ${triangles} triangles`)
    }
})

test('a spline around a sphere bounds the part on its material side', async () => {
    const [sphere, latitude] = [3, -0.7]
    const [radius, height] = [sphere * Math.cos(latitude), sphere * Math.sin(latitude)]
    const border = 2 * Math.PI * radius
    /** @type {Record<string, (file: GeneratedStepFaces) => string>} */
    const surfaces = {
        sphere: (file) => file.add(`SPHERICAL_SURFACE('',${file.placement()},${sphere}.)`),
        // A full circle passes every place of the sphere twice and shows its other side at the second time.
        'full circle around its diameter': (file) => RevolvedPatch.circular(file, 0, sphere).revolution()
    }
    for (const [name, writeSurface] of Object.entries(surfaces)) {
        for (const isUpper of [true, false]) {
            const area = 2 * Math.PI * sphere * (sphere + (isUpper ? -height : height))
            for (const start of [-2, 0.4]) {
                for (const sameSense of [true, false]) {
                    const file = new GeneratedStepFaces()
                    const vertex = [radius * Math.cos(start), radius * Math.sin(start), height]
                    const ring = [file.edge(file.overlappingCircle([0, 0, height], radius, start), vertex, vertex)]
                    file.face(writeSurface(file), [isUpper === sameSense ? ring : GeneratedStepFaces.reverse(ring)], { sameSense })
                    const face = { bytes: file.bytes(), area, border }
                    const message = JSON.stringify({ name, isUpper, start, sameSense })
                    await assertFace(face, message)
                    await assertFace(face, `${message} with the default settings`, null)
                }
            }
        }
    }
})

test('a closed surface with one hole is as fine as its whole size asks for', async () => {
    for (const support of WireCombinations.listClosed()) {
        for (const start of [0.4, -0.6]) {
            /**
             * Counts the triangles of the surface with the default settings, whose fineness follows from the size of the face.
             * @param {string} name Name of the wires.
             * @returns {Promise<number>} Number of triangles.
             */
            const count = async (name) => assertFace(WireCombinations.build(support, name, { start }), `${support}, ${name}`, null)
            const [one, two] = [await count('surface with a hole'), await count('surface with two holes')]
            assert.ok(one < 2 * two, `${support}: ${one} and ${two} triangles`)
        }
    }
})

test('edges beside a closed spline surface leave most of the surface visible', async () => {
    const file = new GeneratedStepFaces()
    const [width, depth] = [2.6, 1.8]
    /**
     * Returns a pole of the surface. The poles lie on a hill over a rectangle.
     * @param {number} u Column of the pole from 0 to 2.
     * @param {number} v Row of the pole from 0 to 2.
     * @returns {number[]} XYZ position in millimetres.
     */
    const pole = (u, v) => [(u * width) / 2, (v * depth) / 2, 0.21 * (u * (2 - u) + v * (2 - v))]
    const rows = [0, 1, 2].map((u) => `(${[0, 1, 2].map((v) => file.point(pole(u, v))).join()})`)
    const knots = '(2,1,2),(2,1,2),(0.,1.,2.),(0.,1.,2.)'
    // The poles repeat, so that the surface closes in both directions. The outline of the rectangle does not lie on it.
    const surface = file.add(`B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${rows.join()}),.UNSPECIFIED.,.F.,.F.,.F.,${knots},.UNSPECIFIED.)`)
    const corners = [
        [0, 0, 0],
        [width, 0, 0],
        [width, depth, 0],
        [0, depth, 0]
    ]
    file.face(surface, [corners.map((corner, index) => file.line(corner, corners[(index + 1) % corners.length]))])
    const { area } = MeshMeasures.ofResult(await ReadStepFile(file.bytes(), fine()))
    // The hill covers the rectangle twice.
    assert.ok(area > width * depth, `${area}`)
    assert.ok(area < 3 * width * depth, `${area}`)
})
