import assert from 'node:assert/strict'
import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Rewrites oriented face uses as ordinary face surfaces for comparison with the baseline reader.
 * Reversing a face reverses its normal and every bound, while its curves and underlying surface stay shared.
 * The explicit occurrences retain their original IDs, so reference topology traces can still identify them.
 * @param {Uint8Array} bytes Source STEP bytes.
 * @returns {Uint8Array} Geometrically equivalent input for the reference oracle.
 */
export function materializeFaceOccurrences(bytes) {
    const source = new TextDecoder().decode(bytes)
    if (!source.includes('ORIENTED_FACE(')) return bytes
    const { entities } = parseStep(source)
    let nextId = 1
    for (const id of entities.keys()) nextId = Math.max(nextId, id + 1)
    const extraBounds = []
    const explicit = source.replace(/^#(\d+)=ORIENTED_FACE\([^;]*\);/gm, (_record, id) => {
        let face = entities.get(Number(id))
        const chain = new Set()
        let reversed = false
        while (face.name === 'ORIENTED_FACE') {
            assert.ok(!chain.has(face.id), 'Reference equivalence fixtures require an acyclic face use')
            chain.add(face.id)
            reversed = reversed !== (face.args[3] === '.F.')
            face = entities.get(face.args[2].id)
        }
        assert.ok(['ADVANCED_FACE', 'FACE_SURFACE'].includes(face.name))
        const boundRefs = face.args[1].map(({ id: boundId }) => {
            if (!reversed) return `#${boundId}`
            const bound = entities.get(boundId)
            const ref = `#${nextId++}`
            extraBounds.push(`${ref}=${bound.name}('',#${bound.args[1].id},.${bound.args[2] === '.T.' ? 'F' : 'T'}.);`)
            return ref
        })
        const normalForward = (face.args[3] === '.T.') !== reversed
        return `#${id}=${face.name}('',(${boundRefs.join(',')}),#${face.args[2].id},.${normalForward ? 'T' : 'F'}.);`
    })
    return new TextEncoder().encode(explicit.replace(/ENDSEC;\s*END-ISO-10303-21;/, `${extraBounds.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`))
}
