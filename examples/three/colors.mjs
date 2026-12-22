// SPDX-FileCopyrightText: 2026 André Fiedler
// SPDX-License-Identifier: GPL-3.0-or-later

import { Viewer } from './viewer.mjs'

const colors = document.querySelector('#colors')
const wire = document.querySelector('#wire')
const detail = document.querySelector('#detail')

new Viewer((viewer) => {
    // The viewer already assigned each face override to a group of triangle indices.
    const palette = new Map()
    for (const mesh of viewer.parts) {
        for (const material of mesh.material) {
            // set() changes the existing Color object. Clone it so we can restore the original later.
            palette.set(material, material.color.clone())
        }
    }

    /**
     * Restore the original linear RGB triples or use a neutral finish to inspect the shape.
     * @returns {void}
     */
    function update() {
        for (const [material, original] of palette) {
            material.color.set(colors.checked ? original : 0xb9c7d9)
            // Wireframe draws the edges of the triangles, including diagonals inside a single CAD face.
            material.wireframe = wire.checked
        }
        viewer.render()
    }

    // Separate parts can have their own materials with the same visible color. Count each hex value once.
    const count = new Set([...palette.values()].map((color) => color.getHex())).size
    detail.textContent = `${count} material ${count === 1 ? 'color' : 'colors'}`
    colors.disabled = false
    wire.disabled = false
    colors.onchange = update
    wire.onchange = update
    update()
})
