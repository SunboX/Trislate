// SPDX-FileCopyrightText: 2026 André Fiedler
// SPDX-License-Identifier: GPL-3.0-or-later

import * as THREE from 'three'
import { Viewer } from './viewer.mjs'

const clear = document.querySelector('#clear')
const detail = document.querySelector('#detail')
const ray = new THREE.Raycaster()
// A basic material keeps the highlight bright even on the side facing away from the light.
const highlight = new THREE.MeshBasicMaterial({ color: 0xff5322, side: THREE.DoubleSide })

new Viewer((viewer, model) => {
    const canvas = viewer.canvas
    let selected
    let originalGroups
    let start

    /**
     * Put back the original material groups before picking again.
     * @returns {void}
     */
    function reset() {
        if (selected) {
            selected.geometry.groups = originalGroups
            // mark() appended one temporary material after all the original ones.
            selected.material.pop()
            selected = null
            viewer.render()
        }
        clear.disabled = true
        detail.textContent = 'Select a surface to identify its CAD face.'
    }

    /**
     * Split only the draw groups crossing the selected range. Geometry stays in the original order.
     * @param {THREE.Mesh} mesh Picked part with its own material array.
     * @param {number} first Zero-based index of the first triangle.
     * @param {number} last Inclusive index of the last triangle.
     * @returns {void}
     */
    function mark(mesh, first, last) {
        selected = mesh
        const geometry = mesh.geometry
        originalGroups = geometry.groups.slice()
        geometry.clearGroups()
        // Each triangle uses three indices. Adding one makes "until" the first index after the selected face.
        const from = first * 3
        const until = (last + 1) * 3
        const index = mesh.material.push(highlight) - 1
        // Keep the original material before and after the selection. Only the overlap gets the highlight.
        for (const { start, count, materialIndex } of originalGroups) {
            const end = start + count
            if (start < from) {
                geometry.addGroup(start, Math.min(end, from) - start, materialIndex)
            }
            if (end > from && start < until) {
                const clipped = Math.max(start, from)
                geometry.addGroup(clipped, Math.min(end, until) - clipped, index)
            }
            if (end > until) {
                const clipped = Math.max(start, until)
                geometry.addGroup(clipped, end - clipped, materialIndex)
            }
        }
        clear.disabled = false
        viewer.render()
    }

    clear.onclick = reset
    canvas.onpointerdown = (event) => {
        start = new THREE.Vector2(event.clientX, event.clientY)
    }
    canvas.onclick = (event) => {
        // Ignore pointer motion from orbiting. Canvas bounds and pointer coordinates both use CSS pixels.
        const pointer = new THREE.Vector2(event.clientX, event.clientY)
        if (!start || pointer.distanceTo(start) > 4) {
            return
        }
        const rect = canvas.getBoundingClientRect()
        // Three.js expects both axes in [-1, 1], with the center at zero and positive Y pointing up.
        pointer.x = (2 * (pointer.x - rect.left)) / rect.width - 1
        pointer.y = 1 - (2 * (pointer.y - rect.top)) / rect.height
        // Cast a ray from the camera through the click. Three.js lists intersections nearest first.
        ray.setFromCamera(pointer, viewer.camera)
        const [hit] = ray.intersectObjects(viewer.parts, false)
        reset()
        if (!hit) {
            return
        }

        const index = viewer.parts.indexOf(hit.object)
        const mesh = model.meshes[index]
        // Three.js calls each triangle a face. A single CAD face can contain many consecutive triangles.
        const triangle = hit.faceIndex
        const faceIndex = mesh.brep_faces.findIndex(({ first, last }) => first <= triangle && triangle <= last)
        const face = mesh.brep_faces[faceIndex]
        // A VRML polygon mesh does not have CAD face records. Select its triangle instead.
        mark(hit.object, face?.first ?? triangle, face?.last ?? triangle)
        const label = face ? `Face ${faceIndex} · Triangle ${triangle}` : `Triangle ${triangle}`
        detail.textContent = `${mesh.name || 'Unnamed'} · Mesh ${index} · ${label}`
    }
    reset()
})
