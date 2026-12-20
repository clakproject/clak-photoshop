// The open documents: which document a tool works on, and list_documents, open_document,
// activate_document, save_document and close_document. What changes documents runs in a modal scope,
// as Photoshop requires.

const fs = require("fs");
const os = require("os");
const {storage} = require("uxp");
const {app, constants} = require("photoshop");

const {modal, Busy} = require("./queue.js");
const {safe} = require("./summary.js");
const {isAbsolute, fileUrl, folderOf} = require("./export.js");
const {ToolError} = require("./result.js");

const NO_DOCUMENT = "No document is open: open one with open_document, or create one with execute_script " +
    "(app.documents.add).";

// save_document keeps everything the document has, so only formats that keep layers.
const SAVE_FORMATS = {
    psd: (doc, entry) => doc.saveAs.psd(entry, {embedColorProfile: true, maximizeCompatibility: true}, false),
    psb: (doc, entry) => doc.saveAs.psb(entry, {embedColorProfile: true, maximizeCompatibility: true}, false),
};

function all() {
    return safe(() => Array.from(app.documents), []);
}

function active() {
    return safe(() => app.activeDocument || null, null);
}

function nameOf(doc) {
    return safe(() => doc.name, "?");
}

function pathOf(doc) {
    return safe(() => doc.path, "") || "";
}

function unsaved(doc) {
    return !safe(() => doc.saved, true);
}

function label(doc) {
    return `"${nameOf(doc)}" (id ${doc.id})`;
}

// The document an argument names, by id or by name.
function byReference(reference) {
    const docs = all();
    const wanted = String(reference).trim();
    if (/^\d+$/.test(wanted)) {
        const found = docs.find((doc) => doc.id === Number(wanted));
        if (found) {
            return found;
        }
    }
    let matches = docs.filter((doc) => nameOf(doc) === wanted);
    if (!matches.length) {
        matches = docs.filter((doc) => nameOf(doc).toLowerCase() === wanted.toLowerCase());
    }
    if (matches.length === 1) {
        return matches[0];
    }
    if (matches.length > 1) {
        throw new ToolError(`More than one open document is called "${wanted}": pass its id ` +
            `(${matches.map((doc) => doc.id).join(", ")}).`);
    }
    if (!docs.length) {
        throw new ToolError(NO_DOCUMENT);
    }
    throw new ToolError(`No open document "${wanted}". Open documents: ${docs.map(label).join(", ")}.`);
}

// The document a tool works on: the one named, or the active one. With optional, null when none is open.
function target(reference, {optional = false} = {}) {
    if (reference !== undefined && reference !== null && String(reference).trim() !== "") {
        return byReference(reference);
    }
    const doc = active();
    if (!doc && !optional) {
        throw new ToolError(NO_DOCUMENT);
    }
    return doc;
}

// One line about a document, as list_documents shows it.
function line(doc, activeId) {
    const parts = [`${label(doc)}: ${safe(() => doc.width, 0)}×${safe(() => doc.height, 0)} px`];
    const path = pathOf(doc);
    parts.push(path || "never saved");
    if (unsaved(doc)) {
        parts.push("unsaved changes");
    }
    if (doc.id === activeId) {
        parts.push("ACTIVE");
    }
    return parts.join("; ");
}

function list() {
    const version = safe(() => app.version, "") || safe(() => require("uxp").host.version, "?");
    const docs = all();
    if (!docs.length) {
        return `Photoshop ${version}. ${NO_DOCUMENT}`;
    }
    const front = active();
    const activeId = front ? front.id : null;
    const count = docs.length === 1 ? "1 document is open" : `${docs.length} documents are open`;
    return [`Photoshop ${version}. ${count}; tools work on the active one unless given another:`]
        .concat(docs.map((doc) => "- " + line(doc, activeId))).join("\n");
}

function nowActive() {
    const doc = active();
    return doc ? `Active document: ${label(doc)}.` : "No document is open now.";
}

