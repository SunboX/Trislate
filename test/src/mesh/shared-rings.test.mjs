import test from 'node:test'
import { SharedRings } from '../helpers/shared-rings.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

for (const [turn, support] of WireCombinations.listClosed().entries()) {
    test(`a face has the same points as another face in its hole: ${support}`, async () => {
        for (const isWhole of [false, true]) {
            // The first holes lie on the seam of every surface.
            for (const [index, hole] of [{ angle: 0.05 }, { angle: 0.13, sides: 1 }, { angle: 0.13, sides: 3 }, { angle: 1.4 }].entries()) {
                const sameSense = (turn + index) % 2 === 0
                const faces = SharedRings.fill(support, { ...hole, isWhole }, { sameSense })
                await SharedRings.assertFaces(faces, JSON.stringify({ ...hole, isWhole, sameSense }))
            }
        }
    })
}
