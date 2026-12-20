// export_document: saves a copy of the document to a file, in the format its extension names. The
// open document keeps its own file, name and unsaved state.

const fs = require("fs");
const os = require("os");
const {storage} = require("uxp");
const {action} = require("photoshop");

const {modal} = require("./queue.js");
const {documentById, safe} = require("./summary.js");
const {ToolError} = require("./result.js");

// File extension -> how to save it: a method of doc.saveAs, or a batchPlay "save" descriptor for what
// the DOM cannot save. Quality is 0-100.
const FORMATS = {
    png: {name: "PNG", method: "png", options: () => ({compression: 6})},
    jpg: {name: "JPEG", method: "jpg", options: (quality) => ({quality: Math.round(quality / 100 * 12), embedColorProfile: true})},
    jpeg: {name: "JPEG", method: "jpg", options: (quality) => ({quality: Math.round(quality / 100 * 12), embedColorProfile: true})},
    webp: {
        name: "WebP",
        descriptor: (quality) => ({
            _obj: "WebPFormat",
            compression: {_enum: "WebPCompression", _value: quality >= 100 ? "compressionLossless" : "compressionLossy"},
            quality, includeXMPData: false, includeEXIFData: false, includePsExtras: false,
        }),
    },
    psd: {name: "PSD", method: "psd", options: () => ({embedColorProfile: true, maximizeCompatibility: true})},
    psb: {name: "PSB", method: "psb", options: () => ({embedColorProfile: true, maximizeCompatibility: true})},
    tif: {name: "TIFF", descriptor: () => ({_obj: "TIFF", byteOrder: {_enum: "platform", _value: "IBMPC"}, LZWCompression: true})},
    tiff: {name: "TIFF", descriptor: () => ({_obj: "TIFF", byteOrder: {_enum: "platform", _value: "IBMPC"}, LZWCompression: true})},
    gif: {name: "GIF", method: "gif", options: () => ({})},
    bmp: {name: "BMP", method: "bmp", options: () => ({})},
};
const EXTENSIONS = Object.keys(FORMATS);
const DEFAULT_QUALITY = 85;

const windows = () => os.platform() === "win32";

function isAbsolute(path) {
    return windows() ? /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\") : path.startsWith("/");
}

function fileUrl(path) {
    return windows() ? "file:/" + path.replace(/\\/g, "/") : "file:" + path;
}

function folderOf(path) {
    const cut = Math.max(path.lastIndexOf("/"), windows() ? path.lastIndexOf("\\") : -1);
    return cut > 0 ? path.slice(0, cut) : path;
}

function megabytes(bytes) {
    return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function exportCopy(documentId, path, quality) {
    const doc = documentById(documentId);
    if (!doc) {
        throw new ToolError("The document was closed.");
    }
    if (!isAbsolute(path)) {
        throw new ToolError(`"${path}" is not an absolute path: give the full path of the file to write.`);
    }
    const extension = (path.match(/\.([^./\\]+)$/) || [])[1];
    const format = extension && FORMATS[extension.toLowerCase()];
    if (!format) {
        throw new ToolError(`The file's extension decides the format: use one of ${EXTENSIONS.join(", ")}.`);
    }
    const saveAs = doc.saveAs;
    if (format.method && typeof saveAs[format.method] !== "function") {
        throw new ToolError(`This Photoshop cannot save .${extension} from a script: use execute_script with batchPlay.`);
    }
    const folder = folderOf(path);
    const folderExists = safe(() => fs.lstatSync(folder).isDirectory(), false);
    if (!folderExists) {
        throw new ToolError(`The folder ${folder} does not exist: create it first, or choose another.`);
    }
    const level = Math.min(Math.max(Math.round(quality), 0), 100);

    await modal("export", async () => {
        const entry = await storage.localFileSystem.createEntryWithUrl(fileUrl(path), {overwrite: true});
        if (format.method) {
            await saveAs[format.method](entry, format.options(level), true);
            return;
        }
        const results = await action.batchPlay([{
            _obj: "save",
            as: format.descriptor(level),
            in: {_path: storage.localFileSystem.createSessionToken(entry), _kind: "local"},
            documentID: documentId,
            copy: true,
            lowerCase: true,
        }], {});
        const failed = (results || []).find((result) => result && result._obj === "error");
        if (failed) {
            throw new ToolError(`Photoshop could not save the ${format.name} file: ${failed.message || "error " + failed.result}`);
        }
    });
    const size = safe(() => fs.lstatSync(path).size, null);
    return `Saved a copy of ${doc.name} as ${format.name}: ${path}` +
        (size !== null ? ` (${megabytes(size)}, ${doc.width}×${doc.height} px)` : "");
}

module.exports = {exportCopy, EXTENSIONS, DEFAULT_QUALITY, isAbsolute, fileUrl, folderOf};
