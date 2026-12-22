import test from 'node:test'
import assert from 'node:assert/strict'

import { createImportResultDigest } from '../../../tools/profile-src-import.mjs'

test('import result digest covers the complete serialized payload', () => {
    const result = {
        success: true,
        meshes: [
            {
                attributes: {
                    position: {
                        array: [0, 0, 0, 1, 0, 0, 0, 1, 0]
                    }
                },
                index: {
                    array: [0, 1, 2]
                }
            }
        ],
        root: {
            name: 'synthetic'
        }
    }

    const digest = createImportResultDigest(result)
    assert.equal(digest, createImportResultDigest(structuredClone(result)))

    result.meshes[0].index.array[2] = 1
    assert.notEqual(createImportResultDigest(result), digest)
})