// The same file, as the operating system compares names: macOS and Windows ignore case by default.
function samePath(a, b) {
    const normal = (path) => {
        let text = String(path).normalize("NFC");
        if (os.platform() === "win32") {
            text = text.replace(/\//g, "\\");
        }
        return text.toLowerCase();
    };
    return Boolean(a) && Boolean(b) && normal(a) === normal(b);
}

// Errors the agent can act on keep their message; Photoshop's own become one.
function failure(what, error) {
    if (error instanceof ToolError || error instanceof Busy) {
        return error;
    }
    return new ToolError(`${what}: ${error && error.message || error}`);
}

async function activate(doc) {
    const front = active();
    if (front && front.id === doc.id) {
        return `${label(doc)} is already the active document.`;
    }
    await modal("activate document", () => {
        app.activeDocument = doc;
    });
    return `${label(doc)} is now the active document.`;
}

async function open(path) {
    if (!isAbsolute(path)) {
        throw new ToolError(`"${path}" is not an absolute path: give the full path of the file to open.`);
    }
    if (!safe(() => fs.lstatSync(path).isFile(), false)) {
        throw new ToolError(`No file at ${path}.`);
    }
    const already = all().find((doc) => samePath(pathOf(doc), path));
    if (already) {
        await activate(already);
        return `${path} was already open: ${label(already)} is now the active document.`;
    }
    let doc;
    try {
        const entry = await storage.localFileSystem.getEntryWithUrl(fileUrl(path));
        doc = await modal("open document", () => app.open(entry));
    } catch (error) {
        throw failure(`Photoshop could not open ${path}`, error);
    }
    doc = doc || active();
    return `Opened ${path}; it is the active document.\n- ${line(doc, doc ? doc.id : null)}`;
}

async function save(doc, path) {
    const before = label(doc);
    if (path === undefined || path === null || path === "") {
        if (!pathOf(doc)) {
            throw new ToolError(`${before} was never saved: give a path (.psd or .psb).`);
        }
        try {
            await modal("save document", () => doc.save());
        } catch (error) {
            throw failure(`Photoshop could not save ${before}; a path ending in .psd keeps everything`, error);
        }
        return `Saved ${before} to ${pathOf(doc)}.`;
    }
    if (!isAbsolute(path)) {
        throw new ToolError(`"${path}" is not an absolute path: give the full path of the file to write.`);
    }
    const extension = ((path.match(/\.([^./\\]+)$/) || [])[1] || "").toLowerCase();
    const write = SAVE_FORMATS[extension];
    if (!write) {
        throw new ToolError("save_document keeps layers and everything else: the path must end in .psd or .psb. " +
            "For a PNG, JPEG, WebP or TIFF copy use export_document.");
    }
    const folder = folderOf(path);
    if (!safe(() => fs.lstatSync(folder).isDirectory(), false)) {
        throw new ToolError(`The folder ${folder} does not exist: create it first, or choose another.`);
    }
    try {
        await modal("save document", async () => {
            const entry = await storage.localFileSystem.createEntryWithUrl(fileUrl(path), {overwrite: true});
            await write(doc, entry);
        });
    } catch (error) {
        throw failure(`Photoshop could not save ${before} as ${path}`, error);
    }
    return `Saved ${before} as ${path}; the document is now ${label(doc)}, and saving again writes there.`;
}

// save: true saves the changes first, false discards them; left out, unsaved changes stop the close.
async function close(doc, saveFirst) {
    const before = label(doc);
    const hadChanges = unsaved(doc);
    if (hadChanges && saveFirst === undefined) {
        throw new ToolError(`${before} has unsaved changes. Ask the user, then pass save true to save them ` +
            "in its file first, or save false to discard them.");
    }
    let saved = "";
    if (hadChanges && saveFirst) {
        if (!pathOf(doc)) {
            throw new ToolError(`${before} was never saved: save it with save_document and a path, then close it.`);
        }
        await save(doc, undefined);
        saved = " after saving it";
    }
    const discard = safe(() => constants.SaveOptions.DONOTSAVECHANGES, "no");
    try {
        await modal("close document", () => doc.close(discard));
    } catch (error) {
        throw failure(`Photoshop could not close ${before}`, error);
    }
    const discarded = hadChanges && !saveFirst ? ", discarding its unsaved changes" : "";
    return `Closed ${before}${saved}${discarded}. ${nowActive()}`;
}

module.exports = {target, list, open, activate, save, close, label, NO_DOCUMENT};
