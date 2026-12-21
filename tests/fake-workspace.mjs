/*
 * Minimal in-memory FileSystemDirectoryHandle used by the Node test suites.
 * It implements exactly the methods lib/archive.js calls.
 */

/**
 * @param {string} name
 * @returns {object}
 */
export function createFakeDirectory(name = "Workspace") {
  const handle = {
    kind: "directory",
    name,
    files: new Map(),
    dirs: new Map(),
    permission: "granted",

    async queryPermission() {
      return handle.permission;
    },

    async requestPermission() {
      handle.permission = "granted";
      return handle.permission;
    },

    async getFileHandle(fileName, options = {}) {
      if (!handle.files.has(fileName)) {
        if (!options.create) {
          const error = new Error(`File not found: ${fileName}`);
          error.name = "NotFoundError";
          throw error;
        }
        handle.files.set(fileName, createFakeFileHandle(fileName));
      }
      return handle.files.get(fileName);
    },

    async getDirectoryHandle(dirName, options = {}) {
      if (!handle.dirs.has(dirName)) {
        if (!options.create) {
          const error = new Error(`Directory not found: ${dirName}`);
          error.name = "NotFoundError";
          throw error;
        }
        handle.dirs.set(dirName, createFakeDirectory(dirName));
      }
      return handle.dirs.get(dirName);
    },

    async removeEntry(fileName) {
      if (handle.files.delete(fileName)) return;
      if (handle.dirs.delete(fileName)) return;
      const error = new Error(`Entry not found: ${fileName}`);
      error.name = "NotFoundError";
      throw error;
    },

    async *entries() {
      for (const [fileName, file] of handle.files) yield [fileName, file];
      for (const [dirName, dir] of handle.dirs) yield [dirName, dir];
    }
  };

  return handle;
}

/**
 * @param {string} name
 * @returns {object}
 */
export function createFakeFileHandle(name) {
  let contents = "";
  return {
    kind: "file",
    name,
    get content() {
      return contents;
    },
    async getFile() {
      return {
        name,
        size: Buffer.byteLength(contents),
        lastModified: Date.now(),
        async text() {
          return contents;
        }
      };
    },
    async createWritable() {
      let pending = contents;
      return {
        async write(data) {
          pending = String(data);
        },
        async close() {
          contents = pending;
        },
        async abort() {}
      };
    }
  };
}
