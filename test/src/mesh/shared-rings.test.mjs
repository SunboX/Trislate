import test from 'node:test'
import { SharedRings } from '../helpers/shared-rings.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

for (const [turn, support] of WireCombinations.listSupports().entries()) {
    test(`two bands of one surface have the same points on their ring: ${support}`, async () => {
        const [three, one] = SharedRings.circles
        const rings = [three, one, { ...three, wave: 0 }, { ...three, wave: 0.18 }, { ...one, wave: 0.18 }]
        for (const [index, ring] of rings.entries()) {
            const isUpperFirst = (turn + index) % 2 === 0
            const faces = SharedRings.divide(support, ring, { isUpperFirst, sameSense: isUpperFirst })
            await SharedRings.assertFaces(faces, JSON.stringify({ ...ring, isUpperFirst }))
        }
    })

    test(`a face has the same points as another face in its hole: ${support}`, async () => {
        const parts = WireCombinations.listClosed().includes(support) ? [false, true] : [false]
        for (const isWhole of parts) {
            // The first holes lie on the seam of every surface.
            for (const [index, hole] of [{ angle: 0.05 }, { angle: 0.13, sides: 1 }, { angle: 0.13, sides: 3 }, { angle: 1.4 }].entries()) {
                const sameSense = (turn + index) % 2 === 0
                const faces = SharedRings.fill(support, { ...hole, isWhole }, { sameSense })
                await SharedRings.assertFaces(faces, JSON.stringify({ ...hole, isWhole, sameSense }))
            }
        }
    })
}

for (const [support] of WireCombinations.list().filter(([, wires]) => wires === 'cap')) {
    test(`a cap has the same points as the band around it: ${support}`, async () => {
        for (const [index, ring] of SharedRings.circles.entries()) {
            for (const angle of [null, 0.15, 1.4]) {
                const sameSense = index % 2 === 0
                const faces = SharedRings.cap(support, ring, { angle, sameSense })
                await SharedRings.assertFaces(faces, JSON.stringify({ ...ring, angle, sameSense }))
            }
        }
    })
}
