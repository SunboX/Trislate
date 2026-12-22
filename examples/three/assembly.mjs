// SPDX-FileCopyrightText: 2026 André Fiedler
// SPDX-License-Identifier: GPL-3.0-or-later
import { Viewer } from './viewer.mjs'

const part = document.querySelector('#part')
const isolate = document.querySelector('#isolate')
const showAll = document.querySelector('#show-all')
const detail = document.querySelector('#detail')

new Viewer((viewer, model) => {
    // Each menu option has a matching set of mesh indices at the same position in groups.
    const groups = []
    part.replaceChildren()

    /**
     * Number occurrences so repeated names remain individually selectable.
     * @param {string} name Display label from the model.
     * @param {Set<number>} indices Mesh indices belonging to this occurrence.
     * @returns {void}
     */
    function addPart(name, indices) {
        groups.push(indices)
        part.add(new Option(`${groups.length}. ${name || 'Unnamed part'}`))
    }

    /**
     * Gather a subassembly's geometry in model space, including every descendant.
     * @param {import('../../src/api/types.mjs').ImportNode} node Occurrence in the imported tree.
     * @returns {Set<number>} Unique indices into both model.meshes and viewer.parts.
     */
    function collect(node) {
        // A node refers to meshes by number. Its children can point to more meshes in the same list.
        const indices = new Set(node.meshes)
        // Flat files can attach several meshes to one node without naming any children.
        if (node.meshes.length > 1 || node.children.length) {
            for (const index of node.meshes) {
                addPart(model.meshes[index].name, new Set([index]))
            }
        }
        // Visit each child first so selecting its parent later reveals the entire subassembly.
        for (const child of node.children) {
            for (const index of collect(child)) {
                indices.add(index)
            }
        }
        // Show all already covers the root and any wrapper containing the entire model.
        if (indices.size && indices.size < model.meshes.length) {
            addPart(node.name, indices)
        }
        return indices
    }

    /**
     * Hide unrelated meshes without changing the imported placement or camera.
     * @param {boolean} alone Whether to display only the current selection.
     * @returns {void}
     */
    function display(alone) {
        const selected = groups[part.selectedIndex]
        // The viewer preserves Trislate's mesh order, so the same index identifies the object to show.
        for (const [index, mesh] of viewer.parts.entries()) {
            mesh.visible = !alone || selected.has(index)
        }
        const count = alone ? selected.size : viewer.parts.length
        detail.textContent = viewer.parts.length === 1 ? 'One mesh in this file' : `${count} of ${viewer.parts.length} meshes visible`
        isolate.disabled = alone || part.disabled
        showAll.disabled = !alone
        viewer.render()
    }

    collect(model.root)
    if (!groups.length) {
        // A single mesh still gets a label, but there is nothing else to hide.
        part.add(new Option(model.meshes[0].name || 'Single part'))
    }
    part.disabled = !groups.length
    part.onchange = () => display(true)
    isolate.onclick = () => display(true)
    showAll.onclick = () => display(false)
    display(false)
})
