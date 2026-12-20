// execute_script: runs JavaScript in Photoshop, on a document or with none open, and reports what it
// printed, returned and changed. The script runs in a modal scope, as one step in the document's
// History panel.

const photoshop = require("photoshop");
const uxp = require("uxp");

const changes = require("./changes.js");
const {modal} = require("./queue.js");
const {documentById} = require("./summary.js");

const {app, core, action, constants, imaging} = photoshop;

// Below the 110 seconds clak waits by default: a script that runs out of time says so, instead of
// the agent getting a timeout while the script goes on.
const DEFAULT_TIMEOUT_SECONDS = 90;
const MAX_TIMEOUT_SECONDS = 3600;
// What the agent reads goes into its context: the start and the end of a long output.
const MAX_OUTPUT_CHARS = 20000;
const MAX_VALUE_CHARS = 20000;

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

const PARAMETERS = [
    "photoshop", "app", "core", "action", "constants", "imaging", "batchPlay", "uxp", "require",
    "doc", "shared", "console", "print", "sleep", "cancelled",
];

// The `shared` object, kept between calls like the cells of a notebook, for as long as the connection
// to Clak lasts.
let shared = {};

function reset() {
    shared = {};
}

function clip(text, limit) {
    if (text.length <= limit) {
        return text;
    }
    const half = Math.floor(limit / 2);
    return `${text.slice(0, half)}\n... ${text.length - 2 * half} characters left out ...\n${text.slice(-half)}`;
}

// A value as JSON can carry it: DOM objects become their type, id and name.
function plain(value, depth = 0) {
    if (value === undefined || value === null) {
        return null;
    }
    const type = typeof value;
    if (type === "string" || type === "boolean") {
        return value;
    }
    if (type === "number") {
        return Number.isFinite(value) ? value : String(value);
    }
    if (type === "bigint" || type === "symbol") {
        return String(value);
    }
    if (type === "function") {
        return `[function ${value.name || "anonymous"}]`;
    }
    if (depth > 6) {
        return "[…]";
    }
    if (value instanceof Error) {
        return `${value.name}: ${value.message}`;
    }
    if (ArrayBuffer.isView(value)) {
        return `[${value.constructor.name} of ${value.length}]`;
    }
    if (typeof value.typename === "string") {
        const out = {typename: value.typename};
        for (const key of ["id", "name", "title", "kind"]) {
            try {
                const field = value[key];
                if (field !== undefined && field !== null && typeof field !== "object" && typeof field !== "function") {
                    out[key] = field;
                }
            } catch (error) {
                // not every DOM object has every field
            }
        }
        if (typeof value.length === "number") {
            out.items = Array.from(value).slice(0, 200).map((item) => plain(item, depth + 1));
        }
        return out;
    }
    if (Array.isArray(value)) {
        return value.slice(0, 1000).map((item) => plain(item, depth + 1));
    }
    if (value instanceof Map) {
        return plain(Object.fromEntries(value), depth);
    }
    if (value instanceof Set) {
        return plain(Array.from(value), depth);
    }
    const out = {};
    for (const key of Object.keys(value).slice(0, 500)) {
        out[key] = plain(value[key], depth + 1);
    }
    return out;
}

function text(value) {
    if (typeof value === "string") {
        return value;
    }
    try {
        return JSON.stringify(plain(value), null, 2);
    } catch (error) {
        return String(value);
    }
}

// batchPlay that throws when a descriptor fails, instead of returning an error among the results.
function checkedBatchPlay(descriptors, options) {
    return action.batchPlay(descriptors, options || {}).then((results) => {
        (results || []).forEach((result, index) => {
            if (result && result._obj === "error") {
                const descriptor = descriptors[index] || {};
                throw new Error(`batchPlay: "${descriptor._obj}" (descriptor ${index}) failed: ` +
                    `${result.message || "error " + result.result}`);
            }
        });
        return results;
    });
}

// Where in the script an error happened, from its stack trace: V8 numbers the lines of a function
// built from a string from its header, two lines above the script's first line.
function scriptStack(error) {
    const stack = String(error && error.stack || "");
    const places = [];
    for (const match of stack.matchAll(/<anonymous>:(\d+):(\d+)\)?\s*$/gm)) {
        const line = Number(match[1]) - 2;
        if (line > 0) {
            places.push(`    at script line ${line}, column ${match[2]}`);
        }
    }
    return places.join("\n");
}

// doc is the document the script works on, or null when none is open.
async function run(doc, code, timeoutSeconds, call) {
    const documentId = doc ? doc.id : null;
    if (doc && !documentById(documentId)) {
        return {ok: false, text: "The document was closed."};
    }
    let script;
    try {
        script = new AsyncFunction(...PARAMETERS, code);
    } catch (error) {
        return {ok: false, text: `The script does not compile: ${error.name}: ${error.message}`};
    }
    const seconds = Math.min(Math.max(timeoutSeconds, 1), MAX_TIMEOUT_SECONDS);
    const output = [];
    const say = (prefix) => (...values) => output.push(prefix + values.map(text).join(" "));
    const console = {log: say(""), info: say(""), debug: say(""), warn: say("warning: "), error: say("error: ")};
    const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

    const before = changes.snapshot(doc);
    const outcome = await modal("script", async (executionContext) => {
        if (doc) {
            const active = app.activeDocument;
            if (!active || active.id !== documentId) {
                app.activeDocument = doc;
            }
        }
        let finish;
        const ended = new Promise((resolve) => {
            finish = resolve;
        });
        const timer = setTimeout(() => finish({timeout: true}), seconds * 1000);
        call.onCancel(() => finish({cancelled: true}));
        const cancelled = () => call.cancelled || Boolean(executionContext.isCancelled);
        let running;
        try {
            running = script(photoshop, app, core, action, constants, imaging, checkedBatchPlay, uxp, require,
                doc, shared, console, console.log, sleep, cancelled);
        } catch (error) {
            running = Promise.reject(error);
        }
        running.then((value) => finish({value}), (error) => finish({error}));
        const result = await ended;
        clearTimeout(timer);
        return result;
    }, doc ? {documentID: documentId, historyName: "Clak script"} : {});

    const parts = [];
    if (output.length) {
        parts.push(clip(output.join("\n"), MAX_OUTPUT_CHARS));
    }
    let ok = true;
    if (outcome.error !== undefined) {
        ok = false;
        const error = outcome.error;
        const message = error instanceof Error ? `${error.name}: ${error.message}` : `Thrown: ${text(error)}`;
        const where = scriptStack(error);
        parts.push(message + (where ? "\n" + where : ""));
    } else if (outcome.timeout) {
        ok = false;
        parts.push(`The script ran out of time after ${seconds} s. Its Photoshop calls after this point fail; ` +
            "a loop that never awaits cannot be stopped and keeps Photoshop busy.");
    } else if (outcome.cancelled) {
        ok = false;
        parts.push("The call was cancelled: the script's Photoshop calls after this point fail.");
    } else if (outcome.value !== undefined) {
        parts.push("Returned: " + clip(text(outcome.value), MAX_VALUE_CHARS));
    }
    const changed = changes.diff(before, changes.snapshot(doc ? documentById(documentId) : null));
    if (changed.length) {
        parts.push("Changed:\n" + changed.map((line) => "- " + line).join("\n"));
    } else if (ok && !output.length && outcome.value === undefined) {
        parts.push("Done: nothing printed, returned or changed in the layers.");
    }
    return {ok, text: parts.join("\n\n")};
}

module.exports = {run, reset, plain, DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS};
