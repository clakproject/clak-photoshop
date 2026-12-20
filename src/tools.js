// The tools Photoshop offers through Clak: their definitions and how each call is carried out. The
// connection is for all of Photoshop: the document tools work on the active document, or on the one
// their `document` argument names, and the others open, switch, save and close documents.

const apiSearch = require("./api_search.js");
const capture = require("./capture.js");
const documents = require("./documents.js");
const exporter = require("./export.js");
const runner = require("./runner.js");
const summary = require("./summary.js");
const {Busy} = require("./queue.js");
const {ToolError} = require("./result.js");

const LIST_DOCUMENTS = "list_documents";
const OPEN_DOCUMENT = "open_document";
const ACTIVATE_DOCUMENT = "activate_document";
const SAVE_DOCUMENT = "save_document";
const CLOSE_DOCUMENT = "close_document";
const EXECUTE_SCRIPT = "execute_script";
const GET_DOCUMENT_SUMMARY = "get_document_summary";
const CAPTURE_DOCUMENT = "capture_document";
const SEARCH_API = "search_api";
const EXPORT_DOCUMENT = "export_document";

const INSTRUCTIONS = `\
- Start with list_documents: the open documents with their ids, and which one is active. With none open, open_document opens a file, and execute_script can create one (app.documents.add).
- Every tool works on the active document, or on the one named by \`document\` (id or name). With more than one open, pass the id: the user may switch documents while you work.
- open_document, activate_document, save_document and close_document change what the user sees and their files: use them when asked or needed, and say first what you open, save or close. close_document refuses a document with unsaved changes until you pass save true or false: ask the user, never discard their work on your own.
- get_document_summary describes a document. Sizes and positions are in pixels, from the top left corner.
- execute_script runs JavaScript (UXP): \`doc\` is the document (null when none is open), and \`app\`, \`core\`, \`action\`, \`constants\`, \`imaging\`, \`batchPlay\` and \`require\` are in scope. Use await; return a value or console.log to see it.
- Prefer the DOM (doc.layers, doc.createPixelLayer, doc.createTextLayer, layer.translate, doc.resizeImage, layer.applyGaussianBlur...). For what it lacks use batchPlay, which here throws when a descriptor fails. Check names with search_api: the API changes between Photoshop versions.
- \`shared\` keeps values between execute_script calls, like notebook cells. Keep ids in it (of layers, and of their document), not objects.
- Look at the result with capture_document.`;

const TIMEOUT = `Seconds before the script is stopped. Default ${runner.DEFAULT_TIMEOUT_SECONDS}. ` +
    "Over 100, also pass clak --wait with a few seconds more.";

const DOCUMENT = {type: "string", description: "The document's id or name (list_documents). Default: the active document."};

const DEFINITIONS = [
    {
        name: LIST_DOCUMENTS,
        description: "The open documents: id, name, size, file, unsaved changes, and which one is active. " +
            "Also the Photoshop version.",
        input_schema: {type: "object", properties: {}},
    },
    {
        name: OPEN_DOCUMENT,
        description: "Open a file in Photoshop (PSD, PSB, TIFF, PNG, JPEG...) and make it the active document. " +
            "A file that is already open is brought to the front.",
        input_schema: {
            type: "object",
            properties: {
                path: {type: "string", description: "Absolute path of the file to open."},
            },
            required: ["path"],
        },
    },
    {
        name: ACTIVATE_DOCUMENT,
        description: "Bring an open document to the front: it becomes the active document, the one the user sees " +
            "and the tools work on by default.",
        input_schema: {
            type: "object",
            properties: {
                document: {type: "string", description: "The document's id or name (list_documents)."},
            },
            required: ["document"],
        },
    },
    {
        name: SAVE_DOCUMENT,
        description: "Save the document in its file, or with path under a new file (.psd or .psb), which then becomes " +
            "its file and name. For a copy in another format use export_document.",
        input_schema: {
            type: "object",
            properties: {
                document: DOCUMENT,
                path: {
                    type: "string",
                    description: "Absolute path ending in .psd or .psb: save as this file. An existing file is replaced. " +
                        "Required for a document never saved.",
                },
            },
        },
    },
    {
        name: CLOSE_DOCUMENT,
        description: "Close a document. With unsaved changes it refuses unless save is given: true saves them in its " +
            "file first, false discards them. Ask the user before discarding.",
        input_schema: {
            type: "object",
            properties: {
                document: DOCUMENT,
                save: {type: "boolean", description: "Only for unsaved changes: true saves them first, false discards them."},
            },
        },
    },
    {
        name: GET_DOCUMENT_SUMMARY,
        description: "The document: file, size and resolution, color mode and profile, active layers, selection, " +
            "and the layer tree with ids, kinds, text, bounds, visibility, opacity and blending.",
        input_schema: {type: "object", properties: {document: DOCUMENT}},
    },
    {
        name: EXECUTE_SCRIPT,
        description: "Run JavaScript in the user's Photoshop on a document and return what it printed and returned. " +
            "It runs as one History step, with the document brought to the front; with no document open, doc is null. " +
            "The result also lists the layers added, removed, renamed, moved, shown or hidden, and documents opened " +
            "or closed: no need to print them. Photoshop waits while it runs; at timeout or cancel its next Photoshop " +
            "call fails, but a loop that never awaits cannot be stopped.",
        input_schema: {
            type: "object",
            properties: {
                code: {type: "string", description: "The body of an async function: use await, and return a value to get it back."},
                document: DOCUMENT,
                timeout_seconds: {type: "integer", description: TIMEOUT},
            },
            required: ["code"],
        },
    },
    {
        name: CAPTURE_DOCUMENT,
        description: "An image of the document as it looks, all visible layers merged, or of one layer alone. " +
            "The user's view does not change.",
        input_schema: {
            type: "object",
            properties: {
                document: DOCUMENT,
                layer: {type: "string", description: "A layer's id or name: only that layer, within its bounds. Default: the whole document."},
                size: {
                    type: "integer",
                    description: `Longer side in pixels, ${capture.MIN_LONG_SIDE}-${capture.MAX_LONG_SIDE}, never more than the document's. ` +
                        `Default ${capture.DEFAULT_LONG_SIDE}.`,
                },
            },
        },
    },
    {
        name: SEARCH_API,
        description: "Members of this Photoshop's JavaScript API (app, Document, Layer, TextItem, Selection, core, action, " +
            "imaging...) with their kind and number of arguments, and the values of the constants enums.",
        input_schema: {
            type: "object",
            properties: {
                query: {
                    type: "string",
                    description: 'Words that must all appear in the full name, in any order: "Layer translate", ' +
                        '"Document resize", "constants BlendMode".',
                },
                limit: {type: "integer", description: `Maximum results. Default ${apiSearch.DEFAULT_LIMIT}.`},
            },
            required: ["query"],
        },
    },
    {
        name: EXPORT_DOCUMENT,
        description: "Save a copy of the document to a file, in the format its extension names " +
            `(${exporter.EXTENSIONS.join(", ")}). The open document keeps its own file and unsaved changes.`,
        input_schema: {
            type: "object",
            properties: {
                path: {type: "string", description: "Absolute path of the file to write. An existing file is replaced."},
                document: DOCUMENT,
                quality: {type: "integer", description: `JPEG and WebP quality, 0-100 (100 is lossless WebP). Default ${exporter.DEFAULT_QUALITY}.`},
            },
            required: ["path"],
        },
    },
];

