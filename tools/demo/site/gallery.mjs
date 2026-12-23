const models = document.querySelector('#models')
const template = document.querySelector('#model')
const dialog = document.querySelector('dialog')
const status = document.querySelector('#status')
const input = document.querySelector('#file')
const open = document.querySelector('#open')
const notice = document.querySelector('#notice')
const drop = document.querySelector('#drop')

/**
 * Move the actual viewer into a modal so expanded controls remain accessible on mobile.
 * @param {HTMLElement} article Model, controls and summary to temporarily expand.
 * @returns {void}
 */
function expand(article) {
    if (dialog.open) {
        dialog.close()
        return
    }
    const position = document.createComment('viewer')
    const button = article.querySelector('.expand')
    article.replaceWith(position)
    dialog.replaceChildren(article)
    button.setAttribute('aria-pressed', 'true')
    button.setAttribute('aria-label', 'Exit expanded view')
    button.title = 'Exit expanded view'
    dialog.onclose = () => {
        position.replaceWith(article)
        button.setAttribute('aria-pressed', 'false')
        button.setAttribute('aria-label', 'Expand view')
        button.title = 'Expand view'
        button.focus({ preventScroll: true })
    }
    dialog.showModal()
    button.focus({ preventScroll: true })
}

/**
 * Transfer one import from a short-lived worker. Never use local filenames for network lookups.
 * @param {File} file Local or downloaded model bytes.
 * @param {HTMLElement} output Progress message updated during STEP import.
 * @returns {Promise<{meshes: import('../../../src/api/types.mjs').ImportMesh[], duration: number}>} Transfer result and reader time in ms.
 * @throws {Error} If the reader fails to load or cannot produce triangles.
 */
async function read(file, output) {
    const worker = new Worker(new URL('./import-worker.mjs', import.meta.url), { type: 'module' })
    try {
        return await new Promise((resolve, reject) => {
            worker.onerror = () => reject(new Error('Could not start Trislate. Check your connection and reload.'))
            worker.onmessage = ({ data }) => {
                if (data.error) {
                    reject(new Error(data.error))
                } else if (data.meshes) {
                    resolve(data)
                } else if (Number.isFinite(data.progress)) {
                    output.textContent = `Importing ${Math.round(data.progress * 100)}%`
                }
            }
            worker.postMessage(file)
        })
    } finally {
        worker.terminate()
    }
}

/**
 * Create a detached viewer for a local file without turning its name into a download URL.
 * @param {string} file Local basename for display only.
 * @returns {HTMLElement} Section ready to receive local model data.
 */
function localSection(file) {
    const article = template.content.firstElementChild.cloneNode(true)
    const title = file.replace(/\.[^.]+$/, '')
    article.querySelector('h2').textContent = title
    article.querySelector('.title p').textContent = file
    article.querySelector('canvas').setAttribute('aria-label', title + ' · interactive 3D model')
    article.querySelector('[download]').remove()
    return article
}

/**
 * Attach the renderer and show measurements from the imported geometry, independent of display mode.
 * @param {HTMLElement} article Destination section.
 * @param {File} file Original model file.
 * @param {number[]} [eye] Optional starting view from the gallery catalog.
 * @returns {Promise<import('./viewer.mjs').Viewer>} Viewer owned by the section. Rejects if import or rendering fails.
 */
async function display(article, file, eye) {
    const output = article.querySelector('.loading')
    // Older pages use the loading label itself for progress when opening a local file.
    const progress = output.querySelector('span') ?? output
    const [{ Viewer }, { meshes, duration }] = await Promise.all([import('./viewer.mjs'), read(file, progress)])
    const vrml = /\.(wrl|vrml)$/i.test(file.name)
    const viewer = new Viewer(article.querySelector('canvas'), meshes, vrml, eye)
    const reset = article.querySelector('.reset')
    const wire = article.querySelector('.wire')
    const enlarge = article.querySelector('.expand')
    reset.disabled = wire.disabled = enlarge.disabled = false
    enlarge.onclick = () => expand(article)
    reset.onclick = () => viewer.reset()
    wire.onclick = () => {
        const enabled = wire.getAttribute('aria-pressed') !== 'true'
        wire.setAttribute('aria-pressed', String(enabled))
        viewer.wireframe(enabled)
    }

    let vertices = 0
    let triangles = 0
    let faces = 0
    for (const mesh of meshes) {
        vertices += mesh.attributes.position.array.length / 3
        triangles += mesh.index.array.length / 3
        faces += mesh.brep_faces.length
    }
    const stats = [meshes.length, vertices, triangles].map((n) => n.toLocaleString('en-US'))
    stats.push(duration.toFixed(1) + ' ms')
    article.querySelectorAll('.facts b').forEach((label, index) => {
        label.textContent = stats[index]
    })
    const size = viewer.size.map((value) => Number(value.toPrecision(6))).join(' × ')
    const details = article.querySelector('dl')
    for (const [label, value] of [
        ['Source', article.id ? 'Trislate example · GPL-3.0-or-later' : 'Local file · only in this tab'],
        ['File size', file.size.toLocaleString('en-US') + ' bytes'],
        ['Size (X × Y × Z)', size + (/\.brep$/i.test(file.name) ? ' model units' : ' mm')],
        ['CAD faces', faces.toLocaleString('en-US')],
        ['Reader', 'Trislate 1.2.0']
    ]) {
        const term = document.createElement('dt')
        const description = document.createElement('dd')
        term.textContent = label
        description.textContent = value
        details.append(term, description)
    }
    article.querySelector('details').inert = false
    output.hidden = true
    return viewer
}

