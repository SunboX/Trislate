import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

/** One shared WebGL context draws the gallery on demand. Each viewport keeps its last frame. */
export class Viewer {
    static #renderer
    static #environment
    #canvas
    #scene = new THREE.Scene()
    #model = new THREE.Group()
    #camera = new THREE.OrthographicCamera()
    #controls
    #observer
    #width
    #height
    #distance
    #direction
    #materials = new Map()
    #size
    #frame

    /**
     * Build the view from transferred meshes in their imported world placements.
     * @param {HTMLCanvasElement} canvas Destination for this view's frames and pointer events.
     * @param {import('../../../src/api/types.mjs').ImportMesh[]} meshes Imported meshes with transferable geometry arrays.
     * @param {boolean} yUp Whether to orient the model with Y up (VRML) instead of Z up (CAD).
     * @param {number[]|undefined} eye Optional camera direction from the model center, in source coordinates.
     * @throws {Error} If WebGL 2 is unavailable or the model has no finite extent.
     */
    constructor(canvas, meshes, yUp, eye) {
        this.#canvas = canvas
        this.#camera.up.set(0, yUp ? 1 : 0, yUp ? 0 : 1)
        this.#direction = new THREE.Vector3(...(eye ?? (yUp ? [1, 0.85, 1.6] : [1, -1.5, 1.2]))).normalize()

        for (const mesh of meshes) {
            if (mesh.index.array.length) {
                const part = this.#part(mesh)
                part.castShadow = part.receiveShadow = true
                this.#model.add(part)
            }
        }
        const box = new THREE.Box3().setFromObject(this.#model)
        this.#size = box.getSize(new THREE.Vector3())
        const diagonal = this.#size.length()
        if (!Number.isFinite(diagonal) || diagonal === 0) {
            throw new Error('Invalid model bounds.')
        }
        this.#model.position.sub(box.getCenter(new THREE.Vector3()))
        this.#distance = 2 * diagonal
        this.#camera.near = diagonal / 1000
        this.#camera.far = 10 * diagonal
        this.#camera.position.copy(this.#direction).multiplyScalar(this.#distance)
        this.#camera.lookAt(0, 0, 0)
        this.#measure()
        Viewer.#studio()
        this.#scene.environment = Viewer.#environment.texture
        this.#scene.environmentIntensity = 0.46
        const key = new THREE.DirectionalLight(0xfffaf3, 1.65)
        key.position.set(-4, 6, 5)
        const rim = new THREE.DirectionalLight(0xcde3ff, 0.96)
        rim.position.set(3, 1, -3)
        // Scale the shadow volume and normal bias to the assembly, independent of source units.
        key.target.position.z = -this.#distance
        key.position.normalize().multiplyScalar(this.#distance).add(key.target.position)
        key.castShadow = true
        key.shadow.mapSize.set(2048, 2048)
        const extent = 0.55 * diagonal
        key.shadow.camera = new THREE.OrthographicCamera(-extent, extent, extent, -extent, 0.01 * diagonal, 6 * diagonal)
        key.shadow.normalBias = diagonal / 1800
        key.shadow.bias = -0.00005
        this.#camera.add(key, key.target, rim)
        this.#scene.add(this.#camera, this.#model)
        this.#controls = new OrbitControls(this.#camera, canvas)
        this.#controls.minZoom = 0.1
        this.#controls.maxZoom = 200
        this.#controls.addEventListener('change', () => this.#invalidate())
        this.#observer = new ResizeObserver(() => this.#resize())
        this.#observer.observe(canvas)
        this.#resize()
    }

    /**
     * Create neutral studio reflections once for this page, without any environment image downloads.
     * @returns {void}
     */
    static #studio() {
        if (Viewer.#renderer) {
            return
        }
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
        renderer.toneMapping = THREE.ACESFilmicToneMapping
        renderer.toneMappingExposure = 0.9
        renderer.shadowMap.enabled = true
        renderer.shadowMap.type = THREE.PCFShadowMap
        const studio = new RoomEnvironment()
        const generator = new THREE.PMREMGenerator(renderer)
        Viewer.#environment = generator.fromScene(studio, 0.04)
        generator.dispose()
        studio.dispose()
        Viewer.#renderer = renderer
    }

    /**
     * Reuse identical linear RGB colors within one model while allowing independent wireframe toggles.
     * @param {number[]|null|undefined} rgb Optional mesh or face color. Uncolored surfaces use blue.
     * @param {boolean} flat Use face normals when the source has no vertex normals.
     * @returns {THREE.MeshStandardMaterial} Material owned by this view.
     */
    #material(rgb, flat) {
        const key = `${flat}/${rgb?.join(',') ?? 'default'}`
        if (!this.#materials.has(key)) {
            this.#materials.set(
                key,
                new THREE.MeshStandardMaterial({
                    color: rgb ? new THREE.Color().fromArray(rgb) : 0x4288d6,
                    side: THREE.DoubleSide,
                    metalness: 0.49,
                    roughness: 0.32,
                    flatShading: flat
                })
            )
        }
        return this.#materials.get(key)
    }

    /**
     * Preserve indexed vertices and split draw ranges only for faces with explicit colors.
     * @param {import('../../../src/api/types.mjs').ImportMesh} mesh Single imported part.
     * @returns {THREE.Mesh} Geometry owned by the view, referencing shared materials.
     */
    #part(mesh) {
        const geometry = new THREE.BufferGeometry()
        const { position, normal } = mesh.attributes
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(position.array, 3))
        if (normal) {
            geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal.array, 3))
        }
        geometry.setIndex(new THREE.Uint32BufferAttribute(mesh.index.array, 1))
        const base = this.#material(mesh.color, !normal)
        const materials = [base]
        let next = 0
        for (const face of mesh.brep_faces) {
            if (!face.color || face.last < face.first) {
                continue
            }
            // Trislate includes both endpoints in triangle units. Three.js expects index offsets and counts.
            const start = 3 * face.first
            if (start > next) {
                geometry.addGroup(next, start - next, 0)
            }
            next = 3 * (face.last + 1)
            const color = this.#material(face.color, !normal)
            geometry.addGroup(start, next - start, materials.push(color) - 1)
        }
        if (!next) {
            return new THREE.Mesh(geometry, base)
        }
        if (next < mesh.index.array.length) {
            geometry.addGroup(next, mesh.index.array.length - next, 0)
        }
        return new THREE.Mesh(geometry, materials)
    }

    /**
     * Fit the initial orthographic projection to the actual silhouette. A bounding box overestimates
     * the projected extents of round and oblique parts. Compute this once, independent of zoom.
     * @returns {void}
     */
    #measure() {
        this.#camera.updateMatrixWorld()
        this.#model.updateMatrixWorld()
        const point = new THREE.Vector3()
        const bounds = new THREE.Box3()
        for (const part of this.#model.children) {
            const transform = new THREE.Matrix4().multiplyMatrices(this.#camera.matrixWorldInverse, part.matrixWorld)
            const positions = part.geometry.getAttribute('position')
            for (let i = 0; i < positions.count; i++) {
                bounds.expandByPoint(point.fromBufferAttribute(positions, i).applyMatrix4(transform))
            }
        }
        this.#width = 2 * Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x))
        this.#height = 2 * Math.max(Math.abs(bounds.min.y), Math.abs(bounds.max.y))
    }

    /**
     * Adjust the frustum without disturbing user zoom, target or orientation.
     * @returns {void}
     */
    #resize() {
        const { clientWidth: width, clientHeight: height } = this.#canvas
        if (!width || !height) {
            return
        }
        const ratio = Math.min(window.devicePixelRatio || 1, 2)
        this.#canvas.width = Math.round(width * ratio)
        this.#canvas.height = Math.round(height * ratio)
        const half = 0.565 * Math.max(this.#height, (this.#width * height) / width)
        this.#camera.top = half
        this.#camera.bottom = -half
        this.#camera.right = (half * width) / height
        this.#camera.left = -this.#camera.right
        this.#camera.updateProjectionMatrix()
        this.#invalidate()
    }

    /**
     * Coalesce pointer events and copy the frame before another viewport uses the same WebGL context.
     * @returns {void}
     */
    #invalidate() {
        if (this.#frame) {
            return
        }
        this.#frame = requestAnimationFrame(() => {
            this.#frame = undefined
            const renderer = Viewer.#renderer
            const { width, height } = this.#canvas
            if (renderer.domElement.width !== width || renderer.domElement.height !== height) {
                renderer.setSize(width, height, false)
            }
            renderer.render(this.#scene, this.#camera)
            const ctx = this.#canvas.getContext('2d')
            ctx.globalCompositeOperation = 'copy'
            ctx.drawImage(renderer.domElement, 0, 0)
        })
    }

    /**
     * Restore the original camera and target, preserving the active display mode.
     * @returns {void}
     */
    reset() {
        this.#controls.reset()
        this.#invalidate()
    }

    /**
     * Switch all surfaces in this model between shading and triangle edges.
     * @param {boolean} enabled True to show edges.
     * @returns {void}
     */
    wireframe(enabled) {
        for (const material of this.#materials.values()) {
            material.wireframe = enabled
        }
        this.#invalidate()
    }

    /**
     * Report the unrotated XYZ extents in source output units.
     * @returns {number[]} Width, depth and height in XYZ order.
     */
    get size() {
        return this.#size.toArray()
    }

    /**
     * Release the model's resources when a local file is closed or replaced.
     * @returns {void}
     */
    dispose() {
        cancelAnimationFrame(this.#frame)
        this.#observer.disconnect()
        for (const light of this.#camera.children) {
            light.dispose?.()
        }
        this.#controls.dispose()
        for (const part of this.#model.children) {
            part.geometry.dispose()
        }
        for (const material of this.#materials.values()) {
            material.dispose()
        }
    }
}