const NAMES = new Set(DEFINITIONS.map((definition) => definition.name));

function exists(name) {
    return NAMES.has(name);
}

function string(args, name, required) {
    const value = args[name];
    if (value === undefined || value === null) {
        if (required) {
            throw new ToolError(`Missing required string argument: ${name}`);
        }
        return undefined;
    }
    if (typeof value === "number") {
        return String(value);
    }
    if (typeof value !== "string") {
        throw new ToolError(`${name} must be a string.`);
    }
    return value;
}

function integer(args, name, fallback) {
    const value = args[name];
    // Clients may send an integer as 30 or 30.0.
    return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
}

function boolean(args, name) {
    const value = args[name];
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value === "boolean") {
        return value;
    }
    if (value === "true" || value === "false") {
        return value === "true";
    }
    throw new ToolError(`${name} must be true or false.`);
}

// The document the call works on: the one named by `document`, or the active one.
function documentOf(args) {
    return documents.target(string(args, "document", false));
}

const text = (value) => ({content: [{type: "text", text: value}], isError: false});

async function dispatch(name, args, call) {
    switch (name) {
        case LIST_DOCUMENTS:
            return text(documents.list());
        case OPEN_DOCUMENT:
            return text(await documents.open(string(args, "path", true)));
        case ACTIVATE_DOCUMENT:
            return text(await documents.activate(documents.target(string(args, "document", true))));
        case SAVE_DOCUMENT:
            return text(await documents.save(documentOf(args), string(args, "path", false)));
        case CLOSE_DOCUMENT:
            return text(await documents.close(documentOf(args), boolean(args, "save")));
        case GET_DOCUMENT_SUMMARY:
            return text(summary.build(documentOf(args)));
        case EXECUTE_SCRIPT: {
            const code = string(args, "code", true);
            const doc = documents.target(string(args, "document", false), {optional: true});
            const result = await runner.run(doc, code,
                integer(args, "timeout_seconds", runner.DEFAULT_TIMEOUT_SECONDS), call);
            return {content: [{type: "text", text: result.text}], isError: !result.ok};
        }
        case CAPTURE_DOCUMENT: {
            const doc = documentOf(args);
            const result = await capture.capture(doc.id, string(args, "layer", false),
                integer(args, "size", capture.DEFAULT_LONG_SIDE));
            return {content: result.content, isError: false};
        }
        case SEARCH_API: {
            const doc = documents.target(undefined, {optional: true});
            return text(apiSearch.search(doc, string(args, "query", true),
                integer(args, "limit", apiSearch.DEFAULT_LIMIT)));
        }
        case EXPORT_DOCUMENT: {
            const path = string(args, "path", true);
            const doc = documentOf(args);
            return text(await exporter.exportCopy(doc.id, path, integer(args, "quality", exporter.DEFAULT_QUALITY)));
        }
        default:
            throw new ToolError(`Unknown tool: ${name}`);
    }
}

// Carries out a tool call; errors the agent can fix come back as their message.
async function call(name, args, queued) {
    try {
        return await dispatch(name, args || {}, queued);
    } catch (error) {
        if (error instanceof ToolError || error instanceof Busy) {
            return {content: [{type: "text", text: error.message}], isError: true};
        }
        throw error;
    }
}

module.exports = {DEFINITIONS, INSTRUCTIONS, exists, call};