/**
 * Fetch a public example from the build-time catalog and report failures in its own viewport.
 * @param {HTMLElement} article Section with a preconfigured download link.
 * @returns {Promise<void>} Settles when the viewer or its error message is ready.
 */
async function loadExample(article) {
    try {
        const link = article.querySelector('[download]')
        const response = await fetch(link.href)
        if (!response.ok) {
            throw new Error('Could not download the example. Reload to try again.')
        }
        const file = new File([await response.blob()], link.download)
        const eye = article.dataset.eye ? JSON.parse(article.dataset.eye) : undefined
        await display(article, file, eye)
        article.dataset.state = 'ready'
    } catch (error) {
        article.querySelector('.loading').textContent = error.message
        article.dataset.state = 'error'
    }
    if (article === models.querySelector('article[id]') || !status.dataset.state) {
        status.dataset.state = article.dataset.state
        status.textContent = article.dataset.state === 'ready' ? 'Ready' : 'Error'
    }
}

const observer = new IntersectionObserver(
    (entries) => {
        for (const { target, isIntersecting } of entries) {
            if (isIntersecting) {
                observer.unobserve(target)
                void loadExample(target)
            }
        }
    },
    { rootMargin: '220px' }
)

// A cached page from before static rendering has an empty model list. Request fresh HTML
// once, preserving deep links and replacing the broken entry in browser history.
const articles = models.querySelectorAll('article')
const page = new URL(location.href)
if (!articles.length) {
    if (page.searchParams.get('gallery') !== 'refresh') {
        page.searchParams.set('gallery', 'refresh')
        location.replace(page)
    } else {
        status.dataset.state = 'error'
        status.textContent = 'Error'
        notice.querySelector('span').textContent = 'Could not load the gallery. Reload the page or open a local model.'
        notice.hidden = false
    }
} else {
    // Keep bookmarks independent of the deployment that served the navigation links.
    if (page.searchParams.has('gallery')) {
        page.searchParams.delete('gallery')
        history.replaceState(history.state, '', page)
    }
    for (const article of articles) {
        observer.observe(article)
    }
}

let local
notice.querySelector('button').onclick = () => {
    notice.hidden = true
}

/**
 * Keep the previous local model usable when the next file is invalid. The new section is
 * inserted only after the reader succeeds. Nothing about a local file enters the URL or storage.
 * @param {FileList} files One file supplied by the file picker or a drop event.
 * @returns {Promise<void>} Resolves after updating the local viewer or reporting an error.
 */
async function showLocal(files) {
    if (open.disabled || !files.length) {
        return
    }
    const [file] = files
    notice.hidden = false
    const message = notice.querySelector('span')
    notice.dataset.state = 'loading'
    notice.querySelector('button').hidden = true
    open.disabled = true
    window.scrollTo(0, 0)
    try {
        if (files.length !== 1 || !file.size || !/\.(step|stp|wrl|vrml|igs|iges|brep)$/i.test(file.name)) {
            throw new Error('Choose one non-empty STEP, WRL, IGES or ASCII BREP file.')
        }
        message.textContent = 'Opening ' + file.name + '…'
        const article = localSection(file.name)
        const remove = article.querySelector('.remove')
        remove.hidden = false
        const viewer = await display(article, file)
        local?.dispose()
        local = {
            /**
             * Release the current model and detach its controls.
             * @returns {void}
             */
            dispose() {
                viewer.dispose()
                article.remove()
                local = undefined
            }
        }
        remove.onclick = () => {
            if (dialog.open) {
                dialog.addEventListener('close', () => local?.dispose(), { once: true })
                dialog.close()
            } else {
                local?.dispose()
            }
        }
        models.prepend(article)
        article.dataset.state = 'ready'
        notice.hidden = true
    } catch (error) {
        notice.dataset.state = 'error'
        notice.querySelector('button').hidden = false
        message.textContent = error.message
    } finally {
        open.disabled = false
    }
}

open.disabled = false
open.onclick = () => input.click()
input.onchange = () => {
    void showLocal(input.files)
    input.value = ''
}
window.addEventListener('dragover', (event) => {
    if (event.dataTransfer.types.includes('Files')) {
        event.preventDefault()
        drop.hidden = dialog.open
    }
})
window.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) {
        drop.hidden = true
    }
})
window.addEventListener('drop', (event) => {
    event.preventDefault()
    drop.hidden = true
    if (dialog.open) {
        dialog.close()
    }
    void showLocal(event.dataTransfer.files)
})
