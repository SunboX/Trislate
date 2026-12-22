const DEFAULT_BYTE_LIMIT = 256 * 1024 * 1024

/** Bounded origin-local cache; storage denial, quota errors and blocked opens are ordinary misses. */
export class IndexedDbImportCache {
    static #DATABASE_VERSION = 1

    #factory
    #name
    #limit
    #database = null

    /** @param {{indexedDB?: IDBFactory, name?: string, maxBytes?: number}} [options={}] Local storage policy. */
    constructor(options = {}) {
        this.#factory = options.indexedDB ?? globalThis.indexedDB
        this.#name = options.name ?? 'trislate-results-v1'
        this.#limit = options.maxBytes ?? DEFAULT_BYTE_LIMIT
        if (!Number.isSafeInteger(this.#limit) || this.#limit < 0) {
            throw new TypeError('Invalid import cache byte limit')
        }
    }

    /**
     * Whether the runtime provides a usable IndexedDB entry point.
     * @returns {boolean} Whether the operation succeeds.
     */
    get available() {
        return typeof this.#factory?.open === 'function' && this.#limit > 0
    }

    /** @param {string} key Complete content/settings/revision digest. @returns {Promise<object|null>} Independent stored result. */
    async get(key) {
        if (typeof key !== 'string' || !key) {
            return null
        }
        try {
            const db = await this.#open()
            if (!db) {
                return null
            }
            const entry = await IndexedDbImportCache.#transaction(db, ['entries'], 'readonly', (stores, finish) => {
                stores.entries.get(key).onsuccess = (event) => finish(event.target.result)
            })
            if (
                entry?.key !== key ||
                entry.schema !== IndexedDbImportCache.#DATABASE_VERSION ||
                !Number.isSafeInteger(entry.bytes) ||
                entry.bytes < 0 ||
                entry.result?.success !== true
            ) {
                return null
            }
            await IndexedDbImportCache.#transaction(db, ['metadata'], 'readwrite', (stores) => {
                stores.metadata.put({ key, bytes: entry.bytes, touched: Date.now() })
            })
            return entry.result
        } catch {
            return null
        }
    }

    /**
     * Stores one successful import atomically, evicting oldest entries within the configured byte budget.
     * @param {unknown} key Key used by the operation.
     * @param {object} result Input result supplying `success`.
     * @param {unknown} bytes Bytes used by the operation.
     * @returns {Promise<boolean>} Value.
     */
    async put(key, result, bytes) {
        if (typeof key !== 'string' || !key || result?.success !== true || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.#limit) {
            return false
        }
        try {
            const db = await this.#open()
            if (!db) {
                return false
            }
            await IndexedDbImportCache.#transaction(db, ['entries', 'metadata'], 'readwrite', (stores, _finish, fail) => {
                stores.metadata.getAll().onsuccess = (event) => {
                    try {
                        const others = event.target.result.filter((entry) => entry.key !== key)
                        let total = bytes + others.reduce((sum, entry) => sum + entry.bytes, 0)
                        others.sort((left, right) => left.touched - right.touched || left.key.localeCompare(right.key))
                        for (const entry of others) {
                            if (total <= this.#limit) {
                                break
                            }
                            stores.entries.delete(entry.key)
                            stores.metadata.delete(entry.key)
                            total -= entry.bytes
                        }
                        stores.entries.put({ key, schema: IndexedDbImportCache.#DATABASE_VERSION, bytes, result })
                        stores.metadata.put({ key, bytes, touched: Date.now() })
                    } catch (error) {
                        fail(error)
                    }
                }
            })
            return true
        } catch {
            return false
        }
    }

    /**
     * Removes cached imports without changing importer state or model files.
     * @returns {Promise<boolean>} Value.
     */
    async clear() {
        const db = await this.#open()
        if (!db) {
            return false
        }
        await IndexedDbImportCache.#transaction(db, ['entries', 'metadata'], 'readwrite', (stores) => {
            stores.entries.clear()
            stores.metadata.clear()
        })
        return true
    }

    /**
     * Releases this instance's connection; later requests can open it again.
     * @returns {Promise<void>}
     */
    async close() {
        const db = await this.#database
        db?.close()
        this.#database = null
    }

    /**
     * Opens lazily, sharing one connection and yielding promptly when another page blocks an upgrade.
     * @returns {Promise<null>} Value, or null when unavailable.
     */
    async #open() {
        if (!this.available) {
            return null
        }
        if (!this.#database) {
            this.#database = new Promise((resolve) => {
                let settled = false
                /**
                 * Completes an open attempt once; late connections are closed.
                 * @param {IDBDatabase} db Input db supplying `close`.
                 * @returns {void}
                 */
                const finish = (db) => {
                    if (settled) {
                        db?.close()
                        return
                    }
                    settled = true
                    clearTimeout(timeout)
                    resolve(db)
                }
                const timeout = setTimeout(() => finish(null), 1000)
                try {
                    const request = this.#factory.open(this.#name, IndexedDbImportCache.#DATABASE_VERSION)
                    request.onupgradeneeded = () => {
                        try {
                            for (const name of ['entries', 'metadata']) {
                                if (!request.result.objectStoreNames.contains(name)) {
                                    request.result.createObjectStore(name, { keyPath: 'key' })
                                }
                            }
                        } catch {
                            request.transaction?.abort()
                            finish(null)
                        }
                    }
                    request.onsuccess = () => {
                        request.result.onversionchange = () => {
                            request.result.close()
                            this.#database = null
                        }
                        finish(request.result)
                    }
                    request.onerror = request.onblocked = () => finish(null)
                } catch {
                    finish(null)
                }
            })
        }
        return await this.#database
    }

    /**
     * Runs requests synchronously inside one IDB transaction and resolves only after commit.
     * @param {object} db Input db supplying `transaction`.
     * @param {string[]} names Names used by the operation.
     * @param {string} mode Mode used by the operation.
     * @param {(...args: unknown[]) => unknown} operation Operation used by the operation.
     * @returns {Promise<unknown>} Value.
     */
    static #transaction(db, names, mode, operation) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(names, mode)
            let result
            tx.oncomplete = () => resolve(result)
            tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Import cache transaction failed'))
            try {
                const stores = Object.fromEntries(names.map((name) => [name, tx.objectStore(name)]))
                operation(
                    stores,
                    (value) => {
                        result = value
                    },
                    (error) => {
                        tx.abort()
                        reject(error)
                    }
                )
            } catch (error) {
                tx.abort()
                reject(error)
            }
        })
    }
}
