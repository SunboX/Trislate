import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { assert, test } from './surface-sampler-basic-fixtures.helpers.mjs'

test('buildMeshingSettings matches the baseline average bounding-box ratio deflection', () => {
    const settings = buildMeshingSettings(
        [
            {
                bounds: [
                    {
                        edges: [
                            {
                                start: [0, 0, 0],
                                end: [120, 30, 15]
                            }
                        ]
                    }
                ]
            }
        ],
        {
            linearDeflectionType: 'bounding_box_ratio',
            linearDeflection: 0.001,
            angularDeflection: 0.5
        },
        {
            name: 'millimeter'
        }
    )

    assert.ok(Math.abs(settings.linearDeflection - 0.0550000002) <= 1e-12)
    assert.ok(Math.abs(settings.minimumCurveLength - 0.00550000002) <= 1e-12)
    assert.equal(settings.relativeLinearDeflection, false)
})
