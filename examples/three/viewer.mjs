// SPDX-FileCopyrightText: 2026 André Fiedler
// SPDX-License-Identifier: GPL-3.0-or-later

// The page's import map turns these short module names into URLs. Trislate uses its full URL below.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { ReadFile } from 'https://cdn.jsdelivr.net/npm/trislate@1.0.0/dist/src/index.mjs'

/** One model per page. The individual examples supply only their own interaction. */
export class Viewer {
    #canvas = document.querySelector('canvas')
    #open = document.querySelector('#open')
    #status = document.querySelector('#status')
    #scene = new THREE.Scene()
    #model = new THREE.Group()
    #camera = new THREE.PerspectiveCamera(32)
    #renderer
    #controls
    #onLoad

    /**
     * Set up an on-demand renderer and accept files chosen on this device.
     * @param {(viewer: Viewer, model: import('../../src/api/types.mjs').ImportResult & {success:true}) => void} onLoad
     *     Connect the example's controls after each successful import. The parts follow the input mesh order.
     */
    constructor(onLoad) {
        this.#onLoad = onLoad
        // A transparent canvas lets the CSS grid show through. Limit the pixel ratio to keep the drawing buffer small.
        this.#renderer = new THREE.WebGLRenderer({ canvas: this.#canvas, alpha: true, antialias: true })
        this.#renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
        // Use Z as the camera's up direction to match the sample assembly.
        this.#camera.up.set(0, 0, 1)
        this.#controls = new OrbitControls(this.#camera, this.#canvas)
        // The scene stays still between interactions. Redraw only when the camera or model changes.
        this.#controls.addEventListener('change', () => this.render())
        // Light from one direction reveals the shape. Softer light from the sky and ground fills in the shadows.
        const key = new THREE.DirectionalLight(0xfffaf3, 2.2)
        key.position.set(-4, -5, 7)
        const fill = new THREE.HemisphereLight(0xfafcff, 0x9caecc, 1.65)
        fill.position.set(0, 0, 1)
        this.#scene.add(this.#model, key, fill)

        new ResizeObserver(() => this.#fit()).observe(this.#canvas)
        document.querySelector('#reset').onclick = () => this.#fit()
        const input = document.querySelector('#file')
        this.#open.onclick = () => input.click()
        input.onchange = () => {
            const [file] = input.files
            // Clear the picker so choosing the same file again still triggers a change event.
            input.value = ''
            if (file) {
                void this.#load(file)
            }
        }
        void this.#load()
    }

    /**
     * Access the placed meshes to change visibility, materials or selection.
     * @returns {THREE.Mesh[]} Scene-owned parts, valid until the next successful import.
     */
    get parts() {
        return this.#model.children
    }

    /**
     * Expose the drawing surface for pointer events.
     * @returns {HTMLCanvasElement} The canvas controlled by OrbitControls.
     */
    get canvas() {
        return this.#canvas
    }

    /**
     * Expose the current view for raycasting.
     * @returns {THREE.PerspectiveCamera} Active camera, owned by this viewer.
     */
    get camera() {
        return this.#camera
    }

    /**
     * Draw one frame after a view or material change.
     * @returns {void}
     */
    render() {
        this.#renderer.render(this.#scene, this.#camera)
    }

    /**
     * Fetch the hosted sample or read a file in memory. An invalid input leaves the last model visible.
     * @param {File} [file] Local file. Omit it for the gallery's initial STEP assembly.
     * @returns {Promise<void>} Resolves after updating the model or reporting the failure on the page.
     */
    async #load(file) {
        this.#open.disabled = true
        const name = file?.name ?? 'planetary-drive.step'
        this.#status.textContent = `Opening ${name}…`
        try {
            let source = file
            // Only the built-in example needs a download. A file chosen in the browser is already available locally.
            if (!source) {
                const response = await fetch(new URL(`../../models/${name}`, import.meta.url))
                if (!response.ok) {
                    throw new Error('Sample unavailable. Open a local model to get started.')
                }
                source = await response.blob()
            }
            // File and Blob both expose arrayBuffer(). The extension tells Trislate how to interpret those bytes.
            const result = await ReadFile(name.split('.').pop(), await source.arrayBuffer(), { fileName: name })
            if (!result.success || !result.meshes.some((mesh) => mesh.index.array.length)) {
                throw new Error(result.error ?? 'No triangles found. Open a STEP, IGES, BREP or VRML model.')
            }
            // Keep the array order so assembly nodes and picked parts can use Trislate's original mesh indices.
            const parts = result.meshes.map((mesh) => this.#createMesh(mesh))
            // Removing objects from a scene leaves their GPU resources allocated. Release those before clearing the group.
            for (const part of this.parts) {
                part.geometry.dispose()
                for (const material of part.material) {
                    material.dispose()
                }
            }
            this.#model.clear()
            for (const part of parts) {
                this.#model.add(part)
            }
            this.#fit()
            // Let the current example connect its controls to the replacement model.
            this.#onLoad(this, result)
            const triangles = result.meshes.reduce((sum, mesh) => sum + mesh.index.array.length / 3, 0)
            this.#status.textContent = `${name} · ${triangles.toLocaleString()} triangles`
            document.querySelector('#reset').disabled = false
        } catch (error) {
            this.#status.textContent = file ? error.message : 'Sample unavailable. Open a local model to get started.'
        } finally {
            this.#open.disabled = false
        }
    }

    /**
     * Keep the original triangle order and linear colors. Positions already include assembly placement.
     * @param {import('../../src/api/types.mjs').ImportMesh} mesh One Trislate output mesh.
     * @returns {THREE.Mesh} Indexed mesh with its own geometry and materials.
     */
    #createMesh(mesh) {
        const { position, normal } = mesh.attributes
        const geometry = new THREE.BufferGeometry()
        // Every three coordinates form one XYZ vertex. Each triangle then refers to three vertices by index.
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(position.array, 3))
        geometry.setIndex(mesh.index.array)
        // Normals tell the renderer which way the surface faces. Without them we use flat shading per triangle below.
        if (normal) {
            geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal.array, 3))
        }

        const materials = []
        const palette = new Map()
        /**
         * Share a material among matching colors in this mesh.
         * @param {number[]} [rgb] Linear channels. Uncolored parts use a cool gray.
         * @returns {number} Material index for a geometry group.
         */
        function materialIndex(rgb) {
            const key = rgb?.join(',') ?? 'default'
            if (!palette.has(key)) {
                // Trislate already returns linear RGB, the color space Three.js uses for lighting.
                const color = rgb ? new THREE.Color().fromArray(rgb) : 0xa2b4cf
                palette.set(key, materials.length)
                materials.push(new THREE.MeshStandardMaterial({ color, flatShading: !normal, side: THREE.DoubleSide }))
            }
            return palette.get(key)
        }

        // Face ranges use inclusive triangle numbers. Three.js groups count index entries.
        const base = materialIndex(mesh.color)
        let next = 0
        for (const face of mesh.brep_faces) {
            if (!face.color || face.last < face.first) {
                continue
            }
            const start = 3 * face.first
            // Fill the gap before each colored face with the mesh's default material.
            if (start > next) {
                geometry.addGroup(next, start - next, base)
            }
            next = 3 * (face.last + 1)
            geometry.addGroup(start, next - start, materialIndex(face.color))
        }
        // This also covers the entire mesh when no face overrides its color.
        if (next < mesh.index.array.length) {
            geometry.addGroup(next, mesh.index.array.length - next, base)
        }
        return new THREE.Mesh(geometry, materials)
    }

    /**
     * Frame all vertices about the assembly center in the narrower camera dimension, with Z up.
     * @returns {void}
     */
    #fit() {
        const { clientWidth: width, clientHeight: height } = this.#canvas
        if (!width || !height || !this.parts.length) {
            return
        }
        // CSS determines the layout. Passing false resizes only the drawing buffer, avoiding another layout change.
        this.#renderer.setSize(width, height, false)
        const camera = this.#camera
        camera.aspect = width / height
        const center = new THREE.Box3().setFromObject(this.#model).getCenter(new THREE.Vector3())
        const vertex = new THREE.Vector3()
        // One sphere must enclose all parts together. Squared distances let us take the square root just once.
        let maxSquared = 0
        for (const part of this.parts) {
            const positions = part.geometry.getAttribute('position')
            for (let i = 0; i < positions.count; i++) {
                maxSquared = Math.max(maxSquared, vertex.fromBufferAttribute(positions, i).distanceToSquared(center))
            }
        }
        const radius = Math.sqrt(maxSquared) || 1
        // Use the smaller half-angle so the sphere fits even in portrait view. The extra 10% leaves a margin.
        const vertical = THREE.MathUtils.degToRad(camera.fov / 2)
        const horizontal = Math.atan(Math.tan(vertical) * camera.aspect)
        const distance = (1.1 * radius) / Math.sin(Math.min(vertical, horizontal))
        camera.position.set(0.07, -1, 1.25).setLength(distance).add(center)
        // Scale the camera's visible depth range with the model, from small parts to large assemblies.
        camera.near = radius / 1000
        camera.far = distance * 100
        camera.updateProjectionMatrix()
        // Keep the orbit centered on the assembly even when its coordinates are far from the origin.
        this.#controls.target.copy(center)
        this.#controls.maxDistance = distance * 20
        this.#controls.update()
        this.render()
    }
}
