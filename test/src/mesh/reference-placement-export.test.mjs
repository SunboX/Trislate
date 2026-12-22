import { PlacementTransform } from '../../../src/brep/placement/placement-transform.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { StepPlacements } from '../../../src/assembly/semantic-builder/placements.mjs'
import { MeshPlacement } from '../../../src/mesh/placement/placement-utils.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { cloneStoredTriangulation } from '../../../src/serialize/triangulation-export.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

const points = [[0.13, 0.27, 0.05], [1.17, 0.51, 0.23], [0.87, 1.43, 0.22], [3, 3, 3]]
const indices = [0, 1, 2]

/** Builds the STEP reader's normalized frame from generic source ratios. */
function frame(input) {
    return StepPlacements.resolveAxisPlacement({
        name: 'AXIS2_PLACEMENT_3D',
        linkedArgs: ['', { linkedArgs: ['', input.origin] }, { linkedArgs: ['', input.zAxis] }, { linkedArgs: ['', input.xAxis] }]
    }, new Map())
}

/** Appends the affine row omitted by reference diagnostic serialization. */
function affine(matrix) {
    return [...matrix.map((row) => row.slice()), [0, 0, 0, 1]]
}

test('reference STEP placement construction retains original frame arithmetic before inversion', async () => {
    const referenceBuild = await referencePromise
    const inputs = [
        { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
        { origin: [3.17, -4.31, 2.59], zAxis: [0, 0, -1], xAxis: [1, -1, 0] },
        { origin: [-7.3, 1.7, 4.9], zAxis: [1, 0, 0], xAxis: [0, 1, 1] }
    ]
    for (const source of inputs) {
        for (const target of inputs) {
            for (const scale of [1, 25.4, 1 / 304.8]) {
                for (const inverted of [false, true]) {
                    const expected = referenceBuild.TraceTriangulationLocation({
                        matrix: AffineTransform.identity(), points, indices,
                        fromFrame: { ...target, origin: target.origin.map((value) => value * scale) },
                        toFrame: { ...source, origin: source.origin.map((value) => value * scale) },
                        invertPlacement: inverted
                    })
                    assert.equal(expected.success, true)
                    const actual = MeshPlacement.buildWorkingMatrix({
                        sourcePlacement: frame(source), targetPlacement: frame(target),
                        compositionDirection: inverted ? 'target_to_source' : 'source_to_target'
                    }, scale)
                    assert.deepEqual(actual.slice(0, 3), expected.matrix)
                }
            }
        }
    }
})

test('reference rigid composition and scalar export preserve every value and zero sign', async () => {
    const referenceBuild = await referencePromise
    const matrices = [
        AffineTransform.identity(),
        [[1, 0, 0, 3.17], [0, 1, 0, -4.31], [0, 0, 1, 2.59], [0, 0, 0, 1]],
        [[0, 1, 0, -7.3], [-1, 0, 0, 1.7], [0, -0, 1, 4.9], [0, 0, 0, 1]]
    ]
    for (const form of [0, 2, 7]) {
        for (const matrix of matrices) {
            for (const reversed of [false, true]) {
                const reference = referenceBuild.TraceTriangulationLocation({ points, indices, matrix, placementForm: form, reversed })
                assert.equal(reference.success, true)
                const stored = {
                    matrix: affine(reference.matrix), form: reference.transformForm,
                    faces: [{ firstNode: 0, positions: reference.points, normals: reference.normals, reversed }]
                }
                const mesh = {
                    attributes: { position: { array: points.flat() }, normal: { array: points.flat() } },
                    index: { array: reversed ? [0, 2, 1] : indices }, brep_faces: [{ first: 0, last: 0 }]
                }
                const actual = cloneStoredTriangulation(mesh, stored, { matrix: AffineTransform.identity(), form: 0 })
                assert.deepEqual(actual.attributes.position.array, reference.exportedPoints.flat())
                assert.deepEqual(actual.attributes.normal.array, reference.exportedNormals.flat())
                for (const parentForm of [0, 2, 7]) {
                    const parent = referenceBuild.TraceTriangulationLocation({
                        points, indices, matrix: matrices[1], placementForm: parentForm
                    })
                    const expected = referenceBuild.TraceTriangulationLocation({
                        points, indices, matrix: stored.matrix, placementForm: form,
                        parentMatrix: affine(parent.matrix), parentForm
                    })
                    const composed = PlacementTransform.multiplyPlacementTransforms(stored, { matrix: affine(parent.matrix), form: parentForm })
                    const referenceReverseOrder = referenceBuild.TraceTriangulationLocation({
                        points, indices, matrix: affine(parent.matrix), placementForm: parentForm,
                        parentMatrix: stored.matrix, parentForm: form
                    })
                    assert.deepEqual(composed.matrix.slice(0, 3), referenceReverseOrder.matrix)
                    assert.equal(composed.form, referenceReverseOrder.transformForm)
                    assert.equal(expected.success, true)
                }
            }
        }
    }
})
