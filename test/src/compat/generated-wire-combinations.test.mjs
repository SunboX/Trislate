import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'

const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
const relative = { linearUnit: 'inch', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0015, angularDeflection: 0.35 }

/** Both directions of a face, whose wires start at a regular place or run across the start of the surface parameters. */
const orientations = [0.4, -0.6].flatMap((start) => [true, false].map((sameSense) => ({ start, sameSense })))

const splineSurface = [
    'patch',
    'patch with a hole',
    'wide patch',
    'wide patch with a hole',
    'band',
    'band with a seam',
    'band with a seam and a hole',
    'band with a seam and two holes'
]

/** Combinations whose complete mesh equals that of the reference. The others have the same shape with other inner triangles. */
const exact = {
    cylinder: [...splineSurface, 'patch after its hole', 'band with a hole', 'band after its hole'],
    cone: ['patch', 'wide patch', 'band', 'band with a hole', 'band after its hole', 'band with a seam'],
    sphere: ['patch', 'wide patch', 'cap', 'surface with a hole'],
    torus: [
        'patch',
        'patch with a hole',
        'patch after its hole',
        'wide patch',
        'wide patch with a hole',
        'band',
        'surface with a hole',
        'surface with two holes'
    ],
    'revolved line': ['patch', 'wide patch'],
    'revolved circle': ['patch', 'wide patch'],
    'extruded circle': ['patch', 'wide patch', 'band', 'band with a seam'],
    'spline cylinder': splineSurface,
    'spline cone': splineSurface,
    'spline sphere': splineSurface,
    'spline torus': ['patch', 'patch with a hole', 'wide patch', 'wide patch with a hole']
}

for (const [support, name] of WireCombinations.list()) {
    test(`a face covers exactly the area between its wires: ${support}, ${name}`, async () => {
        for (const orientation of orientations) {
            const { bytes, area, vector, border } = WireCombinations.build(support, name, orientation)
            const result = await ReadStepFile(bytes, fine)
            assert.equal(result.success, true)
            const mesh = MeshMeasures.ofResult(result)
            const message = JSON.stringify({ orientation, expected: { area, vector, border }, mesh })
            assert.ok(Math.abs(mesh.area - area) < 0.01 * area, message)
            assert.ok(Math.hypot(...vector.map((value, axis) => value - mesh.vector[axis])) < 0.01 * area, message)
            assert.ok(Math.abs(mesh.border - border) < 0.005 * border, message)
            assert.equal(mesh.folded, 0, message)
        }
    })
}

for (const [support, names] of Object.entries(exact)) {
    for (const name of names) {
        test(`a face has the triangles of the reference: ${support}, ${name}`, async () => {
            for (const orientation of orientations) {
                const { bytes } = WireCombinations.build(support, name, orientation)
                await compareGeneratedSurface(bytes)
                await compareGeneratedSurface(bytes, relative)
            }
        })
    }
}
