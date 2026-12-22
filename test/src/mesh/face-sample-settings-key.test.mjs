import assert from 'node:assert/strict'
import test from 'node:test'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { FaceMeshBuilder } from '../../../src/mesh/sampler/face-sampling.mjs'

test('repeated face occurrences read live deflection and the linear part of the working B-spline placement', (context) => {
    const location = AffineTransform.identity()
    const settings = { edgePointOverrides: new Map(), angularDeflection: 1, triangulationWorkingLocation: location }
    const face = {
        storedTriangulation: { positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], indices: [0, 1, 2] }
    }
    context.mock.method(AnalyticGeometry, 'describeSurface', () => ({ type: 'bspline_surface' }))
    const sampling = context.mock.method(SurfaceSampler, 'sample')
    let completed = 0
    const mesh = FaceMeshBuilder.build(Array(6).fill(face), {
        meshingSettings: settings,
        positionScale: 1,
        matrix: AffineTransform.identity(),
        progressReporter: {
            /**
             * Changes the shared placement and budget between successive visits to one triangulation.
             * @returns {void}
             */
            completeFace() {
                completed += 1
                if (completed === 1) {
                    location[0][3] = 9
                } else if (completed === 2) {
                    location[0][0] = -1
                } else if (completed === 3) {
                    settings.angularDeflection += Number.EPSILON
                } else if (completed === 4) {
                    settings.angularDeflection = 1
                } else if (completed === 5) {
                    location[0][0] = 1
                }
            }
        }
    })
    assert.deepEqual(mesh.brep_faces.map(({ first, last }) => [first, last]), [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5]])
    assert.deepEqual(sampling.mock.calls.map(({ arguments: [, options] }) => options.angularDeflection), [1, 1, 1 + Number.EPSILON])
})
